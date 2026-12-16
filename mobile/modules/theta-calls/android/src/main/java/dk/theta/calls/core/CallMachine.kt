// Ported from ios/Core/CallMachine.swift at 6dac27d9e
package dk.theta.calls.core

// One call's state machine, 1:1 and group: events in, effects out. It performs nothing; the glue
// (CallController) runs the effects and feeds the results back. The behavioural reference is the web's
// engine, next-app/experiments/calls/session.ts. Android's deltas from Swift (A7, A17, A19):
// D1 the holds (CallConstants), D2 a buzz on reconnecting and none at the end, D3 "Afslutter…" after a
// decline, D4 a group call's timer (from the first join), D5 the cancel push.

enum class Role { CALLER, CALLEE }

enum class Phase {
    LOBBY, PREFLIGHT, CONNECTING, RINGING, INCOMING, ACCEPTING, ACTIVE, RECONNECTING, ENDING, ENDED;

    /** The app navigated (openPath, a notification tap): only a call on its way or live shrinks to its
     *  window. Never the ring (its answer buttons), the lobby, nor a call that is ending (spec §6.7). */
    val minimisesOnNavigation: Boolean get() = this == CONNECTING || this == RINGING || this == ACTIVE || this == RECONNECTING
}

/** The status line; null shows the timer. */
enum class StatusKey(val key: String) {
    CONNECTING("connecting"), RINGING("ringing"), BUSY("busy"), NO_ANSWER("noAnswer"), ENDED("ended"),
    FAILED("failed"), RECONNECTING("reconnecting"), ANSWERED_ELSEWHERE("answeredElsewhere"),
    DECLINED_ELSEWHERE("declinedElsewhere"), VOICE_CALL_INCOMING("voiceCallIncoming"),
    VIDEO_CALL_INCOMING("videoCallIncoming"), ENDING_CALL("endingCall"),
}

enum class Device { MICROPHONE, CAMERA }

enum class Tone { RINGBACK, BUSY, END }

enum class CallTimer { RINGBACK_DELAY, RING, HOLD, POLL, BUSY_RESET, ANSWER_ACTION }

/** The request to send; the glue reads the ids from `state`. */
sealed interface ApiCall {
    data class Create(val ring: Boolean?) : ApiCall
    data object Answer : ApiCall
    data object Decline : ApiCall
    data object Cancel : ApiCall
    data object Join : ApiCall
    data object Stats : ApiCall
    data object Get : ApiCall
}

/** How a call ended, as the OS hears it (Swift's CallKitEnd); [wire] is the stats' `endCause`. */
enum class EndCause(val wire: String) {
    REMOTE_ENDED("remoteEnded"), UNANSWERED("unanswered"), ANSWERED_ELSEWHERE("answeredElsewhere"),
    DECLINED_ELSEWHERE("declinedElsewhere"), FAILED("failed"),
}

/** Swift's `.callKit(…)`: on Android the foreground service and its notification (Task 5 maps each). */
sealed interface OsReport {
    data object StartOutgoing : OsReport
    data object OutgoingConnecting : OsReport
    data object OutgoingConnected : OsReport
    data object AnswerFulfilled : OsReport
    data object AnswerFailed : OsReport
    data class Ended(val cause: EndCause) : OsReport
}

sealed interface Effect {
    data class Api(val call: ApiCall) : Effect
    data class Connect(val url: String, val token: String) : Effect
    data object Disconnect : Effect
    data class PublishMic(val on: Boolean) : Effect
    data class PublishCamera(val on: Boolean) : Effect
    /** One tone at a time: a tone replaces the current one, null stops it. */
    data class PlayTone(val tone: Tone?) : Effect
    data class Os(val report: OsReport) : Effect
    data class Start(val timer: CallTimer, val seconds: Double) : Effect
    data class Cancel(val timer: CallTimer) : Effect
    data class RequestPermission(val device: Device) : Effect
    data class PermissionSheet(val device: Device) : Effect
    data class Close(val immediately: Boolean) : Effect
    /** The glue vibrates only when the session's `haptics` is on. */
    data class Vibrate(val ms: Long) : Effect
    /** The JS `callState` event: "ringing", "active" or "ended". */
    data class Emit(val state: String) : Effect
    /** A start or a join from the lobby failed and the lobby is back: `callFull` shows "Opkaldet er fuldt"
     *  and its toast, anything else that it failed. */
    data class LobbyFailed(val code: String?) : Effect
}

