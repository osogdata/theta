// Android's own (spike §2, "Killed app"): no Swift twin (CallKit keeps the call across a killed process).
package dk.theta.calls.core

/**
 * A Besvar tap whose ring this process no longer holds: the process died after the ring, and the insistent
 * notification outlived it. The glue asks the server (`GET /calls/:id`) and this decides: answer the call
 * still ringing for us (the machine rebuilt as a ring would make it), or give up (the ring goes, nothing answers).
 */
sealed interface Recovery {
    data class Answer(val p: RingPayload) : Recovery
    data class GiveUp(val why: Why) : Recovery

    enum class Why { NO_SESSION, FAILED, ENDED, ELSEWHERE, EXPIRED }

    companion object {
        /** [call] null: the request failed. A group call may be active already and still ring for us. */
        fun decide(call: Call?, callId: Long, now: Long, hasSession: Boolean): Recovery {
            if (!hasSession) return GiveUp(Why.NO_SESSION)
            if (call == null || call.id != callId) return GiveUp(Why.FAILED)
            if (call.state == Call.State.ENDED) return GiveUp(Why.ENDED)
            when (call.you.state) {
                "ringing" -> Unit
                "joined", "declined" -> return GiveUp(Why.ELSEWHERE)
                else -> return GiveUp(Why.ENDED)
            }
            if (call.expiresAt <= now) return GiveUp(Why.EXPIRED)
            val group = call.kind == Call.Kind.GROUP
            return Answer(
                RingPayload(
                    type = "call_ring", callId = call.id, conversationId = call.conversationId, media = call.media,
                    isGroup = group,
                    // The names come with the conversation (CallController.loadDirectory).
                    caller = RingPayload.Person(call.createdBy ?: 0L, "", null),
                    group = if (group) RingPayload.Group(null, null, call.participants.size) else null,
                    expiresAt = call.expiresAt,
                ),
            )
        }
    }
}
