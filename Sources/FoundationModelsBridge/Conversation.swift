import FoundationModels

/// Messages as alternating turns. `append()` can leave several user messages
/// in a row, so consecutive messages from one role are joined.
struct Conversation {
    var turns: [Message] = []

    init(_ messages: [Message]) {
        for message in messages {
            if turns.last?.role == message.role {
                turns[turns.count - 1].content += "\n\n" + message.content
            } else {
                turns.append(message)
            }
        }
    }

    var transcript: Transcript {
        Transcript(
            entries: turns.map { turn in
                let segments = [Transcript.Segment.text(Transcript.TextSegment(content: turn.content))]
                return switch turn.role {
                case .system: .instructions(Transcript.Instructions(segments: segments, toolDefinitions: []))
                case .user: .prompt(Transcript.Prompt(segments: segments))
                case .assistant: .response(Transcript.Response(assetIDs: [], segments: segments))
                }
            }
        )
    }
}
