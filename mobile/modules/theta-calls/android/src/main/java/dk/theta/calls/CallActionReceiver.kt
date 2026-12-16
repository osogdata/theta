package dk.theta.calls

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import dk.theta.calls.ui.CallActivity

/**
 * The notification's Afvis and Læg på (A8: broadcasts, so they work without an unlock). The request runs
 * inside `goAsync()`, which ends when it settles or after [CAP_MS] (A22), whichever is first.
 */
class CallActionReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action == ACTION_HANG_UP) {
            val token = intent.getStringExtra(EXTRA_TOKEN) ?: return
            val pending = goAsync()
            CallCenter.hangUp(token, CAP_MS) { pending.finish() }
            return
        }
        val callId = intent.getLongExtra(CallActivity.EXTRA_CALL_ID, -1L)
        if (callId == -1L) return
        when (intent.action) {
            ACTION_DECLINE -> {
                val pending = goAsync()
                CallCenter.decline(context.applicationContext, callId, CAP_MS) { pending.finish() }
            }
        }
    }

    companion object {
        const val ACTION_DECLINE = "dk.theta.calls.DECLINE"
        const val ACTION_HANG_UP = "dk.theta.calls.HANG_UP"
        /** Læg på names its call by the service token (an outgoing call has no id at first). */
        const val EXTRA_TOKEN = "token"
        /** Under the 10 s a `goAsync` receiver may run. */
        const val CAP_MS = 9_000L
    }
}