sealed interface Event {
    data class StartTapped(val ring: Boolean?) : Event
    data class PermissionResult(val device: Device, val granted: Boolean) : Event
    data class Created(val join: CallJoin) : Event
    data class ApiFailed(val api: ApiCall, val problem: Problem?) : Event
    data class Incoming(val p: RingPayload) : Event
    data class AnswerTapped(val withVideo: Boolean) : Event
    data class Answered(val join: CallJoin) : Event
    data object DeclineTapped : Event
    data object HangUpTapped : Event
    /** CallService is up for this call (keyed by its call token in the glue): the audio is ours. */
    data object AudioActivated : Event
    data object RoomConnected : Event
    data class RemoteJoined(val userId: Long) : Event
    data class RemoteLeft(val userId: Long) : Event
    /** The `type` of a data message on `CallConstants.SIGNAL_TOPIC`. */
    data class Signal(val type: String) : Event
    /** An unchanged or failed poll is `ApiFailed(Get, null)`: the machine polls again. */
    data class Polled(val call: Call) : Event
    data class TimerFired(val timer: CallTimer) : Event
    data object Reconnecting : Event
    data object Reconnected : Event
    data class Disconnected(val byUser: Boolean) : Event
    /** The server deleted the room (LiveKit's ROOM_DELETED): the call ended there, it did not fail. */
    data object RoomDeleted : Event
    data object MicTapped : Event
    data object CameraTapped : Event
    data class AppActive(val active: Boolean) : Event
    /** This phone has no microphone: the call goes ahead listen-only (F13, the web's `noMic`). */
    data object MicrophoneMissing : Event
    /** This phone has no camera: the call goes ahead without video. */
    data object CameraMissing : Event
    /** The lobby read the conversation again: its running group call, or none. Only before Start. */
    data class LobbyCall(val id: Long?) : Event
    /** D5 (A7): the server's `call_cancel` push for this ring. */
    data object RingCancelled : Event
}

data class CallState(
    val phase: Phase,
    val status: StatusKey?,
    val role: Role,
    val callId: Long?,
    val conversationId: Long,
    val media: Media,
    val isGroup: Boolean,
    /** Epoch ms the timer runs from; a group's from the first remote join (D4, A19). */
    val connectedAt: Long?,
    val micOn: Boolean,
    val cameraOn: Boolean,
    val micTouched: Boolean,
    /** false: no microphone, listen-only; the mic stays off. */
    val micAvailable: Boolean,
    /** The call's service is up and the audio is ours. */
    val audioActive: Boolean,
    /** User ids, by join order. */
    val remotes: List<Long>,
)

class CallMachine private constructor(state: CallState) {
    var state: CallState = state
        private set

    /** Made from a ring push: the notification already rings, and it is answered, not started. */
    private var fromPush = false
    private var fromLobby = false
    /** The running call `StartTapped` joins (the lobby's, or `callInProgress`). */
    var joinCallId: Long? = null
        private set
    private var ring: Boolean? = null
    private var awaiting: Device? = null
    /** The mic is off because its permission was denied in the call, not by the person: a grant turns it back on. */
    private var mutedByDenial = false
    /** Swift's reportedToCallKit: the OS (the ring notification or CallService) has this call. */
    private var reportedToOs = false
    private var emitted = false
    /** A `Connect` went out and no `Disconnect` since. */
    private var room = false
    private var roomConnected = false
    private var published = false
    private var ringsOut = false
    private var wasActive = false
    private var background = false
    private var beforeReconnect = Phase.ACTIVE
    /** D5: a cancel push asked for a poll; a failed one ends the ring. */
    private var cancelPushed = false
    private val running = mutableSetOf<CallTimer>()
    /** The timers running (read by tests). */
    val timers: Set<CallTimer> get() = running.toSet()
    /** How the OS hears of a held end, told when the hold is over: telling it sooner releases the audio
     *  and cuts the end or busy tone. */
    private var heldEnd = EndCause.REMOTE_ENDED
    private var playing: Tone? = null
    /** A tone asked for before the audio was ours (Review Focus 4). */
    private var pendingTone: Tone? = null
    private var fx = mutableListOf<Effect>()

