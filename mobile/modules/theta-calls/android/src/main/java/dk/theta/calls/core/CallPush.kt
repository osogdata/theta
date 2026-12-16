// Android's own (Task 4): no Swift twin. CallKit decides on iOS whether a ring shows; here the receiver does.
package dk.theta.calls.core

/** What the push receiver posts for a ring push. */
object CallPush {
    /**
     * Only a ring this phone may take, with the app's notifications on and the `calls` channel not switched
     * off: a ring the system would not show makes no controller and no screen that could answer it (RF2,
     * iOS A-m3).
     */
    fun shouldPost(notificationsEnabled: Boolean, channelEnabled: Boolean, decision: RingDecision): Boolean =
        notificationsEnabled && channelEnabled && decision is RingDecision.Ring
}

/** The ring notification's `setTimeoutAfter` (A7): until the ring expires, never negative. */
fun ringTimeoutMs(expiresAt: Long, now: Long): Long = maxOf(0L, expiresAt - now)
