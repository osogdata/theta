import XCTest
@testable import ThetaCallsCore

final class CallStringsTests: XCTestCase {
    func json() throws -> Data {
        // ios/Resources/CallStrings.json, in place: three directories up from this file's folder.
        let m = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        return try Data(contentsOf: m.appendingPathComponent("ios/Resources/CallStrings.json"))
    }

    func testDaFormatsName() throws {
        let s = CallStrings(json: try json(), locale: "da")
        XCTAssertEqual(s("noMedia", "Mette"), "Kan ikke modtage lyd og video fra Mette")
        XCTAssertEqual(s("inCallCount", 3), "I opkaldet (3)")
    }

    func testEnIsEnglish() throws {
        XCTAssertEqual(CallStrings(json: try json(), locale: "en")("answer"), "Answer")
    }

    func testKlFallsBackToDanishForPendingKeys() throws {
        let kl = CallStrings(json: try json(), locale: "kl")
        let da = CallStrings(json: try json(), locale: "da")
        XCTAssertEqual(kl("hangUp"), da("hangUp"))
        XCTAssertEqual(kl("hangUp"), "Læg på")
    }

    func testUnknownLocaleIsDanish() throws {
        XCTAssertEqual(CallStrings(json: try json(), locale: "fr")("hangUp"), "Læg på")
    }

    func testNamesListsLikeTheWeb() throws {
        let s = CallStrings(json: try json(), locale: "da")
        XCTAssertEqual(s.names([]), "")
        XCTAssertEqual(s.names(["Mette"]), "Mette")
        XCTAssertEqual(s.names(["Mette", "Jens"]), "Mette og Jens")
        XCTAssertEqual(s.names(["Mette", "Jens", "Ole"]), "Mette, Jens og Ole")
    }

    func testNamesFour() throws {
        let s = CallStrings(json: try json(), locale: "da")
        XCTAssertEqual(s.names(["Mette", "Jens", "Ole", "Pia"]), "Mette, Jens og 2 andre")
        XCTAssertEqual(CallStrings(json: try json(), locale: "en").names(["A", "B", "C", "D", "E"]), "A, B and 3 others")
    }
}