    companion object {
        /** A 1:1 call starts at the permission check; a group call in the lobby, camera on. */
        fun outgoing(conversationId: Long, media: Media, isGroup: Boolean): CallMachine {
            if (isGroup) return lobby(conversationId, null)
            return CallMachine(CallState(
                phase = Phase.PREFLIGHT, status = StatusKey.CONNECTING, role = Role.CALLER, callId = null,
                conversationId = conversationId, media = media, isGroup = false, connectedAt = null, micOn = true,
                cameraOn = media == Media.VIDEO, micTouched = false, micAvailable = true, audioActive = false, remotes = emptyList(),
            ))
        }

        /** The group lobby, camera on: Start makes the call, or joins `activeCallId` ("Deltag"). The running
         *  call is the machine's (`joinCallId`), never the screen's. */
        fun lobby(conversationId: Long, activeCallId: Long?): CallMachine {
            val m = CallMachine(CallState(
                phase = Phase.LOBBY, status = null, role = Role.CALLER, callId = null, conversationId = conversationId,
                media = Media.VIDEO, isGroup = true, connectedAt = null, micOn = true, cameraOn = true, micTouched = false,
                micAvailable = true, audioActive = false, remotes = emptyList(),
            ))
            m.joinCallId = activeCallId
            return m
        }

        /** A ring the notification already shows; `handle(Incoming(p))` starts its timers. */
        fun incoming(p: RingPayload): CallMachine {
            val m = CallMachine(CallState(
                phase = Phase.INCOMING,
                status = if (p.isGroup || p.media == Media.VIDEO) StatusKey.VIDEO_CALL_INCOMING else StatusKey.VOICE_CALL_INCOMING,
                role = Role.CALLEE, callId = p.callId, conversationId = p.conversationId, media = p.media, isGroup = p.isGroup,
                connectedAt = null, micOn = true, cameraOn = false, micTouched = false, micAvailable = true, audioActive = false,
                remotes = emptyList(),
            ))
            m.fromPush = true
            m.reportedToOs = true
            return m
        }

        private fun endStatus(reason: Call.EndReason?): StatusKey = when (reason) {
            Call.EndReason.BUSY -> StatusKey.BUSY
            Call.EndReason.UNANSWERED, Call.EndReason.MISSED -> StatusKey.NO_ANSWER
            Call.EndReason.FAILED -> StatusKey.FAILED
            else -> StatusKey.ENDED
        }
    }

    /** `now` is epoch ms. */
    fun handle(e: Event, now: Long): List<Effect> {
        fx = mutableListOf()
        step(e, now)
        return fx
    }

    // Transitions

    /** The lobby is the screen: before Start, and while Start is checking permissions and joining. */
    val showsLobby: Boolean
        get() = state.isGroup && (state.phase == Phase.LOBBY || (fromLobby && (state.phase == Phase.PREFLIGHT || state.phase == Phase.CONNECTING)))

    /** R8: a ring is turned away only while this phone has a call. An idle lobby (Start not pressed) is not
     *  one, nor a dial at its permission prompt (D6, [unsent]), nor the end or busy hold (it only shows how a call
     *  ended): the ring closes it. */
    val blocksRing: Boolean get() = !unsent && state.phase != Phase.ENDING && state.phase != Phase.ENDED

    /** The lobby before Start ("Deltag" included): nothing to leave. Its screen gone, or another conversation's call
     *  asked for, it closes (Android; a ring already does, R8). */
    val idleLobby: Boolean get() = state.phase == Phase.LOBBY

    /** D6 (Android): nothing has gone out yet, the lobby or a dial at its permission prompt (the create or join is
     *  sent only past it). The call screen is out of Recents, so a prompt left with Home may never answer: such a
     *  dial is no call either. A ring or another conversation's call closes it, and so does its screen going away. */
    val unsent: Boolean get() = state.phase == Phase.LOBBY || state.phase == Phase.PREFLIGHT

    private val over: Boolean get() = state.phase == Phase.ENDING || state.phase == Phase.ENDED
    private val live: Boolean
        get() = state.phase == Phase.CONNECTING || state.phase == Phase.RINGING || state.phase == Phase.ACTIVE || state.phase == Phase.RECONNECTING
    private val oneToOneCaller: Boolean get() = state.role == Role.CALLER && !state.isGroup
    private val isRinging: Boolean
        get() = state.phase == Phase.RINGING || (state.phase == Phase.RECONNECTING && beforeReconnect == Phase.RINGING)

