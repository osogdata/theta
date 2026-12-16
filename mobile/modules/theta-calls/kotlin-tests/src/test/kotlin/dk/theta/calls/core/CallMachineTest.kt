package dk.theta.calls.core

import dk.theta.calls.core.CallTimer.*
import dk.theta.calls.core.Device.*
import dk.theta.calls.core.Effect.*
import dk.theta.calls.core.EndCause.*
import dk.theta.calls.core.Event.*
import dk.theta.calls.core.OsReport.*
import dk.theta.calls.core.Tone.*
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

// The twin of swift-tests/.../CallMachineTests.swift, test for test. Holds and busy are read from CallConstants,
// so their Android values (D1: END_HOLD 1.0, BUSY_RESET 2.0) apply wherever a test names them; a test whose
// expected list differs from Swift's names its delta (D1-D6, task 3 of the Android plan).

private const val T0 = 1_800_000_000_000L
private val conn = Connection("wss://lk.test", "tok")

private fun call(
    id: Long = 9, kind: Call.Kind = Call.Kind.DIRECT, ringMode: Call.RingMode = Call.RingMode.RING,
    state: Call.State = Call.State.RINGING, endReason: Call.EndReason? = null, you: Viewer = Viewer("ringing", false),
    joined: Int = 1, autoMuteAt: Int = 8,
) = Call(
    id = id, conversationId = 7, kind = kind, media = Media.AUDIO, ringMode = ringMode, state = state,
    endReason = endReason, createdBy = 11, createdAt = T0, answeredAt = null, endedAt = null,
    expiresAt = T0 + 60_000, participants = (0 until joined).map { Participant(100L + it, "joined") },
    you = you, autoMuteAt = autoMuteAt,
)

private fun join(c: Call = call()) = CallJoin(c, conn)

private fun payload(media: Media = Media.AUDIO, isGroup: Boolean = false, expiresIn: Long = 45_000) = RingPayload(
    type = "call_ring", callId = 9, conversationId = 7, media = media, isGroup = isGroup,
    caller = RingPayload.Person(11, "Mette", null),
    group = if (isGroup) RingPayload.Group("Fredagsbar", null, 5) else null,
    expiresAt = T0 + expiresIn,
)

private fun ended(c: EndCause) = Os(Ended(c))
private val hold = Start(HOLD, CallConstants.END_HOLD)
private val busyReset = Start(BUSY_RESET, CallConstants.BUSY_RESET)
private val connect = Connect("wss://lk.test", "tok")

private val ringingEffects: List<Effect> = listOf(
    Os(OutgoingConnecting), Emit("ringing"),
    Start(RINGBACK_DELAY, 0.2), Start(RING, 60.0), Start(POLL, 2.0),
)

class CallMachineTest {
    /** A 1:1 audio caller, ringing, audio active, ringback playing. */
    private fun ringingCaller(): CallMachine {
        val m = CallMachine.outgoing(7, Media.AUDIO, false)
        m.handle(StartTapped(null), T0)
        m.handle(PermissionResult(MICROPHONE, true), T0)
        m.handle(Created(join()), T0)
        m.handle(AudioActivated, T0)
        m.handle(RoomConnected, T0)
        assertEquals(listOf(PlayTone(RINGBACK)), m.handle(TimerFired(RINGBACK_DELAY), T0))
        return m
    }

    private fun activeCaller(): CallMachine {
        val m = ringingCaller()
        m.handle(RemoteJoined(12), T0)
        return m
    }

    /** The lobby of a running group call (5), camera off: Start joins it with the mic alone. */
    private fun joiningLobby(): CallMachine {
        val m = CallMachine.lobby(7, 5)
        m.handle(CameraTapped, T0)
        return m
    }

    /** A callee whose ring has been posted and started. */
    private fun ringingCallee(media: Media = Media.AUDIO, isGroup: Boolean = false): CallMachine {
        val m = CallMachine.incoming(payload(media, isGroup))
        m.handle(Incoming(payload(media, isGroup)), T0)
        return m
    }

    /** Review Focus 4: nothing audible or published before the audio is ours. */
    private fun assertNothingAudibleBefore(events: List<Event>) {
        val m = CallMachine.outgoing(7, Media.AUDIO, false)
        for (e in events) {
            for (fx in m.handle(e, T0)) {
                assertNotEquals<Effect>(PublishMic(true), fx, "$e")
                assertNotEquals<Effect>(PlayTone(RINGBACK), fx, "$e")
            }
        }
    }

    // An outgoing 1:1 call

    @Test
    fun deniedMicMakesNoApiCall() {
        val m = CallMachine.outgoing(7, Media.AUDIO, false)
        assertEquals(Phase.PREFLIGHT, m.state.phase)
        assertEquals(listOf(RequestPermission(MICROPHONE)), m.handle(StartTapped(null), T0))
        assertEquals(listOf(PermissionSheet(MICROPHONE), Close(true)), m.handle(PermissionResult(MICROPHONE, false), T0))
        assertEquals(Phase.ENDED, m.state.phase)
        assertEquals(emptyList(), m.handle(StartTapped(null), T0))

        val v = CallMachine.outgoing(7, Media.VIDEO, false)
        assertTrue(v.state.cameraOn)
        v.handle(StartTapped(null), T0)
        assertEquals(listOf(RequestPermission(CAMERA)), v.handle(PermissionResult(MICROPHONE, true), T0))
        // A denied camera: the sheet, and the call does not start (spec §6.1).
        assertEquals(listOf(PermissionSheet(CAMERA), Close(true)), v.handle(PermissionResult(CAMERA, false), T0))
        assertEquals(Phase.ENDED, v.state.phase)
    }

    @Test
    fun aMissingCameraGoesAheadWithoutVideo() {
        val v = CallMachine.outgoing(7, Media.VIDEO, false)
        v.handle(StartTapped(null), T0)
        assertEquals(listOf(RequestPermission(CAMERA)), v.handle(PermissionResult(MICROPHONE, true), T0))
        assertEquals(listOf(Os(StartOutgoing), Api(ApiCall.Create(null))), v.handle(CameraMissing, T0))
        assertFalse(v.state.cameraOn)
        // Only while it is asked for.
        assertEquals(emptyList(), v.handle(CameraMissing, T0))
    }

    @Test
    fun outgoingCreatesConnectsAndRings() {
        val m = CallMachine.outgoing(7, Media.AUDIO, false)
        m.handle(StartTapped(null), T0)
        assertEquals(listOf(Os(StartOutgoing), Api(ApiCall.Create(null))), m.handle(PermissionResult(MICROPHONE, true), T0))
        assertEquals(Phase.CONNECTING, m.state.phase)
        assertEquals(StatusKey.CONNECTING, m.state.status)
        assertEquals(listOf(connect), m.handle(Created(join()), T0))
        assertEquals(9L, m.state.callId)
        assertEquals(ringingEffects, m.handle(RoomConnected, T0))
        assertEquals(Phase.RINGING, m.state.phase)
        assertEquals(StatusKey.RINGING, m.state.status)
    }

    @Test
    fun ringbackWaitsForAudioActivation() {
        // The delay fires first: the ringback waits for the audio.
        val m = CallMachine.outgoing(7, Media.AUDIO, false)
        m.handle(StartTapped(null), T0)
        m.handle(PermissionResult(MICROPHONE, true), T0)
        m.handle(Created(join()), T0)
        assertEquals(ringingEffects, m.handle(RoomConnected, T0))
        assertEquals(emptyList(), m.handle(TimerFired(RINGBACK_DELAY), T0))
        assertEquals(listOf(PublishMic(true), PublishCamera(false), PlayTone(RINGBACK)), m.handle(AudioActivated, T0))

        // The audio first: the ringback waits for the delay.
        val a = CallMachine.outgoing(7, Media.AUDIO, false)
        a.handle(StartTapped(null), T0)
        a.handle(PermissionResult(MICROPHONE, true), T0)
        assertEquals(emptyList(), a.handle(AudioActivated, T0))
        a.handle(Created(join()), T0)
        assertEquals(listOf(PublishMic(true), PublishCamera(false)) + ringingEffects, a.handle(RoomConnected, T0))
        assertEquals(listOf(PlayTone(RINGBACK)), a.handle(TimerFired(RINGBACK_DELAY), T0))

        assertNothingAudibleBefore(listOf(
            StartTapped(null), PermissionResult(MICROPHONE, true), Created(join()),
            RoomConnected, TimerFired(RINGBACK_DELAY), RemoteJoined(12), MicTapped, MicTapped,
        ))
    }

    @Test
    fun answerArrivesAsParticipant() {
        val m = ringingCaller()
        val later = T0 + 7_000
        assertEquals(
            listOf(Cancel(RING), Cancel(POLL), PlayTone(null), Os(OutgoingConnected), Emit("active")),
            m.handle(RemoteJoined(12), later),
        )
        assertEquals(Phase.ACTIVE, m.state.phase)
        assertNull(m.state.status)
        assertEquals(later, m.state.connectedAt)
        assertEquals(listOf(12L), m.state.remotes)
        assertEquals(emptyList(), m.handle(TimerFired(RING), later), "a cancelled timer firing late is ignored")
    }

