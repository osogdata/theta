// Ported from ios/Core/RingPayload.swift at 6dac27d9e (the decision is Android's own: no PushKit "report and end")
package dk.theta.calls.core

import org.json.JSONObject

/** The ring push (`CallRingPayload` in backend call-ring.ts), snake_case as sent. */
data class RingPayload(
    val type: String,
    val callId: Long,
    val conversationId: Long,
    val media: Media,
    val isGroup: Boolean,
    val caller: Person,
    val group: Group?,
    val expiresAt: Long,
) {
    data class Person(val id: Long, val name: String, val avatar: String?)
    data class Group(val name: String?, val avatar: String?, val memberCount: Int)

    /** The group's name when it has one, else the caller (iOS R12). */
    val displayName: String get() = group?.name?.takeIf { it.isNotEmpty() } ?: caller.name
    val isVideo: Boolean get() = isGroup || media == Media.VIDEO

    companion object {
        internal fun from(o: JSONObject): RingPayload {
            val c = o.getJSONObject("caller")
            return RingPayload(
                type = o.getString("type"),
                callId = o.long("call_id"),
                conversationId = o.long("conversation_id"),
                media = Media.parse(o.getString("media")),
                isGroup = o.bool("is_group"),
                caller = Person(c.long("id"), c.getString("name"), c.str("avatar")),
                group = o.obj("group")?.let { Group(it.str("name"), it.str("avatar"), it.getInt("member_count")) },
                expiresAt = Iso.parse(o.getString("expires_at")) ?: throw IllegalArgumentException("expires_at"),
            )
        }

        /** The rules in order: garbage, no session, stale, this phone busy, else ring. */
        fun decide(body: String, now: Long, hasSession: Boolean, blocksRing: Boolean): RingDecision {
            val p = try { from(JSONObject(body)) } catch (_: Exception) { null }
            if (p == null || p.type != "call_ring") return RingDecision.Ignore(IgnoreReason.GARBAGE)
            if (!hasSession) return RingDecision.Ignore(IgnoreReason.NO_SESSION)
            if (p.expiresAt <= now) return RingDecision.Ignore(IgnoreReason.STALE)
            if (blocksRing) return RingDecision.Ignore(IgnoreReason.BUSY)
            return RingDecision.Ring(p)
        }

        /** `call_id` of a `call_cancel` push, else null. */
        fun cancelId(body: String): Long? = try {
            val o = JSONObject(body)
            if (o.str("type") == "call_cancel") o.longOrNull("call_id") else null
        } catch (_: Exception) {
            null
        }
    }
}

enum class IgnoreReason { GARBAGE, NO_SESSION, STALE, BUSY }

sealed interface RingDecision {
    data class Ring(val p: RingPayload) : RingDecision
    data class Ignore(val why: IgnoreReason) : RingDecision
}
