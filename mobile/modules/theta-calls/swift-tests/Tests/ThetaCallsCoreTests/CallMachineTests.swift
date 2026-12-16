import XCTest
@testable import ThetaCallsCore

private let t0 = Date(timeIntervalSince1970: 1_800_000_000)
private let conn = Connection(url: "wss://lk.test", token: "tok")

private func call(
    id: Int = 9, kind: Call.Kind = .direct, ringMode: Call.RingMode = .ring, state: Call.State = .ringing,
    endReason: Call.EndReason? = nil, you: Viewer = Viewer(state: "ringing", answeredHere: false),
    joined: Int = 1, autoMuteAt: Int = 8
) -> Call {
    Call(
        id: id, conversationId: 7, kind: kind, media: .audio, ringMode: ringMode, state: state,
        endReason: endReason, createdBy: 11, createdAt: t0, answeredAt: nil, endedAt: nil,
        expiresAt: t0.addingTimeInterval(60),
        participants: (0..<joined).map { Participant(userId: 100 + $0, state: "joined") },
        you: you, autoMuteAt: autoMuteAt)
}

private func join(_ c: Call = call()) -> CallJoin { CallJoin(call: c, connection: conn) }

private func payload(media: Media = .audio, isGroup: Bool = false, expiresIn: Double = 45) -> RingPayload {
    RingPayload(
        type: "call_ring", callId: 9, conversationId: 7, media: media, isGroup: isGroup,
        caller: .init(id: 11, name: "Mette", avatar: nil),
        group: isGroup ? .init(name: "Fredagsbar", avatar: nil, memberCount: 5) : nil,
        expiresAt: t0.addingTimeInterval(expiresIn))
}

private let ringingEffects: [Effect] = [
    .callKit(.outgoingConnecting), .emit(state: "ringing"),
    .start(.ringbackDelay, seconds: 0.2), .start(.ring, seconds: 60), .start(.poll, seconds: 2.0),
]

final class CallMachineTests: XCTestCase {
    /// A 1:1 audio caller, ringing, audio active, ringback playing.
    func ringingCaller() -> CallMachine {
        var m = CallMachine.outgoing(conversationId: 7, media: .audio, isGroup: false)
        _ = m.handle(.startTapped(ring: nil), now: t0)
        _ = m.handle(.permissionResult(.microphone, granted: true), now: t0)
        _ = m.handle(.created(join()), now: t0)
        _ = m.handle(.audioActivated, now: t0)
        _ = m.handle(.roomConnected, now: t0)
        XCTAssertEqual(m.handle(.timerFired(.ringbackDelay), now: t0), [.tone(.ringback)])
        return m
    }

    func activeCaller() -> CallMachine {
        var m = ringingCaller()
        _ = m.handle(.remoteJoined(userId: 12), now: t0)
        return m
    }

    /// The lobby of a running group call (5), camera off: Start joins it with the mic alone.
    func joiningLobby() -> CallMachine {
        var m = CallMachine.lobby(conversationId: 7, activeCallId: 5)
        _ = m.handle(.cameraTapped, now: t0)
        return m
    }

    /// A callee whose ring has been reported and started.
    func ringingCallee(media: Media = .audio, isGroup: Bool = false) -> CallMachine {
        var m = CallMachine.incoming(payload(media: media, isGroup: isGroup))
        _ = m.handle(.incoming(payload(media: media, isGroup: isGroup)), now: t0)
        return m
    }

    /// Review Focus 4: nothing audible or published before CallKit activates the audio session.
    func assertNothingAudibleBefore(_ events: [Event], file: StaticString = #filePath, line: UInt = #line) {
        var m = CallMachine.outgoing(conversationId: 7, media: .audio, isGroup: false)
        for e in events {
            for fx in m.handle(e, now: t0) {
                XCTAssertNotEqual(fx, .publishMic(true), "\(e)", file: file, line: line)
                XCTAssertNotEqual(fx, .tone(.ringback), "\(e)", file: file, line: line)
            }
        }
    }

    // MARK: - An outgoing 1:1 call

    func testDeniedMicMakesNoApiCall() {
        var m = CallMachine.outgoing(conversationId: 7, media: .audio, isGroup: false)
        XCTAssertEqual(m.state.phase, .preflight)
        XCTAssertEqual(m.handle(.startTapped(ring: nil), now: t0), [.requestPermission(.microphone)])
        XCTAssertEqual(m.handle(.permissionResult(.microphone, granted: false), now: t0),
                       [.permissionSheet(.microphone), .close(immediately: true)])
        XCTAssertEqual(m.state.phase, .ended)
        XCTAssertEqual(m.handle(.startTapped(ring: nil), now: t0), [])

        var v = CallMachine.outgoing(conversationId: 7, media: .video, isGroup: false)
        XCTAssertTrue(v.state.cameraOn)
        _ = v.handle(.startTapped(ring: nil), now: t0)
        XCTAssertEqual(v.handle(.permissionResult(.microphone, granted: true), now: t0), [.requestPermission(.camera)])
        // A denied camera: the sheet, and the call does not start (spec §6.1).
        XCTAssertEqual(v.handle(.permissionResult(.camera, granted: false), now: t0),
                       [.permissionSheet(.camera), .close(immediately: true)])
        XCTAssertEqual(v.state.phase, .ended)
    }

    func testAMissingCameraGoesAheadWithoutVideo() {
        var v = CallMachine.outgoing(conversationId: 7, media: .video, isGroup: false)
        _ = v.handle(.startTapped(ring: nil), now: t0)
        XCTAssertEqual(v.handle(.permissionResult(.microphone, granted: true), now: t0), [.requestPermission(.camera)])
        XCTAssertEqual(v.handle(.cameraMissing, now: t0), [.callKit(.startOutgoing), .api(.create(ring: nil))])
        XCTAssertFalse(v.state.cameraOn)
        // Only while it is asked for.
        XCTAssertEqual(v.handle(.cameraMissing, now: t0), [])
    }

    func testOutgoingCreatesConnectsAndRings() {
        var m = CallMachine.outgoing(conversationId: 7, media: .audio, isGroup: false)
        _ = m.handle(.startTapped(ring: nil), now: t0)
        XCTAssertEqual(m.handle(.permissionResult(.microphone, granted: true), now: t0),
                       [.callKit(.startOutgoing), .api(.create(ring: nil))])
        XCTAssertEqual(m.state.phase, .connecting)
        XCTAssertEqual(m.state.status, .connecting)
        XCTAssertEqual(m.handle(.created(join()), now: t0), [.connect(url: "wss://lk.test", token: "tok")])
        XCTAssertEqual(m.state.callId, 9)
        XCTAssertEqual(m.handle(.roomConnected, now: t0), ringingEffects)
        XCTAssertEqual(m.state.phase, .ringing)
        XCTAssertEqual(m.state.status, .ringing)
    }

    func testRingbackWaitsForAudioActivation() {
        // The delay fires first: the ringback waits for the audio session.
        var m = CallMachine.outgoing(conversationId: 7, media: .audio, isGroup: false)
        _ = m.handle(.startTapped(ring: nil), now: t0)
        _ = m.handle(.permissionResult(.microphone, granted: true), now: t0)
        _ = m.handle(.created(join()), now: t0)
        XCTAssertEqual(m.handle(.roomConnected, now: t0), ringingEffects)
        XCTAssertEqual(m.handle(.timerFired(.ringbackDelay), now: t0), [])
        XCTAssertEqual(m.handle(.audioActivated, now: t0), [.publishMic(true), .publishCamera(false), .tone(.ringback)])

        // The audio first: the ringback waits for the delay.
        var a = CallMachine.outgoing(conversationId: 7, media: .audio, isGroup: false)
        _ = a.handle(.startTapped(ring: nil), now: t0)
        _ = a.handle(.permissionResult(.microphone, granted: true), now: t0)
        XCTAssertEqual(a.handle(.audioActivated, now: t0), [])
        _ = a.handle(.created(join()), now: t0)
        XCTAssertEqual(a.handle(.roomConnected, now: t0), [.publishMic(true), .publishCamera(false)] + ringingEffects)
        XCTAssertEqual(a.handle(.timerFired(.ringbackDelay), now: t0), [.tone(.ringback)])

        assertNothingAudibleBefore([
            .startTapped(ring: nil), .permissionResult(.microphone, granted: true), .created(join()),
            .roomConnected, .timerFired(.ringbackDelay), .remoteJoined(userId: 12), .micTapped, .micTapped,
        ])
    }