    // Signals and the poll fallback

    @Test
    fun eachSignalMapsAndHolds() {
        // D1 (hold 1.0, busy 2.0) and D2 (no end vibration).
        val cases = listOf(
            Triple("declined", StatusKey.ENDED, REMOTE_ENDED), Triple("expired", StatusKey.NO_ANSWER, UNANSWERED),
            Triple("cancelled", StatusKey.ENDED, REMOTE_ENDED),
        )
        for ((signal, status, reason) in cases) {
            val m = ringingCaller()
            assertEquals(
                listOf(Cancel(RING), Cancel(POLL), PlayTone(null), Disconnect, PlayTone(END), hold),
                m.handle(Signal(signal), T0), signal,
            )
            assertEquals(Phase.ENDING, m.state.phase, signal)
            assertEquals(status, m.state.status, signal)
            // The OS hears of the end only after the hold, so the end tone is not cut.
            assertEquals(listOf(ended(reason), Close(false), Emit("ended")), m.handle(TimerFired(HOLD), T0), signal)
            assertEquals(Phase.ENDED, m.state.phase, signal)
            assertTrue(m.timers.isEmpty(), signal)
        }

        val b = ringingCaller()
        assertEquals(
            listOf(Cancel(RING), Cancel(POLL), PlayTone(null), Disconnect, PlayTone(BUSY), busyReset),
            b.handle(Signal("busy"), T0),
        )
        assertEquals(StatusKey.BUSY, b.state.status)
        assertEquals(emptyList(), b.handle(TimerFired(HOLD), T0), "busy has one hold")
        assertEquals(
            listOf(PlayTone(null), ended(REMOTE_ENDED), Close(false), Emit("ended")),
            b.handle(TimerFired(BUSY_RESET), T0),
        )
        assertTrue(b.timers.isEmpty())

        val x = ringingCaller()
        assertEquals(emptyList(), x.handle(Signal("nonsense"), T0))
        assertEquals(Phase.RINGING, x.state.phase)
    }

    @Test
    fun backgroundEndsAtOnce() {
        // D2: no end vibration.
        val m = ringingCaller()
        assertEquals(emptyList(), m.handle(AppActive(false), T0))
        assertEquals(
            listOf(Cancel(RING), Cancel(POLL), PlayTone(null), Disconnect, ended(REMOTE_ENDED), Close(true), Emit("ended")),
            m.handle(Signal("declined"), T0),
        )
        assertEquals(Phase.ENDED, m.state.phase)

        val busy = ringingCaller()
        busy.handle(AppActive(false), T0)
        assertEquals(
            listOf(Cancel(RING), Cancel(POLL), PlayTone(null), Disconnect, ended(REMOTE_ENDED), Close(true), Emit("ended")),
            busy.handle(Signal("busy"), T0),
        )

        val back = ringingCaller()
        back.handle(AppActive(false), T0)
        back.handle(AppActive(true), T0)
        assertEquals(hold, back.handle(Signal("declined"), T0).last())
    }

    @Test
    fun pollFallbackEnds() {
        // D2: no end vibration.
        val m = ringingCaller()
        assertEquals(listOf(Api(ApiCall.Get)), m.handle(TimerFired(POLL), T0))
        assertEquals(listOf(Start(POLL, 2.0)), m.handle(Polled(call()), T0))
        assertEquals(listOf(Api(ApiCall.Get)), m.handle(TimerFired(POLL), T0))
        assertEquals(listOf(Start(POLL, 2.0)), m.handle(ApiFailed(ApiCall.Get, null), T0), "an unchanged or failed poll polls again")
        m.handle(TimerFired(POLL), T0)
        assertEquals(
            listOf(Cancel(RING), PlayTone(null), Disconnect, PlayTone(END), hold),
            m.handle(Polled(call(state = Call.State.ENDED, endReason = Call.EndReason.DECLINED)), T0),
        )
        assertEquals(listOf(ended(REMOTE_ENDED), Close(false), Emit("ended")), m.handle(TimerFired(HOLD), T0))

        val cases = listOf(
            Triple(Call.EndReason.BUSY, StatusKey.BUSY, REMOTE_ENDED),
            Triple(Call.EndReason.UNANSWERED, StatusKey.NO_ANSWER, UNANSWERED),
            Triple(Call.EndReason.MISSED, StatusKey.NO_ANSWER, UNANSWERED),
            Triple(Call.EndReason.FAILED, StatusKey.FAILED, FAILED),
            Triple(Call.EndReason.CANCELLED, StatusKey.ENDED, REMOTE_ENDED),
            Triple(Call.EndReason.COMPLETED, StatusKey.ENDED, REMOTE_ENDED),
            Triple(null, StatusKey.ENDED, REMOTE_ENDED),
        )
        for ((reason, status, end) in cases) {
            val c = ringingCaller()
            c.handle(TimerFired(POLL), T0)
            c.handle(Polled(call(state = Call.State.ENDED, endReason = reason)), T0)
            assertEquals(status, c.state.status, "$reason")
            assertEquals(Phase.ENDING, c.state.phase)
            val fx = c.handle(TimerFired(if (reason == Call.EndReason.BUSY) BUSY_RESET else HOLD), T0)
            assertTrue(fx.contains(ended(end)), "$reason $fx")
            assertEquals(Phase.ENDED, c.state.phase)
        }
    }

    @Test
    fun ringTimeoutCancelsAsNoAnswer() {
        // D2: no end vibration.
        val m = ringingCaller()
        assertEquals(
            listOf(Api(ApiCall.Cancel), Cancel(POLL), PlayTone(null), Disconnect, PlayTone(END), hold),
            m.handle(TimerFired(RING), T0),
        )
        assertEquals(StatusKey.NO_ANSWER, m.state.status)
        assertEquals(listOf(ended(UNANSWERED), Close(false), Emit("ended")), m.handle(TimerFired(HOLD), T0))
    }

    @Test
    fun busyDecidedInsideCreate() {
        // D1: busy holds BUSY_RESET (2.0).
        val m = CallMachine.outgoing(7, Media.AUDIO, false)
        m.handle(StartTapped(null), T0)
        m.handle(PermissionResult(MICROPHONE, true), T0)
        m.handle(AudioActivated, T0)
        val busy = CallJoin(call(state = Call.State.ENDED, endReason = Call.EndReason.BUSY), null)
        assertEquals(listOf(PlayTone(BUSY), busyReset), m.handle(Created(busy), T0))
        assertEquals(StatusKey.BUSY, m.state.status)
        assertEquals(
            listOf(PlayTone(null), ended(REMOTE_ENDED), Close(false)), m.handle(TimerFired(BUSY_RESET), T0),
            "nothing was emitted, so no ended",
        )

        // Before the audio: the OS has not heard of the end, so the audio still comes, and the tone with it.
        val q = CallMachine.outgoing(7, Media.AUDIO, false)
        q.handle(StartTapped(null), T0)
        q.handle(PermissionResult(MICROPHONE, true), T0)
        assertEquals(listOf(busyReset), q.handle(Created(busy), T0))
        assertEquals(listOf(PlayTone(BUSY)), q.handle(AudioActivated, T0))
        assertEquals(listOf(PlayTone(null), ended(REMOTE_ENDED), Close(false)), q.handle(TimerFired(BUSY_RESET), T0))

        // No audio within the hold: it ends anyway.
        val n = CallMachine.outgoing(7, Media.AUDIO, false)
        n.handle(StartTapped(null), T0)
        n.handle(PermissionResult(MICROPHONE, true), T0)
        n.handle(Created(busy), T0)
        assertEquals(listOf(ended(REMOTE_ENDED), Close(false)), n.handle(TimerFired(BUSY_RESET), T0))
        assertEquals(emptyList(), n.handle(AudioActivated, T0))
    }

    @Test
    fun createFailureFails() {
        // D1: hold 1.0.
        val m = CallMachine.outgoing(7, Media.AUDIO, false)
        m.handle(StartTapped(null), T0)
        m.handle(PermissionResult(MICROPHONE, true), T0)
        assertEquals(listOf(hold), m.handle(ApiFailed(ApiCall.Create(null), Problem("alreadyInCall", null)), T0))
        assertEquals(StatusKey.FAILED, m.state.status)
        assertEquals(listOf(ended(FAILED), Close(false)), m.handle(TimerFired(HOLD), T0))
    }

    // An incoming call (callee)

    @Test
    fun incomingRings() {
        val m = CallMachine.incoming(payload())
        assertEquals(Phase.INCOMING, m.state.phase)
        assertEquals(StatusKey.VOICE_CALL_INCOMING, m.state.status)
        assertEquals(Role.CALLEE, m.state.role)
        assertEquals(9L, m.state.callId)
        assertEquals(listOf(Start(POLL, 1.0), Start(RING, 45.0), Emit("ringing")), m.handle(Incoming(payload()), T0))
        assertEquals(StatusKey.VIDEO_CALL_INCOMING, CallMachine.incoming(payload(media = Media.VIDEO)).state.status)
        assertEquals(StatusKey.VIDEO_CALL_INCOMING, CallMachine.incoming(payload(Media.AUDIO, isGroup = true)).state.status)
    }

