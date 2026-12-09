// swift-tools-version: 6.2

import PackageDescription

let package = Package(
    name: "FoundationModelsBridge",
    platforms: [.macOS("26.4")],
    products: [
        .library(name: "FoundationModelsBridge", targets: ["FoundationModelsBridge"]),
        .library(name: "Approvals", targets: ["Approvals"]),
        .executable(name: "foundation-models-bridge-host", targets: ["Host"]),
    ],
    targets: [
        .target(name: "FoundationModelsBridge"),
        .target(name: "Approvals"),
        .executableTarget(name: "Host", dependencies: ["FoundationModelsBridge", "Approvals"]),
        .testTarget(name: "FoundationModelsBridgeTests", dependencies: ["FoundationModelsBridge"]),
        .testTarget(name: "ApprovalsTests", dependencies: ["Approvals"]),
    ]
)
