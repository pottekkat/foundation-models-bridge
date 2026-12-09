import Foundation

/// A message from the browser. Each one gets any number of chunks, then exactly
/// one result or error with the same `id`.
public struct Request: Sendable {
    public var id: String
    public var command: Command

    public enum Command: Sendable {
        case availability(Expectations)
        /// Waits until the model is ready, then reports its context window.
        case prepare(Expectations)
        case generate(Generation)
        /// Counts the tokens that `messages`, the tools and the constraint if given, take up.
        case countTokens(messages: [Message], tools: [ToolDeclaration], constraint: ResponseConstraint?)
        case abort(target: String)
    }
}

/// The types and languages a page expects to send and receive.
public struct Expectations: Decodable, Sendable {
    public var expectedInputs: [Expected]?
    public var expectedOutputs: [Expected]?

    public struct Expected: Decodable, Sendable {
        public var type: String
        public var languages: [String]?
    }
}

public struct Generation: Sendable {
    /// The whole conversation. It ends with the user message to respond to.
    public var messages: [Message]
    /// The tools the model can call. The page runs them, so a generation ends at the model's first tool calls.
    public var tools: [ToolDeclaration]
    public var sampling: Sampling
    public var constraint: ResponseConstraint?
    /// Leaves the constraint out of the prompt. Generation still follows it.
    public var omitSchemaInput: Bool
    public var stream: Bool
}

/// How the model picks each token. Requests give a `samplingMode`, or both
/// `topK` and `temperature`, or neither for the balanced mode.
public enum Sampling: Sendable, Equatable {
    case mode(SamplingMode)
    /// The Prompt API's deprecated raw values: sample from the `topK` likeliest
    /// tokens at `temperature`.
    case random(topK: Int, temperature: Double)
}

/// What a response must look like. Requests give a `schema`, a `pattern` or
/// neither.
public enum ResponseConstraint: Sendable, Equatable {
    /// JSON Schema source text, sent as a string because Swift's JSON decoders
    /// lose key order, and property order steers generation.
    case schema(String)
    /// A regular expression the whole response matches. The response is the
    /// plain text, not a JSON string.
    case pattern(String)
}

/// A tool the page declared when it created the session.
public struct ToolDeclaration: Decodable, Sendable, Equatable {
    public var name: String
    public var description: String
    /// JSON Schema source text for the arguments, sent as a string to keep its key order.
    public var inputSchema: String
}

/// A tool call the model made.
public struct ToolCall: Sendable, Equatable {
    public var callId: String
    public var name: String
    /// The arguments as a JSON object.
    public var arguments: String
}

/// What the page sends back after running a tool.
public struct ToolResponse: Sendable, Equatable {
    public var callId: String
    public var name: String
    public var outcome: Outcome

    public enum Outcome: Sendable, Equatable {
        /// Text, with objects as JSON.
        case success([String])
        case failure(String)
    }
}

public struct Message: Sendable, Equatable {
    public var role: Role
    public var content: [Content]

    public enum Role: String, Decodable, Sendable {
        case system, user, assistant
    }

    /// Requests send text content as a string, and other content as a list.
    public enum Content: Sendable, Equatable {
        case text(String)
        /// The bytes of an image in a format ImageIO reads, such as PNG or JPEG.
        case image(Data)
        /// In assistant messages only.
        case toolCall(ToolCall)
        /// In user messages only.
        case toolResponse(ToolResponse)
    }

    public init(role: Role, content: [Content]) {
        self.role = role
        self.content = content
    }

    public init(role: Role, content: String) {
        self.init(role: role, content: [.text(content)])
    }

    var hasImages: Bool {
        content.contains { if case .image = $0 { true } else { false } }
    }

    var hasTools: Bool {
        content.contains {
            switch $0 {
            case .toolCall, .toolResponse: true
            case .text, .image: false
            }
        }
    }
}

/// The Prompt API's sampling presets, from most predictable to most creative.
public enum SamplingMode: String, Decodable, Sendable {
    case mostPredictable = "most-predictable"
    case predictable
    case slightlyPredictable = "slightly-predictable"
    case balanced
    case slightlyCreative = "slightly-creative"
    case creative
    case mostCreative = "most-creative"
}

extension Request: Decodable {
    private enum CodingKeys: String, CodingKey {
        case id, cmd, options, messages, tools, schema, pattern, target
    }

