import Foundation
import FoundationModels

/// Answers one browser connection with the on-device model. The browser keeps
/// each conversation and sends all of it with every request, so the engine
/// holds no sessions.
public actor Engine {
    public nonisolated let events: AsyncStream<Event>

    private let continuation: AsyncStream<Event>.Continuation
    private let model = SystemLanguageModel.default
    private var requests: [String: Task<Void, Never>] = [:]
    private var isClosed = false

    private static let maximumRequests = 16
    /// Images can take up megabytes, so a request can be larger than the most text the bridge counts. Chrome sends
    /// at most 64 MiB.
    static let maximumRequestSize = 32 * 1024 * 1024
    /// A conversation fits in the model's context window of a few thousand tokens, so one with more text than this
    /// is rejected without counting its tokens.
    static let maximumTextSize = 1024 * 1024
    /// Events waiting for the browser to read them. A connection that falls this far behind is closed.
    private static let maximumPendingEvents = 4096

    public init() {
        (events, continuation) = AsyncStream.makeStream(bufferingPolicy: .bufferingOldest(Self.maximumPendingEvents))
    }

    /// Handles one message from the browser. Replies arrive on `events`.
    public func receive(_ message: Data) {
        guard !isClosed else { return }
        do {
            guard message.count <= Self.maximumRequestSize else { throw BridgeError.tooLarge }
            handle(try JSONDecoder().decode(Request.self, from: message))
        } catch {
            struct Envelope: Decodable { var id: String }
            guard let envelope = try? JSONDecoder().decode(Envelope.self, from: message) else { return }
            send(.error(id: envelope.id, BridgeError(error)))
        }
    }

    /// Cancels every request, ends `events` and ignores later messages.
    public func close() {
        isClosed = true
        requests.values.forEach { $0.cancel() }
        continuation.finish()
    }

    private func send(_ event: Event) {
        if case .dropped = continuation.yield(event) {
            close()
        }
    }

    func handle(_ request: Request) {
        switch request.command {
        case .availability(let expectations):
            send(.result(id: request.id, .availability(availability(for: expectations))))
        case .prepare(let expectations):
            start(request.id) { .contextWindow(try await self.prepare(expectations)) }
        case .generate(let generation):
            start(request.id) { try await self.generate(generation, id: request.id) }
        case .countTokens(let messages, let tools, let constraint):
            start(request.id) {
                .tokenCount(
                    try await self.tokenCount(
                        messages,
                        tools: tools.map(PageTool.init),
                        schema: constraint?.generationSchema()
                    )
                )
            }
        case .abort(let target):
            requests[target]?.cancel()
            send(.result(id: request.id, .done))
        }
    }

    private func start(_ id: String, _ operation: sending @escaping () async throws -> Event.Value) {
        guard requests[id] == nil else {
            send(.error(id: id, BridgeError(.data, "A request with this ID is already in progress.")))
            return
        }
        guard requests.count < Self.maximumRequests else {
            send(.error(id: id, BridgeError(.operation, "Too many requests are in progress.")))
            return
        }
        requests[id] = Task {
            let event: Event
            do {
                try Task.checkCancellation()
                let value = try await operation()
                try Task.checkCancellation()
                event = .result(id: id, value)
            } catch {
                event = .error(id: id, Task.isCancelled ? .aborted : BridgeError(error))
            }
            requests[id] = nil
            send(event)
        }
    }

    private func availability(for expectations: Expectations) -> Availability {
        let inputs = expectations.expectedInputs ?? []
        let outputs = expectations.expectedOutputs ?? []
        let supported =
            inputs.allSatisfy {
                switch $0.type {
                case "text": true
                case "image": supportsImages
                case "tool-call", "tool-response": supportsTools
                default: false
                }
            }
            && outputs.allSatisfy { $0.type == "text" || ($0.type == "tool-call" && supportsTools) }
            && (inputs + outputs).allSatisfy { expected in
                (expected.languages ?? []).allSatisfy { model.supportsLocale(Locale(identifier: $0)) }
            }
        guard supported else { return .unavailable }
        return switch model.availability {
        case .available: .available
        case .unavailable(.modelNotReady): .downloading
        case .unavailable: .unavailable
        }
    }

    private var supportsImages: Bool {
        guard #available(macOS 27.0, *) else { return false }
        return model.capabilities.contains(.vision)
    }

    /// The page runs its tools, so the bridge stops at the model's tool calls and continues after the responses.
    /// That needs a session that can start from a transcript ending in tool output, new in macOS 27.
    private var supportsTools: Bool {
        guard #available(macOS 27.0, *) else { return false }
        return model.capabilities.contains(.toolCalling)
    }

    private func prepare(_ expectations: Expectations) async throws -> Int {
        // The system downloads the model on its own, so preparing waits for it.
        while availability(for: expectations) == .downloading {
            try await Task.sleep(for: .seconds(1))
        }
        guard availability(for: expectations) == .available else {
            throw BridgeError(.notSupported, "Apple Foundation Models isn't available for these options.")
        }
        return model.contextSize
    }

    private func tokenCount(_ messages: [Message], tools: [PageTool], schema: GenerationSchema?) async throws -> Int {
        let textSize = messages.flatMap(\.content).reduce(0) { size, content in
            switch content {
            case .text(let text): size + text.utf8.count
            case .image: size
            case .toolCall(let call): size + call.arguments.utf8.count
            case .toolResponse(let response): size + response.textSize
            }
        }
        guard textSize <= Self.maximumTextSize else { throw BridgeError.tooLarge }
        let definitions = tools.map { Transcript.ToolDefinition(tool: $0) }
        let count = try await model.tokenCount(for: Conversation(messages).transcript(tools: definitions))
        guard let schema else { return count }
        return count + (try await model.tokenCount(for: schema))
    }

    private func generate(_ generation: Generation, id: String) async throws -> Event.Value {
        var conversation = Conversation(generation.messages)
        guard var turn = conversation.turns.popLast(), turn.role == .user else {
            throw BridgeError(.notSupported, "The conversation must end with a user message.")
        }
        if conversation.hasImages || turn.hasImages, !supportsImages {
            throw BridgeError.imagesUnsupported
        }
        let tools = try generation.tools.map(PageTool.init)
        let usesTools = !tools.isEmpty || conversation.hasTools || turn.hasTools
        if usesTools, !supportsTools {
            throw BridgeError.toolsUnsupported
        }
        // Tool responses go in the transcript, and the rest of the message is
        // the prompt.
        let responses = turn.content.filter { if case .toolResponse = $0 { true } else { false } }
        if !responses.isEmpty {
            conversation.turns.append(Message(role: .user, content: responses))
            turn.content.removeAll { if case .toolResponse = $0 { true } else { false } }
        }
        let schema = try generation.constraint?.generationSchema()
        let requested = try await tokenCount(
            generation.messages,
            tools: tools,
            schema: generation.omitSchemaInput ? nil : schema
        )
        guard requested <= model.contextSize else {
            throw BridgeError.exceeded(requested: requested, quota: model.contextSize)
        }
        let session: LanguageModelSession
        let prompt: Prompt
        if usesTools, #available(macOS 27.0, *) {
            session = try Self.toolSession(conversation, tools: tools)
            prompt = turn.content.isEmpty ? Prompt(Self.continuation) : try Self.prompt(turn.content)
        } else {
            session = LanguageModelSession(model: model, tools: [], transcript: try conversation.transcript())
            prompt = try Self.prompt(turn.content)
        }
        let options = generation.sampling.generationOptions

        let text: String
        var streamed = ""
        var toolCalls: [ToolCall] = []
        let historyCount = session.transcript.count
        do {
            text = try await respond(
                to: prompt,
                in: session,
                schema: schema,
                generation: generation,
                options: options,
                id: id,
                streamed: &streamed
            )
        } catch let error as LanguageModelSession.ToolCallError where error.underlyingError is PageTool.Stop {
            try Task.checkCancellation()
            text = generation.stream ? streamed : Self.responseText(in: session.transcript.dropFirst(historyCount))
            toolCalls = Self.lastToolCalls(in: session.transcript)
        }
        let entries = session.transcript.filter { !Self.isContinuation($0) }
        let usage = try await model.tokenCount(for: entries)
        return .generation(text: text, toolCalls: toolCalls, usage: usage)
    }

    /// Generates a response to `prompt`, sending it in chunks when the
    /// generation streams. Keeps the text so far in `streamed`, for when a
    /// tool call ends the generation.
    private func respond(
        to prompt: Prompt,
        in session: LanguageModelSession,
        schema: GenerationSchema?,
        generation: Generation,
        options: GenerationOptions,
        id: String,
        streamed: inout String
    ) async throws -> String {
        let includeSchema = !generation.omitSchemaInput
        let text: String
        if let schema {
            let response = try await session.respond(
                to: prompt,
                schema: schema,
                includeSchemaInPrompt: includeSchema,
                options: options
            )
            try Task.checkCancellation()
            text =
                if case .pattern = generation.constraint {
                    try response.content.value(String.self)
                } else {
                    response.content.jsonString
                }
            if generation.stream {
                send(.chunk(id: id, text: text))
            }
        } else if generation.stream {
            for try await snapshot in session.streamResponse(to: prompt, options: options) {
                try Task.checkCancellation()
                // Snapshots hold the whole response so far. Compare bytes, not
                // characters: a combining mark can extend the last character.
                guard snapshot.content.utf8.starts(with: streamed.utf8) else {
                    throw BridgeError(.unknown, "The model revised text it had already streamed.")
                }
                let delta = String(decoding: snapshot.content.utf8.dropFirst(streamed.utf8.count), as: UTF8.self)
                if !delta.isEmpty {
                    send(.chunk(id: id, text: delta))
                }
                streamed = snapshot.content
            }
            // Cancelling ends the stream without an error.
            try Task.checkCancellation()
            text = streamed
        } else {
            text = try await session.respond(to: prompt, options: options).content
            try Task.checkCancellation()
        }
        return text
    }
}

