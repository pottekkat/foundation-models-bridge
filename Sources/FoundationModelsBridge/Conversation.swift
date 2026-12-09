import CoreGraphics
import Foundation
import FoundationModels
import ImageIO
import UniformTypeIdentifiers

/// Messages as alternating turns. `append()` can leave several user messages
/// in a row, so consecutive messages from one role are joined.
struct Conversation {
    var turns: [Message] = []

    init(_ messages: [Message]) {
        for message in messages {
            guard turns.last?.role == message.role else {
                turns.append(message)
                continue
            }
            var content = turns[turns.count - 1].content
            if case .text(let last)? = content.last, case .text(let first)? = message.content.first {
                content[content.count - 1] = .text(last + "\n\n" + first)
                content += message.content.dropFirst()
            } else {
                content += message.content
            }
            turns[turns.count - 1].content = content
        }
    }

    var hasImages: Bool {
        turns.contains(where: \.hasImages)
    }

    var hasTools: Bool {
        turns.contains(where: \.hasTools)
    }

    /// The conversation as a transcript. Tools go in the instructions, which
    /// are empty when there's no system message.
    func transcript(tools: [Transcript.ToolDefinition] = []) throws -> Transcript {
        // Transcript segments for images have no public initializer, so each
        // image starts as a text segment, and the transcript's JSON form gets
        // the image in its place.
        var images: [String: String] = [:]
        func segments(_ content: [Message.Content]) throws -> [Transcript.Segment] {
            try content.compactMap { content in
                switch content {
                case .text(let text):
                    return .text(Transcript.TextSegment(content: text))
                case .image(let data):
                    let segment = Transcript.TextSegment(content: "")
                    images[segment.id] = try Image(data).jpegDataURL()
                    return .text(segment)
                case .toolCall, .toolResponse:
                    return nil
                }
            }
        }
        var entries: [Transcript.Entry] = []
        for turn in turns {
            switch turn.role {
            case .system:
                entries.append(
                    .instructions(Transcript.Instructions(segments: try segments(turn.content), toolDefinitions: tools))
                )
            case .user:
                // Tool responses answer the calls before them, so they come
                // ahead of the rest of the message.
                for case .toolResponse(let response) in turn.content {
                    entries.append(.toolOutput(response.toolOutput))
                }
                let prompt = try segments(turn.content)
                if !prompt.isEmpty || !turn.hasTools {
                    entries.append(.prompt(Transcript.Prompt(segments: prompt)))
                }
            case .assistant:
                let response = try segments(turn.content)
                let calls = try turn.content.compactMap { content in
                    if case .toolCall(let call) = content { try call.transcriptToolCall() } else { nil }
                }
                if !response.isEmpty || calls.isEmpty {
                    entries.append(.response(Transcript.Response(assetIDs: [], segments: response)))
                }
                if !calls.isEmpty {
                    entries.append(.toolCalls(Transcript.ToolCalls(calls)))
                }
            }
        }
        if !tools.isEmpty, turns.first?.role != .system {
            entries.insert(.instructions(Transcript.Instructions(segments: [], toolDefinitions: tools)), at: 0)
        }
        let transcript = Transcript(entries: entries)
        return images.isEmpty ? transcript : try Self.replacing(images, in: transcript)
    }

    /// Replaces the text segments with the given IDs with images, in the form
    /// `Transcript` encodes them: a data URL in an attachment.
    private static func replacing(_ images: [String: String], in transcript: Transcript) throws -> Transcript {
        guard #available(macOS 27.0, *) else { throw BridgeError.imagesUnsupported }
        func replace(_ value: Any) -> Any {
            switch value {
            case let object as [String: Any]:
                if object["type"] as? String == "text", let id = object["id"] as? String, let url = images[id] {
                    return ["type": "attachment", "id": id, "attachment": ["type": "image", "imageURL": url]]
                }
                return object.mapValues(replace)
            case let array as [Any]:
                return array.map(replace)
            default:
                return value
            }
        }
        let json = try JSONSerialization.jsonObject(with: JSONEncoder().encode(transcript))
        let data = try JSONSerialization.data(withJSONObject: replace(json))
        do {
            return try JSONDecoder().decode(Transcript.self, from: data)
        } catch {
            throw BridgeError.imagesUnsupported
        }
    }
}

extension ToolCall {
    func transcriptToolCall() throws -> Transcript.ToolCall {
        let arguments: GeneratedContent
        do {
            arguments = try GeneratedContent(json: self.arguments)
        } catch {
            throw BridgeError(.data, "The arguments of a tool call aren't valid JSON.")
        }
        return Transcript.ToolCall(id: callId, toolName: name, arguments: arguments)
    }
}

extension ToolResponse {
    var toolOutput: Transcript.ToolOutput {
        let text: [String] =
            switch outcome {
            case .success(let result): result
            case .failure(let message): ["The tool failed: \(message)"]
            }
        return Transcript.ToolOutput(
            id: callId,
            toolName: name,
            segments: text.map { .text(Transcript.TextSegment(content: $0)) }
        )
    }
}

/// An image from the browser, decoded.
struct Image {
    let cgImage: CGImage

    init(_ data: Data) throws {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil),
            let image = CGImageSourceCreateImageAtIndex(source, 0, nil)
        else {
            throw BridgeError(.encoding, "The bridge couldn't decode an image.")
        }
        cgImage = image
    }

    /// The image as JPEG, the format transcripts keep images in.
    func jpegDataURL() throws -> String {
        let data = NSMutableData()
        guard let destination = CGImageDestinationCreateWithData(data, UTType.jpeg.identifier as CFString, 1, nil)
        else { throw BridgeError(.encoding, "The bridge couldn't encode an image.") }
        CGImageDestinationAddImage(
            destination,
            cgImage,
            [kCGImageDestinationLossyCompressionQuality: 0.9] as CFDictionary
        )
        guard CGImageDestinationFinalize(destination) else {
            throw BridgeError(.encoding, "The bridge couldn't encode an image.")
        }
        return "data:image/jpeg;base64," + (data as Data).base64EncodedString()
    }
}