    func testAnswerArrivesAsParticipant() {
        var m = ringingCaller()
        let later = t0.addingTimeInterval(7)
        XCTAssertEqual(m.handle(.remoteJoined(userId: 12), now: later),
                       [.cancel(.ring), .cancel(.poll), .tone(nil), .callKit(.outgoingConnected), .emit(state: "active")])
        XCTAssertEqual(m.state.phase, .active)
        XCTAssertNil(m.state.status)
        XCTAssertEqual(m.state.connectedAt, later)
        XCTAssertEqual(m.state.remotes, [12])
        XCTAssertEqual(m.handle(.timerFired(.ring), now: later), [], "a cancelled timer firing late is ignored")
    }

    // MARK: - Signals and the poll fallback

    func testEachSignalMapsAndHolds() {
        let cases: [(String, StatusKey, CallKitEnd)] = [
            ("declined", .ended, .remoteEnded), ("expired", .noAnswer, .unanswered), ("cancelled", .ended, .remoteEnded),
        ]
        for (signal, status, reason) in cases {
            var m = ringingCaller()
            XCTAssertEqual(m.handle(.signal(signal), now: t0), [
                .cancel(.ring), .cancel(.poll), .tone(nil), .disconnect, .vibrate, .tone(.end), .start(.hold, seconds: 1.5),
            ], signal)
            XCTAssertEqual(m.state.phase, .ending, signal)
            XCTAssertEqual(m.state.status, status, signal)
            // CallKit hears of the end only after the hold, so the end tone is not silenced.
            XCTAssertEqual(m.handle(.timerFired(.hold), now: t0),
                           [.callKit(.ended(reason)), .close(immediately: false), .emit(state: "ended")], signal)
            XCTAssertEqual(m.state.phase, .ended, signal)
            XCTAssertTrue(m.timers.isEmpty, signal)
        }

        var b = ringingCaller()
        XCTAssertEqual(b.handle(.signal("busy"), now: t0), [
            .cancel(.ring), .cancel(.poll), .tone(nil), .disconnect, .tone(.busy), .start(.busyReset, seconds: 4.0),
        ])
        XCTAssertEqual(b.state.status, .busy)
        XCTAssertEqual(b.handle(.timerFired(.hold), now: t0), [], "busy has one 4 s hold")
        XCTAssertEqual(b.handle(.timerFired(.busyReset), now: t0),
                       [.tone(nil), .callKit(.ended(.remoteEnded)), .close(immediately: false), .emit(state: "ended")])
        XCTAssertTrue(b.timers.isEmpty)

        var x = ringingCaller()
        XCTAssertEqual(x.handle(.signal("nonsense"), now: t0), [])
        XCTAssertEqual(x.state.phase, .ringing)
    }

    func testBackgroundEndsAtOnce() {
        var m = ringingCaller()
        XCTAssertEqual(m.handle(.appActive(false), now: t0), [])
        XCTAssertEqual(m.handle(.signal("declined"), now: t0), [
            .cancel(.ring), .cancel(.poll), .tone(nil), .disconnect,
            .vibrate, .callKit(.ended(.remoteEnded)), .close(immediately: true), .emit(state: "ended"),
        ])
        XCTAssertEqual(m.state.phase, .ended)

        var busy = ringingCaller()
        _ = busy.handle(.appActive(false), now: t0)
        XCTAssertEqual(busy.handle(.signal("busy"), now: t0), [
            .cancel(.ring), .cancel(.poll), .tone(nil), .disconnect,
            .callKit(.ended(.remoteEnded)), .close(immediately: true), .emit(state: "ended"),
        ])

        var back = ringingCaller()
        _ = back.handle(.appActive(false), now: t0)
        _ = back.handle(.appActive(true), now: t0)
        XCTAssertEqual(back.handle(.signal("declined"), now: t0).last, .start(.hold, seconds: 1.5))
    }

    func testPollFallbackEnds() {
        var m = ringingCaller()
        XCTAssertEqual(m.handle(.timerFired(.poll), now: t0), [.api(.get)])
        XCTAssertEqual(m.handle(.polled(call()), now: t0), [.start(.poll, seconds: 2.0)])
        XCTAssertEqual(m.handle(.timerFired(.poll), now: t0), [.api(.get)])
        XCTAssertEqual(m.handle(.apiFailed(.get, nil), now: t0), [.start(.poll, seconds: 2.0)], "an unchanged or failed poll polls again")
        _ = m.handle(.timerFired(.poll), now: t0)
        XCTAssertEqual(m.handle(.polled(call(state: .ended, endReason: .declined)), now: t0), [
            .cancel(.ring), .tone(nil), .disconnect, .vibrate, .tone(.end), .start(.hold, seconds: 1.5),
        ])
        XCTAssertEqual(m.handle(.timerFired(.hold), now: t0),
                       [.callKit(.ended(.remoteEnded)), .close(immediately: false), .emit(state: "ended")])

        let cases: [(Call.EndReason?, StatusKey, CallKitEnd)] = [
            (.busy, .busy, .remoteEnded), (.unanswered, .noAnswer, .unanswered), (.missed, .noAnswer, .unanswered),
            (.failed, .failed, .failed), (.cancelled, .ended, .remoteEnded), (.completed, .ended, .remoteEnded), (nil, .ended, .remoteEnded),
        ]
        for (reason, status, end) in cases {
            var c = ringingCaller()
            _ = c.handle(.timerFired(.poll), now: t0)
            _ = c.handle(.polled(call(state: .ended, endReason: reason)), now: t0)
            XCTAssertEqual(c.state.status, status, "\(String(describing: reason))")
            XCTAssertEqual(c.state.phase, .ending)
            let fx = c.handle(.timerFired(reason == .busy ? .busyReset : .hold), now: t0)
            XCTAssertTrue(fx.contains(.callKit(.ended(end))), "\(String(describing: reason)) \(fx)")
            XCTAssertEqual(c.state.phase, .ended)
        }
    }

    func testRingTimeoutCancelsAsNoAnswer() {
        var m = ringingCaller()
        XCTAssertEqual(m.handle(.timerFired(.ring), now: t0), [
            .api(.cancel), .cancel(.poll), .tone(nil), .disconnect, .vibrate, .tone(.end), .start(.hold, seconds: 1.5),
        ])
        XCTAssertEqual(m.state.status, .noAnswer)
        XCTAssertEqual(m.handle(.timerFired(.hold), now: t0),
                       [.callKit(.ended(.unanswered)), .close(immediately: false), .emit(state: "ended")])
    }