/// A tool the page declared. The page runs it, so calling it stops the
/// generation, and the page gets the calls from the transcript.
struct PageTool: Tool {
    struct Stop: Error {}

    let name: String
    let description: String
    let parameters: GenerationSchema

    init(_ declaration: ToolDeclaration) throws {
        name = declaration.name
        description = declaration.description
        do {
            parameters = try JSONSchema.generationSchema(from: declaration.inputSchema, name: "Arguments")
        } catch {
            throw BridgeError(.notSupported, "The input schema of \(declaration.name) isn't supported: \(error)")
        }
    }

    func call(arguments: GeneratedContent) async throws -> String {
        throw Stop()
    }
}

extension Engine {
    /// The prompt that continues a conversation after tool responses, when
    /// the page sends nothing else. The session leaves it out of what the
    /// model sees.
    static let continuation = "\u{2063}"

    static func isContinuation(_ entry: Transcript.Entry) -> Bool {
        guard case .prompt(let prompt) = entry, prompt.segments.count == 1,
            case .text(let text) = prompt.segments[0]
        else { return false }
        return text.content == continuation
    }

    /// A session for a conversation with tools, which keeps the transcript
    /// when a tool call fails so the calls can be read from it.
    @available(macOS 27.0, *)
    static func toolSession(_ conversation: Conversation, tools: [PageTool]) throws -> LanguageModelSession {
        var conversation = conversation
        var instructions = ""
        if conversation.turns.first?.role == .system {
            let system = conversation.turns.removeFirst()
            instructions = system.content.map { if case .text(let text) = $0 { text } else { "" } }.joined()
        }
        let history = Array(try conversation.transcript())
        let profile = LanguageModelSession.Profile {
            tools as [any Tool]
            Instructions(instructions)
        }
        .historyTransform { entries in entries.filter { !isContinuation($0) } }
        .transcriptErrorHandlingPolicy(.preserveTranscript)
        return LanguageModelSession(profile: profile, history: history)
    }

