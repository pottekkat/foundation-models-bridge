import Foundation

/// A Chromium browser that can start the host through native messaging.
public struct Browser: Hashable, Sendable {
    public var name: String
    /// The browser's user data directory, relative to Application Support.
    public var dataDirectory: String

    public init(name: String, dataDirectory: String) {
        self.name = name
        self.dataDirectory = dataDirectory
    }

    public static let all = [
        Browser(name: "Google Chrome", dataDirectory: "Google/Chrome"),
        Browser(name: "Google Chrome Beta", dataDirectory: "Google/Chrome Beta"),
        Browser(name: "Google Chrome Dev", dataDirectory: "Google/Chrome Dev"),
        Browser(name: "Google Chrome Canary", dataDirectory: "Google/Chrome Canary"),
        Browser(name: "Google Chrome for Testing", dataDirectory: "Google/Chrome for Testing"),
        Browser(name: "Chromium", dataDirectory: "Chromium"),
        Browser(name: "Brave", dataDirectory: "BraveSoftware/Brave-Browser"),
        Browser(name: "Brave Beta", dataDirectory: "BraveSoftware/Brave-Browser-Beta"),
        Browser(name: "Brave Nightly", dataDirectory: "BraveSoftware/Brave-Browser-Nightly"),
        Browser(name: "Microsoft Edge", dataDirectory: "Microsoft Edge"),
        Browser(name: "Microsoft Edge Beta", dataDirectory: "Microsoft Edge Beta"),
        Browser(name: "Microsoft Edge Dev", dataDirectory: "Microsoft Edge Dev"),
        Browser(name: "Microsoft Edge Canary", dataDirectory: "Microsoft Edge Canary"),
        Browser(name: "Vivaldi", dataDirectory: "Vivaldi"),
        Browser(name: "Arc", dataDirectory: "Arc/User Data"),
        Browser(name: "Helium", dataDirectory: "net.imput.helium"),
    ]
}

/// The native messaging host manifest that tells browsers where the host is and which extensions may start it.
public enum NativeHost {
    public static let name = "io.github.pottekkat.foundation_models_bridge"

    private struct Manifest: Encodable {
        var name = NativeHost.name
        var description = "Apple Foundation Models for browser extensions"
        var path: String
        var type = "stdio"
        var allowedOrigins: [String]

        enum CodingKeys: String, CodingKey {
            case name, description, path, type
            case allowedOrigins = "allowed_origins"
        }
    }

    public struct Registration: Sendable {
        public var browser: Browser
        public var error: (any Error)?
    }

    /// Writes the manifest for every installed browser, allowing only the approved extensions. A browser counts as
    /// installed when its data directory exists. An empty approval list still writes a manifest, so browsers report
    /// an extension as not approved rather than the host as missing.
    public static func register(
        executable: URL,
        approvals: [Approval],
        in applicationSupport: URL = .applicationSupportDirectory,
        browsers: [Browser] = Browser.all
    ) -> [Registration] {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
        let manifest = Manifest(path: executable.path, allowedOrigins: approvals.map(\.origin).sorted())

        return browsers.compactMap { browser in
            let dataDirectory = applicationSupport.appending(path: browser.dataDirectory, directoryHint: .isDirectory)
            guard FileManager.default.fileExists(atPath: dataDirectory.path) else { return nil }
            let hosts = dataDirectory.appending(component: "NativeMessagingHosts", directoryHint: .isDirectory)
            do {
                try FileManager.default.createDirectory(at: hosts, withIntermediateDirectories: true)
                try encoder.encode(manifest).write(to: hosts.appending(component: "\(name).json"), options: .atomic)
                return Registration(browser: browser)
            } catch {
                return Registration(browser: browser, error: error)
            }
        }
    }
}