    @Test
    fun micWaitsForAudioActivation() {
        // The room first, then the audio.
        val m = ringingCallee(media = Media.VIDEO)
        assertEquals(
            listOf(Cancel(RING), Cancel(POLL), Api(ApiCall.Answer), Start(ANSWER_ACTION, 5.0)),
            m.handle(AnswerTapped(true), T0),
        )
        assertEquals(Phase.ACCEPTING, m.state.phase)
        assertEquals(listOf(Cancel(ANSWER_ACTION), Os(AnswerFulfilled), connect), m.handle(Answered(join(call(joined = 2))), T0))
        assertEquals(emptyList(), m.handle(RoomConnected, T0))
        assertEquals(Phase.CONNECTING, m.state.phase)
        val later = T0 + 3_000
        assertEquals(listOf(PublishMic(true), PublishCamera(true), Emit("active")), m.handle(AudioActivated, later))
        assertEquals(Phase.ACTIVE, m.state.phase)
        assertEquals(later, m.state.connectedAt)

        // The audio first, then the room; answered without video.
        val a = ringingCallee(media = Media.VIDEO)
        a.handle(AnswerTapped(false), T0)
        a.handle(Answered(join(call(joined = 2))), T0)
        assertEquals(emptyList(), a.handle(AudioActivated, T0))
        assertEquals(listOf(PublishMic(true), PublishCamera(false), Emit("active")), a.handle(RoomConnected, T0))
    }

    // No microphone, or one denied after an answer (F13)

    @Test
    fun missingMicDialsListenOnly() {
        val m = CallMachine.outgoing(7, Media.AUDIO, false)
        m.handle(StartTapped(null), T0)
        assertEquals(listOf(Os(StartOutgoing), Api(ApiCall.Create(null))), m.handle(MicrophoneMissing, T0))
        assertFalse(m.state.micAvailable)
        assertFalse(m.state.micOn)
        // Not unmuted by the auto-mute rule, nor by a tap.
        m.handle(Created(join(call(joined = 1))), T0)
        assertFalse(m.state.micOn)
        assertEquals(emptyList(), m.handle(MicTapped, T0))
        m.handle(AudioActivated, T0)
        assertEquals(listOf(PublishMic(false)), m.handle(RoomConnected, T0).filterIsInstance<PublishMic>())

        // A video call without a microphone still asks for the camera.
        val v = CallMachine.outgoing(7, Media.VIDEO, false)
        v.handle(StartTapped(null), T0)
        assertEquals(listOf(RequestPermission(CAMERA)), v.handle(MicrophoneMissing, T0))
    }

    @Test
    fun missingMicWhileAnsweringIsListenOnly() {
        val m = ringingCallee()
        assertEquals(emptyList(), m.handle(MicrophoneMissing, T0))
        assertFalse(m.state.micAvailable)
        m.handle(AnswerTapped(false), T0)
        m.handle(Answered(join(call(joined = 1))), T0)
        m.handle(RoomConnected, T0)
        assertEquals(listOf(PublishMic(false), PublishCamera(false), Emit("active")), m.handle(AudioActivated, T0))
    }

    @Test
    fun micDeniedAfterALockScreenAnswerMutesAndShowsTheSheet() {
        val m = ringingCallee()
        m.handle(AnswerTapped(false), T0)
        m.handle(Answered(join(call(joined = 1))), T0)
        m.handle(RoomConnected, T0)
        m.handle(AudioActivated, T0)
        assertTrue(m.state.micOn)
        assertEquals(listOf(PublishMic(false), PermissionSheet(MICROPHONE)), m.handle(PermissionResult(MICROPHONE, false), T0))
        assertFalse(m.state.micOn)
        assertEquals(Phase.ACTIVE, m.state.phase)
        // A denial before the mic went out: muted, nothing to unpublish.
        val e = ringingCallee()
        e.handle(AnswerTapped(false), T0)
        assertEquals(listOf(PermissionSheet(MICROPHONE)), e.handle(PermissionResult(MICROPHONE, false), T0))
        assertFalse(e.state.micOn)
    }

    @Test
    fun micGrantedAfterALockScreenAnswerPublishesAgain() {
        val m = ringingCallee()
        m.handle(AnswerTapped(false), T0)
        m.handle(Answered(join(call(joined = 1))), T0)
        // Before the mic went out: nothing to redo.
        assertEquals(emptyList(), m.handle(PermissionResult(MICROPHONE, true), T0))
        m.handle(RoomConnected, T0)
        m.handle(AudioActivated, T0)
        assertEquals(listOf(PublishMic(true)), m.handle(PermissionResult(MICROPHONE, true), T0))
        // Ended: nothing.
        m.handle(HangUpTapped, T0)
        assertEquals(emptyList(), m.handle(PermissionResult(MICROPHONE, false), T0))
    }

    @Test
    fun micDeniedBeforeActivationNeverPublishesTheMic() {
        // The glue feeds a known denial before `AudioActivated`: the first publish is off.
        val m = ringingCallee()
        m.handle(AnswerTapped(false), T0)
        m.handle(Answered(join(call(joined = 1))), T0)
        assertEquals(listOf(PermissionSheet(MICROPHONE)), m.handle(PermissionResult(MICROPHONE, false), T0))
        assertEquals(emptyList(), m.handle(RoomConnected, T0))
        assertEquals(listOf(PublishMic(false), PublishCamera(false), Emit("active")), m.handle(AudioActivated, T0))
    }

    @Test
    fun aCameraResultInCallIsNotAboutTheMic() {
        val m = ringingCallee()
        m.handle(AnswerTapped(false), T0)
        m.handle(Answered(join(call(joined = 1))), T0)
        m.handle(RoomConnected, T0)
        m.handle(AudioActivated, T0)
        assertEquals(emptyList(), m.handle(PermissionResult(CAMERA, false), T0))
        assertTrue(m.state.micOn)
    }

    @Test
    fun aGrantAfterAnInCallDenialTurnsTheMicBackOn() {
        val m = ringingCallee()
        m.handle(AnswerTapped(false), T0)
        m.handle(Answered(join(call(joined = 1))), T0)
        m.handle(RoomConnected, T0)
        m.handle(AudioActivated, T0)
        m.handle(PermissionResult(MICROPHONE, false), T0)
        assertEquals(listOf(PublishMic(true)), m.handle(PermissionResult(MICROPHONE, true), T0))
        assertTrue(m.state.micOn)

        // Muted by the person before the denial: it stays off.
        val q = ringingCallee()
        q.handle(AnswerTapped(false), T0)
        q.handle(Answered(join(call(joined = 1))), T0)
        q.handle(RoomConnected, T0)
        q.handle(AudioActivated, T0)
        q.handle(MicTapped, T0)
        assertEquals(listOf(PermissionSheet(MICROPHONE)), q.handle(PermissionResult(MICROPHONE, false), T0))
        assertEquals(emptyList(), q.handle(PermissionResult(MICROPHONE, true), T0))
        assertFalse(q.state.micOn)
    }

    @Test
    fun answerFailures() {
        val cases = listOf(
            Triple(Problem("callAlreadyAnswered", null), ANSWERED_ELSEWHERE, StatusKey.ANSWERED_ELSEWHERE),
            Triple(Problem("callEnded", null), REMOTE_ENDED, StatusKey.ENDED),
            Triple(Problem("notFound", null), REMOTE_ENDED, StatusKey.ENDED),
            Triple(null, REMOTE_ENDED, StatusKey.ENDED),
        )
        for ((problem, end, status) in cases) {
            val m = ringingCallee()
            m.handle(AnswerTapped(false), T0)
            assertEquals(
                listOf(Cancel(ANSWER_ACTION), Os(AnswerFailed), ended(end), Close(true), Emit("ended")),
                m.handle(ApiFailed(ApiCall.Answer, problem), T0), "$problem",
            )
            assertEquals(Phase.ENDED, m.state.phase)
            assertEquals(status, m.state.status)
        }

        // R9: no answer within 5 s.
        val t = ringingCallee()
        t.handle(AnswerTapped(false), T0)
        assertEquals(listOf(Os(AnswerFailed), ended(FAILED), Close(true), Emit("ended")), t.handle(TimerFired(ANSWER_ACTION), T0))
        assertEquals(emptyList(), t.handle(Answered(join()), T0), "a late answer is ignored")
    }

    @Test
    fun answeredElsewhereEndsAtOnce() {
        val m = ringingCallee()
        assertEquals(listOf(Api(ApiCall.Get)), m.handle(TimerFired(POLL), T0))
        assertEquals(listOf(Start(POLL, 1.0)), m.handle(Polled(call()), T0))
        m.handle(TimerFired(POLL), T0)
        val elsewhere = call(you = Viewer("joined", false))
        assertEquals(listOf(Cancel(RING), ended(ANSWERED_ELSEWHERE), Close(true), Emit("ended")), m.handle(Polled(elsewhere), T0))
        assertEquals(StatusKey.ANSWERED_ELSEWHERE, m.state.status)
        assertEquals(Phase.ENDED, m.state.phase)
    }