    func testBusyDecidedInsideCreate() {
        var m = CallMachine.outgoing(conversationId: 7, media: .audio, isGroup: false)
        _ = m.handle(.startTapped(ring: nil), now: t0)
        _ = m.handle(.permissionResult(.microphone, granted: true), now: t0)
        _ = m.handle(.audioActivated, now: t0)
        let busy = CallJoin(call: call(state: .ended, endReason: .busy), connection: nil)
        XCTAssertEqual(m.handle(.created(busy), now: t0), [.tone(.busy), .start(.busyReset, seconds: 4.0)])
        XCTAssertEqual(m.state.status, .busy)
        XCTAssertEqual(m.handle(.timerFired(.busyReset), now: t0),
                       [.tone(nil), .callKit(.ended(.remoteEnded)), .close(immediately: false)], "nothing was emitted, so no ended")

        // Before the audio session: CallKit has not heard of the end, so the session still comes, and the tone with it.
        var q = CallMachine.outgoing(conversationId: 7, media: .audio, isGroup: false)
        _ = q.handle(.startTapped(ring: nil), now: t0)
        _ = q.handle(.permissionResult(.microphone, granted: true), now: t0)
        XCTAssertEqual(q.handle(.created(busy), now: t0), [.start(.busyReset, seconds: 4.0)])
        XCTAssertEqual(q.handle(.audioActivated, now: t0), [.tone(.busy)])
        XCTAssertEqual(q.handle(.timerFired(.busyReset), now: t0),
                       [.tone(nil), .callKit(.ended(.remoteEnded)), .close(immediately: false)])

        // No audio session within the 4 s: it ends anyway.
        var n = CallMachine.outgoing(conversationId: 7, media: .audio, isGroup: false)
        _ = n.handle(.startTapped(ring: nil), now: t0)
        _ = n.handle(.permissionResult(.microphone, granted: true), now: t0)
        _ = n.handle(.created(busy), now: t0)
        XCTAssertEqual(n.handle(.timerFired(.busyReset), now: t0), [.callKit(.ended(.remoteEnded)), .close(immediately: false)])
        XCTAssertEqual(n.handle(.audioActivated, now: t0), [])
    }

    func testCreateFailureFails() {
        var m = CallMachine.outgoing(conversationId: 7, media: .audio, isGroup: false)
        _ = m.handle(.startTapped(ring: nil), now: t0)
        _ = m.handle(.permissionResult(.microphone, granted: true), now: t0)
        XCTAssertEqual(m.handle(.apiFailed(.create(ring: nil), Problem(code: "alreadyInCall", callId: nil)), now: t0),
                       [.start(.hold, seconds: 1.5)])
        XCTAssertEqual(m.state.status, .failed)
        XCTAssertEqual(m.handle(.timerFired(.hold), now: t0), [.callKit(.ended(.failed)), .close(immediately: false)])
    }

    // MARK: - An incoming call (callee)

    func testIncomingRings() {
        var m = CallMachine.incoming(payload())
        XCTAssertEqual(m.state.phase, .incoming)
        XCTAssertEqual(m.state.status, .voiceCallIncoming)
        XCTAssertEqual(m.state.role, .callee)
        XCTAssertEqual(m.state.callId, 9)
        XCTAssertEqual(m.handle(.incoming(payload()), now: t0),
                       [.start(.poll, seconds: 1.0), .start(.ring, seconds: 45), .emit(state: "ringing")])
        XCTAssertEqual(CallMachine.incoming(payload(media: .video)).state.status, .videoCallIncoming)
        XCTAssertEqual(CallMachine.incoming(payload(media: .audio, isGroup: true)).state.status, .videoCallIncoming)
    }

    func testMicWaitsForAudioActivation() {
        // The room first, then CallKit's audio session.
        var m = ringingCallee(media: .video)
        XCTAssertEqual(m.handle(.answerTapped(withVideo: true), now: t0),
                       [.cancel(.ring), .cancel(.poll), .api(.answer), .start(.answerAction, seconds: 5.0)])
        XCTAssertEqual(m.state.phase, .accepting)
        XCTAssertEqual(m.handle(.answered(join(call(joined: 2))), now: t0),
                       [.cancel(.answerAction), .callKit(.answerFulfilled), .connect(url: "wss://lk.test", token: "tok")])
        XCTAssertEqual(m.handle(.roomConnected, now: t0), [])
        XCTAssertEqual(m.state.phase, .connecting)
        let later = t0.addingTimeInterval(3)
        XCTAssertEqual(m.handle(.audioActivated, now: later), [.publishMic(true), .publishCamera(true), .emit(state: "active")])
        XCTAssertEqual(m.state.phase, .active)
        XCTAssertEqual(m.state.connectedAt, later)

        // The audio session first, then the room; answered without video.
        var a = ringingCallee(media: .video)
        _ = a.handle(.answerTapped(withVideo: false), now: t0)
        _ = a.handle(.answered(join(call(joined: 2))), now: t0)
        XCTAssertEqual(a.handle(.audioActivated, now: t0), [])
        XCTAssertEqual(a.handle(.roomConnected, now: t0), [.publishMic(true), .publishCamera(false), .emit(state: "active")])
    }

    // MARK: - No microphone, or one denied after a lock-screen answer (F13)

    func testMissingMicDialsListenOnly() {
        var m = CallMachine.outgoing(conversationId: 7, media: .audio, isGroup: false)
        _ = m.handle(.startTapped(ring: nil), now: t0)
        XCTAssertEqual(m.handle(.microphoneMissing, now: t0), [.callKit(.startOutgoing), .api(.create(ring: nil))])
        XCTAssertFalse(m.state.micAvailable)
        XCTAssertFalse(m.state.micOn)
        // Not unmuted by the auto-mute rule, nor by a tap.
        _ = m.handle(.created(join(call(joined: 1))), now: t0)
        XCTAssertFalse(m.state.micOn)
        XCTAssertEqual(m.handle(.micTapped, now: t0), [])
        _ = m.handle(.audioActivated, now: t0)
        XCTAssertEqual(m.handle(.roomConnected, now: t0).filter { if case .publishMic = $0 { return true } else { return false } },
                       [.publishMic(false)])

        // A video call without a microphone still asks for the camera.
        var v = CallMachine.outgoing(conversationId: 7, media: .video, isGroup: false)
        _ = v.handle(.startTapped(ring: nil), now: t0)
        XCTAssertEqual(v.handle(.microphoneMissing, now: t0), [.requestPermission(.camera)])
    }

    func testMissingMicWhileAnsweringIsListenOnly() {
        var m = ringingCallee()
        XCTAssertEqual(m.handle(.microphoneMissing, now: t0), [])
        XCTAssertFalse(m.state.micAvailable)
        _ = m.handle(.answerTapped(withVideo: false), now: t0)
        _ = m.handle(.answered(join(call(joined: 1))), now: t0)
        _ = m.handle(.roomConnected, now: t0)
        XCTAssertEqual(m.handle(.audioActivated, now: t0), [.publishMic(false), .publishCamera(false), .emit(state: "active")])
    }

    func testMicDeniedAfterALockScreenAnswerMutesAndShowsTheSheet() {
        var m = ringingCallee()
        _ = m.handle(.answerTapped(withVideo: false), now: t0)
        _ = m.handle(.answered(join(call(joined: 1))), now: t0)
        _ = m.handle(.roomConnected, now: t0)
        _ = m.handle(.audioActivated, now: t0)
        XCTAssertTrue(m.state.micOn)
        XCTAssertEqual(m.handle(.permissionResult(.microphone, granted: false), now: t0),
                       [.publishMic(false), .permissionSheet(.microphone)])
        XCTAssertFalse(m.state.micOn)
        XCTAssertEqual(m.state.phase, .active)
        // A denial before the mic went out: muted, nothing to unpublish.
        var e = ringingCallee()
        _ = e.handle(.answerTapped(withVideo: false), now: t0)
        XCTAssertEqual(e.handle(.permissionResult(.microphone, granted: false), now: t0), [.permissionSheet(.microphone)])
        XCTAssertFalse(e.state.micOn)
    }

    func testMicGrantedAfterALockScreenAnswerPublishesAgain() {
        var m = ringingCallee()
        _ = m.handle(.answerTapped(withVideo: false), now: t0)
        _ = m.handle(.answered(join(call(joined: 1))), now: t0)
        // Before the mic went out: nothing to redo.
        XCTAssertEqual(m.handle(.permissionResult(.microphone, granted: true), now: t0), [])
        _ = m.handle(.roomConnected, now: t0)
        _ = m.handle(.audioActivated, now: t0)
        XCTAssertEqual(m.handle(.permissionResult(.microphone, granted: true), now: t0), [.publishMic(true)])
        // Ended: nothing.
        _ = m.handle(.hangUpTapped, now: t0)
        XCTAssertEqual(m.handle(.permissionResult(.microphone, granted: false), now: t0), [])
    }

