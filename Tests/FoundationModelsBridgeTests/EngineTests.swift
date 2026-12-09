import CoreGraphics
import Foundation
import FoundationModels
import ImageIO
import Testing
import UniformTypeIdentifiers

@testable import FoundationModelsBridge

struct EngineTests {
    let engine = Engine()

    @Test func rejectsMalformedRequests() async throws {
        #expect(
            try await send(#"{"id": "1", "cmd": "generate"}"#) == [
                .error(id: "1", BridgeError(.data, "The bridge couldn't read the request."))
            ]
        )
    }

    @Test func asksForAnUpdateForUnknownCommands() async throws {
        #expect(
            try await send(#"{"id": "1", "cmd": "fly"}"#) == [
                .error(
                    id: "1",
                    BridgeError(.notSupported, "The bridge doesn't know fly. Update Foundation Models Bridge.")
                )
            ]
        )
    }

    @Test func decodesSamplingAndConstraints() throws {
        func generation(_ fields: String) throws -> Generation {
            let message = #"{"id": "1", "cmd": "generate", "stream": false, "messages": []\#(fields)}"#
            let request = try JSONDecoder().decode(Request.self, from: Data(message.utf8))
            guard case .generate(let generation) = request.command else {
                throw BridgeError(.data, "Expected a generation.")
            }
            return generation
        }

        #expect(try generation("").sampling == .mode(.balanced))
        #expect(try generation(#", "samplingMode": "creative""#).sampling == .mode(.creative))
        #expect(
            try generation(#", "topK": 10, "temperature": 0.5"#).sampling == .random(topK: 10, temperature: 0.5)
        )
        #expect(try generation(#", "pattern": "yes|no""#).constraint == .pattern("yes|no"))
        #expect(try generation(#", "schema": "{}""#).constraint == .schema("{}"))
    }

    @Test(arguments: [
        #", "samplingMode": "balanced", "topK": 10, "temperature": 1"#,
        #", "topK": 10"#,
        #", "topK": 0, "temperature": 1"#,
        #", "topK": 10, "temperature": -1"#,
        #", "topK": 1.5, "temperature": 1"#,
        #", "schema": "{}", "pattern": "a""#,
    ])
    func rejectsInvalidSamplingAndConstraints(fields: String) async throws {
        let events = try await send(
            #"{"id": "1", "cmd": "generate", "stream": false, "messages": [{"role": "user", "content": "Hi"}]\#(fields)}"#
        )
        guard case .error(_, let error) = events.last else {
            Issue.record("Expected an error, got \(events)")
            return
        }
        #expect(error.name == .data)
    }

    @Test func reportsAResponseThatMissesTheConstraintAsASyntaxError() {
        let error = LanguageModelSession.GenerationError.decodingFailure(.init(debugDescription: "No match."))
        #expect(BridgeError(error).name == .syntax)
    }

    @Test func rejectsOversizedRequestsAsTooLarge() async throws {
        let prompt = String(repeating: "a", count: Engine.maximumRequestSize)
        let message = #"{"id": "1", "cmd": "countTokens", "messages": [{"role": "user", "content": "\#(prompt)"}]}"#
        #expect(try await send(message) == [.error(id: "1", .tooLarge)])
        let text = String(repeating: "a", count: Engine.maximumTextSize)
        let long = #"{"id": "2", "cmd": "countTokens", "messages": [{"role": "user", "content": "\#(text)!"}]}"#
        #expect(try await send(long) == [.error(id: "2", .tooLarge)])
    }

    @Test func reportsUnsupportedInputsAsUnavailable() async throws {
        let events = try await send(
            #"{"id": "1", "cmd": "availability", "options": {"expectedInputs": [{"type": "audio"}]}}"#
        )
        #expect(events == [.result(id: "1", .availability(.unavailable))])
        let output = try await send(
            #"{"id": "2", "cmd": "availability", "options": {"expectedOutputs": [{"type": "image"}]}}"#
        )
        #expect(output == [.result(id: "2", .availability(.unavailable))])
    }

    @Test func decodesTextAndImageContent() throws {
        let json =
            #"[{"role": "user", "content": "Hi"}, {"role": "user", "content": [{"type": "text", "value": "Look: "}, {"type": "image", "value": "AQID"}]}]"#
        #expect(
            try JSONDecoder().decode([Message].self, from: Data(json.utf8)) == [
                Message(role: .user, content: "Hi"),
                Message(role: .user, content: [.text("Look: "), .image(Data([1, 2, 3]))]),
            ]
        )
    }

    @Test func decodesToolContentAndDeclarations() throws {
        let json =
            #"[{"role": "assistant", "content": [{"type": "tool-call", "value": {"callId": "c1", "name": "get_weather", "arguments": "{\"city\": \"Paris\"}"}}]}, {"role": "user", "content": [{"type": "tool-response", "value": {"callId": "c1", "name": "get_weather", "result": [{"type": "text", "value": "Sunny"}, {"type": "object", "value": "{\"c\": 22}"}]}}, {"type": "tool-response", "value": {"callId": "c2", "name": "get_weather", "errorMessage": "Down"}}]}]"#
        #expect(
            try JSONDecoder().decode([Message].self, from: Data(json.utf8)) == [
                Message(
                    role: .assistant,
                    content: [.toolCall(ToolCall(callId: "c1", name: "get_weather", arguments: #"{"city": "Paris"}"#))]
                ),
                Message(
                    role: .user,
                    content: [
                        .toolResponse(
                            ToolResponse(
                                callId: "c1",
                                name: "get_weather",
                                outcome: .success(["Sunny", #"{"c": 22}"#])
                            )
                        ),
                        .toolResponse(ToolResponse(callId: "c2", name: "get_weather", outcome: .failure("Down"))),
                    ]
                ),
            ]
        )
        let request = try JSONDecoder().decode(
            Request.self,
            from: Data(
                #"{"id": "1", "cmd": "generate", "stream": false, "messages": [], "tools": [{"name": "t", "description": "d", "inputSchema": "{\"type\": \"object\"}"}]}"#
                    .utf8
            )
        )
        guard case .generate(let generation) = request.command else {
            Issue.record("Expected a generation, got \(request.command)")
            return
        }
        #expect(generation.tools == [ToolDeclaration(name: "t", description: "d", inputSchema: #"{"type": "object"}"#)])
    }

    @Test func buildsATranscriptWithToolCallsAndOutput() throws {
        let tool = try PageTool(
            ToolDeclaration(name: "get_weather", description: "Gets the weather.", inputSchema: #"{"type": "object"}"#)
        )
        let transcript = try Conversation([
            Message(role: .user, content: "Weather in Paris?"),
            Message(
                role: .assistant,
                content: [
                    .text("Checking."),
                    .toolCall(ToolCall(callId: "c1", name: "get_weather", arguments: #"{"city": "Paris"}"#)),
                ]
            ),
            Message(
                role: .user,
                content: [
                    .toolResponse(ToolResponse(callId: "c1", name: "get_weather", outcome: .failure("Down"))),
                    .text("Thanks."),
                ]
            ),
        ])
        .transcript(tools: [Transcript.ToolDefinition(tool: tool)])
        let kinds = transcript.map { entry -> String in
            switch entry {
            case .instructions(let instructions): "instructions \(instructions.toolDefinitions.map(\.name))"
            case .prompt: "prompt"
            case .response: "response"
            case .toolCalls(let calls): "calls \(calls.map(\.id))"
            case .toolOutput(let output): "output \(output.id) \(output.segments)"
            default: "other"
            }
        }
        #expect(kinds.count == 6, "\(kinds)")
        #expect(kinds.first == "instructions [\"get_weather\"]")
        #expect(Array(kinds[1...3]) == ["prompt", "response", "calls [\"c1\"]"])
        #expect(kinds[4].hasPrefix("output c1") && kinds[4].contains("The tool failed: Down"))
        #expect(kinds[5] == "prompt")
        #expect(Engine.responseText(in: transcript) == "Checking.")
    }

    @Test func rejectsToolCallArgumentsThatArentJSON() async throws {
        let events = try await send(
            #"{"id": "1", "cmd": "countTokens", "messages": [{"role": "assistant", "content": [{"type": "tool-call", "value": {"callId": "c", "name": "t", "arguments": "{nope"}}]}]}"#
        )
        #expect(events == [.error(id: "1", BridgeError(.data, "The arguments of a tool call aren't valid JSON."))])
    }

    @Test func rejectsToolSchemasAppleCantExpress() async throws {
        let events = try await send(
            #"{"id": "1", "cmd": "countTokens", "messages": [], "tools": [{"name": "t", "description": "d", "inputSchema": "{\"type\": \"object\", \"properties\": {\"a\": {\"type\": \"string\", \"format\": \"email\"}}}"}]}"#
        )
        guard case .error(_, let error) = events.last else {
            Issue.record("Expected an error, got \(events)")
            return
        }
        #expect(error.name == .notSupported)
        #expect(error.message.hasPrefix("The input schema of t isn't supported"))
    }

    @Test func rejectsImagesThatArentBase64() async throws {
        let events = try await send(
            #"{"id": "1", "cmd": "countTokens", "messages": [{"role": "user", "content": [{"type": "image", "value": "not base64!"}]}]}"#
        )
        #expect(events == [.error(id: "1", BridgeError(.data, "An image isn't valid base64."))])
    }

    @Test func rejectsImagesItCantDecode() async throws {
        let events = try await send(
            #"{"id": "1", "cmd": "countTokens", "messages": [{"role": "user", "content": [{"type": "image", "value": "AQID"}]}]}"#
        )
        #expect(events == [.error(id: "1", BridgeError(.encoding, "The bridge couldn't decode an image."))])
    }

    @Test func ignoresMessagesAfterClosing() async {
        await engine.close()
        await engine.receive(Data(#"{"id": "1", "cmd": "availability", "options": {}}"#.utf8))
        var events: [Event] = []
        for await event in engine.events { events.append(event) }
        #expect(events.isEmpty)
    }

    @Test func encodesEvents() throws {
        let encoder = JSONEncoder()
        encoder.outputFormatting = .sortedKeys
        func json(_ event: Event) throws -> String { String(decoding: try encoder.encode(event), as: UTF8.self) }

        #expect(try json(.chunk(id: "1", text: "Hi")) == #"{"id":"1","text":"Hi","type":"chunk"}"#)
        #expect(
            try json(.result(id: "1", .contextWindow(4096)))
                == #"{"id":"1","type":"result","value":{"contextWindow":4096,"protocol":1}}"#
        )
        #expect(
            try json(.result(id: "1", .generation(text: "Hi", toolCalls: [], usage: 12)))
                == #"{"id":"1","type":"result","value":{"text":"Hi","usage":12}}"#
        )
        #expect(
            try json(
                .result(
                    id: "1",
                    .generation(text: "", toolCalls: [ToolCall(callId: "c", name: "t", arguments: "{}")], usage: 9)
                )
            )
                == #"{"id":"1","type":"result","value":{"text":"","toolCalls":[{"arguments":"{}","callId":"c","name":"t"}],"usage":9}}"#
        )
        #expect(try json(.result(id: "1", .done)) == #"{"id":"1","type":"result","value":null}"#)
        #expect(
            try json(.error(id: "1", .aborted))
                == #"{"id":"1","message":"The request was aborted.","name":"AbortError","type":"error"}"#
        )
        #expect(
            try json(.error(id: "1", .exceeded(requested: 5000, quota: 4096)))
                == #"{"id":"1","message":"The input needs 5000 tokens, but the context window holds 4096.","name":"QuotaExceededError","quota":4096,"requested":5000,"type":"error"}"#
        )
    }

    @Test func joinsConsecutiveMessagesFromOneRole() {
        let conversation = Conversation([
            Message(role: .system, content: "Be brief."),
            Message(role: .user, content: "One"),
            Message(role: .user, content: "Two"),
        ])
        #expect(
            conversation.turns == [
                Message(role: .system, content: "Be brief."),
                Message(role: .user, content: "One\n\nTwo"),
            ]
        )
        let image = Message.Content.image(Data([1]))
        #expect(
            Conversation([
                Message(role: .user, content: [.text("One"), image]),
                Message(role: .user, content: [image, .text("Two")]),
            ]).turns == [Message(role: .user, content: [.text("One"), image, image, .text("Two")])]
        )
    }

    @Suite(.enabled(if: SystemLanguageModel.default.isAvailable, "Needs Apple Intelligence"))
    struct WithModel {
        let engine = Engine()

        @Test func reportsTheContextWindow() async throws {
            let events = try await send(#"{"id": "p", "cmd": "prepare", "options": {}}"#)
            guard case .result(_, .contextWindow(let contextWindow)) = events.last else {
                Issue.record("Expected a context window, got \(events)")
                return
            }
            #expect(contextWindow > 0)
        }

        @Test func streamsChunksThatAddUpToTheResult() async throws {
            let events = try await send(generate(id: "g", stream: true, prompt: "Write three sentences about the sea."))

            guard case .result(_, .generation(let text, _, let usage)) = events.last else {
                Issue.record("Expected a result, got \(events)")
                return
            }
            let chunks = events.dropLast().map { event in
                guard case .chunk(_, let text) = event else { return "" }
                return text
            }
            #expect(chunks.count > 1)
            #expect(chunks.joined() == text)
            #expect(usage > 0)
        }

        @Test func cancelsAStreamingGeneration() async throws {
            await engine.receive(
                Data(generate(id: "g", stream: true, prompt: "Write a long story about a lighthouse.").utf8)
            )
            var iterator = engine.events.makeAsyncIterator()
            _ = await iterator.next()
            await engine.receive(Data(#"{"id": "x", "cmd": "abort", "target": "g"}"#.utf8))

            var terminal: [Event] = []
            while terminal.count < 2, let event = await iterator.next() {
                if case .chunk = event { continue }
                terminal.append(event)
            }
            #expect(terminal.contains(.result(id: "x", .done)))
            #expect(terminal.contains(.error(id: "g", .aborted)))
        }

        @Test func followsAResponseConstraint() async throws {
            let schema =
                #"{\"type\":\"object\",\"properties\":{\"answer\":{\"type\":\"integer\"}},\"required\":[\"answer\"]}"#
            let events = try await send(
                generate(id: "g", stream: false, prompt: "What is 2 + 2?", extra: #", "schema": "\#(schema)""#)
            )

            guard case .result(_, .generation(let text, _, _)) = events.last else {
                Issue.record("Expected a result, got \(events)")
                return
            }
            let value = try JSONValue(parsing: text)
            #expect(value["answer"] == .number(4))
        }

        @Test func samplesWithTopKAndTemperature() async throws {
            let message = generate(id: "g", stream: false, prompt: "Name a color.")
                .replacingOccurrences(
                    of: #""samplingMode": "most-predictable""#,
                    with: #""topK": 5, "temperature": 0.5"#
                )
            let events = try await send(message)
            guard case .result(_, .generation(let text, _, _)) = events.last else {
                Issue.record("Expected a result, got \(events)")
                return
            }
            #expect(!text.isEmpty)
        }

        @Test func returnsPlainTextThatMatchesAPattern() async throws {
            let events = try await send(
                generate(id: "g", stream: true, prompt: "Is the sky blue?", extra: #", "pattern": "yes|no""#)
            )
            guard case .result(_, .generation(let text, _, _)) = events.last else {
                Issue.record("Expected a result, got \(events)")
                return
            }
            #expect(["yes", "no"].contains(text))
            #expect(events.first == .chunk(id: "g", text: text))
        }

        @Test func rejectsAPatternTheModelCantFollow() async throws {
            let events = try await send(
                generate(id: "g", stream: false, prompt: "Pick a letter.", extra: #", "pattern": "[a-z]""#)
            )
            guard case .error(_, let error) = events.last else {
                Issue.record("Expected an error, got \(events)")
                return
            }
            #expect(error.name == .notSupported)
        }

        @Test func rejectsAConversationThatEndsWithTheAssistant() async throws {
            let events = try await send(
                #"{"id": "g", "cmd": "generate", "stream": false, "messages": [{"role": "user", "content": "Hi"}, {"role": "assistant", "content": "Hello"}]}"#
            )
            #expect(events.last?.id == "g")
            guard case .error(_, let error) = events.last else {
                Issue.record("Expected an error, got \(events)")
                return
            }
            #expect(error.name == .notSupported)
        }

        @Test func countsTheSchemaWithTheMessages() async throws {
            let messages = #"[{"role": "system", "content": "Be brief."}, {"role": "user", "content": "Hello there"}]"#
            let schema = #"{\"type\":\"object\",\"properties\":{\"answer\":{\"type\":\"string\"}}}"#
            let plain = try await count(#"{"id": "c", "cmd": "countTokens", "messages": \#(messages)}"#)
            let constrained = try await count(
                #"{"id": "c", "cmd": "countTokens", "messages": \#(messages), "schema": "\#(schema)"}"#
            )
            #expect(plain > 0)
            #expect(constrained > plain)
            let patterned = try await count(
                #"{"id": "c", "cmd": "countTokens", "messages": \#(messages), "pattern": "yes|no"}"#
            )
            #expect(patterned > plain)
        }

        @Test func describesAnImage() async throws {
            try #require(await supportsImages, "Needs macOS 27 and a model that sees images")
            let messages =
                #"[{"role": "user", "content": [{"type": "text", "value": "What color is the circle? Answer in one word."}, {"type": "image", "value": "\#(Self.circle)"}]}]"#
            let events = try await send(
                #"{"id": "g", "cmd": "generate", "samplingMode": "most-predictable", "stream": false, "messages": \#(messages)}"#
            )
            guard case .result(_, .generation(let text, _, let usage)) = events.last else {
                Issue.record("Expected a generation, got \(events)")
                return
            }
            #expect(text.lowercased().contains("red"))
            #expect(usage > 0)
        }

        @Test func remembersAnImageFromAnEarlierTurn() async throws {
            try #require(await supportsImages, "Needs macOS 27 and a model that sees images")
            let messages =
                #"[{"role": "user", "content": [{"type": "text", "value": "Here is a picture."}, {"type": "image", "value": "\#(Self.circle)"}]}, {"role": "assistant", "content": "Got it."}, {"role": "user", "content": "What color was the circle in the picture? Answer in one word."}]"#
            let events = try await send(
                #"{"id": "g", "cmd": "generate", "samplingMode": "most-predictable", "stream": true, "messages": \#(messages)}"#
            )
            let text = events.compactMap { if case .chunk(_, let text) = $0 { text } else { nil } }.joined()
            #expect(text.lowercased().contains("red"), "\(events)")
            let withImage = try await count(#"{"id": "c", "cmd": "countTokens", "messages": \#(messages)}"#)
            let withoutImage = try await count(
                #"{"id": "c", "cmd": "countTokens", "messages": [{"role": "user", "content": "Here is a picture."}, {"role": "assistant", "content": "Got it."}, {"role": "user", "content": "What color was the circle in the picture? Answer in one word."}]}"#
            )
            #expect(withImage > withoutImage)
        }

        @Test func stopsAtAToolCallAndContinuesWithItsResult() async throws {
            try #require(await supportsTools, "Needs macOS 27 and a model that calls tools")
            let tools =
                #"[{"name": "get_weather", "description": "Gets the current weather in a city.", "inputSchema": "{\"type\": \"object\", \"properties\": {\"city\": {\"type\": \"string\"}}, \"required\": [\"city\"]}"}]"#
            let ask =
                #"{"role": "system", "content": "Use tools to answer."}, {"role": "user", "content": "What's the weather in Paris right now?"}"#
            let events = try await send(
                #"{"id": "g", "cmd": "generate", "samplingMode": "most-predictable", "stream": false, "tools": \#(tools), "messages": [\#(ask)]}"#
            )
            guard case .result(_, .generation(_, let calls, let usage)) = events.last, let call = calls.first else {
                Issue.record("Expected a tool call, got \(events)")
                return
            }
            #expect(call.name == "get_weather")
            #expect(call.arguments.contains("Paris"))
            #expect(usage > 0)

            let arguments = call.arguments.replacingOccurrences(of: "\"", with: "\\\"")
            let history =
                #"\#(ask), {"role": "assistant", "content": [{"type": "tool-call", "value": {"callId": "\#(call.callId)", "name": "get_weather", "arguments": "\#(arguments)"}}]}, {"role": "user", "content": [{"type": "tool-response", "value": {"callId": "\#(call.callId)", "name": "get_weather", "result": [{"type": "text", "value": "Thunderstorms, 31 degrees Celsius."}]}}]}"#
            let answer = try await send(
                #"{"id": "g2", "cmd": "generate", "samplingMode": "most-predictable", "stream": true, "tools": \#(tools), "messages": [\#(history)]}"#
            )
            let text = answer.compactMap { if case .chunk(_, let text) = $0 { text } else { nil } }.joined()
            #expect(text.contains("31") || text.lowercased().contains("thunder"), "\(answer)")
            guard case .result(_, .generation(_, let more, _)) = answer.last else {
                Issue.record("Expected a generation, got \(answer)")
                return
            }
            #expect(more.isEmpty)
        }

        private var supportsTools: Bool {
            get async throws {
                let events = try await send(
                    #"{"id": "a", "cmd": "availability", "options": {"expectedOutputs": [{"type": "tool-call"}]}}"#
                )
                return events == [.result(id: "a", .availability(.available))]
            }
        }

        private var supportsImages: Bool {
            get async throws {
                let events = try await send(
                    #"{"id": "a", "cmd": "availability", "options": {"expectedInputs": [{"type": "image"}]}}"#
                )
                return events == [.result(id: "a", .availability(.available))]
            }
        }

        /// A PNG of a red circle on white, as base64.
        static let circle: String = {
            let size = 128
            let context = CGContext(
                data: nil,
                width: size,
                height: size,
                bitsPerComponent: 8,
                bytesPerRow: 0,
                space: CGColorSpace(name: CGColorSpace.sRGB)!,
                bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
            )!
            context.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1))
            context.fill(CGRect(x: 0, y: 0, width: size, height: size))
            context.setFillColor(CGColor(red: 0.9, green: 0.1, blue: 0.1, alpha: 1))
            context.fillEllipse(in: CGRect(x: 16, y: 16, width: 96, height: 96))
            let data = NSMutableData()
            let destination = CGImageDestinationCreateWithData(data, UTType.png.identifier as CFString, 1, nil)!
            CGImageDestinationAddImage(destination, context.makeImage()!, nil)
            CGImageDestinationFinalize(destination)
            return (data as Data).base64EncodedString()
        }()

        private func count(_ message: String) async throws -> Int {
            let events = try await send(message)
            guard case .result(_, .tokenCount(let count)) = events.last else {
                Issue.record("Expected a count, got \(events)")
                return 0
            }
            return count
        }

        private func generate(id: String, stream: Bool, prompt: String, extra: String = "") -> String {
            #"{"id": "\#(id)", "cmd": "generate", "samplingMode": "most-predictable", "stream": \#(stream), "messages": [{"role": "system", "content": "Be brief."}, {"role": "user", "content": "\#(prompt)"}]\#(extra)}"#
        }

        private func send(_ message: String) async throws -> [Event] {
            try await EngineTests.send(message, to: engine)
        }
    }

    private func send(_ message: String) async throws -> [Event] {
        try await Self.send(message, to: engine)
    }

    /// Sends one request and collects its events up to the terminal one.
    static func send(_ message: String, to engine: Engine) async throws -> [Event] {
        await engine.receive(Data(message.utf8))
        var events: [Event] = []
        for await event in engine.events {
            events.append(event)
            if case .chunk = event { continue }
            break
        }
        return events
    }
}