    @Test
    fun declinedElsewhere() {
        val m = ringingCallee()
        m.handle(TimerFired(POLL), T0)
        assertEquals(
            listOf(Cancel(RING), ended(DECLINED_ELSEWHERE), Close(true), Emit("ended")),
            m.handle(Polled(call(you = Viewer("declined", false))), T0),
        )
        assertEquals(StatusKey.DECLINED_ELSEWHERE, m.state.status)
    }

    @Test
    fun cancelledByCaller() {
        val m = ringingCallee()
        m.handle(TimerFired(POLL), T0)
        assertEquals(
            listOf(Cancel(RING), ended(REMOTE_ENDED), Close(true), Emit("ended")),
            m.handle(Polled(call(state = Call.State.ENDED, endReason = Call.EndReason.CANCELLED)), T0),
        )

        // The local ring timer stops it even when no poll gets through.
        val r = ringingCallee()
        assertEquals(listOf(Cancel(POLL), ended(UNANSWERED), Close(true), Emit("ended")), r.handle(TimerFired(RING), T0))
    }

    @Test
    fun missedEndsUnanswered() {
        val m = ringingCallee()
        m.handle(TimerFired(POLL), T0)
        assertEquals(
            listOf(Cancel(RING), ended(UNANSWERED), Close(true), Emit("ended")),
            m.handle(Polled(call(you = Viewer("missed", false))), T0),
        )
    }

    @Test
    fun hangUpWhileAcceptingFailsTheAnswer() {
        val m = ringingCallee()
        m.handle(AnswerTapped(false), T0)
        assertEquals(
            listOf(Os(AnswerFailed), Api(ApiCall.Decline), Cancel(ANSWER_ACTION), ended(REMOTE_ENDED), Close(true), Emit("ended")),
            m.handle(HangUpTapped, T0),
        )
        assertEquals(Phase.ENDED, m.state.phase)
        assertTrue(m.timers.isEmpty())
        assertEquals(emptyList(), m.handle(Answered(join()), T0), "a late answer is ignored")
        assertEquals(emptyList(), m.handle(TimerFired(ANSWER_ACTION), T0))
    }

    @Test
    fun declineTapped() {
        // D3: "Afslutter…" holds for END_HOLD; the ring ends at once.
        val m = ringingCallee()
        assertEquals(
            listOf(Api(ApiCall.Decline), Cancel(RING), Cancel(POLL), ended(REMOTE_ENDED), hold),
            m.handle(DeclineTapped, T0),
        )
        assertEquals(Phase.ENDING, m.state.phase)
        assertEquals(listOf(Close(false), Emit("ended")), m.handle(TimerFired(HOLD), T0))
        assertEquals(Phase.ENDED, m.state.phase)
    }

    // Auto-mute and media toggles

    @Test
    fun autoMutesAtEight() {
        val m = ringingCallee(isGroup = true)
        m.handle(AnswerTapped(false), T0)
        m.handle(Answered(join(call(kind = Call.Kind.GROUP, joined = 8))), T0)
        assertFalse(m.state.micOn)
        m.handle(AudioActivated, T0)
        assertEquals(listOf(PublishMic(false), PublishCamera(false), Emit("active")), m.handle(RoomConnected, T0))

        val seven = ringingCallee(isGroup = true)
        seven.handle(AnswerTapped(false), T0)
        seven.handle(Answered(join(call(kind = Call.Kind.GROUP, joined = 7))), T0)
        assertTrue(seven.state.micOn)

        // Joining, mic touched first: the person's own choice stands.
        val j = joiningLobby()
        j.handle(MicTapped, T0)
        j.handle(MicTapped, T0)
        assertTrue(j.state.micTouched)
        j.handle(StartTapped(null), T0)
        j.handle(PermissionResult(MICROPHONE, true), T0)
        j.handle(Created(join(call(id = 5, kind = Call.Kind.GROUP, joined = 8))), T0)
        assertTrue(j.state.micOn)

        val k = joiningLobby()
        k.handle(StartTapped(null), T0)
        k.handle(PermissionResult(MICROPHONE, true), T0)
        k.handle(Created(join(call(id = 5, kind = Call.Kind.GROUP, joined = 8))), T0)
        assertFalse(k.state.micOn)
    }

    @Test
    fun mediaTogglesPublishOnlyOnceLive() {
        val m = CallMachine.outgoing(7, Media.AUDIO, false)
        m.handle(StartTapped(null), T0)
        m.handle(PermissionResult(MICROPHONE, true), T0)
        m.handle(Created(join()), T0)
        m.handle(RoomConnected, T0)
        assertEquals(emptyList(), m.handle(MicTapped, T0), "no audio yet")
        assertFalse(m.state.micOn)
        assertTrue(m.state.micTouched)
        assertEquals(listOf(PublishMic(false), PublishCamera(false)), m.handle(AudioActivated, T0))
        assertEquals(listOf(PublishMic(true)), m.handle(MicTapped, T0))
        assertEquals(listOf(PublishCamera(true)), m.handle(CameraTapped, T0))
        assertTrue(m.state.cameraOn)
    }

    // Reconnecting and disconnects

    @Test
    fun reconnecting() {
        // D2: entering RECONNECTING buzzes once.
        val m = activeCaller()
        assertEquals(listOf(Vibrate(CallConstants.RECONNECT_VIBRATE_MS)), m.handle(Reconnecting, T0))
        assertEquals(Phase.RECONNECTING, m.state.phase)
        assertEquals(StatusKey.RECONNECTING, m.state.status)
        assertEquals(emptyList(), m.handle(Reconnected, T0))
        assertEquals(Phase.ACTIVE, m.state.phase)
        assertNull(m.state.status)
    }

    /** A full reconnect drops every remote and brings them back: a 1:1 call goes on. */
    @Test
    fun remoteLeftWhileReconnectingDoesNotEndAOneToOneCall() {
        val m = activeCaller()
        m.handle(Reconnecting, T0)
        assertEquals(emptyList(), m.handle(RemoteLeft(12), T0))
        assertEquals(Phase.RECONNECTING, m.state.phase)
        m.handle(RemoteJoined(12), T0)
        assertEquals(emptyList(), m.handle(Reconnected, T0))
        assertEquals(Phase.ACTIVE, m.state.phase)
        assertEquals(listOf(12L), m.state.remotes)
    }

    @Test
    fun answerDuringReconnectActivates() {
        val m = ringingCaller()
        m.handle(Reconnecting, T0)
        assertEquals(emptyList(), m.handle(RemoteJoined(12), T0))
        assertEquals(
            listOf(Cancel(RING), Cancel(POLL), PlayTone(null), Os(OutgoingConnected), Emit("active")),
            m.handle(Reconnected, T0),
        )
        assertEquals(Phase.ACTIVE, m.state.phase)

        val r = ringingCaller()
        r.handle(Reconnecting, T0)
        r.handle(Reconnected, T0)
        assertEquals(Phase.RINGING, r.state.phase)
        assertEquals(StatusKey.RINGING, r.state.status)
    }

    @Test
    fun oneToOneDisconnectFails() {
        // D1: hold 1.0.
        val m = activeCaller()
        // The dead room still goes through teardown: its leave and, for a call that was live, its stats.
        assertEquals(listOf(Disconnect, Api(ApiCall.Stats), hold), m.handle(Disconnected(false), T0))
        assertEquals(StatusKey.FAILED, m.state.status)
        assertEquals(Phase.ENDING, m.state.phase)
        assertEquals(listOf(ended(FAILED), Close(false), Emit("ended")), m.handle(TimerFired(HOLD), T0))

        val own = activeCaller()
        assertEquals(emptyList(), own.handle(Disconnected(true), T0))
    }

    /** The server deleted the room (the call ended there): an end, not a failure (the web's ROOM_DELETED). */
    @Test
    fun roomDeletedEndsTheCall() {
        // D1/D2: hold 1.0, no end vibration.
        val m = activeCaller()
        assertEquals(listOf(Disconnect, Api(ApiCall.Stats), PlayTone(END), hold), m.handle(RoomDeleted, T0))
        assertEquals(StatusKey.ENDED, m.state.status)
        assertEquals(listOf(ended(REMOTE_ENDED), Close(false), Emit("ended")), m.handle(TimerFired(HOLD), T0))

        // Not yet answered: no end tone.
        val r = ringingCaller()
        assertEquals(listOf(Cancel(RING), Cancel(POLL), PlayTone(null), Disconnect, hold), r.handle(RoomDeleted, T0))
        assertEquals(StatusKey.ENDED, r.state.status)

        // A group call ends too, never back to the lobby's "connection lost".
        val g = CallMachine.lobby(7, 5)
        g.handle(CameraTapped, T0)
        g.handle(StartTapped(null), T0)
        g.handle(PermissionResult(MICROPHONE, true), T0)
        g.handle(Created(join(call(id = 5, kind = Call.Kind.GROUP))), T0)
        g.handle(RoomConnected, T0)
        assertEquals(listOf(Disconnect, Api(ApiCall.Stats), hold), g.handle(RoomDeleted, T0))
        assertEquals(Phase.ENDING, g.state.phase)
        assertEquals(StatusKey.ENDED, g.state.status)
        assertEquals(listOf(ended(REMOTE_ENDED), Close(false), Emit("ended")), g.handle(TimerFired(HOLD), T0))
    }

