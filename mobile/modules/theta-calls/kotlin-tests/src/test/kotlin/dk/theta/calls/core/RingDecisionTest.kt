package dk.theta.calls.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** Android's own rules (no PushKit "report and end"): the Swift RingDecisionTests are not ported. */
class RingDecisionTest {
    private val now = Iso.parse("2026-12-01T10:15:30.000Z")!!
    private fun body() = fixture("ring-payload.json")

    private fun decide(b: String = body(), at: Long = now, session: Boolean = true, blocks: Boolean = false) =
        RingPayload.decide(b, at, session, blocks)

    @Test
    fun garbageIsIgnored() {
        for (b in listOf("", "not json", "{}", """{"type":"call_ring"}""")) {
            assertEquals(RingDecision.Ignore(IgnoreReason.GARBAGE), decide(b), b)
        }
    }

    @Test
    fun unknownTypeIsIgnored() {
        assertEquals(RingDecision.Ignore(IgnoreReason.GARBAGE), decide(body().replace("call_ring", "message")))
    }

    @Test
    fun noSessionIsIgnored() {
        assertEquals(RingDecision.Ignore(IgnoreReason.NO_SESSION), decide(session = false))
        // garbage is judged before the session
        assertEquals(RingDecision.Ignore(IgnoreReason.GARBAGE), decide("{}", session = false, blocks = true))
    }

    @Test
    fun staleIsIgnored() {
        val late = Iso.parse("2026-12-01T10:16:00.123Z")!!
        assertEquals(RingDecision.Ignore(IgnoreReason.STALE), decide(at = late))
        assertEquals(RingDecision.Ignore(IgnoreReason.STALE), decide(at = late + 1))
    }

    @Test
    fun blockingCallIsBusy() {
        assertEquals(RingDecision.Ignore(IgnoreReason.BUSY), decide(blocks = true))
    }

    @Test
    fun freshPushRings() {
        val d = decide()
        assertTrue(d is RingDecision.Ring, "$d")
        val p = (d as RingDecision.Ring).p
        assertEquals("Mette", p.caller.name)
        assertEquals("Fredagsbar", p.group?.name)
        assertEquals(5, p.group?.memberCount)
        assertTrue(p.isGroup)
        assertEquals("Fredagsbar", p.displayName)
        assertTrue(p.isVideo)
    }

    @Test
    fun ringFromFixtureWithFifteenDigitIds() {
        val b = body().replace("482910537261904", "482915736104827").replace("\"conversation_id\":7", "\"conversation_id\":482915736104828").replace("\"id\":11", "\"id\":482915736104829")
        val p = (decide(b) as RingDecision.Ring).p
        assertEquals(482915736104827L, p.callId)
        assertEquals(482915736104828L, p.conversationId)
        assertEquals(482915736104829L, p.caller.id)
    }

    @Test
    fun displayNameIsTheCallerWithoutAGroupName() {
        val direct = body().replace("\"is_group\":true", "\"is_group\":false").replace("\"group\":{\"name\":\"Fredagsbar\",\"avatar\":null,\"member_count\":5}", "\"group\":null").replace("\"media\":\"video\"", "\"media\":\"audio\"")
        val p = (decide(direct) as RingDecision.Ring).p
        assertNull(p.group)
        assertEquals("Mette", p.displayName)
        assertEquals(false, p.isVideo)
    }

    @Test
    fun cancelIdReadsOnlyCallCancel() {
        assertEquals(482910537261904L, RingPayload.cancelId("""{"type":"call_cancel","call_id":482910537261904}"""))
        assertNull(RingPayload.cancelId(body()))
        assertNull(RingPayload.cancelId("""{"type":"call_cancel"}"""))
        assertNull(RingPayload.cancelId("nope"))
    }
}