    /// The calls in the transcript's last tool calls entry.
    static func lastToolCalls(in transcript: Transcript) -> [ToolCall] {
        for entry in transcript.reversed() {
            if case .toolCalls(let calls) = entry {
                return calls.map { ToolCall(callId: $0.id, name: $0.toolName, arguments: $0.arguments.jsonString) }
            }
        }
        return []
    }

    /// The text of any response entries added during this turn, for when a
    /// non-streaming generation stops at a tool call after emitting text.
    static func responseText(in entries: some Sequence<Transcript.Entry>) -> String {
        entries.compactMap { entry -> String? in
            guard case .response(let response) = entry else { return nil }
            return response.segments.compactMap { segment in
                if case .text(let text) = segment { text.content } else { nil }
            }.joined()
        }.joined()
    }
}

extension ToolResponse {
    var textSize: Int {
        switch outcome {
        case .success(let result): result.reduce(0) { $0 + $1.utf8.count }
        case .failure(let message): message.utf8.count
        }
    }
}

extension Engine {
    /// The prompt for a user message's text and images, in order.
    static func prompt(_ content: [Message.Content]) throws -> Prompt {
        guard #available(macOS 27.0, *) else {
            let text = content.map { if case .text(let text) = $0 { text } else { "" } }
            return Prompt(text.joined())
        }
        let parts = try content.compactMap { content -> PromptPart? in
            switch content {
            case .text(let text): .text(text)
            case .image(let data): .image(try Image(data))
            case .toolCall, .toolResponse: nil
            }
        }
        return Prompt(parts)
    }
}

@available(macOS 27.0, *)
private enum PromptPart: PromptRepresentable {
    case text(String)
    case image(Image)

    var promptRepresentation: Prompt {
        switch self {
        case .text(let text): Prompt(text)
        case .image(let image): Attachment(image.cgImage).promptRepresentation
        }
    }
}

extension Sampling {
    var generationOptions: GenerationOptions {
        switch self {
        case .mode(let mode): mode.generationOptions
        case .random(let topK, let temperature):
            GenerationOptions(samplingMode: .random(top: topK), temperature: temperature)
        }
    }
}

extension SamplingMode {
    /// Apple doesn't define these presets, so they spread the temperature
    /// around the model's default, with greedy sampling at the predictable end.
    var generationOptions: GenerationOptions {
        switch self {
        case .mostPredictable: GenerationOptions(samplingMode: .greedy)
        case .predictable: GenerationOptions(temperature: 0.3)
        case .slightlyPredictable: GenerationOptions(temperature: 0.6)
        case .balanced: GenerationOptions()
        case .slightlyCreative: GenerationOptions(temperature: 1.2)
        case .creative: GenerationOptions(temperature: 1.5)
        case .mostCreative: GenerationOptions(temperature: 2)
        }
    }
}