    @Test
    fun remoteLeavesOneToOne() {
        // D2: no end vibration.
        val m = activeCaller()
        assertEquals(listOf(Disconnect, Api(ApiCall.Stats), PlayTone(END), hold), m.handle(RemoteLeft(12), T0))
        assertEquals(StatusKey.ENDED, m.state.status)
    }

    @Test
    fun groupDisconnectReturnsToLobby() {
        val m = joiningLobby()
        assertEquals(5L, m.joinCallId)
        assertEquals(listOf(RequestPermission(MICROPHONE)), m.handle(StartTapped(null), T0))
        assertEquals(listOf(Os(StartOutgoing), Api(ApiCall.Join)), m.handle(PermissionResult(MICROPHONE, true), T0))
        m.handle(Created(join(call(id = 5, kind = Call.Kind.GROUP, joined = 8))), T0)
        assertFalse(m.state.micOn, "auto-muted at eight")
        m.handle(AudioActivated, T0)
        assertEquals(
            listOf(PublishMic(false), PublishCamera(false), Os(OutgoingConnected), Emit("active")),
            m.handle(RoomConnected, T0),
        )
        m.handle(RemoteJoined(101), T0)
        assertEquals(T0, m.state.connectedAt, "D4: a group call's timer runs from the join")
        assertEquals(emptyList(), m.handle(RemoteLeft(101), T0), "one person leaving a group is not an end")

        m.handle(RemoteJoined(102), T0)
        // The dead room is torn down (its stats sent), the OS hears the end, JS that the call is over.
        assertEquals(
            listOf(Disconnect, Api(ApiCall.Stats), ended(FAILED), Emit("ended")),
            m.handle(Disconnected(false), T0),
        )
        assertEquals(Phase.LOBBY, m.state.phase)
        assertFalse(m.blocksRing, "a lobby is not a call (R8): a ring may come in")
        assertNull(m.state.status)
        assertEquals(5L, m.state.callId)
        assertEquals(emptyList(), m.state.remotes)

        assertFalse(m.state.audioActive, "the OS ended the call: its audio is gone")
        m.handle(StartTapped(null), T0)
        assertEquals(listOf(Os(StartOutgoing), Api(ApiCall.Join)), m.handle(PermissionResult(MICROPHONE, true), T0))
        m.handle(Created(join(call(id = 5, kind = Call.Kind.GROUP, joined = 3))), T0)
        assertTrue(m.state.micOn, "fewer than eight now: auto-mute lifts")
        assertEquals(
            listOf(Os(OutgoingConnected), Emit("active")), m.handle(RoomConnected, T0),
            "no mic before the new call's audio (Review Focus 4)",
        )
        assertEquals(listOf(PublishMic(true), PublishCamera(false)), m.handle(AudioActivated, T0))

        // Closing the lobby after a lost connection: the OS already heard the end.
        val l = joiningLobby()
        l.handle(StartTapped(null), T0)
        l.handle(PermissionResult(MICROPHONE, true), T0)
        l.handle(Created(join(call(id = 5, kind = Call.Kind.GROUP))), T0)
        l.handle(RoomConnected, T0)
        l.handle(Disconnected(false), T0)
        assertEquals(listOf(Close(true)), l.handle(HangUpTapped, T0), "JS already heard the end")
    }

    // Hanging up

    @Test
    fun localHangUpClosesAtOnce() {
        val ringing = ringingCaller()
        assertEquals(
            listOf(Api(ApiCall.Cancel), Cancel(RING), Cancel(POLL), PlayTone(null), Disconnect, ended(REMOTE_ENDED), Close(true), Emit("ended")),
            ringing.handle(HangUpTapped, T0),
        )
        assertEquals(Phase.ENDED, ringing.state.phase)

        val active = activeCaller()
        assertEquals(
            listOf(Disconnect, Api(ApiCall.Stats), ended(REMOTE_ENDED), Close(true), Emit("ended")),
            active.handle(HangUpTapped, T0),
        )
        assertEquals(Phase.ENDED, active.state.phase)
        assertEquals(emptyList(), active.handle(HangUpTapped, T0))
    }

    @Test
    fun hangUpDuringTheHoldClosesAtOnce() {
        val m = ringingCaller()
        m.handle(Signal("expired"), T0)
        assertEquals(
            listOf(PlayTone(null), Cancel(HOLD), ended(UNANSWERED), Close(true), Emit("ended")),
            m.handle(HangUpTapped, T0),
        )
        assertEquals(Phase.ENDED, m.state.phase)
        assertTrue(m.timers.isEmpty())
        assertEquals(emptyList(), m.handle(TimerFired(HOLD), T0))

        val b = ringingCaller()
        b.handle(Signal("busy"), T0)
        assertEquals(
            listOf(PlayTone(null), Cancel(BUSY_RESET), ended(REMOTE_ENDED), Close(true), Emit("ended")),
            b.handle(HangUpTapped, T0),
        )
        assertTrue(b.timers.isEmpty())
        assertEquals(emptyList(), b.handle(TimerFired(BUSY_RESET), T0))
    }

    @Test
    fun hangUpWhileCreatingCancelsWhenTheCallArrives() {
        val m = CallMachine.outgoing(7, Media.AUDIO, false)
        m.handle(StartTapped(null), T0)
        m.handle(PermissionResult(MICROPHONE, true), T0)
        assertEquals(listOf(ended(REMOTE_ENDED), Close(true)), m.handle(HangUpTapped, T0))
        assertEquals(listOf(Api(ApiCall.Cancel)), m.handle(Created(join()), T0))
        assertEquals(9L, m.state.callId)
        assertEquals(Phase.ENDED, m.state.phase)
    }

    @Test
    fun groupHangUpWhileCreatingCancelsARingingCall() {
        fun creating(): CallMachine {
            val m = CallMachine.outgoing(7, Media.VIDEO, true)
            m.handle(StartTapped(true), T0)
            m.handle(PermissionResult(MICROPHONE, true), T0)
            m.handle(PermissionResult(CAMERA, true), T0)
            assertEquals(listOf(ended(REMOTE_ENDED), Close(true)), m.handle(HangUpTapped, T0))
            return m
        }
        assertEquals(listOf(Api(ApiCall.Cancel)), creating().handle(Created(join(call(kind = Call.Kind.GROUP))), T0))
        assertEquals(
            emptyList(),
            creating().handle(Created(join(call(kind = Call.Kind.GROUP, ringMode = Call.RingMode.NOTIFY))), T0),
        )
    }

    // The group lobby

    @Test
    fun groupLobbyCreatesWithRing() {
        val m = CallMachine.outgoing(7, Media.VIDEO, true)
        assertEquals(Phase.LOBBY, m.state.phase)
        assertNull(m.state.status)
        assertTrue(m.state.cameraOn)
        assertEquals(listOf(RequestPermission(MICROPHONE)), m.handle(StartTapped(true), T0))
        assertEquals(listOf(RequestPermission(CAMERA)), m.handle(PermissionResult(MICROPHONE, true), T0))
        assertEquals(listOf(Os(StartOutgoing), Api(ApiCall.Create(true))), m.handle(PermissionResult(CAMERA, true), T0))

        // A denied camera keeps the lobby, camera off.
        val c = CallMachine.outgoing(7, Media.VIDEO, true)
        c.handle(StartTapped(false), T0)
        c.handle(PermissionResult(MICROPHONE, true), T0)
        assertEquals(listOf(PermissionSheet(CAMERA)), c.handle(PermissionResult(CAMERA, false), T0))
        assertEquals(Phase.LOBBY, c.state.phase)
        assertFalse(c.state.cameraOn)
        c.handle(StartTapped(false), T0)
        assertEquals(listOf(Os(StartOutgoing), Api(ApiCall.Create(false))), c.handle(PermissionResult(MICROPHONE, true), T0))

        // A failed create goes back to the lobby.
        assertEquals(
            listOf(ended(FAILED), LobbyFailed("callFull")),
            c.handle(ApiFailed(ApiCall.Create(false), Problem("callFull", null)), T0),
        )
        assertEquals(Phase.LOBBY, c.state.phase)
        assertNull(c.state.callId)
    }

