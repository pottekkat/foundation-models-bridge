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
    /// A whole conversation fits in the model's context window of a few thousand tokens, so a request larger than
    /// this is rejected without counting its tokens.
    private static let maximumRequestSize = 1024 * 1024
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
        case .countTokens(let messages, let constraint):
            start(request.id) {
                .tokenCount(try await self.tokenCount(messages, schema: constraint?.generationSchema()))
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
        let expected = (expectations.expectedInputs ?? []) + (expectations.expectedOutputs ?? [])
        let supported = expected.allSatisfy { expected in
            expected.type == "text"
                && (expected.languages ?? []).allSatisfy { model.supportsLocale(Locale(identifier: $0)) }
        }
        guard supported else { return .unavailable }
        return switch model.availability {
        case .available: .available
        case .unavailable(.modelNotReady): .downloading
        case .unavailable: .unavailable
        }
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

    private func tokenCount(_ messages: [Message], schema: GenerationSchema?) async throws -> Int {
        let count = try await model.tokenCount(for: Conversation(messages).transcript)
        guard let schema else { return count }
        return count + (try await model.tokenCount(for: schema))
    }

    private func generate(_ generation: Generation, id: String) async throws -> Event.Value {
        var conversation = Conversation(generation.messages)
        guard let prompt = conversation.turns.popLast(), prompt.role == .user else {
            throw BridgeError(.notSupported, "The conversation must end with a user message.")
        }
        let schema = try generation.constraint?.generationSchema()
        let includeSchema = !generation.omitSchemaInput
        let requested = try await tokenCount(generation.messages, schema: includeSchema ? schema : nil)
        guard requested <= model.contextSize else {
            throw BridgeError.exceeded(requested: requested, quota: model.contextSize)
        }
        let session = LanguageModelSession(model: model, tools: [], transcript: conversation.transcript)
        let options = generation.sampling.generationOptions

        let text: String
        if let schema {
            let response = try await session.respond(
                to: prompt.content,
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
            var streamed = ""
            for try await snapshot in session.streamResponse(to: prompt.content, options: options) {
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
            text = try await session.respond(to: prompt.content, options: options).content
            try Task.checkCancellation()
        }
        let usage = try await model.tokenCount(for: session.transcript)
        return .generation(text: text, usage: usage)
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
