import XCTest
@testable import ThetaCallsCore

private let t0 = Date(timeIntervalSince1970: 1_800_000_000)

final class CallLogTests: XCTestCase {
    func testKeepsTheNewest300() {
        var sunk = 0
        let log = CallLog(opened: t0) { _ in sunk += 1 }
        for i in 0..<10_000 { log.add("phase:active", "\(i)", now: t0.addingTimeInterval(Double(i) / 1000)) }
        let e = log.entries
        XCTAssertEqual(e.count, CallLog.cap)
        XCTAssertEqual(e.first?.d, "9700")
        XCTAssertEqual(e.last?.d, "9999")
        XCTAssertEqual(e.last?.t, 9999)
        XCTAssertEqual(sunk, 10_000, "every entry is a breadcrumb")
    }

    func testTimeIsWholeMsSinceOpenedNeverNegative() {
        let log = CallLog(opened: t0)
        log.add("connect:start", now: t0.addingTimeInterval(1.2341))
        log.add("connect:ok", now: t0.addingTimeInterval(-5))
        XCTAssertEqual(log.entries.map(\.t), [1234, 0])
    }

    func testJsonIsTheRouteShape() throws {
        let log = CallLog(opened: t0)
        log.add("push:ring", now: t0)
        log.add("room:disconnected", "networkError", now: t0.addingTimeInterval(2))
        let json = try XCTUnwrap(JSONSerialization.jsonObject(with: log.toJson()) as? [[String: Any]])
        XCTAssertEqual(json.count, 2)
        XCTAssertEqual(json[0]["t"] as? Int, 0)
        XCTAssertEqual(json[0]["ev"] as? String, "push:ring")
        XCTAssertNil(json[0]["d"], "no detail: no key")
        XCTAssertEqual(json[1]["d"] as? String, "networkError")
        XCTAssertEqual(json[1]["t"] as? Int, 2000)
    }

    func testCodesAndDetailsFitTheRoute() {
        XCTAssertEqual(CallLog.code("audio:Bluetooth HFP"), "audio:bluetooth_hfp")
        XCTAssertEqual(CallLog.code("9lives"), "x9lives")
        XCTAssertEqual(CallLog.code(""), "x")
        XCTAssertEqual(CallLog.code(String(repeating: "a", count: 80)).count, 48)
        let log = CallLog(opened: t0)
        log.add("connect:fail", String(repeating: "é", count: 500), now: t0)
        XCTAssertEqual(log.entries[0].d?.count, 160)
    }

    func testDescribeNamesTheTypeNeverTheMessage() {
        struct Boom: Error, CustomStringConvertible { var description: String { "wss://lk.example.test/?access_token=secret" } }
        let d = CallLog.describe(Boom())
        XCTAssertTrue(d.hasPrefix("Boom "), d)
        XCTAssertFalse(d.contains("secret"), d)
        let url = NSError(domain: NSURLErrorDomain, code: -1004, userInfo: [NSURLErrorFailingURLStringErrorKey: "https://10.0.0.1/x?t=1"])
        XCTAssertEqual(CallLog.describe(url), "NSError \(NSURLErrorDomain) -1004")
    }

    func testApiCodes() {
        XCTAssertEqual(CallLog.apiCode("answer", status: 200), "api:answer:200")
        XCTAssertEqual(CallLog.apiCode("stats", status: nil), "api:stats:transport")
        XCTAssertNil(CallLog.apiCode("get", status: 200), "a poll that went through is not logged")
        XCTAssertEqual(CallLog.apiCode("get", status: 404), "api:get:404")
        XCTAssertNil(CallLog.apiCode("conversation", status: 200))
    }

    func testStatsCarryEndCauseAndLog() throws {
        var s = StatsSummary(samples: []).stats(appVersion: "1.0.14")
        let old = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(s)) as? [String: Any])
        XCTAssertNil(old["log"], "no log: no key")
        XCTAssertTrue(old["endCause"] is NSNull)
        let log = CallLog(opened: t0)
        log.add("end:failed", now: t0)
        s.endCause = EndCause.failed.rawValue
        s.log = log.entries
        let body = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(s)) as? [String: Any])
        XCTAssertEqual(body["endCause"] as? String, "failed")
        XCTAssertEqual((body["log"] as? [[String: Any]])?.first?["ev"] as? String, "end:failed")
    }

    func testEndedCallIsTakenOnceWithinHalfAnHour() throws {
        let suite = "theta-calls-tests-\(UUID().uuidString)"
        let d = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { d.removePersistentDomain(forName: suite) }
        let c = EndedCall(callId: 9, media: .video, seconds: 75, endedAt: t0)
        c.save(d)
        XCTAssertEqual(EndedCall.take(d, now: t0.addingTimeInterval(29 * 60)), c)
        XCTAssertNil(EndedCall.take(d, now: t0.addingTimeInterval(60)), "taken: cleared")

        c.save(d)
        XCTAssertNil(EndedCall.take(d, now: t0.addingTimeInterval(31 * 60)), "too old")
        XCTAssertNil(d.dictionary(forKey: EndedCall.key), "an old one is cleared too")
        XCTAssertEqual(c.body["endedAt"] as? Double, 1_800_000_000_000)
    }

    func testEndpointNames() {
        XCTAssertEqual(CallApi.Endpoint.answer(callId: 1, deviceId: "d").name, "answer")
        XCTAssertEqual(CallApi.Endpoint.stats(callId: 1, stats: StatsSummary(samples: []).stats(appVersion: nil)).name, "stats")
    }
}