    private fun step(e: Event, now: Long) {
        when (e) {
            is Event.StartTapped -> {
                if (!(state.phase == Phase.LOBBY || state.phase == Phase.PREFLIGHT) || awaiting != null || fromPush) return
                ring = e.ring
                fromLobby = state.phase == Phase.LOBBY
                state = state.copy(phase = Phase.PREFLIGHT, status = StatusKey.CONNECTING)
                ask(Device.MICROPHONE)
            }

            is Event.PermissionResult -> {
                if (state.phase != Phase.PREFLIGHT) {
                    if (e.device == Device.MICROPHONE) micPermissionInCall(e.granted)
                    return
                }
                if (awaiting != e.device) return
                awaiting = null
                if (!e.granted) {
                    fx += Effect.PermissionSheet(e.device)
                    if (e.device == Device.CAMERA && fromLobby) {
                        // The lobby stays, camera off, for a join with the mic alone.
                        state = state.copy(phase = Phase.LOBBY, status = null, cameraOn = false)
                    } else {
                        state = state.copy(status = null)
                        close(immediately = true)
                    }
                } else if (e.device == Device.MICROPHONE && state.cameraOn) {
                    ask(Device.CAMERA)
                } else {
                    dial()
                }
            }

            is Event.Created -> {
                val join = e.join
                if (over) {
                    // Hung up while the call was being made: a caller who made a ringing call cancels it now.
                    val unsent = state.callId == null
                    state = state.copy(callId = join.call.id)
                    if (unsent && state.role == Role.CALLER && joinCallId == null && (!state.isGroup || join.call.ringMode == Call.RingMode.RING)) {
                        fx += Effect.Api(ApiCall.Cancel)
                    }
                    return
                }
                if (state.phase != Phase.CONNECTING || fromPush) return
                state = state.copy(callId = join.call.id)
                ringsOut = joinCallId == null && (!state.isGroup || join.call.ringMode == Call.RingMode.RING)
                connect(join)
            }

            is Event.ApiFailed -> failed(e.api, e.problem)

            is Event.Incoming -> {
                if (state.phase != Phase.INCOMING || !fromPush || emitted) return
                // The notification rings; the local timer stops it even when no poll gets through.
                start(CallTimer.POLL, CallConstants.CALLEE_POLL)
                start(CallTimer.RING, maxOf(0.0, (e.p.expiresAt - now) / 1000.0))
                emit("ringing")
            }

            is Event.AnswerTapped -> {
                if (state.phase != Phase.INCOMING) return
                cancel(CallTimer.RING); cancel(CallTimer.POLL)
                state = state.copy(phase = Phase.ACCEPTING, status = StatusKey.CONNECTING, cameraOn = e.withVideo)
                fx += Effect.Api(ApiCall.Answer)
                start(CallTimer.ANSWER_ACTION, CallConstants.ANSWER_ACTION_TIMEOUT)
            }

            is Event.Answered -> {
                if (state.phase != Phase.ACCEPTING) return
                cancel(CallTimer.ANSWER_ACTION)
                if (e.join.connection == null || e.join.call.state == Call.State.ENDED) {
                    report(OsReport.AnswerFailed)
                    return finishNow(StatusKey.ENDED, EndCause.REMOTE_ENDED)
                }
                report(OsReport.AnswerFulfilled)
                state = state.copy(phase = Phase.CONNECTING)
                connect(e.join)
            }

            Event.DeclineTapped -> decline()

            Event.HangUpTapped -> hangUp()

            Event.AudioActivated -> {
                // Only for the call the OS has now: a late "service started" of an ended dial (the lobby is
                // back) is not this one's (iOS A2; the glue also keys it by the call's token).
                if (!reportedToOs) return
                state = state.copy(audioActive = true)
                publishWhenReady(now)
                pendingTone?.let { t ->
                    pendingTone = null
                    if (state.phase != Phase.ENDED) play(t)
                }
            }

            Event.RoomConnected -> {
                if (state.phase != Phase.CONNECTING || !room || roomConnected) return
                roomConnected = true
                publishWhenReady(now)
                if (fromPush) return
                if (ringsOut && state.remotes.isEmpty()) startRinging() else becomeActive(now)
            }

            is Event.RemoteJoined -> {
                if (!live) return
                if (e.userId !in state.remotes) state = state.copy(remotes = state.remotes + e.userId)
                if (state.phase == Phase.RINGING) becomeActive(now)
                // D4 (A19): a group's timer starts at the first join, also when the call went up alone.
                else if (state.phase == Phase.ACTIVE && state.isGroup && state.connectedAt == null) state = state.copy(connectedAt = now)
            }

            is Event.RemoteLeft -> {
                // A full reconnect drops every remote and brings them back: the other person has not left.
                if (!live || !(state.isGroup || state.phase != Phase.RECONNECTING)) return
                state = state.copy(remotes = state.remotes - e.userId)
                if (!state.isGroup && wasActive) finishHeld(StatusKey.ENDED, sound = true)
            }

            is Event.Signal -> {
                val status = when (e.type) {
                    "busy" -> StatusKey.BUSY
                    "declined", "cancelled" -> StatusKey.ENDED
                    "expired" -> StatusKey.NO_ANSWER
                    else -> null
                }
                if (!live || status == null) return
                finishHeld(status, sound = true)
            }

            is Event.Polled -> {
                cancelPushed = false
                val call = e.call
                if (state.phase == Phase.INCOMING) {
                    if (call.you.state == "joined" && !call.you.answeredHere) return finishNow(StatusKey.ANSWERED_ELSEWHERE, EndCause.ANSWERED_ELSEWHERE)
                    if (call.you.state == "declined") return finishNow(StatusKey.DECLINED_ELSEWHERE, EndCause.DECLINED_ELSEWHERE)
                    if (call.you.state == "missed") return finishNow(StatusKey.ENDED, EndCause.UNANSWERED)
                    if (call.state == Call.State.ENDED) return finishNow(StatusKey.ENDED, EndCause.REMOTE_ENDED)
                    start(CallTimer.POLL, CallConstants.CALLEE_POLL)
                } else if (isRinging) {
                    if (call.state == Call.State.ENDED) return finishHeld(endStatus(call.endReason), sound = true)
                    start(CallTimer.POLL, CallConstants.CALLER_POLL)
                }
            }

            is Event.TimerFired -> {
                if (!running.remove(e.timer)) return // cancelled, or a stale fire
                fired(e.timer, now)
            }

            Event.Reconnecting -> {
                if (state.phase != Phase.ACTIVE && state.phase != Phase.RINGING) return
                beforeReconnect = state.phase
                state = state.copy(phase = Phase.RECONNECTING, status = StatusKey.RECONNECTING)
                fx += Effect.Vibrate(CallConstants.RECONNECT_VIBRATE_MS) // D2
            }

            Event.Reconnected -> {
                if (state.phase != Phase.RECONNECTING) return
                // Answered while reconnecting: the join came in under RECONNECTING.
                if (beforeReconnect == Phase.RINGING && state.remotes.isNotEmpty()) return becomeActive(now)
                state = state.copy(phase = beforeReconnect, status = if (beforeReconnect == Phase.RINGING) StatusKey.RINGING else null)
                // D4 (A19): someone joined a group call while it was reconnecting: its timer starts now.
                if (state.phase == Phase.ACTIVE && state.isGroup && state.remotes.isNotEmpty() && state.connectedAt == null) {
                    state = state.copy(connectedAt = now)
                }
            }

            is Event.Disconnected -> {
                // Our own leaving is not news.
                if (e.byUser || !room || !live) return
                if (state.isGroup) {
                    // The dead room goes (its stats sent if it was live); JS hears the call is over for now.
                    teardown()
                    endOs(EndCause.FAILED)
                    if (emitted) {
                        emitted = false
                        fx += Effect.Emit("ended")
                    }
                    backToLobby()
                } else {
                    // `room` stays set for teardown: the dead room is still left and a live call's stats sent.
                    finishHeld(StatusKey.FAILED, sound = false)
                }
            }

            Event.RoomDeleted -> {
                if (!room || !live) return
                // The web's parity: the end tone only for a 1:1 call that was answered; a group ends, no lobby.
                finishHeld(StatusKey.ENDED, sound = !state.isGroup && wasActive)
            }

            Event.MicrophoneMissing -> {
                if (over) return
                state = state.copy(micAvailable = false)
                muteForGood()
                if (state.phase == Phase.PREFLIGHT && awaiting == Device.MICROPHONE) {
                    awaiting = null
                    if (state.cameraOn) ask(Device.CAMERA) else dial()
                }
            }

            Event.CameraMissing -> {
                if (state.phase != Phase.PREFLIGHT || awaiting != Device.CAMERA) return
                awaiting = null
                state = state.copy(cameraOn = false)
                dial()
            }

            Event.MicTapped -> {
                if (over || !state.micAvailable) return
                mutedByDenial = false
                state = state.copy(micOn = !state.micOn, micTouched = true)
                if (published) fx += Effect.PublishMic(state.micOn)
            }

            Event.CameraTapped -> {
                if (over) return
                state = state.copy(cameraOn = !state.cameraOn)
                if (published) fx += Effect.PublishCamera(state.cameraOn)
            }

            is Event.AppActive -> background = !e.active

            is Event.LobbyCall -> {
                if (state.phase != Phase.LOBBY) return
                joinCallId = e.id
                // The lost call is over: no "connection lost" line, and a new call is not taken for it.
                if (e.id != state.callId) state = state.copy(callId = null)
            }

            Event.RingCancelled -> {
                // D5: the poll says how the ring ended (answered or declined elsewhere, or cancelled).
                if (state.phase != Phase.INCOMING) return
                cancelPushed = true
                fx += Effect.Api(ApiCall.Get)
            }
        }
    }

