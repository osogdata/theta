package dk.theta.calls.core

import java.net.URI
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

// The twin of swift-tests/.../EffectApiTests.swift, with Long ids.

private const val T0 = 1_800_000_000_000L
private val api = CallApi("https://theta.example.test/api/v1", "tok", "UA")

private fun call(id: Long = 9) = Call(
    id = id, conversationId = 7, kind = Call.Kind.DIRECT, media = Media.AUDIO, ringMode = Call.RingMode.RING,
    state = Call.State.RINGING, endReason = null, createdBy = 11, createdAt = T0, answeredAt = null, endedAt = null,
    expiresAt = T0 + 60_000, participants = emptyList(), you = Viewer("ringing", false), autoMuteAt = 8,
)

private fun payload(media: Media = Media.AUDIO, isGroup: Boolean = false, groupName: String? = "Fredagsbar", callId: Long = 9) = RingPayload(
    type = "call_ring", callId = callId, conversationId = 7, media = media, isGroup = isGroup,
    caller = RingPayload.Person(11, "Mette", null),
    group = if (isGroup) RingPayload.Group(groupName, null, 5) else null,
    expiresAt = T0 + 45_000,
)

class EffectApiTest {
    private fun url(m: CallMachine, a: ApiCall, ifChanged: String? = null): Request? =
        m.endpoint(a, "android-1", ifChanged, "k")?.let(api::request)

    private fun path(r: Request?) = URI(r!!.url).path

    @Test
    fun createCarriesConversationMediaRingAndKey() {
        val m = CallMachine.outgoing(7, Media.VIDEO, true)
        val r = url(m, ApiCall.Create(false))!!
        assertEquals("/api/v1/conversations/7/calls", path(r))
        assertEquals("""{"media":"video","ring":false}""", r.body)
        assertEquals("k", r.headers["Idempotency-Key"])
    }

    @Test
    fun answerDeclineAndPollCarryTheDeviceId() {
        val m = CallMachine.incoming(payload())
        assertEquals("/api/v1/calls/9/answer", path(url(m, ApiCall.Answer)))
        assertEquals("""{"deviceId":"android-1"}""", url(m, ApiCall.Decline)!!.body)
        val poll = url(m, ApiCall.Get, ifChanged = "s-2")!!
        assertEquals("/api/v1/calls/9", path(poll))
        val q = URI(poll.url).query
        assertTrue(q.contains("deviceId=android-1"), q)
        assertTrue(q.contains("ifChanged=s-2"), q)
    }

    @Test
    fun joinAfterCallInProgressTargetsTheRunningCall() {
        val m = CallMachine.outgoing(7, Media.VIDEO, true)
        m.handle(Event.StartTapped(true), T0)
        m.handle(Event.PermissionResult(Device.MICROPHONE, true), T0)
        m.handle(Event.PermissionResult(Device.CAMERA, true), T0)
        assertEquals(
            listOf<Effect>(Effect.Api(ApiCall.Join)),
            m.handle(Event.ApiFailed(ApiCall.Create(true), Problem("callInProgress", 5)), T0),
        )
        assertEquals("/api/v1/calls/5/join", path(url(m, ApiCall.Join)))
    }

    @Test
    fun noCallIdAndStatsHaveNoEndpoint() {
        val m = CallMachine.outgoing(7, Media.AUDIO, false)
        assertNull(url(m, ApiCall.Cancel))
        assertNull(url(m, ApiCall.Get))
        assertNull(url(CallMachine.incoming(payload()), ApiCall.Stats))
    }

    @Test
    fun joinOutcomesFeedBack() {
        val join = CallJoin(call(), Connection("wss://lk.test", "t"))
        assertTrue(ApiCall.Create(null).event(Outcome.Ok(join, null)) is Event.Created)
        assertTrue(ApiCall.Join.event(Outcome.Ok(join, null)) is Event.Created)
        assertTrue(ApiCall.Answer.event(Outcome.Ok(join, null)) is Event.Answered)
        val p = ApiCall.Answer.event(Outcome.Problem(Problem("callEnded", null), 409))
        assertEquals(Event.ApiFailed(ApiCall.Answer, Problem("callEnded", null)), p)
        assertEquals(Event.ApiFailed(ApiCall.Join, null), ApiCall.Join.event(Outcome.Transport))
        assertEquals(Event.ApiFailed(ApiCall.Create(true), null), ApiCall.Create(true).event(Outcome.Unauthorized))
    }

    @Test
    fun pollOutcomesFeedBack() {
        assertEquals(Event.Polled(call(4)), polled(Outcome.Ok(call(4), "s")))
        assertEquals(Event.ApiFailed(ApiCall.Get, null), polled(Outcome.Unchanged))
        assertEquals(Event.ApiFailed(ApiCall.Get, null), polled(Outcome.Problem(Problem("notFound", null), 404)))
    }

    /** Swift's CallKit handle has no Android twin; the ring notification shows `displayName` and `isVideo`. */
    @Test
    fun callKitShowsTheCallerOrTheGroup() {
        val direct = payload(media = Media.AUDIO)
        assertEquals("Mette", direct.displayName)
        assertFalse(direct.isVideo)
        assertTrue(payload(media = Media.VIDEO).isVideo)
        val group = payload(media = Media.AUDIO, isGroup = true)
        assertEquals("Fredagsbar", group.displayName)
        assertTrue(group.isVideo)
        assertEquals("Mette", payload(isGroup = true, groupName = null).displayName)
        assertEquals("Mette", payload(isGroup = true, groupName = "").displayName)
    }

    /** Review Focus 1: a 15-digit id reaches the path whole. */
    @Test
    fun fifteenDigitIdsReachThePath() {
        val m = CallMachine.incoming(payload(callId = 482915736104827))
        assertEquals("/api/v1/calls/482915736104827/answer", path(url(m, ApiCall.Answer)))
        val l = CallMachine.lobby(7, 482910537261904)
        assertEquals("/api/v1/calls/482910537261904/join", path(url(l, ApiCall.Join)))
    }
}