    @Test
    fun lobbyForARunningCallJoinsIt() {
        val m = CallMachine.lobby(7, 5)
        assertEquals(Phase.LOBBY, m.state.phase)
        assertTrue(m.state.cameraOn, "the lobby opens with the camera on")
        assertEquals(5L, m.joinCallId, "the lobby's running call is the machine's")
        assertNull(m.state.callId, "no connection-lost line")
        assertTrue(m.showsLobby)
        m.handle(StartTapped(null), T0)
        m.handle(PermissionResult(MICROPHONE, true), T0)
        assertEquals(listOf(Os(StartOutgoing), Api(ApiCall.Join)), m.handle(PermissionResult(CAMERA, true), T0))
        assertTrue(m.showsLobby, "the lobby stays, with its spinner, while joining")
        assertEquals(listOf(connect), m.handle(Created(join(call(id = 5, kind = Call.Kind.GROUP, joined = 2))), T0))
        m.handle(AudioActivated, T0)
        m.handle(RoomConnected, T0)
        assertEquals(Phase.ACTIVE, m.state.phase)
        assertFalse(m.showsLobby)
    }

    @Test
    fun lobbyJoinOfAnEndedCallStartsAFreshOne() {
        val m = CallMachine.lobby(7, 5)
        m.handle(StartTapped(null), T0)
        m.handle(PermissionResult(MICROPHONE, true), T0)
        m.handle(PermissionResult(CAMERA, true), T0)
        assertEquals(
            listOf(ended(FAILED), LobbyFailed("callEnded")),
            m.handle(ApiFailed(ApiCall.Join, Problem("callEnded", null)), T0),
        )
        assertEquals(Phase.LOBBY, m.state.phase)
        assertNull(m.joinCallId)
        assertNull(m.state.callId)
        m.handle(StartTapped(true), T0)
        m.handle(PermissionResult(MICROPHONE, true), T0)
        assertEquals(listOf(Os(StartOutgoing), Api(ApiCall.Create(true))), m.handle(PermissionResult(CAMERA, true), T0))
    }

    @Test
    fun lobbyFullKeepsTheRunningCall() {
        val m = CallMachine.lobby(7, 5)
        m.handle(StartTapped(null), T0)
        m.handle(PermissionResult(MICROPHONE, true), T0)
        m.handle(PermissionResult(CAMERA, true), T0)
        assertEquals(
            listOf(ended(FAILED), LobbyFailed("callFull")),
            m.handle(ApiFailed(ApiCall.Join, Problem("callFull", null)), T0),
        )
        assertEquals(5L, m.joinCallId)
    }

    @Test
    fun lobbyCallFollowsTheConversation() {
        val m = CallMachine.lobby(7, null)
        assertEquals(emptyList(), m.handle(LobbyCall(5), T0))
        assertEquals(5L, m.joinCallId)
        m.handle(LobbyCall(null), T0)
        assertNull(m.joinCallId)
        // Once Start is pressed the machine's call stands.
        m.handle(LobbyCall(5), T0)
        m.handle(StartTapped(null), T0)
        m.handle(LobbyCall(null), T0)
        assertEquals(5L, m.joinCallId)
    }

    /** The lost call ended meanwhile: no "connection lost" line, and a new call made and hung up on its way out is cancelled when it arrives. */
    @Test
    fun theLostCallEndingClearsItInTheLobby() {
        val m = CallMachine.lobby(7, 5)
        m.handle(StartTapped(null), T0)
        m.handle(PermissionResult(MICROPHONE, true), T0)
        m.handle(PermissionResult(CAMERA, true), T0)
        m.handle(Created(join(call(id = 5, kind = Call.Kind.GROUP))), T0)
        m.handle(RoomConnected, T0)
        m.handle(Disconnected(false), T0)
        assertEquals(Phase.LOBBY, m.state.phase)
        assertEquals(5L, m.state.callId, "connection lost")
        m.handle(LobbyCall(null), T0)
        assertNull(m.state.callId)
        assertNull(m.joinCallId)

        m.handle(StartTapped(true), T0)
        m.handle(PermissionResult(MICROPHONE, true), T0)
        assertEquals(listOf(Os(StartOutgoing), Api(ApiCall.Create(true))), m.handle(PermissionResult(CAMERA, true), T0))
        m.handle(HangUpTapped, T0)
        assertEquals(listOf(Api(ApiCall.Cancel)), m.handle(Created(join(call(id = 6, kind = Call.Kind.GROUP))), T0))
    }

    @Test
    fun outgoingGroupIsTheLobbyAndAGroupRingIsNot() {
        assertTrue(CallMachine.outgoing(7, Media.VIDEO, true).showsLobby)
        assertFalse(CallMachine.outgoing(7, Media.VIDEO, false).showsLobby)
        val callee = ringingCallee(isGroup = true)
        assertFalse(callee.showsLobby)
        callee.handle(AnswerTapped(false), T0)
        assertFalse(callee.showsLobby)
    }

    /** An answered group ring that loses its connection is a lobby like any other: Deltag joins it again. */
    @Test
    fun answeredGroupRingLostConnectionRejoinsFromTheLobby() {
        val m = ringingCallee(isGroup = true)
        m.handle(AnswerTapped(false), T0)
        m.handle(Answered(join(call(kind = Call.Kind.GROUP, state = Call.State.ACTIVE, you = Viewer("joined", true), joined = 3))), T0)
        m.handle(AudioActivated, T0)
        m.handle(RoomConnected, T0)
        assertEquals(Phase.ACTIVE, m.state.phase)
        m.handle(Disconnected(false), T0)
        assertEquals(Phase.LOBBY, m.state.phase)
        assertTrue(m.showsLobby)
        assertEquals(9L, m.joinCallId)
        assertEquals(listOf(RequestPermission(MICROPHONE)), m.handle(StartTapped(null), T0))
        assertEquals(listOf(Os(StartOutgoing), Api(ApiCall.Join)), m.handle(PermissionResult(MICROPHONE, true), T0))
    }

    /** An idle lobby, "Deltag" for a running call included, is no call: its screen gone, or another call asked for, it closes. */
    @Test
    fun anIdleLobbyIsDisposable() {
        val m = CallMachine.lobby(7, 482_915_736_104_827L)
        assertTrue(m.idleLobby)
        assertFalse(m.blocksRing)
        m.handle(StartTapped(null), T0)
        assertFalse(m.idleLobby, "joining: a call on its way")
        // D6: at the prompts nothing has gone out yet; the join does once they are answered.
        assertFalse(m.blocksRing)
        m.handle(PermissionResult(MICROPHONE, true), T0)
        m.handle(PermissionResult(CAMERA, true), T0)
        assertTrue(m.blocksRing)
        assertFalse(CallMachine.outgoing(7, Media.AUDIO, false).idleLobby)
    }

    /** Build C: a group ring answered in the app, then Læg på (the sheet's or the notification's), leaves the room. */
    @Test
    fun anAnsweredGroupRingHungUpLeaves() {
        val m = ringingCallee(Media.VIDEO, isGroup = true)
        m.handle(AnswerTapped(true), T0)
        m.handle(Answered(join(call(kind = Call.Kind.GROUP, state = Call.State.ACTIVE, you = Viewer("joined", true)))), T0)
        m.handle(AudioActivated, T0)
        m.handle(RemoteJoined(11), T0)
        m.handle(RoomConnected, T0)
        assertEquals(Phase.ACTIVE, m.state.phase)
        val fx = m.handle(HangUpTapped, T0)
        assertTrue(Disconnect in fx, "the room is left")
        assertTrue(Close(true) in fx)
        assertEquals(Phase.ENDED, m.state.phase)
    }

    @Test
    fun onlyAnIdleLobbyLetsARingIn() {
        val m = CallMachine.lobby(7, null)
        assertFalse(m.blocksRing)
        m.handle(StartTapped(true), T0)
        // D6: Swift blocks from Start on; Android only once the create has gone out (past the permission prompts).
        m.handle(PermissionResult(MICROPHONE, true), T0)
        m.handle(PermissionResult(CAMERA, true), T0)
        assertTrue(m.blocksRing, "Start pressed: on its way to a call")
        val dial = CallMachine.outgoing(7, Media.AUDIO, false)
        dial.handle(StartTapped(null), T0)
        dial.handle(PermissionResult(MICROPHONE, true), T0)
        assertTrue(dial.blocksRing)
        assertTrue(ringingCallee().blocksRing)
        assertTrue(activeCaller().blocksRing)
    }

    /** The end hold and the busy hold only show how a call ended: a ring closes them and rings (R8). */
    @Test
    fun theEndAndBusyHoldsLetARingIn() {
        val over = activeCaller()
        over.handle(RemoteLeft(12), T0)
        assertEquals(Phase.ENDING, over.state.phase)
        assertFalse(over.blocksRing)
        // Closed for the ring: the OS hears of the held end at once.
        assertEquals(
            listOf(PlayTone(null), Cancel(HOLD), ended(REMOTE_ENDED), Close(true), Emit("ended")),
            over.handle(HangUpTapped, T0),
        )

        val busy = ringingCaller()
        busy.handle(Signal("busy"), T0)
        assertEquals(Phase.ENDING, busy.state.phase)
        assertFalse(busy.blocksRing)
    }

