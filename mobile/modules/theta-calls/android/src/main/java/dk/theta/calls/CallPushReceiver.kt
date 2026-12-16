package dk.theta.calls

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/**
 * `call_ring` and `call_cancel` pushes, handed over by theta-notify's ThetaMessagingService as an explicit
 * broadcast (A6) in every app state, before Expo sees them. Also in a process FCM has just started: this
 * receiver is the first of theta-calls to run there.
 */
class CallPushReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != ACTION_PUSH) return
        val body = intent.getStringExtra(EXTRA_BODY) ?: return
        val pending = goAsync()
        CallCenter.onPush(context.applicationContext, body) { pending.finish() }
    }

    companion object {
        /** theta-notify names this action and the class by string only (no compile dependency). */
        const val ACTION_PUSH = "dk.theta.calls.PUSH"
        const val EXTRA_BODY = "body"
    }
}
