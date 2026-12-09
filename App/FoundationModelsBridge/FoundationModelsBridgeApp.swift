import SwiftUI

@main
struct FoundationModelsBridgeApp: App {
    @State private var bridge = Bridge()

    var body: some Scene {
        Window("Foundation Models Bridge", id: "main") {
            ContentView()
                .environment(bridge)
                .onOpenURL { bridge.open($0) }
        }
        .windowResizability(.contentSize)
    }
}
