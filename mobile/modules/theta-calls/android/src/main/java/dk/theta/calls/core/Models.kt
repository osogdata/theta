// Ported from ios/Core/Models.swift at 6dac27d9e
package dk.theta.calls.core

import org.json.JSONObject

/** The wire shapes of the call routes (backend/src/experiments/calls/schemas.ts). Field names are the API's; ids are Long, times epoch ms. */

enum class Media(val wire: String) {
    AUDIO("audio"), VIDEO("video");

    companion object {
        fun parse(s: String): Media = entries.firstOrNull { it.wire == s } ?: throw IllegalArgumentException("media $s")
    }
}

data class Participant(val userId: Long, val state: String) {
    companion object {
        fun from(o: JSONObject) = Participant(o.long("userId"), o.getString("state"))
    }
}

data class Viewer(val state: String, val answeredHere: Boolean) {
    companion object {
        fun from(o: JSONObject) = Viewer(o.getString("state"), o.bool("answeredHere"))
    }
}

private fun <E : Enum<E>> Array<E>.byWire(what: String, s: String): E =
    firstOrNull { it.name.lowercase() == s } ?: throw IllegalArgumentException("$what $s")

data class Call(
    val id: Long,
    val conversationId: Long,
    val kind: Kind,
    val media: Media,
    val ringMode: RingMode,
    val state: State,
    val endReason: EndReason?,
    val createdBy: Long?,
    val createdAt: Long,
    val answeredAt: Long?,
    val endedAt: Long?,
    val expiresAt: Long,
    val participants: List<Participant>,
    val you: Viewer,
    val autoMuteAt: Int,
) {
    enum class Kind { DIRECT, GROUP }
    enum class RingMode { RING, NOTIFY }
    enum class State { RINGING, ACTIVE, ENDED }
    enum class EndReason { COMPLETED, MISSED, DECLINED, BUSY, CANCELLED, FAILED, UNANSWERED }

    companion object {
        private fun time(o: JSONObject, k: String): Long? = o.str(k)?.let { Iso.parse(it) ?: throw IllegalArgumentException("bad date $it") }

        /** An unknown state, kind or media throws (the outcome is transport); an end reason this build does not know is null (iOS A3). */
        fun from(o: JSONObject) = Call(
            id = o.long("id"),
            conversationId = o.long("conversationId"),
            kind = Kind.entries.toTypedArray().byWire("kind", o.getString("kind")),
            media = Media.parse(o.getString("media")),
            ringMode = RingMode.entries.toTypedArray().byWire("ringMode", o.getString("ringMode")),
            state = State.entries.toTypedArray().byWire("state", o.getString("state")),
            endReason = o.str("endReason")?.let { s -> EndReason.entries.firstOrNull { it.name.lowercase() == s } },
            createdBy = o.longOrNull("createdBy"),
            createdAt = time(o, "createdAt") ?: throw IllegalArgumentException("createdAt"),
            answeredAt = time(o, "answeredAt"),
            endedAt = time(o, "endedAt"),
            expiresAt = time(o, "expiresAt") ?: throw IllegalArgumentException("expiresAt"),
            participants = o.arr("participants").map(Participant::from),
            you = Viewer.from(o.getJSONObject("you")),
            autoMuteAt = o.getInt("autoMuteAt"),
        )
    }
}

data class Connection(val url: String, val token: String) {
    companion object {
        fun from(o: JSONObject) = Connection(o.getString("url"), o.getString("token"))
    }
}

data class CallJoin(val call: Call, val connection: Connection?) {
    companion object {
        fun from(o: JSONObject) = CallJoin(Call.from(o.getJSONObject("call")), o.obj("connection")?.let(Connection::from))
    }
}

/** What the server says went wrong: `{error: {code, callId?}}`. */
data class Problem(val code: String, val callId: Long?) {
    companion object {
        fun from(o: JSONObject) = Problem(o.getString("code"), o.longOrNull("callId"))
    }
}

/** What a client reports when it leaves a call (`CallStatsSchema`). Every key is sent, null when unknown. */
data class CallStats(
    val rttMsP50: Double?,
    val rttMsP95: Double?,
    val jitterMsP95: Double?,
    val lossInPct: Double?,
    val lossOutPct: Double?,
    val candidate: String?,
    val appVersion: String?,
    val platform: String = "android",
    /** How the call ended for us: an `EndCause.wire`, or [HUNG_UP]; null when unknown. */
    val endCause: String? = null,
    /** The call's `CallLog`, oldest first, at most `CallLog.MAX`. */
    val log: List<CallLog.Entry> = emptyList(),
) {
    internal fun toMap(): Map<String, Any?> = mapOf(
        "rttMsP50" to rttMsP50, "rttMsP95" to rttMsP95, "jitterMsP95" to jitterMsP95,
        "lossInPct" to lossInPct, "lossOutPct" to lossOutPct, "candidate" to candidate,
        "platform" to platform, "appVersion" to appVersion,
        "endCause" to endCause, "log" to log.takeLast(CallLog.MAX).map { it.toMap() },
    )

    fun toJson(): JSONObject = JSONObject(sortedJson(toMap()))

    companion object {
        /** We ended it: a hang-up or a decline, here or from the notification. */
        const val HUNG_UP = "hungUp"
    }
}
