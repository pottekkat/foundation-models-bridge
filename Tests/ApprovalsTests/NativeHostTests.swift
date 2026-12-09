import Foundation
import Testing

@testable import Approvals

struct NativeHostTests {
    let support = URL.temporaryDirectory.appending(component: UUID().uuidString, directoryHint: .isDirectory)
    let executable = URL(
        filePath: "/Applications/Foundation Models Bridge.app/Contents/MacOS/foundation-models-bridge-host"
    )
    let chrome = Browser(name: "Chrome", dataDirectory: "Google/Chrome")
    let brave = Browser(name: "Brave", dataDirectory: "BraveSoftware/Brave-Browser")

    func manifest(for browser: Browser) throws -> [String: Any] {
        let file = support.appending(path: "\(browser.dataDirectory)/NativeMessagingHosts/\(NativeHost.name).json")
        return try #require(JSONSerialization.jsonObject(with: Data(contentsOf: file)) as? [String: Any])
    }

    @Test func registersInstalledBrowsersOnly() throws {
        try FileManager.default.createDirectory(
            at: support.appending(path: chrome.dataDirectory),
            withIntermediateDirectories: true
        )
        let approval = Approval(id: String(repeating: "c", count: 32), name: "Example")

        let registrations = NativeHost.register(
            executable: executable,
            approvals: [approval],
            in: support,
            browsers: [chrome, brave]
        )

        #expect(registrations.map(\.browser) == [chrome])
        #expect(registrations.allSatisfy { $0.error == nil })
        let manifest = try manifest(for: chrome)
        #expect(manifest["name"] as? String == NativeHost.name)
        #expect(manifest["path"] as? String == executable.path)
        #expect(manifest["type"] as? String == "stdio")
        #expect(manifest["allowed_origins"] as? [String] == ["chrome-extension://\(approval.id)/"])
        #expect(!FileManager.default.fileExists(atPath: support.appending(path: brave.dataDirectory).path))
    }

    @Test func writesAnEmptyOriginListWithoutApprovals() throws {
        try FileManager.default.createDirectory(
            at: support.appending(path: chrome.dataDirectory),
            withIntermediateDirectories: true
        )

        _ = NativeHost.register(executable: executable, approvals: [], in: support, browsers: [chrome])

        #expect(try manifest(for: chrome)["allowed_origins"] as? [String] == [])
    }

    @Test func reportsFailuresPerBrowser() throws {
        let dataDirectory = support.appending(path: chrome.dataDirectory)
        try FileManager.default.createDirectory(at: dataDirectory, withIntermediateDirectories: true)
        try Data().write(to: dataDirectory.appending(component: "NativeMessagingHosts"))

        let registrations = NativeHost.register(executable: executable, approvals: [], in: support, browsers: [chrome])

        #expect(registrations.count == 1)
        #expect(registrations.first?.error != nil)
    }
}
