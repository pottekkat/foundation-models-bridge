import Foundation
import Synchronization
import Testing

@testable import Approvals

struct ApprovalsTests {
    let file = URL.temporaryDirectory.appending(components: UUID().uuidString, "approvals.json")

    @Test func roundTrips() throws {
        let approvals = [Approval(id: String(repeating: "a", count: 32), name: "Example")]
        try Approvals.save(approvals, to: file)
        #expect(try Approvals.load(from: file) == approvals)
    }

    @Test func failsClosed() throws {
        #expect(throws: (any Error).self) { try Approvals.load(from: file) }

        try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        for contents in [
            "", "{", #"{"version": 2, "approvals": []}"#, #"{"approvals": []}"#,
            #"{"version": 1, "approvals": [{"id": "x", "name": "", "grant": "\#(UUID())"}]}"#,
        ] {
            try Data(contents.utf8).write(to: file)
            #expect(throws: (any Error).self, "\(contents)") { try Approvals.load(from: file) }
        }
    }

    @Test func watchReportsOnlyTheCallersApprovalChanging() async throws {
        let approval = Approval(id: String(repeating: "c", count: 32), name: "Watched")
        let other = Approval(id: String(repeating: "d", count: 32), name: "Other")
        try Approvals.save([approval], to: file)

        let changes = Atomic(0)
        #expect(await Approvals.watch(approval.origin, in: file) { changes.add(1, ordering: .relaxed) })
        #expect(await !Approvals.watch(other.origin, in: file) {})

        try Approvals.save([approval, other], to: file)
        try await Task.sleep(for: .milliseconds(200))
        #expect(changes.load(ordering: .relaxed) == 0)

        try Approvals.save([other], to: file)
        try await Task.sleep(for: .milliseconds(200))
        #expect(changes.load(ordering: .relaxed) == 1)
    }

    @Test func rejectsInvalidAndDuplicateIDs() {
        let id = String(repeating: "b", count: 32)
        #expect(throws: Approvals.Error.self) { try Approvals.save([Approval(id: "nope", name: "")], to: file) }
        #expect(throws: Approvals.Error.self) {
            try Approvals.save([Approval(id: id, name: "One"), Approval(id: id, name: "Two")], to: file)
        }
    }

    @Test(arguments: [
        ("abcdefghijklmnopabcdefghijklmnop", true),
        ("abcdefghijklmnopabcdefghijklmno", false),
        ("abcdefghijklmnopabcdefghijklmnoq", false),
        ("ABCDEFGHIJKLMNOPABCDEFGHIJKLMNOP", false),
    ])
    func validatesExtensionIDs(id: String, isValid: Bool) {
        #expect(Approval.isValidID(id) == isValid)
    }
}
