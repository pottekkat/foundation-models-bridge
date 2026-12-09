import Foundation
import FoundationModels

/// An error the browser rethrows as a `DOMException` with this name.
public struct BridgeError: Error, Sendable, Equatable {
    public var name: Name
    public var message: String
    /// For `QuotaExceededError`: the tokens a request needs and the context window.
    public var excess: Excess?

    public struct Excess: Sendable, Equatable {
        public var requested: Int
        public var quota: Int
    }

    public enum Name: String, Sendable {
        case abort = "AbortError"
        case data = "DataError"
        case encoding = "EncodingError"
        case invalidState = "InvalidStateError"
        case notReadable = "NotReadableError"
        case notSupported = "NotSupportedError"
        case operation = "OperationError"
        case quotaExceeded = "QuotaExceededError"
        case syntax = "SyntaxError"
        case timeout = "TimeoutError"
        case unknown = "UnknownError"
    }

    public init(_ name: Name, _ message: String, excess: Excess? = nil) {
        self.name = name
        self.message = message
        self.excess = excess
    }
}

extension BridgeError {
    static let aborted = BridgeError(.abort, "The request was aborted.")
    static let imagesUnsupported = BridgeError(.notSupported, "Images need macOS 27 or later.")
    static let toolsUnsupported = BridgeError(.notSupported, "Tools need macOS 27 or later.")
    static let tooLarge = BridgeError(.quotaExceeded, "The input is too large for the context window.")

    static func exceeded(requested: Int, quota: Int) -> BridgeError {
        BridgeError(
            .quotaExceeded,
            "The input needs \(requested) tokens, but the context window holds \(quota).",
            excess: Excess(requested: requested, quota: quota)
        )
    }

    init(_ error: any Error) {
        let message = error.localizedDescription
        switch error {
        case let error as BridgeError:
            self = error
        case is CancellationError:
            self = .aborted
        case let error as JSONSchema.UnsupportedError:
            self.init(.notSupported, "The response constraint isn't supported: \(error)")
        case is GenerationSchema.SchemaError:
            self.init(.notSupported, "The response constraint isn't supported: \(message)")
        case is DecodingError, is JSONValue.SyntaxError:
            self.init(.data, "The bridge couldn't read the request.")
        case let error as LanguageModelSession.GenerationError:
            self.init(Self.name(for: error), message)
        default:
            if #available(macOS 27.0, *), case LanguageModelError.contextSizeExceeded(let context) = error {
                self = .exceeded(requested: context.tokenCount, quota: context.contextSize)
            } else if #available(macOS 27.0, *) {
                self.init(Self.name(for: error) ?? .unknown, message)
            } else {
                self.init(.unknown, message)
            }
        }
    }

    private static func name(for error: LanguageModelSession.GenerationError) -> Name {
        switch error {
        case .exceededContextWindowSize: .quotaExceeded
        case .guardrailViolation, .refusal: .notReadable
        case .unsupportedGuide, .unsupportedLanguageOrLocale, .assetsUnavailable: .notSupported
        case .concurrentRequests: .invalidState
        // The model couldn't produce a response that follows the constraint.
        case .decodingFailure: .syntax
        case .rateLimited: .unknown
        @unknown default: .unknown
        }
    }

    @available(macOS 27.0, *)
    private static func name(for error: any Error) -> Name? {
        switch error {
        case let error as LanguageModelError:
            switch error {
            case .contextSizeExceeded: .quotaExceeded
            case .guardrailViolation, .refusal: .notReadable
            case .unsupportedCapability, .unsupportedTranscriptContent, .unsupportedGenerationGuide,
                .unsupportedLanguageOrLocale:
                .notSupported
            case .timeout: .timeout
            case .rateLimited: .unknown
            @unknown default: .unknown
            }
        case is SystemLanguageModel.Error: .notSupported
        case is LanguageModelSession.Error: .invalidState
        default: nil
        }
    }
}