    private fun fired(t: CallTimer, now: Long) {
        when (t) {
            CallTimer.RINGBACK_DELAY -> if (isRinging) play(Tone.RINGBACK)
            CallTimer.RING -> {
                if (state.phase == Phase.INCOMING) {
                    finishNow(StatusKey.ENDED, EndCause.UNANSWERED)
                } else if (isRinging && state.remotes.isEmpty()) {
                    if (state.isGroup) return becomeActive(now) // a group call stays up: only the ringback stops
                    fx += Effect.Api(ApiCall.Cancel)
                    finishHeld(StatusKey.NO_ANSWER, sound = true)
                }
            }
            CallTimer.HOLD -> {
                if (state.phase != Phase.ENDING) return
                endOs(heldEnd)
                close(immediately = false)
            }
            CallTimer.POLL -> if (state.phase == Phase.INCOMING || isRinging) fx += Effect.Api(ApiCall.Get)
            CallTimer.BUSY_RESET -> {
                // Busy holds its own BUSY_RESET, ending even when the audio never came.
                if (state.phase != Phase.ENDING) return
                stopTone()
                endOs(heldEnd)
                close(immediately = false)
            }
            CallTimer.ANSWER_ACTION -> {
                if (state.phase != Phase.ACCEPTING) return
                report(OsReport.AnswerFailed)
                finishNow(StatusKey.FAILED, EndCause.FAILED) // R9
            }
        }
    }

