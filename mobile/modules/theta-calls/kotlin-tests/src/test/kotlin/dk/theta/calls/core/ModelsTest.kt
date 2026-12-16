package dk.theta.calls.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlin.test.assertFailsWith
import org.json.JSONObject

class ModelsTest {
    @Test
    fun decodesCallFixture() {
        val body = fixture("call.json")
        val call = Call.from(dataOf(body))
        assertEquals(482910537261904L, call.id)
        assertEquals(Call.State.RINGING, call.state)
        assertFalse(call.you.answeredHere)
        assertEquals(60_000L, call.expiresAt - call.createdAt)
        assertEquals("s-3", JSONObject(body).getJSONObject("meta").getString("state"))
        assertNull(call.endReason)
    }

    @Test
    fun decodesCallJoinWithNullConnection() {
        val j = CallJoin.from(dataOf(fixture("call-join-null.json")))
        assertNull(j.connection)
        assertEquals(Call.EndReason.CANCELLED, j.call.endReason)
        assertNotNull(j.call.endedAt)
    }

    /** A server that learned a new end reason: the call still decodes, its reason unknown (null), never a failed poll. */
    @Test
    fun anUnknownEndReasonDecodesAsNil() {
        val json = fixture("call-join-null.json").replace("\"endReason\":\"cancelled\"", "\"endReason\":\"somethingNew\"")
        val j = CallJoin.from(dataOf(json))
        assertNull(j.call.endReason)
        assertEquals(Call.State.ENDED, j.call.state)
        val o = CallApi.decode(200, json, CallJoin::from)
        assertTrue(o is Outcome.Ok, "$o")
        assertNull((o as Outcome.Ok).value.call.endReason)
    }

    @Test
    fun decodesCallJoinWithConnection() {
        val j = CallJoin.from(dataOf(fixture("call-join.json")))
        assertEquals("wss://livekit.example.test", j.connection?.url)
        assertTrue(j.call.you.answeredHere)
    }

    @Test
    fun decodesProblemCallInProgressWithCallId() {
        val p = Problem.from(JSONObject(fixture("problem-call-in-progress.json")).getJSONObject("error"))
        assertEquals("callInProgress", p.code)
        assertEquals(482910537261904L, p.callId)
    }

    /** RF1: a random 15-digit public id does not fit an Int. */
    @Test
    fun fifteenDigitIdsSurvive() {
        val json = fixture("call.json").replace("482910537261904", "482915736104827")
        assertEquals(482915736104827L, Call.from(dataOf(json)).id)
    }

    @Test
    fun unknownEndReasonIsNull() {
        val json = fixture("call.json").replace("\"endReason\":null", "\"endReason\":\"nope\"")
        assertNull(Call.from(dataOf(json)).endReason)
    }

    @Test
    fun anUnknownStateThrows() {
        val json = fixture("call.json").replace("\"state\":\"ringing\",\"endReason\"", "\"state\":\"paused\",\"endReason\"")
        assertFailsWith<Exception> { Call.from(dataOf(json)) }
        assertTrue(CallApi.decode(200, json, Call::from) is Outcome.Transport)
    }

    @Test
    fun statsCarryEveryKeyAndThePlatform() {
        val s = CallStats(40.0, null, null, 0.0, null, "udp", "1.0.12").toJson()
        assertEquals("android", s.getString("platform"))
        assertTrue(s.isNull("rttMsP95"))
        assertTrue(s.has("rttMsP95"))
    }
}
