package dk.theta.calls.core

import java.net.URI
import java.net.URLDecoder
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

class CallApiTest {
    private val api = CallApi("https://theta.example.test/api/v1", "tok", "Theta/1 Android")

    private fun checkHeaders(r: Request, body: Boolean) {
        assertEquals("Bearer tok", r.headers["Authorization"])
        assertEquals("application/json", r.headers["Accept"])
        assertEquals("theta-mobile/1", r.headers["X-Theta-Client"])
        assertEquals("Theta/1 Android", r.headers["User-Agent"])
        assertEquals(if (body) "application/json" else null, r.headers["Content-Type"])
    }

    private fun path(r: Request) = URI(r.url).path

    @Test
    fun createSendsMediaRingAndIdempotencyKey() {
        val r = api.request(Endpoint.Create(7, Media.VIDEO, false, "k-1"))
        assertEquals("POST", r.method)
        assertEquals("/api/v1/conversations/7/calls", path(r))
        assertEquals("""{"media":"video","ring":false}""", r.body)
        assertEquals("k-1", r.headers["Idempotency-Key"])
        checkHeaders(r, true)
    }

    @Test
    fun createOmitsRingWhenNil() {
        val r = api.request(Endpoint.Create(7, Media.AUDIO, null, "k"))
        assertEquals("""{"media":"audio"}""", r.body)
    }

    @Test
    fun getCarriesIfChangedAndDeviceId() {
        val r = api.request(Endpoint.Get(99, "s-3", "dev 1"))
        assertEquals("GET", r.method)
        assertEquals("/api/v1/calls/99", path(r))
        val q = URI(r.url).rawQuery.split("&").associate { it.substringBefore("=") to URLDecoder.decode(it.substringAfter("="), "UTF-8") }
        assertEquals("s-3", q["ifChanged"])
        assertEquals("dev 1", q["deviceId"])
        assertNull(r.body)
        checkHeaders(r, false)
    }

    @Test
    fun getWithoutQueryHasNoQuestionMark() {
        val r = api.request(Endpoint.Get(99, null, null))
        assertNull(URI(r.url).query)
        assertTrue(!r.url.contains("?"))
    }

    @Test
    fun answerBodyIsDeviceId() {
        val r = api.request(Endpoint.Answer(99, "dev-1"))
        assertEquals("POST", r.method)
        assertEquals("/api/v1/calls/99/answer", path(r))
        assertEquals("""{"deviceId":"dev-1"}""", r.body)
        assertEquals("/api/v1/calls/99/decline", path(api.request(Endpoint.Decline(99, "dev-1"))))
    }

    @Test
    fun cancelJoinConversationStats() {
        val c = api.request(Endpoint.Cancel(5))
        assertEquals("/api/v1/calls/5/cancel", path(c))
        assertNull(c.body)
        checkHeaders(c, false)
        assertEquals("/api/v1/calls/5/join", path(api.request(Endpoint.Join(5))))
        val v = api.request(Endpoint.Conversation(7))
        assertEquals("GET", v.method)
        assertEquals("/api/v1/conversations/7", path(v))
        val s = api.request(Endpoint.Stats(5, CallStats(40.0, null, null, 0.0, null, "udp", "1.0.12")))
        assertEquals("/api/v1/calls/5/stats", path(s))
        val body = s.body!!
        assertTrue(body.contains(""""platform":"android""""), body)
        assertTrue(body.contains(""""rttMsP95":null"""), body)
        assertTrue(body.contains(""""rttMsP50":40"""), body)
        assertTrue(body.startsWith("""{"appVersion":"1.0.12","candidate":"udp""""), "sorted keys: $body")
    }

    /** RF1: a 15-digit id is carried whole. */
    @Test
    fun pathsCarryFifteenDigitIds() {
        val r = api.request(Endpoint.Get(482915736104827, "s-3", null))
        assertEquals("https://theta.example.test/api/v1/calls/482915736104827?ifChanged=s-3", r.url)
        assertEquals("/api/v1/calls/482915736104827/answer", path(api.request(Endpoint.Answer(482915736104827, "d"))))
    }

    @Test
    fun decode200Ok() {
        val o = CallApi.decode(200, fixture("call.json"), Call::from)
        assertTrue(o is Outcome.Ok, "$o")
        assertEquals(7L, (o as Outcome.Ok).value.conversationId)
        assertEquals("s-3", o.state)
    }

    @Test
    fun decode401IsUnauthorized() {
        assertTrue(CallApi.decode(401, """{"error":{"code":"unauthorized"}}""", Call::from) is Outcome.Unauthorized)
    }

    @Test
    fun decodeUnchangedMeta() {
        assertTrue(CallApi.decode(200, """{"data":null,"meta":{"unchanged":true}}""", Call::from) is Outcome.Unchanged)
    }

    @Test
    fun decodeProblem409() {
        val o = CallApi.decode(409, fixture("problem-call-in-progress.json"), CallJoin::from)
        assertTrue(o is Outcome.Problem, "$o")
        assertEquals(409, (o as Outcome.Problem).status)
        assertEquals(482910537261904L, o.problem.callId)
    }

    @Test
    fun decode204IsOkEmpty() {
        assertTrue(CallApi.decode(204, "") { } is Outcome.Ok)
    }

    @Test
    fun decodeGarbageIsTransport() {
        assertTrue(CallApi.decode(502, "<html>", Call::from) is Outcome.Transport)
        assertTrue(CallApi.decode(200, "<html>", Call::from) is Outcome.Transport)
        assertTrue(CallApi.decode(204, "", Call::from) is Outcome.Transport)
    }
}