    private fun failed(api: ApiCall, problem: Problem?) {
        when (api) {
            is ApiCall.Create, ApiCall.Join -> {
                if (state.phase != Phase.CONNECTING || fromPush) return
                val inProgress = problem?.callId
                if (api is ApiCall.Create && state.isGroup && problem?.code == "callInProgress" && inProgress != null) {
                    joinCallId = inProgress
                    fx += Effect.Api(ApiCall.Join)
                    return
                }
                if (fromLobby) {
                    cancelTimers()
                    endOs(EndCause.FAILED)
                    backToLobby()
                    // The call ended meanwhile: the next Start makes a new one.
                    if (api == ApiCall.Join && (problem?.code == "callEnded" || problem?.code == "notFound")) {
                        joinCallId = null
                        state = state.copy(callId = null)
                    }
                    fx += Effect.LobbyFailed(problem?.code)
                } else {
                    finishHeld(StatusKey.FAILED, sound = false)
                }
            }
            ApiCall.Answer -> {
                if (state.phase != Phase.ACCEPTING) return
                cancel(CallTimer.ANSWER_ACTION)
                report(OsReport.AnswerFailed)
                when (problem?.code) {
                    "callAlreadyAnswered" -> finishNow(StatusKey.ANSWERED_ELSEWHERE, EndCause.ANSWERED_ELSEWHERE)
                    null, "callEnded", "notFound" -> finishNow(StatusKey.ENDED, EndCause.REMOTE_ENDED)
                    else -> finishNow(StatusKey.FAILED, EndCause.FAILED)
                }
            }
            ApiCall.Get -> {
                if (state.phase == Phase.INCOMING) {
                    // D5: the push said the ring is over; a poll that cannot say how does not keep it ringing.
                    if (cancelPushed) return finishNow(StatusKey.ENDED, EndCause.REMOTE_ENDED)
                    start(CallTimer.POLL, CallConstants.CALLEE_POLL)
                } else if (isRinging) {
                    start(CallTimer.POLL, CallConstants.CALLER_POLL)
                }
            }
            ApiCall.Decline, ApiCall.Cancel, ApiCall.Stats -> return
        }
    }

