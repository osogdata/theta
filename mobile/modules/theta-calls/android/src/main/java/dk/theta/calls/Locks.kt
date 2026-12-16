package dk.theta.calls

import android.content.Context
import android.os.PowerManager
import dk.theta.calls.core.PhoneState

/**
 * The wake locks of a live call (appendix §10, Signal's LockManager): a voice call at the ear holds the
 * proximity lock (the screen goes off at the ear) and a partial lock; hands-free and video the partial lock
 * only. The window's flags (keep the screen on for video, ignore cheek presses once connected) are the call
 * screen's, from the controller's `lock`. Main thread only; never reference-counted.
 */
class Locks(ctx: Context) {
    private val pm = ctx.getSystemService(PowerManager::class.java)
    private var proximity: PowerManager.WakeLock? = null
    private var partial: PowerManager.WakeLock? = null
    private var current: PhoneState.Lock? = null

    /** [lock] for a live call, null when there is none: everything goes. */
    fun apply(lock: PhoneState.Lock?) {
        if (lock == current) return
        current = lock
        if (lock == null) {
            releaseProximity()
            partial?.let { if (it.isHeld) it.release() }
            partial = null
            return
        }
        if (partial == null) {
            partial = pm?.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "theta:call")?.apply {
                setReferenceCounted(false)
                acquire(MAX_CALL_MS)
            }
        }
        if (lock == PhoneState.Lock.IN_CALL) holdProximity() else releaseProximity()
    }

    private fun holdProximity() {
        if (proximity != null) return
        val pm = pm ?: return
        if (!pm.isWakeLockLevelSupported(PowerManager.PROXIMITY_SCREEN_OFF_WAKE_LOCK)) return
        proximity = pm.newWakeLock(PowerManager.PROXIMITY_SCREEN_OFF_WAKE_LOCK, "theta:proximity").apply {
            setReferenceCounted(false)
            acquire(MAX_CALL_MS)
        }
    }

    /** The screen comes back only once nothing is near it: taking the phone from the ear, not mid-sentence. */
    private fun releaseProximity() {
        proximity?.let { if (it.isHeld) it.release(PowerManager.RELEASE_FLAG_WAIT_FOR_NO_PROXIMITY) }
        proximity = null
    }

    private companion object {
        /** A safety net only: the call releases them; a lock never outlives a forgotten call by more than this. */
        const val MAX_CALL_MS = 8 * 60 * 60 * 1000L
    }
}
