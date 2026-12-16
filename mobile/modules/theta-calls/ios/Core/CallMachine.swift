import Foundation

// One call's state machine, 1:1 and group: events in, effects out. It performs
// nothing; the glue (CallController) runs the effects and feeds the results back.
// The behavioural reference is the web's engine, next-app/experiments/calls/session.ts.

enum Role { case caller, callee }

enum Phase: String, Equatable { case lobby, preflight, connecting, ringing, incoming, accepting, active, reconnecting, ending, ended }

extension Phase {
    /// The app navigated (openPath, a notification tap): only a call on its way or live shrinks to its
    /// window. Never the ring (its answer buttons), the lobby, nor a call that is ending (spec §6.7).
    var minimisesOnNavigation: Bool { [.connecting, .ringing, .active, .reconnecting].contains(self) }
}

/// The status line; nil shows the timer.
enum StatusKey: String {
    case connecting, ringing, busy, noAnswer, ended, failed, reconnecting,
         answeredElsewhere, declinedElsewhere, voiceCallIncoming, videoCallIncoming
}

enum Device { case microphone, camera }

enum Tone { case ringback, busy, end }

enum CallTimer: Hashable, CaseIterable { case ringbackDelay, ring, hold, poll, busyReset, answerAction }

/// The request to send; the glue reads the ids from `state`.
enum ApiCall: Equatable { case create(ring: Bool?), answer, decline, cancel, join, stats, get }

enum CallKitReport: Equatable {
    case startOutgoing, outgoingConnecting, outgoingConnected, answerFulfilled, answerFailed, ended(CallKitEnd)
}

enum Effect: Equatable {
    case api(ApiCall), connect(url: String, token: String), disconnect
    /// One tone at a time: a tone replaces the current one, nil stops it.
    case publishMic(Bool), publishCamera(Bool), tone(Tone?)
    case callKit(CallKitReport), start(CallTimer, seconds: Double), cancel(CallTimer)
    case requestPermission(Device), permissionSheet(Device)
    /// `emit` is the JS `callState` event: "ringing", "active" or "ended".
    case close(immediately: Bool), vibrate, emit(state: String)
    /// A start or a join from the lobby failed and the lobby is back: `callFull` shows "Opkaldet er fuldt"
    /// and its toast, anything else that it failed.
    case lobbyFailed(code: String?)
}

enum Event {
    case startTapped(ring: Bool?), permissionResult(Device, granted: Bool), created(CallJoin), apiFailed(ApiCall, Problem?)
    case incoming(RingPayload), answerTapped(withVideo: Bool), answered(CallJoin), declineTapped, hangUpTapped
    /// `signal` is the `type` of a data message on `CallConstants.signalTopic`.
    case audioActivated, roomConnected, remoteJoined(userId: Int), remoteLeft(userId: Int), signal(String)
    /// An unchanged or failed poll is `apiFailed(.get, nil)`: the machine polls again.
    case polled(Call), timerFired(CallTimer), reconnecting, reconnected, disconnected(byUser: Bool)
    /// The server deleted the room (LiveKit's ROOM_DELETED): the call ended there, it did not fail.
    case roomDeleted
    case micTapped, cameraTapped, appActive(Bool)
    /// This phone has no microphone: the call goes ahead listen-only (F13, the web's `noMic`).
    case microphoneMissing
    /// This phone has no camera: the call goes ahead without video.
    case cameraMissing
    /// The lobby read the conversation again: its running group call, or none. Only before Start.
    case lobbyCall(Int?)
}

struct CallState: Equatable {
    var phase: Phase
    var status: StatusKey?
    var role: Role
    var callId: Int?
    var conversationId: Int
    var media: Media
    var isGroup: Bool
    /// 1:1 only: a group call shows no timer.
    var connectedAt: Date?
    var micOn: Bool
    var cameraOn: Bool
    var micTouched: Bool
    /// false: no microphone, listen-only; the mic stays off.
    var micAvailable: Bool
    /// CallKit has activated the audio session.
    var audioActive: Bool
    /// User ids, by join order.
    var remotes: [Int]
}

struct CallMachine {
    private(set) var state: CallState