    // Steps

    private fun ask(d: Device) {
        awaiting = d
        fx += Effect.RequestPermission(d)
    }

    /** The mic result after an answer: a grant publishes it again, a denial mutes it and shows the sheet. */
    private fun micPermissionInCall(granted: Boolean) {
        if (over || state.phase == Phase.LOBBY) return
        if (granted) {
            if (mutedByDenial) {
                mutedByDenial = false
                state = state.copy(micOn = true)
            }
            if (published && state.micOn) fx += Effect.PublishMic(true)
        } else {
            if (state.micOn) mutedByDenial = true
            muteForGood()
            fx += Effect.PermissionSheet(Device.MICROPHONE)
        }
    }

    /** Off, and not turned on again by the auto-mute rule. */
    private fun muteForGood() {
        state = state.copy(micTouched = true)
        if (!state.micOn) return
        state = state.copy(micOn = false)
        if (published) fx += Effect.PublishMic(false)
    }

    /** The service starts before the request goes out (A2, RF3). */
    private fun dial() {
        state = state.copy(phase = Phase.CONNECTING, status = StatusKey.CONNECTING)
        reportedToOs = true
        report(OsReport.StartOutgoing)
        fx += Effect.Api(if (joinCallId != null) ApiCall.Join else ApiCall.Create(if (state.isGroup) ring else null))
    }

    private fun connect(join: CallJoin) {
        val c = join.connection
        if (c == null || join.call.state == Call.State.ENDED) {
            // The server ended it before anyone joined: busy (its signal went to an empty room) or a failed room.
            return finishHeld(endStatus(join.call.endReason), sound = true)
        }
        if (!state.micTouched) {
            state = state.copy(micOn = join.call.participants.count { it.state == "joined" } < join.call.autoMuteAt)
        }
        room = true
        fx += Effect.Connect(c.url, c.token)
    }

    /** Mic and camera go out once the room is up and the audio is ours. */
    private fun publishWhenReady(now: Long) {
        if (!roomConnected || !state.audioActive || published || !live) return
        published = true
        fx += Effect.PublishMic(state.micOn)
        fx += Effect.PublishCamera(state.cameraOn)
        if (fromPush && state.phase == Phase.CONNECTING) becomeActive(now)
    }

    private fun startRinging() {
        state = state.copy(phase = Phase.RINGING, status = StatusKey.RINGING)
        report(OsReport.OutgoingConnecting)
        emit("ringing")
        start(CallTimer.RINGBACK_DELAY, CallConstants.RINGBACK_DELAY)
        start(CallTimer.RING, CallConstants.RING_SECONDS.toDouble())
        start(CallTimer.POLL, CallConstants.CALLER_POLL)
    }

    private fun becomeActive(now: Long) {
        cancel(CallTimer.RINGBACK_DELAY); cancel(CallTimer.RING); cancel(CallTimer.POLL)
        stopTone()
        if (!fromPush) report(OsReport.OutgoingConnected)
        wasActive = true
        // D4 (A19): a group call's timer too, but only once someone else is in it (else at the first join).
        val timed = !state.isGroup || state.remotes.isNotEmpty()
        state = state.copy(phase = Phase.ACTIVE, status = null, connectedAt = state.connectedAt ?: if (timed) now else null)
        emit("active")
    }

    /** D3 (A17): "Afslutter…" holds for END_HOLD, but the ring stops at once; from the notification, it closes. */
    private fun decline() {
        if (state.phase != Phase.INCOMING) return
        fx += Effect.Api(ApiCall.Decline)
        if (background) return finishNow(StatusKey.ENDED, EndCause.REMOTE_ENDED)
        teardown()
        state = state.copy(status = StatusKey.ENDING_CALL)
        endOs(EndCause.REMOTE_ENDED)
        state = state.copy(phase = Phase.ENDING)
        start(CallTimer.HOLD, CallConstants.END_HOLD)
    }

