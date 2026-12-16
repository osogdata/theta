// swift-tools-version:5.9
import PackageDescription

// Runs ios/Core on Linux (Docker): scripts/check-calls-swift.cjs.
let package = Package(
    name: "ThetaCallsCore",
    products: [.library(name: "ThetaCallsCore", targets: ["ThetaCallsCore"])],
    targets: [
        .target(name: "ThetaCallsCore", path: "Sources/ThetaCallsCore"),
        .testTarget(name: "ThetaCallsCoreTests", dependencies: ["ThetaCallsCore"]),
    ],
    swiftLanguageVersions: [.v5]
)