    /// Made from a VoIP push: CallKit already shows it, and it is answered, not started.
    private var fromPush = false
    private var fromLobby = false
    /// The running call `startTapped` joins (the lobby's, or `callInProgress`).
    private(set) var joinCallId: Int?
    private var ring: Bool?
    private var awaiting: Device?
    /// The mic is off because its permission was denied in the call, not by the person: a grant turns it back on.
    private var mutedByDenial = false
    private var reportedToCallKit = false
    private var emitted = false
    /// A `.connect` went out and no `.disconnect` since.
    private var room = false
    private var roomConnected = false
    private var published = false
    private var ringsOut = false
    private var wasActive = false
    private var background = false
    private var beforeReconnect: Phase = .active
    /// The timers running (read by tests).
    private(set) var timers = Set<CallTimer>()
    /// How CallKit hears of a held end, told when the hold is over: telling it sooner deactivates
    /// the audio session and silences the end or busy tone.
    private var heldEnd: CallKitEnd = .remoteEnded
    private var playing: Tone?
    /// A tone asked for before CallKit activated the audio session (Review Focus 4).
    private var pendingTone: Tone?
    /// How the last dial ended, for its stats and log; nil until it ends, and again at the next Start.
    private(set) var endCause: EndCause?
    private var fx: [Effect] = []

    private init(_ state: CallState) { self.state = state }

    /// A 1:1 call starts at the permission check; a group call in the lobby, camera on.
    static func outgoing(conversationId: Int, media: Media, isGroup: Bool) -> CallMachine {
        if isGroup { return lobby(conversationId: conversationId, activeCallId: nil) }
        return CallMachine(CallState(
            phase: isGroup ? .lobby : .preflight, status: isGroup ? nil : .connecting, role: .caller, callId: nil,
            conversationId: conversationId, media: media, isGroup: isGroup, connectedAt: nil, micOn: true,
            cameraOn: isGroup || media == .video, micTouched: false, micAvailable: true, audioActive: false, remotes: []))
    }

    /// The group lobby, camera on: Start makes the call, or joins `activeCallId` ("Deltag"). The running
    /// call is the machine's (`joinCallId`), never the screen's.
    static func lobby(conversationId: Int, activeCallId: Int?) -> CallMachine {
        var m = CallMachine(CallState(
            phase: .lobby, status: nil, role: .caller, callId: nil, conversationId: conversationId, media: .video,
            isGroup: true, connectedAt: nil, micOn: true, cameraOn: true, micTouched: false, micAvailable: true,
            audioActive: false, remotes: []))
        m.joinCallId = activeCallId
        return m
    }

    /// A ring CallKit already shows; `handle(.incoming(p))` starts its timers.
    static func incoming(_ p: RingPayload) -> CallMachine {
        var m = CallMachine(CallState(
            phase: .incoming, status: p.isGroup || p.media == .video ? .videoCallIncoming : .voiceCallIncoming,
            role: .callee, callId: p.callId, conversationId: p.conversationId, media: p.media, isGroup: p.isGroup,
            connectedAt: nil, micOn: true, cameraOn: false, micTouched: false, micAvailable: true, audioActive: false, remotes: []))
        m.fromPush = true
        m.reportedToCallKit = true
        return m
    }

    mutating func handle(_ e: Event, now: Date) -> [Effect] {
        fx = []
        step(e, now: now)
        return fx
    }

    // MARK: - Transitions

    /// The lobby is the screen: before Start, and while Start is checking permissions and joining.
    var showsLobby: Bool {
        state.isGroup && (state.phase == .lobby || (fromLobby && [.preflight, .connecting].contains(state.phase)))
    }

    /// R8: a ring is turned away only while this phone has a call. An idle lobby (Start not pressed,
    /// nothing in CallKit) is not one, nor the end or busy hold (it only shows how a call ended): the
    /// ring closes it.
    var blocksRing: Bool { ![.lobby, .ending, .ended].contains(state.phase) }

    private var over: Bool { state.phase == .ending || state.phase == .ended }
    private var live: Bool { [.connecting, .ringing, .active, .reconnecting].contains(state.phase) }
    private var oneToOneCaller: Bool { state.role == .caller && !state.isGroup }
    private var isRinging: Bool { state.phase == .ringing || (state.phase == .reconnecting && beforeReconnect == .ringing) }