    public init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decode(String.self, forKey: .id)
        command =
            switch try container.decode(String.self, forKey: .cmd) {
            case "availability":
                .availability(try container.decode(Expectations.self, forKey: .options))
            case "prepare":
                .prepare(try container.decode(Expectations.self, forKey: .options))
            case "generate":
                .generate(try Generation(from: decoder))
            case "countTokens":
                .countTokens(
                    messages: try container.decode([Message].self, forKey: .messages),
                    tools: try container.decodeIfPresent([ToolDeclaration].self, forKey: .tools) ?? [],
                    constraint: try ResponseConstraint(
                        schema: container.decodeIfPresent(String.self, forKey: .schema),
                        pattern: container.decodeIfPresent(String.self, forKey: .pattern)
                    )
                )
            case "abort":
                .abort(target: try container.decode(String.self, forKey: .target))
            case let cmd:
                // A newer library may send commands this host doesn't know yet.
                throw BridgeError(.notSupported, "The bridge doesn't know \(cmd). Update Foundation Models Bridge.")
            }
    }
}

extension Generation: Decodable {
    private enum CodingKeys: String, CodingKey {
        case messages, tools, samplingMode, topK, temperature, schema, pattern, omitSchemaInput, stream
    }

    public init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        messages = try container.decode([Message].self, forKey: .messages)
        tools = try container.decodeIfPresent([ToolDeclaration].self, forKey: .tools) ?? []
        sampling = try Sampling(
            mode: container.decodeIfPresent(SamplingMode.self, forKey: .samplingMode),
            topK: container.decodeIfPresent(Int.self, forKey: .topK),
            temperature: container.decodeIfPresent(Double.self, forKey: .temperature)
        )
        constraint = try ResponseConstraint(
            schema: container.decodeIfPresent(String.self, forKey: .schema),
            pattern: container.decodeIfPresent(String.self, forKey: .pattern)
        )
        omitSchemaInput = try container.decodeIfPresent(Bool.self, forKey: .omitSchemaInput) ?? false
        stream = try container.decode(Bool.self, forKey: .stream)
    }
}

extension Sampling {
    init(mode: SamplingMode?, topK: Int?, temperature: Double?) throws {
        switch (mode, topK, temperature) {
        case (let mode, nil, nil):
            self = .mode(mode ?? .balanced)
        case (nil, let topK?, let temperature?):
            guard topK >= 1, temperature >= 0, temperature.isFinite else {
                throw BridgeError(.data, "topK must be at least 1, and temperature a number of at least 0.")
            }
            self = .random(topK: topK, temperature: temperature)
        default:
            throw BridgeError(.data, "A request needs a sampling mode, or both topK and temperature.")
        }
    }
}

extension ResponseConstraint {
    init?(schema: String?, pattern: String?) throws {
        switch (schema, pattern) {
        case (nil, nil): return nil
        case (let schema?, nil): self = .schema(schema)
        case (nil, let pattern?): self = .pattern(pattern)
        case (_?, _?): throw BridgeError(.data, "A request can have a schema or a pattern, not both.")
        }
    }
}

extension Message: Decodable {
    private enum CodingKeys: String, CodingKey {
        case role, content
    }

    public init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        role = try container.decode(Role.self, forKey: .role)
        if let text = try? container.decode(String.self, forKey: .content) {
            content = [.text(text)]
        } else {
            content = try container.decode([Content].self, forKey: .content)
        }
    }
}

extension Message.Content: Decodable {
    private enum CodingKeys: String, CodingKey {
        case type, value
    }

    public init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        switch try container.decode(String.self, forKey: .type) {
        case "text":
            self = .text(try container.decode(String.self, forKey: .value))
        case "image":
            // Images arrive as base64, since native messages are JSON.
            guard let data = Data(base64Encoded: try container.decode(String.self, forKey: .value)) else {
                throw BridgeError(.data, "An image isn't valid base64.")
            }
            self = .image(data)
        case "tool-call":
            self = .toolCall(try container.decode(ToolCall.self, forKey: .value))
        case "tool-response":
            self = .toolResponse(try container.decode(ToolResponse.self, forKey: .value))
        case let type:
            throw BridgeError(.notSupported, "The bridge doesn't support \(type) content.")
        }
    }
}

extension ToolCall: Codable {}

extension ToolResponse: Decodable {
    private enum CodingKeys: String, CodingKey {
        case callId, name, result, errorMessage
    }

    private struct Result: Decodable {
        var value: String
    }

    public init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        callId = try container.decode(String.self, forKey: .callId)
        name = try container.decode(String.self, forKey: .name)
        if let message = try container.decodeIfPresent(String.self, forKey: .errorMessage) {
            outcome = .failure(message)
        } else {
            outcome = .success(try container.decode([Result].self, forKey: .result).map(\.value))
        }
    }
}
