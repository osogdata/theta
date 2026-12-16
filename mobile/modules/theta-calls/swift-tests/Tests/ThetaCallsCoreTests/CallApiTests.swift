import XCTest
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
@testable import ThetaCallsCore

final class CallApiTests: XCTestCase {
    let api = CallApi(base: URL(string: "https://theta.example.test/api/v1")!, token: "tok", userAgent: "Theta/1 iOS")

    func checkHeaders(_ r: URLRequest, body: Bool) {
        XCTAssertEqual(r.value(forHTTPHeaderField: "Authorization"), "Bearer tok")
        XCTAssertEqual(r.value(forHTTPHeaderField: "Accept"), "application/json")
        XCTAssertEqual(r.value(forHTTPHeaderField: "X-Theta-Client"), "theta-mobile/1")
        XCTAssertEqual(r.value(forHTTPHeaderField: "User-Agent"), "Theta/1 iOS")
        XCTAssertEqual(r.value(forHTTPHeaderField: "Content-Type"), body ? "application/json" : nil)
    }

    func testCreateSendsMediaRingAndIdempotencyKey() throws {
        let r = api.request(.create(conversationId: 7, media: .video, ring: false, idempotencyKey: "k-1"))
        XCTAssertEqual(r.httpMethod, "POST")
        XCTAssertEqual(r.url?.path, "/api/v1/conversations/7/calls")
        XCTAssertEqual(String(data: try XCTUnwrap(r.httpBody), encoding: .utf8), #"{"media":"video","ring":false}"#)
        XCTAssertEqual(r.value(forHTTPHeaderField: "Idempotency-Key"), "k-1")
        checkHeaders(r, body: true)
    }

    func testCreateOmitsRingWhenNil() throws {
        let r = api.request(.create(conversationId: 7, media: .audio, ring: nil, idempotencyKey: "k"))
        XCTAssertEqual(String(data: try XCTUnwrap(r.httpBody), encoding: .utf8), #"{"media":"audio"}"#)
    }

    func testGetCarriesIfChangedAndDeviceId() {
        let r = api.request(.get(callId: 99, ifChanged: "s-3", deviceId: "dev 1"))
        XCTAssertEqual(r.httpMethod, "GET")
        XCTAssertEqual(r.url?.path, "/api/v1/calls/99")
        let q = URLComponents(url: r.url!, resolvingAgainstBaseURL: false)?.queryItems ?? []
        XCTAssertEqual(q.first { $0.name == "ifChanged" }?.value, "s-3")
        XCTAssertEqual(q.first { $0.name == "deviceId" }?.value, "dev 1")
        XCTAssertNil(r.httpBody)
        checkHeaders(r, body: false)
    }

    func testGetWithoutQueryHasNoQuestionMark() {
        let r = api.request(.get(callId: 99, ifChanged: nil, deviceId: nil))
        XCTAssertNil(r.url?.query)
    }

    func testAnswerBodyIsDeviceId() throws {
        let r = api.request(.answer(callId: 99, deviceId: "dev-1"))
        XCTAssertEqual(r.httpMethod, "POST")
        XCTAssertEqual(r.url?.path, "/api/v1/calls/99/answer")
        XCTAssertEqual(String(data: try XCTUnwrap(r.httpBody), encoding: .utf8), #"{"deviceId":"dev-1"}"#)
        let d = api.request(.decline(callId: 99, deviceId: "dev-1"))
        XCTAssertEqual(d.url?.path, "/api/v1/calls/99/decline")
    }

    func testCancelJoinConversationStats() throws {
        let c = api.request(.cancel(callId: 5))
        XCTAssertEqual(c.url?.path, "/api/v1/calls/5/cancel")
        XCTAssertNil(c.httpBody)
        checkHeaders(c, body: false)
        XCTAssertEqual(api.request(.join(callId: 5)).url?.path, "/api/v1/calls/5/join")
        let v = api.request(.conversation(id: 7))
        XCTAssertEqual(v.httpMethod, "GET")
        XCTAssertEqual(v.url?.path, "/api/v1/conversations/7")
        let s = api.request(.stats(callId: 5, stats: CallStats(rttMsP50: 40, rttMsP95: nil, jitterMsP95: nil, lossInPct: 0, lossOutPct: nil, candidate: "udp", appVersion: "1.0.12")))
        XCTAssertEqual(s.url?.path, "/api/v1/calls/5/stats")
        let body = try XCTUnwrap(String(data: try XCTUnwrap(s.httpBody), encoding: .utf8))
        XCTAssertTrue(body.contains(#""platform":"ios""#))
        XCTAssertTrue(body.contains(#""rttMsP95":null"#), body)
    }

    func testDecode200Ok() throws {
        let o: CallApi.Outcome<Call> = CallApi.decode(200, try fixture("call.json"))
        guard case let .ok(call, state) = o else { return XCTFail("\(o)") }
        XCTAssertEqual(call.conversationId, 7)
        XCTAssertEqual(state, "s-3")
    }

    func testDecode401IsUnauthorized() {
        let o: CallApi.Outcome<Call> = CallApi.decode(401, Data(#"{"error":{"code":"unauthorized"}}"#.utf8))
        guard case .unauthorized = o else { return XCTFail("\(o)") }
    }

    func testDecodeUnchangedMeta() {
        let o: CallApi.Outcome<Call> = CallApi.decode(200, Data(#"{"data":null,"meta":{"unchanged":true}}"#.utf8))
        guard case .unchanged = o else { return XCTFail("\(o)") }
    }

    func testDecodeProblem409() throws {
        let o: CallApi.Outcome<CallJoin> = CallApi.decode(409, try fixture("problem-call-in-progress.json"))
        guard case let .problem(p, status) = o else { return XCTFail("\(o)") }
        XCTAssertEqual(status, 409)
        XCTAssertEqual(p.callId, 482910537261904)
    }

    func testDecode204IsOkEmpty() {
        let o: CallApi.Outcome<Empty> = CallApi.decode(204, Data())
        guard case .ok = o else { return XCTFail("\(o)") }
    }

    func testDecodeGarbageIsTransport() {
        let o: CallApi.Outcome<Call> = CallApi.decode(502, Data("<html>".utf8))
        guard case .transport = o else { return XCTFail("\(o)") }
    }
}