    private mutating func step(_ e: Event, now: Date) {
        switch e {
        case let .startTapped(ring):
            guard state.phase == .lobby || state.phase == .preflight, awaiting == nil, !fromPush else { return }
            self.ring = ring
            endCause = nil
            fromLobby = state.phase == .lobby
            state.phase = .preflight
            state.status = .connecting
            ask(.microphone)

        case let .permissionResult(device, granted):
            if state.phase != .preflight {
                if device == .microphone { micPermissionInCall(granted) }
                return
            }
            guard awaiting == device else { return }
            awaiting = nil
            if !granted {
                fx.append(.permissionSheet(device))
                if device == .camera && fromLobby {
                    // The lobby stays, camera off, for a join with the mic alone.
                    state.phase = .lobby; state.status = nil; state.cameraOn = false
                } else {
                    state.status = nil
                    close(immediately: true)
                }
            } else if device == .microphone && state.cameraOn {
                ask(.camera)
            } else {
                dial()
            }

        case let .created(join):
            if over {
                // Hung up while the call was being made: a caller who made a ringing call cancels it now.
                let unsent = state.callId == nil
                state.callId = join.call.id
                if unsent && state.role == .caller && joinCallId == nil && (!state.isGroup || join.call.ringMode == .ring) {
                    fx.append(.api(.cancel))
                }
                return
            }
            guard state.phase == .connecting, !fromPush else { return }
            state.callId = join.call.id
            ringsOut = joinCallId == nil && (!state.isGroup || join.call.ringMode == .ring)
            connect(join)

        case let .apiFailed(api, problem):
            failed(api, problem)

        case let .incoming(p):
            guard state.phase == .incoming, fromPush, !emitted else { return }
            // CallKit plays the ring; the local timer stops it even when no poll gets through.
            start(.poll, CallConstants.calleePoll)
            start(.ring, max(0, p.expiresAt.timeIntervalSince(now)))
            emit("ringing")

        case let .answerTapped(withVideo):
            guard state.phase == .incoming else { return }
            cancel(.ring); cancel(.poll)
            state.phase = .accepting
            state.status = .connecting
            state.cameraOn = withVideo
            fx.append(.api(.answer))
            start(.answerAction, CallConstants.answerActionTimeout)

        case let .answered(join):
            guard state.phase == .accepting else { return }
            cancel(.answerAction)
            guard join.connection != nil, join.call.state != .ended else {
                report(.answerFailed)
                return finishNow(.ended, .remoteEnded)
            }
            report(.answerFulfilled)
            state.phase = .connecting
            connect(join)

        case .declineTapped:
            decline()

        case .hangUpTapped:
            hangUp()

        case .audioActivated:
            // Only for the call CallKit has now: a late activation of an ended dial (the lobby is back) is not this one's.
            guard reportedToCallKit else { return }
            state.audioActive = true
            publishWhenReady(now: now)
            if let t = pendingTone {
                pendingTone = nil
                if state.phase != .ended { play(t) }
            }

        case .roomConnected:
            guard state.phase == .connecting, room, !roomConnected else { return }
            roomConnected = true
            publishWhenReady(now: now)
            guard !fromPush else { return }
            if ringsOut && state.remotes.isEmpty { startRinging() } else { becomeActive(now: now) }

        case let .remoteJoined(userId):
            guard live else { return }
            if !state.remotes.contains(userId) { state.remotes.append(userId) }
            if state.phase == .ringing { becomeActive(now: now) }

        case let .remoteLeft(userId):
            // A full reconnect drops every remote and brings them back: the other person has not left.
            guard live, state.isGroup || state.phase != .reconnecting else { return }
            state.remotes.removeAll { $0 == userId }
            if !state.isGroup && wasActive { finishHeld(.ended, sound: true) }

        case let .signal(type):
            let map: [String: StatusKey] = ["busy": .busy, "declined": .ended, "expired": .noAnswer, "cancelled": .ended]
            guard live, let status = map[type] else { return }
            finishHeld(status, sound: true)

        case let .polled(call):
            if state.phase == .incoming {
                if call.you.state == "joined" && !call.you.answeredHere { return finishNow(.answeredElsewhere, .answeredElsewhere) }
                if call.you.state == "declined" { return finishNow(.declinedElsewhere, .declinedElsewhere) }
                if call.you.state == "missed" { return finishNow(.ended, .unanswered) }
                if call.state == .ended { return finishNow(.ended, .remoteEnded) }
                start(.poll, CallConstants.calleePoll)
            } else if isRinging {
                if call.state == .ended { return finishHeld(Self.endStatus(call.endReason), sound: true) }
                start(.poll, CallConstants.callerPoll)
            }

        case let .timerFired(t):
            guard timers.remove(t) != nil else { return } // cancelled, or a stale fire
            fired(t, now: now)

        case .reconnecting:
            guard state.phase == .active || state.phase == .ringing else { return }
            beforeReconnect = state.phase
            state.phase = .reconnecting
            state.status = .reconnecting

        case .reconnected:
            guard state.phase == .reconnecting else { return }
            // Answered while reconnecting: the join came in under `reconnecting`.
            if beforeReconnect == .ringing && !state.remotes.isEmpty { return becomeActive(now: now) }
            state.phase = beforeReconnect
            state.status = beforeReconnect == .ringing ? .ringing : nil

        case let .disconnected(byUser):
            // Our own leaving is not news.
            guard !byUser, room, live else { return }
            if state.isGroup {
                // The dead room goes (its stats sent if it was live); JS hears the call is over for now.
                endCause = .failed
                teardown()
                endCallKit(.failed)
                if emitted {
                    emitted = false
                    fx.append(.emit(state: "ended"))
                }
                backToLobby()
            } else {
                // `room` stays set for teardown: the dead room is still left and a live call's stats sent.
                finishHeld(.failed, sound: false)
            }

        case .roomDeleted:
            guard room, live else { return }
            // The web's parity: the end tone only for a 1:1 call that was answered; a group ends, no lobby.
            finishHeld(.ended, sound: !state.isGroup && wasActive)

        case .microphoneMissing:
            guard !over else { return }
            state.micAvailable = false
            muteForGood()
            if state.phase == .preflight && awaiting == .microphone {
                awaiting = nil
                if state.cameraOn { ask(.camera) } else { dial() }
            }

        case .cameraMissing:
            guard state.phase == .preflight, awaiting == .camera else { return }
            awaiting = nil
            state.cameraOn = false
            dial()

        case .micTapped:
            guard !over, state.micAvailable else { return }
            mutedByDenial = false
            state.micOn.toggle()
            state.micTouched = true
            if published { fx.append(.publishMic(state.micOn)) }

        case .cameraTapped:
            guard !over else { return }
            state.cameraOn.toggle()
            if published { fx.append(.publishCamera(state.cameraOn)) }

        case let .appActive(active):
            background = !active

        case let .lobbyCall(id):
            guard state.phase == .lobby else { return }
            joinCallId = id
            // The lost call is over: no "connection lost" line, and a new call is not taken for it.
            if id != state.callId { state.callId = nil }
        }
    }

