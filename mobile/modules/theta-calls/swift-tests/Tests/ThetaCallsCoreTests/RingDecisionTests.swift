import XCTest
@testable import ThetaCallsCore

final class RingDecisionTests: XCTestCase {
    func payload() throws -> [AnyHashable: Any] {
        try JSONSerialization.jsonObject(with: fixture("ring-payload.json")) as! [AnyHashable: Any]
    }
    let fresh = Wire.parseDate("2026-12-01T10:15:30.000Z")!

    func testFreshPushRings() throws {
        let d = RingPayload.decide(try payload(), now: fresh, hasSession: true, hasActiveCall: false)
        guard case let .ring(p) = d else { return XCTFail("\(d)") }
        XCTAssertEqual(p.callId, 482910537261904)
        XCTAssertEqual(p.caller.name, "Mette")
        XCTAssertEqual(p.group?.name, "Fredagsbar")
        XCTAssertEqual(p.group?.memberCount, 5)
        XCTAssertTrue(p.isGroup)
    }

    func testStalePushEndsUnanswered() throws {
        let late = Wire.parseDate("2026-12-01T10:16:00.123Z")!
        XCTAssertEqual(RingPayload.decide(try payload(), now: late, hasSession: true, hasActiveCall: false), .reportAndEnd(.unanswered))
    }

    func testNoSessionEndsFailed() throws {
        XCTAssertEqual(RingPayload.decide(try payload(), now: fresh, hasSession: false, hasActiveCall: false), .reportAndEnd(.failed))
    }

    func testGarbageEndsFailed() {
        XCTAssertEqual(RingPayload.decide([:], now: fresh, hasSession: true, hasActiveCall: false), .reportAndEnd(.failed))
        XCTAssertEqual(RingPayload.decide(["type": "call_ring"], now: fresh, hasSession: true, hasActiveCall: false), .reportAndEnd(.failed))
        var other = try! payload(); other["type"] = "message"
        XCTAssertEqual(RingPayload.decide(other, now: fresh, hasSession: true, hasActiveCall: false), .reportAndEnd(.failed))
    }

    func testActiveCallEndsUnanswered() throws {
        XCTAssertEqual(RingPayload.decide(try payload(), now: fresh, hasSession: true, hasActiveCall: true), .reportAndEnd(.unanswered))
    }

    func testRuleOrderGarbageBeforeSession() {
        XCTAssertEqual(RingPayload.decide([:], now: fresh, hasSession: false, hasActiveCall: true), .reportAndEnd(.failed))
    }
}
