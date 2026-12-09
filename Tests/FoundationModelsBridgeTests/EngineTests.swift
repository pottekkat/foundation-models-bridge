import Foundation
import FoundationModels
import Testing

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
        let prompt = String(repeating: "a", count: 1024 * 1024)
        let message = #"{"id": "1", "cmd": "countTokens", "messages": [{"role": "user", "content": "\#(prompt)"}]}"#
        #expect(try await send(message) == [.error(id: "1", .tooLarge)])
    }

    @Test func reportsUnsupportedInputsAsUnavailable() async throws {
        let events = try await send(
            #"{"id": "1", "cmd": "availability", "options": {"expectedInputs": [{"type": "image"}]}}"#
        )
        #expect(events == [.result(id: "1", .availability(.unavailable))])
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
            try json(.result(id: "1", .generation(text: "Hi", usage: 12)))
                == #"{"id":"1","type":"result","value":{"text":"Hi","usage":12}}"#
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

            guard case .result(_, .generation(let text, let usage)) = events.last else {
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

            guard case .result(_, .generation(let text, _)) = events.last else {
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
            guard case .result(_, .generation(let text, _)) = events.last else {
                Issue.record("Expected a result, got \(events)")
                return
            }
            #expect(!text.isEmpty)
        }

        @Test func returnsPlainTextThatMatchesAPattern() async throws {
            let events = try await send(
                generate(id: "g", stream: true, prompt: "Is the sky blue?", extra: #", "pattern": "yes|no""#)
            )
            guard case .result(_, .generation(let text, _)) = events.last else {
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
