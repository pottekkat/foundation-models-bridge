import Foundation
import Synchronization

/// An extension the user allowed to use the bridge.
public struct Approval: Codable, Equatable, Sendable, Identifiable {
    public var id: String
    /// The name the extension gave when it asked. Nothing verifies it.
    public var name: String
    /// Changes on every approval, so a running host notices a quick remove and re-add.
    public var grant: UUID

    public init(id: String, name: String, grant: UUID = UUID()) {
        self.id = id
        self.name = name
        self.grant = grant
    }

    public var origin: String { "chrome-extension://\(id)/" }

    /// Chrome extension IDs are 32 letters from a to p.
    public static func isValidID(_ id: String) -> Bool {
        id.utf8.count == 32 && id.utf8.allSatisfy { (UInt8(ascii: "a")...UInt8(ascii: "p")).contains($0) }
    }
}

/// The approved extensions, stored as JSON. Only the app writes the file.
public enum Approvals {
    public static let directory = URL.applicationSupportDirectory
        .appending(component: "io.github.pottekkat.FoundationModelsBridge", directoryHint: .isDirectory)
    public static let file = directory.appending(component: "approvals.json")

    public enum Error: Swift.Error {
        case unsupportedVersion(Int)
        case invalidID(String)
        case duplicateID(String)
    }

    private struct Store: Codable {
        static let currentVersion = 1
        var version = currentVersion
        var approvals: [Approval]

        func validate() throws {
            guard version == Self.currentVersion else { throw Error.unsupportedVersion(version) }
            var ids: Set<String> = []
            for approval in approvals {
                guard Approval.isValidID(approval.id) else { throw Error.invalidID(approval.id) }
                guard ids.insert(approval.id).inserted else { throw Error.duplicateID(approval.id) }
            }
        }
    }

    /// Fails on a missing, unreadable, newer or invalid file, so a host never runs without an approval it
    /// understands.
    public static func load(from file: URL = file) throws -> [Approval] {
        let store = try JSONDecoder().decode(Store.self, from: Data(contentsOf: file))
        try store.validate()
        return store.approvals
    }

    public static func save(_ approvals: [Approval], to file: URL = file) throws {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        let store = Store(approvals: approvals)
        try store.validate()
        try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        try encoder.encode(store).write(to: file, options: .atomic)
    }

    /// Returns whether `origin` is approved, and calls `onChange` once its approval is removed or renewed. The watch
    /// starts before the check, so no change can slip between the two. `save` replaces the file atomically, so the
    /// watch is on its directory.
    public static func watch(
        _ origin: String,
        in file: URL = file,
        onChange: @escaping @Sendable () -> Void
    ) async -> Bool {
        let directory = open(file.deletingLastPathComponent().path, O_EVTONLY)
        guard directory >= 0 else { return false }

        let grant = Mutex<UUID?>(nil)
        func current() -> UUID? {
            try? load(from: file).first { $0.origin == origin }?.grant
        }

        let watcher = DispatchSource.makeFileSystemObjectSource(
            fileDescriptor: directory,
            eventMask: [.write, .delete, .rename, .revoke],
            queue: DispatchQueue(label: "approvals")
        )
        watcher.setCancelHandler { close(directory) }
        return await withCheckedContinuation { continuation in
            watcher.setRegistrationHandler {
                let approved = current()
                grant.withLock { $0 = approved }
                // An extension that isn't approved has nothing to watch for.
                if approved == nil { watcher.cancel() }
                continuation.resume(returning: approved != nil)
            }
            watcher.setEventHandler {
                if watcher.data != .write || current() != grant.withLock({ $0 }) {
                    watcher.cancel()
                    onChange()
                }
            }
            watcher.resume()
        }
    }
}

extension Approvals.Error: LocalizedError {
    public var errorDescription: String? {
        switch self {
        case .unsupportedVersion(let version):
            "The file is version \(version), which needs a newer Foundation Models Bridge."
        case .invalidID(let id): "\(id) isn’t a valid extension ID."
        case .duplicateID(let id): "\(id) is listed twice."
        }
    }
}
