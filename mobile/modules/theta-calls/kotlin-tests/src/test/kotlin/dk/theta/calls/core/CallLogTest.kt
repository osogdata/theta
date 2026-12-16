package dk.theta.calls.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import org.json.JSONArray

class CallLogTest {
    private class Clock(var now: Long)

    private fun log(clock: Clock = Clock(1_000)) = CallLog { clock.now }

    @Test
    fun timesAreMsSinceTheLogOpened() {
        val clock = Clock(1_000)
        val l = log(clock)
        l.add("phase:connecting")
        clock.now = 1_250
        l.add("connect:ok", null)
        assertEquals(listOf(0L, 250L), l.entries.map { it.t })
        assertEquals(listOf("phase:connecting", "connect:ok"), l.entries.map { it.ev })
    }

    /** A clock that goes back (a time change) never makes a negative time: the route takes t >= 0. */
    @Test
    fun timeNeverNegative() {
        val clock = Clock(5_000)
        val l = log(clock)
        clock.now = 4_000
        l.add("phase:ended")
        assertEquals(0L, l.entries.single().t)
    }

    @Test
    fun keepsTheLastThreeHundred() {
        val l = log()
        repeat(10_000) { l.add("ev:$it") }
        assertEquals(CallLog.MAX, l.entries.size)
        assertEquals(300, CallLog.MAX)
        assertEquals("ev:9700", l.entries.first().ev)
        assertEquals("ev:9999", l.entries.last().ev)
    }

    @Test
    fun jsonHasTEvAndDOnlyWhenSet() {
        val l = log()
        l.add("connect:start")
        l.add("connect:fail", "IOException: timeout")
        val a = JSONArray(l.toJson())
        assertEquals(2, a.length())
        assertFalse(a.getJSONObject(0).has("d"))
        assertEquals("IOException: timeout", a.getJSONObject(1).getString("d"))
        assertEquals(0, a.getJSONObject(1).getLong("t"))
        assertEquals("""[{"ev":"connect:start","t":0},{"d":"IOException: timeout","ev":"connect:fail","t":0}]""", l.toJson())
    }

    /** The backend's `ev` is /^[a-z][a-z0-9_.:-]{0,47}$/: anything else is made to fit, never sent as it is (a 400 would lose the stats). */
    @Test
    fun eventCodesAreMadeValid() {
        val ok = Regex("^[a-z][a-z0-9_.:-]{0,47}$")
        for (raw in listOf("Phase:ACTIVE", "audio:BLUETOOTH HEADSET", "9lives", "", "x".repeat(80), "api:get:transport")) {
            assertTrue(ok.matches(CallLog.code(raw)), "${CallLog.code(raw)} from $raw")
        }
        assertEquals("phase:active", CallLog.code("Phase:ACTIVE"))
        assertEquals("api:get:transport", CallLog.code("api:get:transport"))
        assertEquals("audio:bluetooth_headset", CallLog.code("audio:BLUETOOTH HEADSET"))
    }

    /** The details carry no query strings (a LiveKit URL's token) and no IP addresses, and fit 160 characters. */
    @Test
    fun detailsAreScrubbed() {
        assertEquals(
            "ConnectException: Failed to connect to wss://lk.example.test/rtc",
            CallLog.scrub("ConnectException: Failed to connect to wss://lk.example.test/rtc?access_token=eyJabc&auto_subscribe=1"),
        )
        assertEquals("SocketTimeoutException: from <ip> to <ip>", CallLog.scrub("SocketTimeoutException: from 10.0.2.15 to 192.168.1.20"))
        assertEquals("ICE: <ip> failed", CallLog.scrub("ICE: 2001:db8:85a3:0:0:8a2e:370:7334 failed"))
        // Compressed, as a phone's cellular address usually is.
        assertEquals("ConnectException: from /<ip> to <ip>", CallLog.scrub("ConnectException: from /2a02:aa7:4600::1f to 2001:db8::7"))
        assertEquals("loopback <ip>", CallLog.scrub("loopback ::1"))
        assertEquals(160, CallLog.scrub("y".repeat(500)).length)
        // Times stay readable.
        assertEquals("at 12:30:45", CallLog.scrub("at 12:30:45"))
    }

    @Test
    fun listenerHearsEveryEntry() {
        val l = log()
        val heard = mutableListOf<CallLog.Entry>()
        l.listener = { heard += it }
        l.add("mic:off")
        l.add("cam:on")
        assertEquals(l.entries, heard)
    }

    /** What the stats send: the newest 300 entries as maps (the route's shape). */
    @Test
    fun statsCarryEndCauseAndLog() {
        val l = log()
        l.add("phase:active")
        l.add("end:failed", "room")
        val s = CallStats(40.0, null, null, 0.0, null, "udp", "1.0.14", endCause = EndCause.FAILED.wire, log = l.entries)
        val body = CallApi("https://x.test/api/v1", "t", "ua").request(Endpoint.Stats(5, s)).body!!
        assertTrue(body.contains(""""endCause":"failed""""), body)
        assertTrue(body.contains(""""log":[{"ev":"phase:active","t":0},{"d":"room","ev":"end:failed","t":0}]"""), body)
        assertTrue(body.startsWith("""{"appVersion":"1.0.14","candidate":"udp","endCause":"failed""""), "sorted keys: $body")
    }

    @Test
    fun endCauseWireNames() {
        assertEquals(
            listOf("remoteEnded", "unanswered", "answeredElsewhere", "declinedElsewhere", "failed"),
            EndCause.entries.map { it.wire },
        )
        assertEquals("hungUp", CallStats.HUNG_UP)
        // Without a cause or a log (a summary of its own): endCause null, log empty.
        val body = CallApi("https://x.test/api/v1", "t", "ua").request(Endpoint.Stats(5, CallStats(null, null, null, null, null, null, null))).body!!
        assertTrue(body.contains(""""endCause":null"""), body)
        assertTrue(body.contains(""""log":[]"""), body)
    }
}