    func testMicDeniedBeforeActivationNeverPublishesTheMic() {
        // The glue feeds a known denial before `.audioActivated`: the first publish is off.
        var m = ringingCallee()
        _ = m.handle(.answerTapped(withVideo: false), now: t0)
        _ = m.handle(.answered(join(call(joined: 1))), now: t0)
        XCTAssertEqual(m.handle(.permissionResult(.microphone, granted: false), now: t0), [.permissionSheet(.microphone)])
        XCTAssertEqual(m.handle(.roomConnected, now: t0), [])
        XCTAssertEqual(m.handle(.audioActivated, now: t0), [.publishMic(false), .publishCamera(false), .emit(state: "active")])
    }

    func testACameraResultInCallIsNotAboutTheMic() {
        var m = ringingCallee()
        _ = m.handle(.answerTapped(withVideo: false), now: t0)
        _ = m.handle(.answered(join(call(joined: 1))), now: t0)
        _ = m.handle(.roomConnected, now: t0)
        _ = m.handle(.audioActivated, now: t0)
        XCTAssertEqual(m.handle(.permissionResult(.camera, granted: false), now: t0), [])
        XCTAssertTrue(m.state.micOn)
    }

    func testAGrantAfterAnInCallDenialTurnsTheMicBackOn() {
        var m = ringingCallee()
        _ = m.handle(.answerTapped(withVideo: false), now: t0)
        _ = m.handle(.answered(join(call(joined: 1))), now: t0)
        _ = m.handle(.roomConnected, now: t0)
        _ = m.handle(.audioActivated, now: t0)
        _ = m.handle(.permissionResult(.microphone, granted: false), now: t0)
        XCTAssertEqual(m.handle(.permissionResult(.microphone, granted: true), now: t0), [.publishMic(true)])
        XCTAssertTrue(m.state.micOn)

        // Muted by the person before the denial: it stays off.
        var q = ringingCallee()
        _ = q.handle(.answerTapped(withVideo: false), now: t0)
        _ = q.handle(.answered(join(call(joined: 1))), now: t0)
        _ = q.handle(.roomConnected, now: t0)
        _ = q.handle(.audioActivated, now: t0)
        _ = q.handle(.micTapped, now: t0)
        XCTAssertEqual(q.handle(.permissionResult(.microphone, granted: false), now: t0), [.permissionSheet(.microphone)])
        XCTAssertEqual(q.handle(.permissionResult(.microphone, granted: true), now: t0), [])
        XCTAssertFalse(q.state.micOn)
    }

    func testAnswerFailures() {
        let cases: [(Problem?, CallKitEnd, StatusKey)] = [
            (Problem(code: "callAlreadyAnswered", callId: nil), .answeredElsewhere, .answeredElsewhere),
            (Problem(code: "callEnded", callId: nil), .remoteEnded, .ended),
            (Problem(code: "notFound", callId: nil), .remoteEnded, .ended),
            (nil, .remoteEnded, .ended),
        ]
        for (problem, end, status) in cases {
            var m = ringingCallee()
            _ = m.handle(.answerTapped(withVideo: false), now: t0)
            XCTAssertEqual(m.handle(.apiFailed(.answer, problem), now: t0), [
                .cancel(.answerAction), .callKit(.answerFailed), .callKit(.ended(end)), .close(immediately: true), .emit(state: "ended"),
            ], "\(String(describing: problem))")
            XCTAssertEqual(m.state.phase, .ended)
            XCTAssertEqual(m.state.status, status)
        }

        // R9: no answer within 5 s.
        var t = ringingCallee()
        _ = t.handle(.answerTapped(withVideo: false), now: t0)
        XCTAssertEqual(t.handle(.timerFired(.answerAction), now: t0), [
            .callKit(.answerFailed), .callKit(.ended(.failed)), .close(immediately: true), .emit(state: "ended"),
        ])
        XCTAssertEqual(t.handle(.answered(join()), now: t0), [], "a late answer is ignored")
    }

    func testAnsweredElsewhereEndsAtOnce() {
        var m = ringingCallee()
        XCTAssertEqual(m.handle(.timerFired(.poll), now: t0), [.api(.get)])
        XCTAssertEqual(m.handle(.polled(call()), now: t0), [.start(.poll, seconds: 1.0)])
        _ = m.handle(.timerFired(.poll), now: t0)
        let elsewhere = call(you: Viewer(state: "joined", answeredHere: false))
        XCTAssertEqual(m.handle(.polled(elsewhere), now: t0),
                       [.cancel(.ring), .callKit(.ended(.answeredElsewhere)), .close(immediately: true), .emit(state: "ended")])
        XCTAssertEqual(m.state.status, .answeredElsewhere)
        XCTAssertEqual(m.state.phase, .ended)
    }

    func testDeclinedElsewhere() {
        var m = ringingCallee()
        _ = m.handle(.timerFired(.poll), now: t0)
        XCTAssertEqual(m.handle(.polled(call(you: Viewer(state: "declined", answeredHere: false))), now: t0),
                       [.cancel(.ring), .callKit(.ended(.declinedElsewhere)), .close(immediately: true), .emit(state: "ended")])
        XCTAssertEqual(m.state.status, .declinedElsewhere)
    }

    func testCancelledByCaller() {
        var m = ringingCallee()
        _ = m.handle(.timerFired(.poll), now: t0)
        XCTAssertEqual(m.handle(.polled(call(state: .ended, endReason: .cancelled)), now: t0),
                       [.cancel(.ring), .callKit(.ended(.remoteEnded)), .close(immediately: true), .emit(state: "ended")])

        // The local ring timer stops it even when no poll gets through.
        var r = ringingCallee()
        XCTAssertEqual(r.handle(.timerFired(.ring), now: t0),
                       [.cancel(.poll), .callKit(.ended(.unanswered)), .close(immediately: true), .emit(state: "ended")])
    }

    func testMissedEndsUnanswered() {
        var m = ringingCallee()
        _ = m.handle(.timerFired(.poll), now: t0)
        XCTAssertEqual(m.handle(.polled(call(you: Viewer(state: "missed", answeredHere: false))), now: t0),
                       [.cancel(.ring), .callKit(.ended(.unanswered)), .close(immediately: true), .emit(state: "ended")])
    }

    func testHangUpWhileAcceptingFailsTheAnswer() {
        var m = ringingCallee()
        _ = m.handle(.answerTapped(withVideo: false), now: t0)
        XCTAssertEqual(m.handle(.hangUpTapped, now: t0), [
            .callKit(.answerFailed), .api(.decline), .cancel(.answerAction),
            .callKit(.ended(.remoteEnded)), .close(immediately: true), .emit(state: "ended"),
        ])
        XCTAssertEqual(m.state.phase, .ended)
        XCTAssertTrue(m.timers.isEmpty)
        XCTAssertEqual(m.handle(.answered(join()), now: t0), [], "a late answer is ignored")
        XCTAssertEqual(m.handle(.timerFired(.answerAction), now: t0), [])
    }

    func testDeclineTapped() {
        var m = ringingCallee()
        XCTAssertEqual(m.handle(.declineTapped, now: t0), [
            .api(.decline), .cancel(.ring), .cancel(.poll), .callKit(.ended(.remoteEnded)), .close(immediately: true), .emit(state: "ended"),
        ])
        XCTAssertEqual(m.state.phase, .ended)
    }

    // MARK: - Auto-mute and media toggles

