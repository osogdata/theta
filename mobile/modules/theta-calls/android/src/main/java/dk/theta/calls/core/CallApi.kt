// Ported from ios/Core/CallApi.swift at 6dac27d9e
package dk.theta.calls.core

import java.net.URLEncoder
import org.json.JSONObject

/** A request, built but not sent (the glue owns the HTTP). */
data class Request(val method: String, val url: String, val headers: Map<String, String>, val body: String?)

sealed interface Endpoint {
    data class Create(val conversationId: Long, val media: Media, val ring: Boolean?, val idempotencyKey: String) : Endpoint
    data class Get(val callId: Long, val ifChanged: String?, val deviceId: String?) : Endpoint
    data class Answer(val callId: Long, val deviceId: String) : Endpoint
    data class Decline(val callId: Long, val deviceId: String) : Endpoint
    data class Cancel(val callId: Long) : Endpoint
    data class Join(val callId: Long) : Endpoint
    data class Stats(val callId: Long, val stats: CallStats) : Endpoint
    data class Conversation(val id: Long) : Endpoint
}

sealed interface Outcome<out T> {
    data class Ok<out T>(val value: T, val state: String?) : Outcome<T>
    data object Unchanged : Outcome<Nothing>
    data class Problem(val problem: dk.theta.calls.core.Problem, val status: Int) : Outcome<Nothing>
    data object Unauthorized : Outcome<Nothing>
    data object Transport : Outcome<Nothing>
}

/** `base` is `.../api/v1`, no trailing slash. */
class CallApi(private val base: String, private val token: String, private val userAgent: String) {
    fun request(e: Endpoint): Request {
        var method = "POST"
        var body: String? = null
        val query = mutableListOf<Pair<String, String>>()
        val extra = mutableMapOf<String, String>()
        val path = when (e) {
            is Endpoint.Create -> {
                body = sortedJson(mapOf("media" to e.media.wire, "ring" to e.ring).filterValues { it != null })
                extra["Idempotency-Key"] = e.idempotencyKey
                "/conversations/${e.conversationId}/calls"
            }
            is Endpoint.Get -> {
                method = "GET"
                e.ifChanged?.let { query += "ifChanged" to it }
                e.deviceId?.let { query += "deviceId" to it }
                "/calls/${e.callId}"
            }
            is Endpoint.Answer -> { body = sortedJson(mapOf("deviceId" to e.deviceId)); "/calls/${e.callId}/answer" }
            is Endpoint.Decline -> { body = sortedJson(mapOf("deviceId" to e.deviceId)); "/calls/${e.callId}/decline" }
            is Endpoint.Cancel -> "/calls/${e.callId}/cancel"
            is Endpoint.Join -> "/calls/${e.callId}/join"
            is Endpoint.Stats -> { body = sortedJson(e.stats.toMap()); "/calls/${e.callId}/stats" }
            is Endpoint.Conversation -> { method = "GET"; "/conversations/${e.id}" }
        }
        val q = if (query.isEmpty()) "" else query.joinToString("&", "?") { (k, v) -> k + "=" + URLEncoder.encode(v, "UTF-8").replace("+", "%20") }
        val headers = linkedMapOf(
            "Authorization" to "Bearer $token",
            "Accept" to "application/json",
            "X-Theta-Client" to "theta-mobile/1",
            "User-Agent" to userAgent,
        )
        if (body != null) headers["Content-Type"] = "application/json"
        headers.putAll(extra)
        return Request(method, base + path + q, headers, body)
    }

    companion object {
        /** A 204 has no body: [parse] gets an empty object (an `Empty` parser ignores it, anything else fails to transport). */
        fun <T> decode(status: Int, body: String, parse: (JSONObject) -> T): Outcome<T> {
            if (status == 401) return Outcome.Unauthorized
            return try {
                if (status == 204) return Outcome.Ok(parse(JSONObject()), null)
                val root = JSONObject(body)
                if (status >= 400) return Outcome.Problem(Problem.from(root.getJSONObject("error")), status)
                val meta = root.obj("meta")
                if (meta != null && meta.has("unchanged") && meta.getBoolean("unchanged")) return Outcome.Unchanged
                val data = root.obj("data") ?: return Outcome.Transport
                Outcome.Ok(parse(data), meta?.str("state"))
            } catch (_: Exception) {
                Outcome.Transport
            }
        }
    }
}