    private mutating func fired(_ t: CallTimer, now: Date) {
        switch t {
        case .ringbackDelay:
            if isRinging { play(.ringback) }
        case .ring:
            if state.phase == .incoming {
                finishNow(.ended, .unanswered)
            } else if isRinging && state.remotes.isEmpty {
                if state.isGroup { return becomeActive(now: now) } // a group call stays up: only the ringback stops
                fx.append(.api(.cancel))
                finishHeld(.noAnswer, sound: true)
            }
        case .hold:
            guard state.phase == .ending else { return }
            endCallKit(heldEnd)
            close(immediately: false)
        case .poll:
            if state.phase == .incoming || isRinging { fx.append(.api(.get)) }
        case .busyReset:
            // Busy holds its own 4 s, ending even when the audio session never came.
            guard state.phase == .ending else { return }
            stopTone()
            endCallKit(heldEnd)
            close(immediately: false)
        case .answerAction:
            guard state.phase == .accepting else { return }
            report(.answerFailed)
            finishNow(.failed, .failed) // R9
        }
    }

    private mutating func failed(_ api: ApiCall, _ problem: Problem?) {
        switch api {
        case .create, .join:
            guard state.phase == .connecting, !fromPush else { return }
            if case .create = api, state.isGroup, problem?.code == "callInProgress", let id = problem?.callId {
                joinCallId = id
                return fx.append(.api(.join))
            }
            if fromLobby {
                // A full call is an answer, not a failure.
                if problem?.code != "callFull" { endCause = .failed }
                cancelTimers()
                endCallKit(.failed)
                backToLobby()
                // The call ended meanwhile: the next Start makes a new one.
                if case .join = api, ["callEnded", "notFound"].contains(problem?.code) {
                    joinCallId = nil
                    state.callId = nil
                }
                fx.append(.lobbyFailed(code: problem?.code))
            } else {
                finishHeld(.failed, sound: false)
            }
        case .answer:
            guard state.phase == .accepting else { return }
            cancel(.answerAction)
            report(.answerFailed)
            switch problem?.code {
            case "callAlreadyAnswered": finishNow(.answeredElsewhere, .answeredElsewhere)
            case nil, "callEnded", "notFound": finishNow(.ended, .remoteEnded)
            default: finishNow(.failed, .failed)
            }
        case .get:
            if state.phase == .incoming { start(.poll, CallConstants.calleePoll) }
            else if isRinging { start(.poll, CallConstants.callerPoll) }
        case .decline, .cancel, .stats:
            return
        }
    }

