import Foundation
import Synchronization

/// Reads and writes messages in the browser's native messaging format: a 32-bit
/// length in native byte order, followed by that many bytes of UTF-8 JSON.
public enum NativeMessaging {
    /// Chrome closes the port if a host sends a message larger than this.
    public static let maximumOutgoingSize = 1024 * 1024
    /// The largest message Chrome sends to a host.
    public static let maximumIncomingSize = 64 * 1024 * 1024
    /// Messages, and their bytes, read but not yet handled. A browser that sends faster than this is disconnected.
    public static let maximumPendingMessages = 64
    public static let maximumPendingSize = maximumIncomingSize

    public enum Error: Swift.Error, Equatable {
        case messageTooLarge(Int)
        case truncated
        case tooManyPendingMessages
    }

    /// The messages read from `handle` on a thread of their own, until the browser closes the pipe.
    public static func messages(from handle: FileHandle) -> some AsyncSequence<Data, any Swift.Error> {
        let pendingSize = Mutex(0)
        let messages = AsyncThrowingStream(bufferingPolicy: .bufferingOldest(maximumPendingMessages)) { continuation in
            Thread.detachNewThread {
                do {
                    while let message = try read(from: handle) {
                        let size = pendingSize.withLock { size in
                            size += message.count
                            return size
                        }
                        guard size <= maximumPendingSize, case .enqueued = continuation.yield(message) else {
                            throw Error.tooManyPendingMessages
                        }
                    }
                    continuation.finish()
                } catch {
                    continuation.finish(throwing: error)
                }
            }
        }
        return messages.map { message in
            pendingSize.withLock { $0 -= message.count }
            return message
        }
    }

    /// Returns the next message, or `nil` when the browser closes the pipe.
    public static func read(from handle: FileHandle) throws -> Data? {
        guard let header = try read(count: 4, from: handle, allowingEOF: true) else { return nil }
        let length = Int(header.withUnsafeBytes { $0.loadUnaligned(as: UInt32.self) })
        guard length <= maximumIncomingSize else { throw Error.messageTooLarge(length) }
        return try read(count: length, from: handle, allowingEOF: false)
    }

    public static func write(_ message: Data, to handle: FileHandle) throws {
        guard message.count <= maximumOutgoingSize else { throw Error.messageTooLarge(message.count) }
        var frame = withUnsafeBytes(of: UInt32(message.count)) { Data($0) }
        frame.append(message)
        try handle.write(contentsOf: frame)
    }

    private static func read(count: Int, from handle: FileHandle, allowingEOF: Bool) throws -> Data? {
        var data = Data(capacity: count)
        while data.count < count {
            guard let chunk = try handle.read(upToCount: count - data.count), !chunk.isEmpty else {
                if allowingEOF && data.isEmpty { return nil }
                throw Error.truncated
            }
            data.append(chunk)
        }
        return data
    }
}