    func testAutoMutesAtEight() {
        var m = ringingCallee(isGroup: true)
        _ = m.handle(.answerTapped(withVideo: false), now: t0)
        _ = m.handle(.answered(join(call(kind: .group, joined: 8))), now: t0)
        XCTAssertFalse(m.state.micOn)
        _ = m.handle(.audioActivated, now: t0)
        XCTAssertEqual(m.handle(.roomConnected, now: t0), [.publishMic(false), .publishCamera(false), .emit(state: "active")])

        var seven = ringingCallee(isGroup: true)
        _ = seven.handle(.answerTapped(withVideo: false), now: t0)
        _ = seven.handle(.answered(join(call(kind: .group, joined: 7))), now: t0)
        XCTAssertTrue(seven.state.micOn)

        // Joining, mic touched first: the person's own choice stands.
        var j = joiningLobby()
        _ = j.handle(.micTapped, now: t0)
        _ = j.handle(.micTapped, now: t0)
        XCTAssertTrue(j.state.micTouched)
        _ = j.handle(.startTapped(ring: nil), now: t0)
        _ = j.handle(.permissionResult(.microphone, granted: true), now: t0)
        _ = j.handle(.created(join(call(id: 5, kind: .group, joined: 8))), now: t0)
        XCTAssertTrue(j.state.micOn)

        var k = joiningLobby()
        _ = k.handle(.startTapped(ring: nil), now: t0)
        _ = k.handle(.permissionResult(.microphone, granted: true), now: t0)
        _ = k.handle(.created(join(call(id: 5, kind: .group, joined: 8))), now: t0)
        XCTAssertFalse(k.state.micOn)
    }

    func testMediaTogglesPublishOnlyOnceLive() {
        var m = CallMachine.outgoing(conversationId: 7, media: .audio, isGroup: false)
        _ = m.handle(.startTapped(ring: nil), now: t0)
        _ = m.handle(.permissionResult(.microphone, granted: true), now: t0)
        _ = m.handle(.created(join()), now: t0)
        _ = m.handle(.roomConnected, now: t0)
        XCTAssertEqual(m.handle(.micTapped, now: t0), [], "no audio session yet")
        XCTAssertFalse(m.state.micOn)
        XCTAssertTrue(m.state.micTouched)
        XCTAssertEqual(m.handle(.audioActivated, now: t0), [.publishMic(false), .publishCamera(false)])
        XCTAssertEqual(m.handle(.micTapped, now: t0), [.publishMic(true)])
        XCTAssertEqual(m.handle(.cameraTapped, now: t0), [.publishCamera(true)])
        XCTAssertTrue(m.state.cameraOn)
    }

    // MARK: - Reconnecting and disconnects

    func testReconnecting() {
        var m = activeCaller()
        XCTAssertEqual(m.handle(.reconnecting, now: t0), [])
        XCTAssertEqual(m.state.phase, .reconnecting)
        XCTAssertEqual(m.state.status, .reconnecting)
        XCTAssertEqual(m.handle(.reconnected, now: t0), [])
        XCTAssertEqual(m.state.phase, .active)
        XCTAssertNil(m.state.status)
    }

    /// A full reconnect drops every remote and brings them back (LiveKit's `cleanUp(isFullReconnect:)`):
    /// a 1:1 call goes on.
    func testRemoteLeftWhileReconnectingDoesNotEndAOneToOneCall() {
        var m = activeCaller()
        _ = m.handle(.reconnecting, now: t0)
        XCTAssertEqual(m.handle(.remoteLeft(userId: 12), now: t0), [])
        XCTAssertEqual(m.state.phase, .reconnecting)
        _ = m.handle(.remoteJoined(userId: 12), now: t0)
        XCTAssertEqual(m.handle(.reconnected, now: t0), [])
        XCTAssertEqual(m.state.phase, .active)
        XCTAssertEqual(m.state.remotes, [12])
    }

    func testAnswerDuringReconnectActivates() {
        var m = ringingCaller()
        _ = m.handle(.reconnecting, now: t0)
        XCTAssertEqual(m.handle(.remoteJoined(userId: 12), now: t0), [])
        XCTAssertEqual(m.handle(.reconnected, now: t0),
                       [.cancel(.ring), .cancel(.poll), .tone(nil), .callKit(.outgoingConnected), .emit(state: "active")])
        XCTAssertEqual(m.state.phase, .active)

        var r = ringingCaller()
        _ = r.handle(.reconnecting, now: t0)
        _ = r.handle(.reconnected, now: t0)
        XCTAssertEqual(r.state.phase, .ringing)
        XCTAssertEqual(r.state.status, .ringing)
    }

    func testOneToOneDisconnectFails() {
        var m = activeCaller()
        // The dead room still goes through teardown: its leave and, for a call that was live, its stats.
        XCTAssertEqual(m.handle(.disconnected(byUser: false), now: t0),
                       [.disconnect, .api(.stats), .start(.hold, seconds: 1.5)])
        XCTAssertEqual(m.state.status, .failed)
        XCTAssertEqual(m.state.phase, .ending)
        XCTAssertEqual(m.handle(.timerFired(.hold), now: t0),
                       [.callKit(.ended(.failed)), .close(immediately: false), .emit(state: "ended")])

        var own = activeCaller()
        XCTAssertEqual(own.handle(.disconnected(byUser: true), now: t0), [])
    }

    /// The server deleted the room (the call ended there): an end, not a failure (the web's ROOM_DELETED).
    func testRoomDeletedEndsTheCall() {
        var m = activeCaller()
        XCTAssertEqual(m.handle(.roomDeleted, now: t0), [
            .disconnect, .api(.stats), .vibrate, .tone(.end), .start(.hold, seconds: 1.5),
        ])
        XCTAssertEqual(m.state.status, .ended)
        XCTAssertEqual(m.handle(.timerFired(.hold), now: t0),
                       [.callKit(.ended(.remoteEnded)), .close(immediately: false), .emit(state: "ended")])

        // Not yet answered: no end tone.
        var r = ringingCaller()
        XCTAssertEqual(r.handle(.roomDeleted, now: t0),
                       [.cancel(.ring), .cancel(.poll), .tone(nil), .disconnect, .start(.hold, seconds: 1.5)])
        XCTAssertEqual(r.state.status, .ended)

        // A group call ends too, never back to the lobby's "connection lost".
        var g = CallMachine.lobby(conversationId: 7, activeCallId: 5)
        _ = g.handle(.cameraTapped, now: t0)
        _ = g.handle(.startTapped(ring: nil), now: t0)
        _ = g.handle(.permissionResult(.microphone, granted: true), now: t0)
        _ = g.handle(.created(join(call(id: 5, kind: .group))), now: t0)
        _ = g.handle(.roomConnected, now: t0)
        XCTAssertEqual(g.handle(.roomDeleted, now: t0), [.disconnect, .api(.stats), .start(.hold, seconds: 1.5)])
        XCTAssertEqual(g.state.phase, .ending)
        XCTAssertEqual(g.state.status, .ended)
        XCTAssertEqual(g.handle(.timerFired(.hold), now: t0),
                       [.callKit(.ended(.remoteEnded)), .close(immediately: false), .emit(state: "ended")])
    }

    func testRemoteLeavesOneToOne() {
        var m = activeCaller()
        XCTAssertEqual(m.handle(.remoteLeft(userId: 12), now: t0), [
            .disconnect, .api(.stats), .vibrate, .tone(.end), .start(.hold, seconds: 1.5),
        ])
        XCTAssertEqual(m.state.status, .ended)
    }