    // MARK: - Steps

    private mutating func ask(_ d: Device) {
        awaiting = d
        fx.append(.requestPermission(d))
    }

    /// The mic asked for after a CallKit answer, once CallKit activated the audio session (a lock-screen
    /// answer cannot prompt sooner): a grant publishes it again, a denial mutes it and shows the sheet.
    private mutating func micPermissionInCall(_ granted: Bool) {
        guard !over, state.phase != .lobby else { return }
        if granted {
            if mutedByDenial {
                mutedByDenial = false
                state.micOn = true
            }
            if published && state.micOn { fx.append(.publishMic(true)) }
        } else {
            if state.micOn { mutedByDenial = true }
            muteForGood()
            fx.append(.permissionSheet(.microphone))
        }
    }

    /// Off, and not turned on again by the auto-mute rule.
    private mutating func muteForGood() {
        state.micTouched = true
        guard state.micOn else { return }
        state.micOn = false
        if published { fx.append(.publishMic(false)) }
    }

    private mutating func dial() {
        state.phase = .connecting
        state.status = .connecting
        reportedToCallKit = true
        report(.startOutgoing)
        fx.append(.api(joinCallId != nil ? .join : .create(ring: state.isGroup ? ring : nil)))
    }

    private mutating func connect(_ join: CallJoin) {
        guard let c = join.connection, join.call.state != .ended else {
            // The server ended it before anyone joined: busy (its signal went to an empty room) or a failed room.
            return finishHeld(Self.endStatus(join.call.endReason), sound: true)
        }
        if !state.micTouched {
            state.micOn = join.call.participants.filter({ $0.state == "joined" }).count < join.call.autoMuteAt
        }
        room = true
        fx.append(.connect(url: c.url, token: c.token))
    }

    /// Mic and camera go out once the room is up and CallKit has activated the audio session.
    private mutating func publishWhenReady(now: Date) {
        guard roomConnected, state.audioActive, !published, live else { return }
        published = true
        fx.append(.publishMic(state.micOn))
        fx.append(.publishCamera(state.cameraOn))
        if fromPush && state.phase == .connecting { becomeActive(now: now) }
    }

    private mutating func startRinging() {
        state.phase = .ringing
        state.status = .ringing
        report(.outgoingConnecting)
        emit("ringing")
        start(.ringbackDelay, CallConstants.ringbackDelay)
        start(.ring, Double(CallConstants.ringSeconds))
        start(.poll, CallConstants.callerPoll)
    }

    private mutating func becomeActive(now: Date) {
        cancel(.ringbackDelay); cancel(.ring); cancel(.poll)
        stopTone()
        if !fromPush { report(.outgoingConnected) }
        state.phase = .active
        state.status = nil
        wasActive = true
        if !state.isGroup && state.connectedAt == nil { state.connectedAt = now }
        emit("active")
    }

    private mutating func decline() {
        guard state.phase == .incoming else { return }
        fx.append(.api(.decline))
        finishNow(.ended, .remoteEnded, cause: .hungUp)
    }

    /// A local end: no hold. A 1:1 caller nobody answered cancels; everyone else leaves.
    private mutating func hangUp() {
        if state.phase == .incoming { return decline() }
        if state.phase == .accepting {
            // The answer is in flight: fail CallKit's answer action and decline on the server.
            report(.answerFailed)
            fx.append(.api(.decline))
            return finishNow(.ended, .remoteEnded, cause: .hungUp)
        }
        if state.phase == .ending {
            // A hang-up during the hold (or CallKit's end action) closes at once.
            stopTone()
            cancelTimers()
            endCallKit(heldEnd)
            return close(immediately: true)
        }
        guard !over else { return }
        awaiting = nil
        if oneToOneCaller && !wasActive && state.callId != nil { fx.append(.api(.cancel)) }
        finishNow(.ended, .remoteEnded, cause: .hungUp)
    }