    @Test
    fun lobbyRetryWaitsForTheNewAudioSession() {
        val m = CallMachine.outgoing(7, Media.VIDEO, true)
        m.handle(StartTapped(true), T0)
        m.handle(PermissionResult(MICROPHONE, true), T0)
        m.handle(PermissionResult(CAMERA, true), T0)
        m.handle(AudioActivated, T0)
        m.handle(ApiFailed(ApiCall.Create(true), Problem("callFull", null)), T0)
        assertFalse(m.state.audioActive)
        m.handle(StartTapped(true), T0)
        m.handle(PermissionResult(MICROPHONE, true), T0)
        m.handle(PermissionResult(CAMERA, true), T0)
        m.handle(Created(join(call(kind = Call.Kind.GROUP))), T0)
        assertEquals(ringingEffects, m.handle(RoomConnected, T0))
        assertEquals(emptyList(), m.handle(TimerFired(RINGBACK_DELAY), T0))
        assertEquals(listOf(PublishMic(true), PublishCamera(true), PlayTone(RINGBACK)), m.handle(AudioActivated, T0))
    }

    /** The service of the failed dial reports "started" late, after the lobby is back: it is not the next one's (A2). */
    @Test
    fun aLateActivationOfAFailedDialIsIgnoredInTheLobby() {
        val m = CallMachine.outgoing(7, Media.VIDEO, true)
        m.handle(StartTapped(true), T0)
        m.handle(PermissionResult(MICROPHONE, true), T0)
        m.handle(PermissionResult(CAMERA, true), T0)
        m.handle(ApiFailed(ApiCall.Create(true), Problem("callFull", null)), T0)
        assertEquals(Phase.LOBBY, m.state.phase)
        assertEquals(emptyList(), m.handle(AudioActivated, T0))
        assertFalse(m.state.audioActive)
        m.handle(StartTapped(true), T0)
        m.handle(PermissionResult(MICROPHONE, true), T0)
        m.handle(PermissionResult(CAMERA, true), T0)
        m.handle(Created(join(call(kind = Call.Kind.GROUP))), T0)
        assertEquals(ringingEffects, m.handle(RoomConnected, T0), "no mic before the new dial's audio")
        assertEquals(emptyList(), m.handle(TimerFired(RINGBACK_DELAY), T0), "no ringback either")
    }

    @Test
    fun lobbyJoinsCallInProgress() {
        val m = CallMachine.outgoing(7, Media.VIDEO, true)
        m.handle(StartTapped(true), T0)
        m.handle(PermissionResult(MICROPHONE, true), T0)
        m.handle(PermissionResult(CAMERA, true), T0)
        assertEquals(listOf(Api(ApiCall.Join)), m.handle(ApiFailed(ApiCall.Create(true), Problem("callInProgress", 5)), T0))
        assertEquals(listOf(connect), m.handle(Created(join(call(id = 5, kind = Call.Kind.GROUP, joined = 2))), T0))
        assertEquals(5L, m.state.callId)
        m.handle(AudioActivated, T0)
        assertEquals(
            listOf(PublishMic(true), PublishCamera(true), Os(OutgoingConnected), Emit("active")), m.handle(RoomConnected, T0),
            "joining a running call does not ring",
        )
    }

    private fun ringingGroup(): CallMachine {
        val m = CallMachine.outgoing(7, Media.VIDEO, true)
        m.handle(StartTapped(true), T0)
        m.handle(PermissionResult(MICROPHONE, true), T0)
        m.handle(PermissionResult(CAMERA, true), T0)
        m.handle(Created(join(call(kind = Call.Kind.GROUP))), T0)
        m.handle(AudioActivated, T0)
        assertEquals(listOf(PublishMic(true), PublishCamera(true)) + ringingEffects, m.handle(RoomConnected, T0))
        assertEquals(listOf(PlayTone(RINGBACK)), m.handle(TimerFired(RINGBACK_DELAY), T0))
        return m
    }

    @Test
    fun groupRingbackStopsAtFirstJoinOrTimer() {
        // D4 (A19): the timer starts at the first join; alone at the ring's end, none (as Swift).
        val j = ringingGroup()
        assertEquals(
            listOf(Cancel(RING), Cancel(POLL), PlayTone(null), Os(OutgoingConnected), Emit("active")),
            j.handle(RemoteJoined(12), T0),
        )
        assertEquals(T0, j.state.connectedAt)

        val t = ringingGroup()
        assertEquals(
            listOf(Cancel(POLL), PlayTone(null), Os(OutgoingConnected), Emit("active")), t.handle(TimerFired(RING), T0),
            "a group call stays up",
        )
        assertEquals(Phase.ACTIVE, t.state.phase)
        assertNull(t.state.connectedAt)

        // A notify-only group has no ringback.
        val n = CallMachine.outgoing(7, Media.VIDEO, true)
        n.handle(StartTapped(false), T0)
        n.handle(PermissionResult(MICROPHONE, true), T0)
        n.handle(PermissionResult(CAMERA, true), T0)
        n.handle(Created(join(call(kind = Call.Kind.GROUP, ringMode = Call.RingMode.NOTIFY))), T0)
        assertEquals(listOf(Os(OutgoingConnected), Emit("active")), n.handle(RoomConnected, T0))
    }

    // Android deltas (A7, A17, A19), each with its own test

    /** D1: Android's holds are Signal-Android's, 1 s for an end and 2 s for busy. */
    @Test
    fun androidHoldsAreSignals() {
        val m = ringingCaller()
        assertEquals(Start(HOLD, 1.0), m.handle(Signal("declined"), T0).last())
        val b = ringingCaller()
        assertEquals(listOf(PlayTone(BUSY), Start(BUSY_RESET, 2.0)), b.handle(Signal("busy"), T0).takeLast(2))
    }

    /** D2: one short buzz when the connection drops, not one per reconnect event. */
    @Test
    fun reconnectingVibratesOnce() {
        val m = activeCaller()
        assertEquals(listOf(Vibrate(50)), m.handle(Reconnecting, T0))
        assertEquals(emptyList(), m.handle(Reconnecting, T0), "already reconnecting")
        assertEquals(emptyList(), m.handle(Reconnected, T0))
        assertEquals(listOf(Vibrate(50)), m.handle(Reconnecting, T0), "a new drop buzzes again")

        val r = ringingCaller()
        assertEquals(listOf(Vibrate(50)), r.handle(Reconnecting, T0))
        assertEquals(emptyList(), CallMachine.lobby(7, null).handle(Reconnecting, T0))
    }

    /** D2: Swift's end vibration is iOS only. */
    @Test
    fun remoteEndDoesNotVibrate() {
        val ends = listOf<Pair<() -> CallMachine, Event>>(
            { activeCaller() } to RemoteLeft(12), { activeCaller() } to RoomDeleted, { ringingCaller() } to Signal("declined"),
            { ringingCaller() } to Signal("expired"), { ringingCaller() } to TimerFired(RING), { activeCaller() } to Disconnected(false),
        )
        for ((make, e) in ends) {
            val m = make()
            val fx = m.handle(e, T0)
            assertEquals(Phase.ENDING, m.state.phase, "$e")
            assertTrue(fx.none { it is Vibrate }, "$e $fx")
        }
    }

    /** D3: declining in the app shows "Afslutter…" for END_HOLD; the ring stops at once. */
    @Test
    fun declineShowsEndingForOneSecond() {
        val m = ringingCallee()
        assertEquals(
            listOf(Api(ApiCall.Decline), Cancel(RING), Cancel(POLL), ended(REMOTE_ENDED), Start(HOLD, 1.0)),
            m.handle(DeclineTapped, T0),
        )
        assertEquals(Phase.ENDING, m.state.phase)
        assertEquals(StatusKey.ENDING_CALL, m.state.status)
        assertEquals("endingCall", StatusKey.ENDING_CALL.key)
        assertFalse(m.blocksRing)
        assertEquals(listOf(Close(false), Emit("ended")), m.handle(TimerFired(HOLD), T0))
        assertEquals(Phase.ENDED, m.state.phase)

        // The hang-up button while ringing is a decline too; tapped again during the hold, it closes at once.
        val h = ringingCallee()
        assertEquals(ended(REMOTE_ENDED), h.handle(HangUpTapped, T0)[3])
        assertEquals(StatusKey.ENDING_CALL, h.state.status)
        assertEquals(listOf(Cancel(HOLD), Close(true), Emit("ended")), h.handle(HangUpTapped, T0))
    }

    /** D3: a decline from the notification (app in the background) closes at once. */
    @Test
    fun declineInBackgroundClosesAtOnce() {
        val m = ringingCallee()
        m.handle(AppActive(false), T0)
        assertEquals(
            listOf(Api(ApiCall.Decline), Cancel(RING), Cancel(POLL), ended(REMOTE_ENDED), Close(true), Emit("ended")),
            m.handle(DeclineTapped, T0),
        )
        assertEquals(Phase.ENDED, m.state.phase)
        assertEquals(StatusKey.ENDED, m.state.status)
    }

