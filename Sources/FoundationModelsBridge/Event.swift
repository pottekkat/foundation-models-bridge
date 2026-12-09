/// A reply to the browser.
public enum Event: Sendable, Equatable {
    /// The version of the messages the host understands, reported by `prepare`. It goes up when a change would break
    /// an older library.
    public static let protocolVersion = 1

    case chunk(id: String, text: String)
    case result(id: String, Value)
    case error(id: String, BridgeError)

    public enum Value: Sendable, Equatable {
        case availability(Availability)
        case contextWindow(Int)
        /// The response, the tool calls it ended with, and the tokens the whole conversation now takes up.
        case generation(text: String, toolCalls: [ToolCall], usage: Int)
        case tokenCount(Int)
        case done
    }

    public var id: String {
        switch self {
        case .chunk(let id, _), .result(let id, _), .error(let id, _): id
        }
    }
}

/// The values of the Prompt API's `Availability` enum.
public enum Availability: String, Sendable, Encodable {
    case available, downloading, unavailable
}

extension Event: Encodable {
    private enum CodingKeys: String, CodingKey {
        case id, type, text, value, name, message, usage, requested, quota, toolCalls
        case contextWindow, `protocol`
    }

    public func encode(to encoder: any Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(id, forKey: .id)
        switch self {
        case .chunk(_, let text):
            try container.encode("chunk", forKey: .type)
            try container.encode(text, forKey: .text)
        case .result(_, let value):
            try container.encode("result", forKey: .type)
            switch value {
            case .availability(let availability):
                try container.encode(availability, forKey: .value)
            case .contextWindow(let count):
                var prepared = container.nestedContainer(keyedBy: CodingKeys.self, forKey: .value)
                try prepared.encode(count, forKey: .contextWindow)
                try prepared.encode(Self.protocolVersion, forKey: .protocol)
            case .tokenCount(let count):
                try container.encode(count, forKey: .value)
            case .generation(let text, let toolCalls, let usage):
                var generation = container.nestedContainer(keyedBy: CodingKeys.self, forKey: .value)
                try generation.encode(text, forKey: .text)
                if !toolCalls.isEmpty {
                    try generation.encode(toolCalls, forKey: .toolCalls)
                }
                try generation.encode(usage, forKey: .usage)
            case .done:
                try container.encodeNil(forKey: .value)
            }
        case .error(_, let error):
            try container.encode("error", forKey: .type)
            try container.encode(error.name.rawValue, forKey: .name)
            try container.encode(error.message, forKey: .message)
            if let excess = error.excess {
                try container.encode(excess.requested, forKey: .requested)
                try container.encode(excess.quota, forKey: .quota)
            }
        }
    }
}
