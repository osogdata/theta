import XCTest
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
@testable import ThetaCallsCore

private let t0 = Date(timeIntervalSince1970: 1_800_000_000)
private let api = CallApi(base: URL(string: "https://theta.example.test/api/v1")!, token: "tok", userAgent: "UA")

private func call(id: Int = 9) -> Call {
    Call(
        id: id, conversationId: 7, kind: .direct, media: .audio, ringMode: .ring, state: .ringing,
        endReason: nil, createdBy: 11, createdAt: t0, answeredAt: nil, endedAt: nil,
        expiresAt: t0.addingTimeInterval(60), participants: [], you: Viewer(state: "ringing", answeredHere: false),
        autoMuteAt: 8)
}

private func payload(media: Media = .audio, isGroup: Bool = false, groupName: String? = "Fredagsbar") -> RingPayload {
    RingPayload(
        type: "call_ring", callId: 9, conversationId: 7, media: media, isGroup: isGroup,
        caller: .init(id: 11, name: "Mette", avatar: nil),
        group: isGroup ? .init(name: groupName, avatar: nil, memberCount: 5) : nil,
        expiresAt: t0.addingTimeInterval(45))
}

final class EffectApiTests: XCTestCase {
    func url(_ m: CallMachine, _ a: ApiCall, ifChanged: String? = nil) -> URLRequest? {
        m.endpoint(for: a, deviceId: "ios-1", ifChanged: ifChanged, idempotencyKey: "k").map { api.request($0) }
    }

    func testCreateCarriesConversationMediaRingAndKey() throws {
        let m = CallMachine.outgoing(conversationId: 7, media: .video, isGroup: true)
        let r = try XCTUnwrap(url(m, .create(ring: false)))
        XCTAssertEqual(r.url?.path, "/api/v1/conversations/7/calls")
        XCTAssertEqual(String(data: try XCTUnwrap(r.httpBody), encoding: .utf8), #"{"media":"video","ring":false}"#)
        XCTAssertEqual(r.value(forHTTPHeaderField: "Idempotency-Key"), "k")
    }

    func testAnswerDeclineAndPollCarryTheDeviceId() throws {
        let m = CallMachine.incoming(payload())
        XCTAssertEqual(try XCTUnwrap(url(m, .answer)).url?.path, "/api/v1/calls/9/answer")
        XCTAssertEqual(String(data: try XCTUnwrap(url(m, .decline)?.httpBody), encoding: .utf8), #"{"deviceId":"ios-1"}"#)
        let poll = try XCTUnwrap(url(m, .get, ifChanged: "s-2"))
        XCTAssertEqual(poll.url?.path, "/api/v1/calls/9")
        XCTAssertEqual(poll.url?.query?.contains("deviceId=ios-1"), true)
        XCTAssertEqual(poll.url?.query?.contains("ifChanged=s-2"), true)
    }

    func testJoinAfterCallInProgressTargetsTheRunningCall() throws {
        var m = CallMachine.outgoing(conversationId: 7, media: .video, isGroup: true)
        _ = m.handle(.startTapped(ring: true), now: t0)
        _ = m.handle(.permissionResult(.microphone, granted: true), now: t0)
        _ = m.handle(.permissionResult(.camera, granted: true), now: t0)
        XCTAssertEqual(m.handle(.apiFailed(.create(ring: true), Problem(code: "callInProgress", callId: 5)), now: t0), [.api(.join)])
        XCTAssertEqual(try XCTUnwrap(url(m, .join)).url?.path, "/api/v1/calls/5/join")
    }

    func testNoCallIdAndStatsHaveNoEndpoint() {
        let m = CallMachine.outgoing(conversationId: 7, media: .audio, isGroup: false)
        XCTAssertNil(url(m, .cancel))
        XCTAssertNil(url(m, .get))
        XCTAssertNil(url(CallMachine.incoming(payload()), .stats))
    }

    func testJoinOutcomesFeedBack() {
        let join = CallJoin(call: call(), connection: Connection(url: "wss://lk.test", token: "t"))
        guard case .created = ApiCall.create(ring: nil).event(.ok(join, state: nil)) else { return XCTFail() }
        guard case .created = ApiCall.join.event(.ok(join, state: nil)) else { return XCTFail() }
        guard case .answered = ApiCall.answer.event(.ok(join, state: nil)) else { return XCTFail() }
        guard case let .apiFailed(.answer, p) = ApiCall.answer.event(.problem(Problem(code: "callEnded", callId: nil), status: 409)),
              p?.code == "callEnded" else { return XCTFail() }
        guard case .apiFailed(.join, nil) = ApiCall.join.event(.transport) else { return XCTFail() }
        guard case .apiFailed(.create(ring: true), nil) = ApiCall.create(ring: true).event(.unauthorized) else { return XCTFail() }
    }

    func testPollOutcomesFeedBack() {
        guard case let .polled(c) = ApiCall.polled(.ok(call(id: 4), state: "s")), c.id == 4 else { return XCTFail() }
        guard case .apiFailed(.get, nil) = ApiCall.polled(.unchanged) else { return XCTFail() }
        guard case .apiFailed(.get, nil) = ApiCall.polled(.problem(Problem(code: "notFound", callId: nil), status: 404)) else { return XCTFail() }
    }

    func testCallKitShowsTheCallerOrTheGroup() {
        let direct = payload(media: .audio)
        XCTAssertEqual(direct.callKitHandle, "11")
        XCTAssertEqual(direct.callKitName, "Mette")
        XCTAssertFalse(direct.callKitVideo)
        XCTAssertTrue(payload(media: .video).callKitVideo)
        let group = payload(media: .audio, isGroup: true)
        XCTAssertEqual(group.callKitHandle, "group-7")
        XCTAssertEqual(group.callKitName, "Fredagsbar")
        XCTAssertTrue(group.callKitVideo)
        XCTAssertEqual(payload(isGroup: true, groupName: nil).callKitName, "Mette")
        XCTAssertEqual(payload(isGroup: true, groupName: "").callKitName, "Mette")
    }
}
