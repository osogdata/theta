// Android's own (A2, RF3): no Swift twin.
package dk.theta.calls.core

/**
 * The mic while CallService is refused (A2): the call goes on, the mic stays unpublished, and it goes out
 * once the service starts (CallActivity.onResume retries). Kept out of the machine: the machine's
 * `PublishMic` is what the person chose, the gate what the OS lets out.
 */
class MicGate {
    var blocked = false

    /** The effect to run, or null: while blocked, `PublishMic(true)` is held back. */
    fun filter(e: Effect): Effect? = if (blocked && e == Effect.PublishMic(true)) null else e

    /**
     * The service was refused: the mic is held back. true (once) when a live published mic must be released,
     * not muted: its capture dies without the service, and an unmuted dead track stays silent (Build A, T8).
     * [unblock] then publishes it afresh.
     */
    fun block(micOn: Boolean, published: Boolean): Boolean {
        val was = blocked
        blocked = true
        return !was && micOn && published
    }

    /** The service is up: the mic goes out if it is on and the call has published; once. */
    fun unblock(micOn: Boolean, published: Boolean): Effect? {
        val was = blocked
        blocked = false
        return if (was && micOn && published) Effect.PublishMic(true) else null
    }
}
