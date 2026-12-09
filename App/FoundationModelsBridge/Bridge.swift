import AppKit
import Approvals
import Foundation
import FoundationModels
import Observation

/// The app's state: the approved extensions and the browsers they're registered with.
@MainActor @Observable
final class Bridge {
    /// An extension asking for access through a `foundation-models-bridge://approve` link.
    struct Request: Identifiable {
        var id: String
        var name: String
    }

    /// Why the app can't change anything. It then leaves the approvals and the browsers alone.
    enum Failure: LocalizedError {
        case notInstalled
        case unreadable(any Error)

        var errorDescription: String? {
            switch self {
            case .notInstalled:
                "Move Foundation Models Bridge to the Applications folder, then open it again."
            case .unreadable(let error):
                "The approved extensions in \(Approvals.file.path) can’t be read. \(error.localizedDescription)"
            }
        }
    }

    private(set) var approvals: [Approval] = []
    private(set) var registrations: [NativeHost.Registration] = []
    private(set) var failure: Failure?
    private(set) var model = SystemLanguageModel.default.availability
    var request: Request?
    var error: (any Error)?

    private let host = Bundle.main.url(forAuxiliaryExecutable: "foundation-models-bridge-host")!

    init() {
        // The user may install a browser or turn on Apple Intelligence while the app is open.
        NotificationCenter.default.addObserver(
            forName: NSApplication.didBecomeActiveNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            MainActor.assumeIsolated { self?.refresh() }
        }
        // Browsers would keep the host's path, so it mustn't be a disk image or a Gatekeeper translocation.
        let path = Bundle.main.bundlePath
        guard !path.hasPrefix("/Volumes/"), !path.contains("/AppTranslocation/") else {
            failure = .notInstalled
            return
        }
        do {
            if FileManager.default.fileExists(atPath: Approvals.file.path) {
                approvals = try Approvals.load()
            }
        } catch {
            failure = .unreadable(error)
            return
        }
        register()
    }

    private func refresh() {
        model = SystemLanguageModel.default.availability
        if failure == nil { register() }
    }

    /// Shows the approval sheet, unless another request is already showing, so a page can't swap the
    /// extension while the user reads it.
    func open(_ url: URL) {
        guard failure == nil, request == nil, url.scheme == "foundation-models-bridge", url.host() == "approve",
            let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems,
            let id = items.first(where: { $0.name == "id" })?.value, Approval.isValidID(id)
        else { return }
        let name = items.first { $0.name == "name" }?.value ?? ""
        // Control and format characters could hide or reorder parts of the name.
        let shown = String(
            String.UnicodeScalarView(
                name.unicodeScalars.filter {
                    ![.control, .format].contains($0.properties.generalCategory)
                }
            )
        )
        request = Request(id: id, name: String(shown.prefix(100)))
    }

    func approve(_ request: Request) {
        update(approvals.filter { $0.id != request.id } + [Approval(id: request.id, name: request.name)])
    }

    func remove(_ approval: Approval) {
        update(approvals.filter { $0.id != approval.id })
    }

    /// Saves the approvals first, so a host never sees a browser allow an extension the file doesn't.
    private func update(_ approvals: [Approval]) {
        guard failure == nil else { return }
        do {
            try Approvals.save(approvals)
            self.approvals = approvals
            register()
        } catch {
            self.error = error
        }
    }

    private func register() {
        registrations = NativeHost.register(executable: host, approvals: approvals)
    }
}