    func testGroupDisconnectReturnsToLobby() {
        var m = joiningLobby()
        XCTAssertEqual(m.joinCallId, 5)
        XCTAssertEqual(m.handle(.startTapped(ring: nil), now: t0), [.requestPermission(.microphone)])
        XCTAssertEqual(m.handle(.permissionResult(.microphone, granted: true), now: t0), [.callKit(.startOutgoing), .api(.join)])
        _ = m.handle(.created(join(call(id: 5, kind: .group, joined: 8))), now: t0)
        XCTAssertFalse(m.state.micOn, "auto-muted at eight")
        _ = m.handle(.audioActivated, now: t0)
        XCTAssertEqual(m.handle(.roomConnected, now: t0),
                       [.publishMic(false), .publishCamera(false), .callKit(.outgoingConnected), .emit(state: "active")])
        _ = m.handle(.remoteJoined(userId: 101), now: t0)
        XCTAssertNil(m.state.connectedAt, "a group call shows no timer")
        XCTAssertEqual(m.handle(.remoteLeft(userId: 101), now: t0), [], "one person leaving a group is not an end")

        _ = m.handle(.remoteJoined(userId: 102), now: t0)
        // The dead room is torn down (its stats sent), CallKit hears the end, JS that the call is over.
        XCTAssertEqual(m.handle(.disconnected(byUser: false), now: t0),
                       [.disconnect, .api(.stats), .callKit(.ended(.failed)), .emit(state: "ended")])
        XCTAssertEqual(m.state.phase, .lobby)
        XCTAssertFalse(m.blocksRing, "a lobby is not a call (R8): a ring may come in")
        XCTAssertNil(m.state.status)
        XCTAssertEqual(m.state.callId, 5)
        XCTAssertEqual(m.state.remotes, [])

        XCTAssertFalse(m.state.audioActive, "CallKit ended the call: its audio session is gone")
        _ = m.handle(.startTapped(ring: nil), now: t0)
        XCTAssertEqual(m.handle(.permissionResult(.microphone, granted: true), now: t0), [.callKit(.startOutgoing), .api(.join)])
        _ = m.handle(.created(join(call(id: 5, kind: .group, joined: 3))), now: t0)
        XCTAssertTrue(m.state.micOn, "fewer than eight now: auto-mute lifts")
        XCTAssertEqual(m.handle(.roomConnected, now: t0), [.callKit(.outgoingConnected), .emit(state: "active")],
                       "no mic before the new call's audio session (Review Focus 4)")
        XCTAssertEqual(m.handle(.audioActivated, now: t0), [.publishMic(true), .publishCamera(false)])

        // Closing the lobby after a lost connection: CallKit already heard the end.
        var l = joiningLobby()
        _ = l.handle(.startTapped(ring: nil), now: t0)
        _ = l.handle(.permissionResult(.microphone, granted: true), now: t0)
        _ = l.handle(.created(join(call(id: 5, kind: .group))), now: t0)
        _ = l.handle(.roomConnected, now: t0)
        _ = l.handle(.disconnected(byUser: false), now: t0)
        XCTAssertEqual(l.handle(.hangUpTapped, now: t0), [.close(immediately: true)], "JS already heard the end")
    }

    // MARK: - End causes (the stats' endCause)

    func testEndCauses() {
        var lost = activeCaller()
        _ = lost.handle(.disconnected(byUser: false), now: t0)
        XCTAssertEqual(lost.endCause, .failed)

        var hung = activeCaller()
        XCTAssertNil(hung.endCause)
        _ = hung.handle(.hangUpTapped, now: t0)
        XCTAssertEqual(hung.endCause, .hungUp)

        var left = activeCaller()
        _ = left.handle(.remoteLeft(userId: 12), now: t0)
        XCTAssertEqual(left.endCause, .remoteEnded)

        var unanswered = ringingCaller()
        _ = unanswered.handle(.timerFired(.ring), now: t0)
        XCTAssertEqual(unanswered.endCause, .unanswered)

        var declined = ringingCallee()
        _ = declined.handle(.declineTapped, now: t0)
        XCTAssertEqual(declined.endCause, .hungUp)

        var elsewhere = ringingCallee()
        _ = elsewhere.handle(.polled(call(you: Viewer(state: "joined", answeredHere: false))), now: t0)
        XCTAssertEqual(elsewhere.endCause, .answeredElsewhere)

        // A group's lost room fails; the next Start clears it.
        var g = joiningLobby()
        _ = g.handle(.startTapped(ring: nil), now: t0)
        _ = g.handle(.permissionResult(.microphone, granted: true), now: t0)
        _ = g.handle(.created(join(call(id: 5, kind: .group))), now: t0)
        _ = g.handle(.roomConnected, now: t0)
        _ = g.handle(.disconnected(byUser: false), now: t0)
        XCTAssertEqual(g.endCause, .failed)
        _ = g.handle(.startTapped(ring: nil), now: t0)
        XCTAssertNil(g.endCause)
    }

    // MARK: - Hanging up

    func testLocalHangUpClosesAtOnce() {
        var ringing = ringingCaller()
        XCTAssertEqual(ringing.handle(.hangUpTapped, now: t0), [
            .api(.cancel), .cancel(.ring), .cancel(.poll), .tone(nil), .disconnect,
            .callKit(.ended(.remoteEnded)), .close(immediately: true), .emit(state: "ended"),
        ])
        XCTAssertEqual(ringing.state.phase, .ended)

        var active = activeCaller()
        XCTAssertEqual(active.handle(.hangUpTapped, now: t0),
                       [.disconnect, .api(.stats), .callKit(.ended(.remoteEnded)), .close(immediately: true), .emit(state: "ended")])
        XCTAssertEqual(active.state.phase, .ended)
        XCTAssertEqual(active.handle(.hangUpTapped, now: t0), [])
    }

    func testHangUpDuringTheHoldClosesAtOnce() {
        var m = ringingCaller()
        _ = m.handle(.signal("expired"), now: t0)
        XCTAssertEqual(m.handle(.hangUpTapped, now: t0), [
            .tone(nil), .cancel(.hold), .callKit(.ended(.unanswered)), .close(immediately: true), .emit(state: "ended"),
        ])
        XCTAssertEqual(m.state.phase, .ended)
        XCTAssertTrue(m.timers.isEmpty)
        XCTAssertEqual(m.handle(.timerFired(.hold), now: t0), [])

        var b = ringingCaller()
        _ = b.handle(.signal("busy"), now: t0)
        XCTAssertEqual(b.handle(.hangUpTapped, now: t0), [
            .tone(nil), .cancel(.busyReset), .callKit(.ended(.remoteEnded)), .close(immediately: true), .emit(state: "ended"),
        ])
        XCTAssertTrue(b.timers.isEmpty)
        XCTAssertEqual(b.handle(.timerFired(.busyReset), now: t0), [])
    }

    func testHangUpWhileCreatingCancelsWhenTheCallArrives() {
        var m = CallMachine.outgoing(conversationId: 7, media: .audio, isGroup: false)
        _ = m.handle(.startTapped(ring: nil), now: t0)
        _ = m.handle(.permissionResult(.microphone, granted: true), now: t0)
        XCTAssertEqual(m.handle(.hangUpTapped, now: t0), [.callKit(.ended(.remoteEnded)), .close(immediately: true)])
        XCTAssertEqual(m.handle(.created(join()), now: t0), [.api(.cancel)])
        XCTAssertEqual(m.state.callId, 9)
        XCTAssertEqual(m.state.phase, .ended)
    }

    func testGroupHangUpWhileCreatingCancelsARingingCall() {
        func creating() -> CallMachine {
            var m = CallMachine.outgoing(conversationId: 7, media: .video, isGroup: true)
            _ = m.handle(.startTapped(ring: true), now: t0)
            _ = m.handle(.permissionResult(.microphone, granted: true), now: t0)
            _ = m.handle(.permissionResult(.camera, granted: true), now: t0)
            XCTAssertEqual(m.handle(.hangUpTapped, now: t0), [.callKit(.ended(.remoteEnded)), .close(immediately: true)])
            return m
        }
        var r = creating()
        XCTAssertEqual(r.handle(.created(join(call(kind: .group))), now: t0), [.api(.cancel)])
        var n = creating()
        XCTAssertEqual(n.handle(.created(join(call(kind: .group, ringMode: .notify))), now: t0), [])
    }

    // MARK: - The group lobby

