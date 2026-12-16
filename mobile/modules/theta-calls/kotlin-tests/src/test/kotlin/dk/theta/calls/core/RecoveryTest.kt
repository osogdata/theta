package dk.theta.calls.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs

/** Spike §2 "Killed app": a Besvar tap whose ring this process no longer holds asks the server, then answers or gives up. */
class RecoveryTest {
    private val id = 482915736104827L
    private val conversation = 739104826517394L
    private val base = fixture("call.json").replace("482910537261904", "$id").replace("\"conversationId\":7", "\"conversationId\":$conversation")
    private fun call(vararg swaps: Pair<String, String>): Call {
        var json = base
        for ((a, b) in swaps) json = json.replace(a, b)
        return Call.from(dataOf(json))
    }
    private val created = call().createdAt
    private val now = created + 10_000

    @Test
    fun aCallStillRingingForMeIsAnsweredWithFifteenDigitIds() {
        val d = Recovery.decide(call(), id, now, hasSession = true)
        assertIs<Recovery.Answer>(d)
        assertEquals(id, d.p.callId)
        assertEquals(conversation, d.p.conversationId)
        assertEquals(Media.VIDEO, d.p.media)
        assertEquals(false, d.p.isGroup)
        assertEquals(call().expiresAt, d.p.expiresAt)
        assertEquals(11L, d.p.caller.id)
        assertEquals("call_ring", d.p.type)
    }

    @Test
    fun aGroupCallAlreadyActiveStillRingsForMe() {
        val d = Recovery.decide(call("\"kind\":\"direct\"" to "\"kind\":\"group\"", "\"state\":\"ringing\",\"endReason\"" to "\"state\":\"active\",\"endReason\""), id, now, true)
        assertIs<Recovery.Answer>(d)
        assertEquals(true, d.p.isGroup)
    }

    @Test
    fun givesUpWithoutASessionOrAnAnswer() {
        assertEquals(Recovery.GiveUp(Recovery.Why.NO_SESSION), Recovery.decide(call(), id, now, hasSession = false))
        assertEquals(Recovery.GiveUp(Recovery.Why.FAILED), Recovery.decide(null, id, now, true))
        assertEquals(Recovery.GiveUp(Recovery.Why.FAILED), Recovery.decide(call(), id + 1, now, true))
    }

    @Test
    fun givesUpOnAnEndedCall() {
        val ended = call("\"state\":\"ringing\",\"endReason\":null" to "\"state\":\"ended\",\"endReason\":\"cancelled\"")
        assertEquals(Recovery.GiveUp(Recovery.Why.ENDED), Recovery.decide(ended, id, now, true))
    }

    @Test
    fun givesUpWhenAnsweredOrDeclinedElsewhereOrMissed() {
        val joined = call("{\"state\":\"ringing\",\"answeredHere\":false}" to "{\"state\":\"joined\",\"answeredHere\":false}")
        val declined = call("{\"state\":\"ringing\",\"answeredHere\":false}" to "{\"state\":\"declined\",\"answeredHere\":false}")
        val missed = call("{\"state\":\"ringing\",\"answeredHere\":false}" to "{\"state\":\"missed\",\"answeredHere\":false}")
        assertEquals(Recovery.GiveUp(Recovery.Why.ELSEWHERE), Recovery.decide(joined, id, now, true))
        assertEquals(Recovery.GiveUp(Recovery.Why.ELSEWHERE), Recovery.decide(declined, id, now, true))
        assertEquals(Recovery.GiveUp(Recovery.Why.ENDED), Recovery.decide(missed, id, now, true))
    }

    @Test
    fun givesUpOnARingPastItsExpiry() {
        assertEquals(Recovery.GiveUp(Recovery.Why.EXPIRED), Recovery.decide(call(), id, call().expiresAt, true))
    }
}