    /** A local end: no hold. A 1:1 caller nobody answered cancels; everyone else leaves. */
    private fun hangUp() {
        if (state.phase == Phase.INCOMING) return decline()
        if (state.phase == Phase.ACCEPTING) {
            // The answer is in flight: fail the answer and decline on the server.
            report(OsReport.AnswerFailed)
            fx += Effect.Api(ApiCall.Decline)
            return finishNow(StatusKey.ENDED, EndCause.REMOTE_ENDED)
        }
        if (state.phase == Phase.ENDING) {
            // A hang-up during the hold closes at once.
            stopTone()
            cancelTimers()
            endOs(heldEnd)
            return close(immediately = true)
        }
        if (over) return
        awaiting = null
        if (oneToOneCaller && !wasActive && state.callId != null) fx += Effect.Api(ApiCall.Cancel)
        finishNow(StatusKey.ENDED, EndCause.REMOTE_ENDED)
    }

    // Ending

    /** A remote end, busy, no answer or a failure: the status and its tone hold (END_HOLD, busy BUSY_RESET)
     *  before the OS hears of the end. In the background it closes at once, without a tone. D2: no end
     *  vibration on Android. */
    private fun finishHeld(status: StatusKey, sound: Boolean) {
        teardown()
        state = state.copy(status = status)
        heldEnd = when (status) {
            StatusKey.NO_ANSWER -> EndCause.UNANSWERED
            StatusKey.FAILED -> EndCause.FAILED
            else -> EndCause.REMOTE_ENDED
        }
        if (background) {
            endOs(heldEnd)
            return close(immediately = true)
        }
        state = state.copy(phase = Phase.ENDING)
        if (status == StatusKey.BUSY) {
            play(Tone.BUSY)
            start(CallTimer.BUSY_RESET, CallConstants.BUSY_RESET)
        } else {
            if (sound) play(Tone.END)
            start(CallTimer.HOLD, CallConstants.END_HOLD)
        }
    }

    /** A local end, or one the person need not see (answered or declined elsewhere): closes at once. */
    private fun finishNow(status: StatusKey, reason: EndCause) {
        teardown()
        state = state.copy(status = status)
        endOs(reason)
        close(immediately = true)
    }

    private fun close(immediately: Boolean) {
        cancelTimers()
        state = state.copy(phase = Phase.ENDED)
        pendingTone = null
        fx += Effect.Close(immediately)
        if (emitted) fx += Effect.Emit("ended")
    }

    /** Back to the lobby after a lost group connection or a failed start; the UI shows `connectionLost`
     *  when `callId` is set. */
    private fun backToLobby() {
        joinCallId = state.callId ?: joinCallId
        // An answered ring is a lobby like any other now: Start joins it again.
        fromPush = false
        state = state.copy(phase = Phase.LOBBY, status = null, connectedAt = null, remotes = emptyList(), audioActive = false)
        playing = null; pendingTone = null
        room = false; roomConnected = false; published = false; ringsOut = false; wasActive = false
    }

    /** Timers, the tone and the room; stats go after the leave, for a call that was live. */
    private fun teardown() {
        cancelTimers()
        stopTone()
        if (room) {
            room = false
            fx += Effect.Disconnect
            if (wasActive && state.callId != null) fx += Effect.Api(ApiCall.Stats)
        }
        roomConnected = false
        published = false
    }

    /** Swift's endCallKit: the ring notification or the service goes, and with it the audio. */
    private fun endOs(reason: EndCause) {
        if (!reportedToOs) return
        reportedToOs = false
        // The audio is released: a next call waits for its own `AudioActivated`.
        state = state.copy(audioActive = false)
        playing = null
        pendingTone = null
        report(OsReport.Ended(reason))
    }

    // Effects

    private fun report(r: OsReport) {
        fx += Effect.Os(r)
    }

    private fun emit(s: String) {
        emitted = true
        fx += Effect.Emit(s)
    }

    private fun start(t: CallTimer, seconds: Double) {
        running += t
        fx += Effect.Start(t, seconds)
    }

    private fun cancel(t: CallTimer) {
        if (running.remove(t)) fx += Effect.Cancel(t)
    }

    private fun cancelTimers() {
        for (t in CallTimer.entries) cancel(t)
    }

    /** Never before the audio is ours: until then the tone waits (Review Focus 4). */
    private fun play(t: Tone) {
        if (!state.audioActive) {
            pendingTone = t
            return
        }
        pendingTone = null
        playing = t
        fx += Effect.PlayTone(t)
    }

    private fun stopTone() {
        pendingTone = null
        if (playing != null) {
            playing = null
            fx += Effect.PlayTone(null)
        }
    }
}