    func testGroupLobbyCreatesWithRing() {
        var m = CallMachine.outgoing(conversationId: 7, media: .video, isGroup: true)
        XCTAssertEqual(m.state.phase, .lobby)
        XCTAssertNil(m.state.status)
        XCTAssertTrue(m.state.cameraOn)
        XCTAssertEqual(m.handle(.startTapped(ring: true), now: t0), [.requestPermission(.microphone)])
        XCTAssertEqual(m.handle(.permissionResult(.microphone, granted: true), now: t0), [.requestPermission(.camera)])
        XCTAssertEqual(m.handle(.permissionResult(.camera, granted: true), now: t0), [.callKit(.startOutgoing), .api(.create(ring: true))])

        // A denied camera keeps the lobby, camera off.
        var c = CallMachine.outgoing(conversationId: 7, media: .video, isGroup: true)
        _ = c.handle(.startTapped(ring: false), now: t0)
        _ = c.handle(.permissionResult(.microphone, granted: true), now: t0)
        XCTAssertEqual(c.handle(.permissionResult(.camera, granted: false), now: t0), [.permissionSheet(.camera)])
        XCTAssertEqual(c.state.phase, .lobby)
        XCTAssertFalse(c.state.cameraOn)
        _ = c.handle(.startTapped(ring: false), now: t0)
        XCTAssertEqual(c.handle(.permissionResult(.microphone, granted: true), now: t0), [.callKit(.startOutgoing), .api(.create(ring: false))])

        // A failed create goes back to the lobby.
        XCTAssertEqual(c.handle(.apiFailed(.create(ring: false), Problem(code: "callFull", callId: nil)), now: t0),
                       [.callKit(.ended(.failed)), .lobbyFailed(code: "callFull")])
        XCTAssertEqual(c.state.phase, .lobby)
        XCTAssertNil(c.state.callId)
    }

    func testLobbyForARunningCallJoinsIt() {
        var m = CallMachine.lobby(conversationId: 7, activeCallId: 5)
        XCTAssertEqual(m.state.phase, .lobby)
        XCTAssertTrue(m.state.cameraOn, "the lobby opens with the camera on")
        XCTAssertEqual(m.joinCallId, 5, "the lobby's running call is the machine's")
        XCTAssertNil(m.state.callId, "no connection-lost line")
        XCTAssertTrue(m.showsLobby)
        _ = m.handle(.startTapped(ring: nil), now: t0)
        _ = m.handle(.permissionResult(.microphone, granted: true), now: t0)
        XCTAssertEqual(m.handle(.permissionResult(.camera, granted: true), now: t0), [.callKit(.startOutgoing), .api(.join)])
        XCTAssertTrue(m.showsLobby, "the lobby stays, with its spinner, while joining")
        XCTAssertEqual(m.handle(.created(join(call(id: 5, kind: .group, joined: 2))), now: t0), [.connect(url: "wss://lk.test", token: "tok")])
        _ = m.handle(.audioActivated, now: t0)
        _ = m.handle(.roomConnected, now: t0)
        XCTAssertEqual(m.state.phase, .active)
        XCTAssertFalse(m.showsLobby)
    }

    func testLobbyJoinOfAnEndedCallStartsAFreshOne() {
        var m = CallMachine.lobby(conversationId: 7, activeCallId: 5)
        _ = m.handle(.startTapped(ring: nil), now: t0)
        _ = m.handle(.permissionResult(.microphone, granted: true), now: t0)
        _ = m.handle(.permissionResult(.camera, granted: true), now: t0)
        XCTAssertEqual(m.handle(.apiFailed(.join, Problem(code: "callEnded", callId: nil)), now: t0),
                       [.callKit(.ended(.failed)), .lobbyFailed(code: "callEnded")])
        XCTAssertEqual(m.state.phase, .lobby)
        XCTAssertNil(m.joinCallId)
        XCTAssertNil(m.state.callId)
        _ = m.handle(.startTapped(ring: true), now: t0)
        _ = m.handle(.permissionResult(.microphone, granted: true), now: t0)
        XCTAssertEqual(m.handle(.permissionResult(.camera, granted: true), now: t0), [.callKit(.startOutgoing), .api(.create(ring: true))])
    }

    func testLobbyFullKeepsTheRunningCall() {
        var m = CallMachine.lobby(conversationId: 7, activeCallId: 5)
        _ = m.handle(.startTapped(ring: nil), now: t0)
        _ = m.handle(.permissionResult(.microphone, granted: true), now: t0)
        _ = m.handle(.permissionResult(.camera, granted: true), now: t0)
        XCTAssertEqual(m.handle(.apiFailed(.join, Problem(code: "callFull", callId: nil)), now: t0),
                       [.callKit(.ended(.failed)), .lobbyFailed(code: "callFull")])
        XCTAssertEqual(m.joinCallId, 5)
    }

    func testLobbyCallFollowsTheConversation() {
        var m = CallMachine.lobby(conversationId: 7, activeCallId: nil)
        XCTAssertEqual(m.handle(.lobbyCall(5), now: t0), [])
        XCTAssertEqual(m.joinCallId, 5)
        _ = m.handle(.lobbyCall(nil), now: t0)
        XCTAssertNil(m.joinCallId)
        // Once Start is pressed the machine's call stands.
        _ = m.handle(.lobbyCall(5), now: t0)
        _ = m.handle(.startTapped(ring: nil), now: t0)
        _ = m.handle(.lobbyCall(nil), now: t0)
        XCTAssertEqual(m.joinCallId, 5)
    }

    /// The lost call ended meanwhile: no "connection lost" line, and a new call made and hung up on its
    /// way out is cancelled when it arrives.
    func testTheLostCallEndingClearsItInTheLobby() {
        var m = CallMachine.lobby(conversationId: 7, activeCallId: 5)
        _ = m.handle(.startTapped(ring: nil), now: t0)
        _ = m.handle(.permissionResult(.microphone, granted: true), now: t0)
        _ = m.handle(.permissionResult(.camera, granted: true), now: t0)
        _ = m.handle(.created(join(call(id: 5, kind: .group))), now: t0)
        _ = m.handle(.roomConnected, now: t0)
        _ = m.handle(.disconnected(byUser: false), now: t0)
        XCTAssertEqual(m.state.phase, .lobby)
        XCTAssertEqual(m.state.callId, 5, "connection lost")
        _ = m.handle(.lobbyCall(nil), now: t0)
        XCTAssertNil(m.state.callId)
        XCTAssertNil(m.joinCallId)

        _ = m.handle(.startTapped(ring: true), now: t0)
        _ = m.handle(.permissionResult(.microphone, granted: true), now: t0)
        XCTAssertEqual(m.handle(.permissionResult(.camera, granted: true), now: t0), [.callKit(.startOutgoing), .api(.create(ring: true))])
        _ = m.handle(.hangUpTapped, now: t0)
        XCTAssertEqual(m.handle(.created(join(call(id: 6, kind: .group))), now: t0), [.api(.cancel)])
    }

    func testOutgoingGroupIsTheLobbyAndAGroupRingIsNot() {
        XCTAssertTrue(CallMachine.outgoing(conversationId: 7, media: .video, isGroup: true).showsLobby)
        XCTAssertFalse(CallMachine.outgoing(conversationId: 7, media: .video, isGroup: false).showsLobby)
        var callee = ringingCallee(isGroup: true)
        XCTAssertFalse(callee.showsLobby)
        _ = callee.handle(.answerTapped(withVideo: false), now: t0)
        XCTAssertFalse(callee.showsLobby)
    }

