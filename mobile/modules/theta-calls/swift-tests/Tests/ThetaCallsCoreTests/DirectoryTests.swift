import XCTest
@testable import ThetaCallsCore

final class DirectoryTests: XCTestCase {
    func dir() throws -> Directory { try Wire.decoder.decode(Envelope<Directory>.self, from: fixture("conversation.json")).data }

    func strings() throws -> CallStrings {
        let m = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        return CallStrings(json: try Data(contentsOf: m.appendingPathComponent("ios/Resources/CallStrings.json")), locale: "da")
    }

    func testDecodesActiveCallAndSeats() throws {
        let d = try dir()
        XCTAssertEqual(d.participants.count, 3)
        XCTAssertEqual(d.activeCall?.id, 482910537261904)
        XCTAssertEqual(d.activeCall?.joined, false)
        XCTAssertNil(d.name)
    }

    func testTitleFallsBackToOtherNames() throws {
        let d = try dir()
        XCTAssertEqual(d.title(strings: try strings()) { $0.user.name ?? "Bruger \($0.user.id)" }, "Mette og Bruger 12")
    }

    func testTitleUsesNameWhenSet() throws {
        var d = try dir()
        d.name = "Fredagsbar"
        XCTAssertEqual(d.title(strings: try strings()) { _ in "x" }, "Fredagsbar")
    }
}