    // MARK: - Ending

    private static func endStatus(_ reason: Call.EndReason?) -> StatusKey {
        switch reason {
        case .busy: return .busy
        case .unanswered, .missed: return .noAnswer
        case .failed: return .failed
        default: return .ended
        }
    }

    /// A remote end, busy, no answer or a failure: the status and its tone hold (`endHold`, busy `busyReset`)
    /// before CallKit hears of the end. In the background it closes at once, without a tone.
    private mutating func finishHeld(_ status: StatusKey, sound: Bool) {
        teardown()
        state.status = status
        heldEnd = status == .noAnswer ? .unanswered : status == .failed ? .failed : .remoteEnded
        endCause = EndCause(heldEnd)
        if sound && status != .busy { fx.append(.vibrate) }
        if background {
            endCallKit(heldEnd)
            return close(immediately: true)
        }
        state.phase = .ending
        if status == .busy {
            play(.busy)
            start(.busyReset, CallConstants.busyReset)
        } else {
            if sound { play(.end) }
            start(.hold, CallConstants.endHold)
        }
    }

    /// A local end, or one the person need not see (answered or declined elsewhere): closes at once.
    /// `cause` when it is not CallKit's `reason` (a local end is CallKit's `remoteEnded`).
    private mutating func finishNow(_ status: StatusKey, _ reason: CallKitEnd, cause: EndCause? = nil) {
        endCause = cause ?? EndCause(reason)
        teardown()
        state.status = status
        endCallKit(reason)
        close(immediately: true)
    }

    private mutating func close(immediately: Bool) {
        cancelTimers()
        state.phase = .ended
        pendingTone = nil
        fx.append(.close(immediately: immediately))
        if emitted { fx.append(.emit(state: "ended")) }
    }

    /// Back to the lobby after a lost group connection or a failed start; the UI shows
    /// `connectionLost` when `callId` is set.
    private mutating func backToLobby() {
        joinCallId = state.callId ?? joinCallId
        // An answered ring is a lobby like any other now: Start joins it again.
        fromPush = false
        state.phase = .lobby
        state.status = nil
        state.connectedAt = nil
        state.remotes = []
        state.audioActive = false; playing = nil; pendingTone = nil
        room = false; roomConnected = false; published = false; ringsOut = false; wasActive = false
    }

    /// Timers, the tone and the room; stats go after the leave, for a call that was live.
    private mutating func teardown() {
        cancelTimers()
        stopTone()
        if room {
            room = false
            fx.append(.disconnect)
            if wasActive && state.callId != nil { fx.append(.api(.stats)) }
        }
        roomConnected = false
        published = false
    }

    private mutating func endCallKit(_ reason: CallKitEnd) {
        guard reportedToCallKit else { return }
        reportedToCallKit = false
        // CallKit deactivates the audio session: a next call waits for its own `.audioActivated`.
        state.audioActive = false
        playing = nil
        pendingTone = nil
        report(.ended(reason))
    }

    // MARK: - Effects

    private mutating func report(_ r: CallKitReport) { fx.append(.callKit(r)) }

    private mutating func emit(_ s: String) {
        emitted = true
        fx.append(.emit(state: s))
    }

    private mutating func start(_ t: CallTimer, _ seconds: Double) {
        timers.insert(t)
        fx.append(.start(t, seconds: seconds))
    }

    private mutating func cancel(_ t: CallTimer) {
        if timers.remove(t) != nil { fx.append(.cancel(t)) }
    }

    private mutating func cancelTimers() {
        for t in CallTimer.allCases { cancel(t) }
    }

    /// Never before CallKit activates the audio session: until then the tone waits (Review Focus 4).
    private mutating func play(_ t: Tone) {
        guard state.audioActive else { pendingTone = t; return }
        pendingTone = nil
        playing = t
        fx.append(.tone(t))
    }

    private mutating func stopTone() {
        pendingTone = nil
        if playing != nil {
            playing = nil
            fx.append(.tone(nil))
        }
    }
}
