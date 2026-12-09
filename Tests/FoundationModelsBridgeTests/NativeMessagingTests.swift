import Foundation
import Testing

@testable import FoundationModelsBridge

struct NativeMessagingTests {
    @Test func roundTrips() async throws {
        let pipe = Pipe()
        // Larger than a pipe's buffer, so reading must reassemble partial reads.
        let messages = [Data(#"{"id":"1"}"#.utf8), Data(), Data(repeating: 0x61, count: 200_000)]
        let writer = Task.detached {
            for message in messages {
                try NativeMessaging.write(message, to: pipe.fileHandleForWriting)
            }
            try pipe.fileHandleForWriting.close()
        }

        for message in messages {
            #expect(try NativeMessaging.read(from: pipe.fileHandleForReading) == message)
        }
        #expect(try NativeMessaging.read(from: pipe.fileHandleForReading) == nil)
        try await writer.value
    }

    @Test func usesNativeByteOrder() throws {
        let pipe = Pipe()
        try NativeMessaging.write(Data("{}".utf8), to: pipe.fileHandleForWriting)
        try pipe.fileHandleForWriting.close()

        #expect(try pipe.fileHandleForReading.readToEnd() == Data([2, 0, 0, 0, 0x7B, 0x7D]))
    }

    @Test func rejectsOversizedOutgoingMessages() {
        let message = Data(count: NativeMessaging.maximumOutgoingSize + 1)
        #expect(throws: NativeMessaging.Error.messageTooLarge(message.count)) {
            try NativeMessaging.write(message, to: Pipe().fileHandleForWriting)
        }
    }

    @Test func rejectsTruncatedMessages() throws {
        let pipe = Pipe()
        try pipe.fileHandleForWriting.write(contentsOf: Data([5, 0, 0, 0, 0x7B]))
        try pipe.fileHandleForWriting.close()

        #expect(throws: NativeMessaging.Error.truncated) {
            try NativeMessaging.read(from: pipe.fileHandleForReading)
        }
    }

    @Test func disconnectsWhenUnhandledMessagesGrowTooLarge() async throws {
        let pipe = Pipe()
        let size = NativeMessaging.maximumPendingSize / 2 + 1
        var frame = withUnsafeBytes(of: UInt32(size)) { Data($0) }
        frame.append(Data(repeating: 0x61, count: size))
        var messages = NativeMessaging.messages(from: pipe.fileHandleForReading).makeAsyncIterator()
        // Nothing is handled until both messages are read.
        try pipe.fileHandleForWriting.write(contentsOf: frame + frame)
        try pipe.fileHandleForWriting.close()
        try await Task.sleep(for: .milliseconds(200))

        #expect(try await messages.next()?.count == size)
        await #expect(throws: NativeMessaging.Error.tooManyPendingMessages) { try await messages.next() }
    }
}