    /// An answered group ring that loses its connection is a lobby like any other: Deltag joins it again.
    func testAnsweredGroupRingLostConnectionRejoinsFromTheLobby() {
        var m = ringingCallee(isGroup: true)
        _ = m.handle(.answerTapped(withVideo: false), now: t0)
        _ = m.handle(.answered(join(call(kind: .group, state: .active, you: Viewer(state: "joined", answeredHere: true), joined: 3))), now: t0)
        _ = m.handle(.audioActivated, now: t0)
        _ = m.handle(.roomConnected, now: t0)
        XCTAssertEqual(m.state.phase, .active)
        _ = m.handle(.disconnected(byUser: false), now: t0)
        XCTAssertEqual(m.state.phase, .lobby)
        XCTAssertTrue(m.showsLobby)
        XCTAssertEqual(m.joinCallId, 9)
        XCTAssertEqual(m.handle(.startTapped(ring: nil), now: t0), [.requestPermission(.microphone)])
        XCTAssertEqual(m.handle(.permissionResult(.microphone, granted: true), now: t0), [.callKit(.startOutgoing), .api(.join)])
    }

    func testOnlyAnIdleLobbyLetsARingIn() {
        var m = CallMachine.lobby(conversationId: 7, activeCallId: nil)
        XCTAssertFalse(m.blocksRing)
        _ = m.handle(.startTapped(ring: true), now: t0)
        XCTAssertTrue(m.blocksRing, "Start pressed: on its way to a call")
        XCTAssertTrue(CallMachine.outgoing(conversationId: 7, media: .audio, isGroup: false).blocksRing)
        XCTAssertTrue(ringingCallee().blocksRing)
        XCTAssertTrue(activeCaller().blocksRing)
    }

    /// The end hold and the busy hold only show how a call ended: a ring closes them and rings (R8).
    func testTheEndAndBusyHoldsLetARingIn() {
        var ended = activeCaller()
        _ = ended.handle(.remoteLeft(userId: 12), now: t0)
        XCTAssertEqual(ended.state.phase, .ending)
        XCTAssertFalse(ended.blocksRing)
        // Closed for the ring: CallKit hears of the held end at once.
        XCTAssertEqual(ended.handle(.hangUpTapped, now: t0), [
            .tone(nil), .cancel(.hold), .callKit(.ended(.remoteEnded)), .close(immediately: true), .emit(state: "ended"),
        ])

        var busy = ringingCaller()
        _ = busy.handle(.signal("busy"), now: t0)
        XCTAssertEqual(busy.state.phase, .ending)
        XCTAssertFalse(busy.blocksRing)
    }

    func testLobbyRetryWaitsForTheNewAudioSession() {
        var m = CallMachine.outgoing(conversationId: 7, media: .video, isGroup: true)
        _ = m.handle(.startTapped(ring: true), now: t0)
        _ = m.handle(.permissionResult(.microphone, granted: true), now: t0)
        _ = m.handle(.permissionResult(.camera, granted: true), now: t0)
        _ = m.handle(.audioActivated, now: t0)
        _ = m.handle(.apiFailed(.create(ring: true), Problem(code: "callFull", callId: nil)), now: t0)
        XCTAssertFalse(m.state.audioActive)
        _ = m.handle(.startTapped(ring: true), now: t0)
        _ = m.handle(.permissionResult(.microphone, granted: true), now: t0)
        _ = m.handle(.permissionResult(.camera, granted: true), now: t0)
        _ = m.handle(.created(join(call(kind: .group))), now: t0)
        XCTAssertEqual(m.handle(.roomConnected, now: t0), ringingEffects)
        XCTAssertEqual(m.handle(.timerFired(.ringbackDelay), now: t0), [])
        XCTAssertEqual(m.handle(.audioActivated, now: t0), [.publishMic(true), .publishCamera(true), .tone(.ringback)])
    }

    /// CallKit activates the failed dial's audio session late, after the lobby is back: it is not the next one's.
    func testALateActivationOfAFailedDialIsIgnoredInTheLobby() {
        var m = CallMachine.outgoing(conversationId: 7, media: .video, isGroup: true)
        _ = m.handle(.startTapped(ring: true), now: t0)
        _ = m.handle(.permissionResult(.microphone, granted: true), now: t0)
        _ = m.handle(.permissionResult(.camera, granted: true), now: t0)
        _ = m.handle(.apiFailed(.create(ring: true), Problem(code: "callFull", callId: nil)), now: t0)
        XCTAssertEqual(m.state.phase, .lobby)
        XCTAssertEqual(m.handle(.audioActivated, now: t0), [])
        XCTAssertFalse(m.state.audioActive)
        _ = m.handle(.startTapped(ring: true), now: t0)
        _ = m.handle(.permissionResult(.microphone, granted: true), now: t0)
        _ = m.handle(.permissionResult(.camera, granted: true), now: t0)
        _ = m.handle(.created(join(call(kind: .group))), now: t0)
        XCTAssertEqual(m.handle(.roomConnected, now: t0), ringingEffects, "no mic before the new dial's audio session")
        XCTAssertEqual(m.handle(.timerFired(.ringbackDelay), now: t0), [], "no ringback either")
    }

    func testLobbyJoinsCallInProgress() {
        var m = CallMachine.outgoing(conversationId: 7, media: .video, isGroup: true)
        _ = m.handle(.startTapped(ring: true), now: t0)
        _ = m.handle(.permissionResult(.microphone, granted: true), now: t0)
        _ = m.handle(.permissionResult(.camera, granted: true), now: t0)
        XCTAssertEqual(m.handle(.apiFailed(.create(ring: true), Problem(code: "callInProgress", callId: 5)), now: t0), [.api(.join)])
        XCTAssertEqual(m.handle(.created(join(call(id: 5, kind: .group, joined: 2))), now: t0),
                       [.connect(url: "wss://lk.test", token: "tok")])
        XCTAssertEqual(m.state.callId, 5)
        _ = m.handle(.audioActivated, now: t0)
        XCTAssertEqual(m.handle(.roomConnected, now: t0),
                       [.publishMic(true), .publishCamera(true), .callKit(.outgoingConnected), .emit(state: "active")],
                       "joining a running call does not ring")
    }

    func testGroupRingbackStopsAtFirstJoinOrTimer() {
        func ringingGroup() -> CallMachine {
            var m = CallMachine.outgoing(conversationId: 7, media: .video, isGroup: true)
            _ = m.handle(.startTapped(ring: true), now: t0)
            _ = m.handle(.permissionResult(.microphone, granted: true), now: t0)
            _ = m.handle(.permissionResult(.camera, granted: true), now: t0)
            _ = m.handle(.created(join(call(kind: .group))), now: t0)
            _ = m.handle(.audioActivated, now: t0)
            XCTAssertEqual(m.handle(.roomConnected, now: t0), [.publishMic(true), .publishCamera(true)] + ringingEffects)
            XCTAssertEqual(m.handle(.timerFired(.ringbackDelay), now: t0), [.tone(.ringback)])
            return m
        }
        var j = ringingGroup()
        XCTAssertEqual(j.handle(.remoteJoined(userId: 12), now: t0),
                       [.cancel(.ring), .cancel(.poll), .tone(nil), .callKit(.outgoingConnected), .emit(state: "active")])
        XCTAssertNil(j.state.connectedAt)

        var t = ringingGroup()
        XCTAssertEqual(t.handle(.timerFired(.ring), now: t0),
                       [.cancel(.poll), .tone(nil), .callKit(.outgoingConnected), .emit(state: "active")], "a group call stays up")
        XCTAssertEqual(t.state.phase, .active)
        XCTAssertNil(t.state.connectedAt)

        // A notify-only group has no ringback.
        var n = CallMachine.outgoing(conversationId: 7, media: .video, isGroup: true)
        _ = n.handle(.startTapped(ring: false), now: t0)
        _ = n.handle(.permissionResult(.microphone, granted: true), now: t0)
        _ = n.handle(.permissionResult(.camera, granted: true), now: t0)
        _ = n.handle(.created(join(call(kind: .group, ringMode: .notify))), now: t0)
        XCTAssertEqual(n.handle(.roomConnected, now: t0), [.callKit(.outgoingConnected), .emit(state: "active")])
    }
}