    /** D4 (A19): a group call's timer starts at the first join, never while this phone is alone in it. */
    @Test
    fun groupTimerStartsAtFirstJoin() {
        val j = ringingGroup()
        assertNull(j.state.connectedAt, "no timer while ringing")
        j.handle(RemoteJoined(12), T0 + 7_000)
        assertEquals(T0 + 7_000, j.state.connectedAt)
        j.handle(RemoteJoined(13), T0 + 9_000)
        assertEquals(T0 + 7_000, j.state.connectedAt, "the first join only")

        // Nobody answered within the ring: up, alone, no timer; it starts at the first join.
        val t = ringingGroup()
        t.handle(TimerFired(RING), T0 + 60_000)
        assertEquals(Phase.ACTIVE, t.state.phase)
        assertNull(t.state.connectedAt)
        t.handle(RemoteJoined(12), T0 + 75_000)
        assertEquals(T0 + 75_000, t.state.connectedAt)

        // A notify-only creator is active at once, alone: no timer until someone joins.
        val n = CallMachine.outgoing(7, Media.VIDEO, true)
        n.handle(StartTapped(false), T0)
        n.handle(PermissionResult(MICROPHONE, true), T0)
        n.handle(PermissionResult(CAMERA, true), T0)
        n.handle(Created(join(call(kind = Call.Kind.GROUP, ringMode = Call.RingMode.NOTIFY))), T0)
        n.handle(RoomConnected, T0 + 1_000)
        assertEquals(Phase.ACTIVE, n.state.phase)
        assertNull(n.state.connectedAt)
        n.handle(RemoteJoined(12), T0 + 30_000)
        assertEquals(T0 + 30_000, n.state.connectedAt)

        // Joining a running call (two in it): from the first remote the room reports; a lost connection resets it.
        val l = joiningLobby()
        l.handle(StartTapped(null), T0)
        l.handle(PermissionResult(MICROPHONE, true), T0)
        l.handle(Created(join(call(id = 5, kind = Call.Kind.GROUP, joined = 2))), T0)
        l.handle(RoomConnected, T0 + 2_000)
        assertNull(l.state.connectedAt, "the room reports its people after it connects")
        l.handle(RemoteJoined(100), T0 + 2_050)
        l.handle(RemoteJoined(101), T0 + 2_060)
        assertEquals(T0 + 2_050, l.state.connectedAt)
        l.handle(Disconnected(false), T0 + 5_000)
        assertNull(l.state.connectedAt)
    }

    /** D4 (A19): someone joined while the connection was back to RECONNECTING: the timer starts as it comes back. */
    @Test
    fun groupTimerStartsWhenAJoinCameDuringReconnecting() {
        val m = ringingGroup()
        m.handle(TimerFired(RING), T0 + 60_000)
        assertEquals(Phase.ACTIVE, m.state.phase)
        assertNull(m.state.connectedAt, "alone")
        m.handle(Reconnecting, T0 + 61_000)
        m.handle(RemoteJoined(12), T0 + 62_000)
        assertNull(m.state.connectedAt, "not while reconnecting")
        m.handle(Reconnected, T0 + 63_000)
        assertEquals(Phase.ACTIVE, m.state.phase)
        assertEquals(T0 + 63_000, m.state.connectedAt)

        // Still alone after the reconnect: no timer.
        val a = ringingGroup()
        a.handle(TimerFired(RING), T0 + 60_000)
        a.handle(Reconnecting, T0 + 61_000)
        a.handle(Reconnected, T0 + 63_000)
        assertNull(a.state.connectedAt)
    }

    private fun cancelPushed(): CallMachine {
        val m = ringingCallee()
        assertEquals(listOf(Api(ApiCall.Get)), m.handle(RingCancelled, T0))
        assertEquals(Phase.INCOMING, m.state.phase, "the poll decides")
        return m
    }

    /** D5 (A7): a `call_cancel` push polls; the poll says how it ended. */
    @Test
    fun cancelPushPollsThenEndsAnsweredElsewhere() {
        val m = cancelPushed()
        assertEquals(
            listOf(Cancel(RING), Cancel(POLL), ended(ANSWERED_ELSEWHERE), Close(true), Emit("ended")),
            m.handle(Polled(call(you = Viewer("joined", false))), T0),
        )
        assertEquals(StatusKey.ANSWERED_ELSEWHERE, m.state.status)

        // A poll that still says ringing decides as usual: it rings on, and a later failed poll polls again.
        val r = cancelPushed()
        assertEquals(listOf(Start(POLL, 1.0)), r.handle(Polled(call()), T0))
        assertEquals(listOf(Start(POLL, 1.0)), r.handle(ApiFailed(ApiCall.Get, null), T0))
        assertEquals(Phase.INCOMING, r.state.phase)
    }

    /** D5: when the poll after a cancel push fails, the ring ends anyway (the push said so). */
    @Test
    fun cancelPushWithFailedPollEnds() {
        val m = cancelPushed()
        assertEquals(
            listOf(Cancel(RING), Cancel(POLL), ended(REMOTE_ENDED), Close(true), Emit("ended")),
            m.handle(ApiFailed(ApiCall.Get, null), T0),
        )
        assertEquals(Phase.ENDED, m.state.phase)
        assertEquals(StatusKey.ENDED, m.state.status)
    }

    /** D5: only a ringing callee listens to a cancel push. */
    @Test
    fun cancelPushOutsideRingingIsIgnored() {
        val accepting = ringingCallee()
        accepting.handle(AnswerTapped(false), T0)
        assertEquals(emptyList(), accepting.handle(RingCancelled, T0))
        assertEquals(emptyList(), accepting.handle(ApiFailed(ApiCall.Get, null), T0))
        assertEquals(Phase.ACCEPTING, accepting.state.phase)
        assertEquals(emptyList(), activeCaller().handle(RingCancelled, T0))
        assertEquals(emptyList(), CallMachine.lobby(7, 5).handle(RingCancelled, T0))
        val over = ringingCallee()
        over.handle(DeclineTapped, T0)
        assertEquals(emptyList(), over.handle(RingCancelled, T0))
    }

    /**
     * D6: a dial at its permission prompt has sent nothing (the create or join goes out only past it). The call
     * screen is out of Recents, so a prompt left with Home may never answer: such a dial is no call. A ring or
     * another conversation's call closes it, and so does its screen going away; once the request is out, it is one.
     */
    @Test
    fun aDialAtItsPermissionPromptIsDisposable() {
        val dial = CallMachine.outgoing(7, Media.VIDEO, false)
        assertTrue(dial.unsent)
        assertEquals(listOf(RequestPermission(MICROPHONE)), dial.handle(StartTapped(null), T0))
        assertEquals(Phase.PREFLIGHT, dial.state.phase)
        assertTrue(dial.unsent)
        assertFalse(dial.blocksRing, "at the mic prompt: nothing sent")
        assertEquals(listOf(RequestPermission(CAMERA)), dial.handle(PermissionResult(MICROPHONE, true), T0))
        assertFalse(dial.blocksRing, "at the camera prompt: nothing sent")
        // Closed for a ring: nothing to cancel on the server, nothing told to the OS.
        assertEquals(listOf(Close(true)), dial.handle(HangUpTapped, T0))
        assertEquals(Phase.ENDED, dial.state.phase)

        val sent = CallMachine.outgoing(7, Media.AUDIO, false)
        sent.handle(StartTapped(null), T0)
        assertTrue(Api(ApiCall.Create(null)) in sent.handle(PermissionResult(MICROPHONE, true), T0))
        assertFalse(sent.unsent)
        assertTrue(sent.blocksRing, "the create is out: a call")

        // The lobby's Start at its prompts: the same.
        val lobby = CallMachine.lobby(7, 5)
        assertTrue(lobby.unsent)
        lobby.handle(StartTapped(null), T0)
        assertTrue(lobby.unsent)
        assertFalse(lobby.blocksRing)
        lobby.handle(PermissionResult(MICROPHONE, true), T0)
        assertTrue(lobby.unsent, "at the camera prompt")
        assertTrue(Api(ApiCall.Join) in lobby.handle(PermissionResult(CAMERA, true), T0))
        assertFalse(lobby.unsent)
        assertTrue(lobby.blocksRing)

        assertFalse(ringingCallee().unsent)
        assertFalse(activeCaller().unsent)
    }

    /** RF3: the service (Os(StartOutgoing)) is up before the create goes out, and long before the room connects. */
    @Test
    fun outgoingNeverConnectsBeforeTheService() {
        for (media in Media.entries) {
            val m = CallMachine.outgoing(7, media, false)
            val lists = listOf(
                StartTapped(null), PermissionResult(MICROPHONE, true), PermissionResult(CAMERA, true),
                Created(join()), AudioActivated, RoomConnected,
            ).map { m.handle(it, T0) }
            val flat = lists.flatten()
            val service = flat.indexOf(Os(StartOutgoing))
            val create = flat.indexOf(Api(ApiCall.Create(null)))
            val connected = flat.indexOf(connect)
            assertTrue(service >= 0 && create >= 0 && connected >= 0, "$media $flat")
            assertTrue(service < create, "$media: the service starts first, in the same or an earlier list")
            assertTrue(lists.indexOfFirst { Os(StartOutgoing) in it } <= lists.indexOfFirst { Api(ApiCall.Create(null)) in it })
            assertTrue(connected > create, "$media: connect only after both")
        }
    }
}
