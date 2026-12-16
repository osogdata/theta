package dk.theta.calls

import android.app.ActivityManager
import android.app.ApplicationExitInfo
import android.content.Context
import android.os.Build
import android.util.Log
import io.sentry.SentryLevel

/**
 * How a process with a call in it ended (API 30+): the system's exit record, sent to Sentry as
 * `[calls] process exit: <REASON>` when the process starts again. Only for a process that had a call running
 * ([callStarted] to [callEnded]: one SharedPreferences flag) and only exits after the last one seen, so each is
 * reported once. A crash Sentry already reports on its own (Java or native) is reported here too, with the reason the
 * system gave; a kill by the system (low memory, a frozen app, a revoked permission) is reported only here.
 */
object ExitReasons {
    private const val TAG = "ThetaCalls"
    private const val CALL_RUNNING = "callRunning"
    private const val LAST_EXIT_SEEN = "lastExitSeen"

    private fun prefs(ctx: Context) = ctx.getSharedPreferences(SessionStore.PREFS, Context.MODE_PRIVATE)

    fun callStarted(ctx: Context) {
        prefs(ctx).edit().putBoolean(CALL_RUNNING, true).apply()
    }

    fun callEnded(ctx: Context) {
        prefs(ctx).edit().putBoolean(CALL_RUNNING, false).apply()
    }

    /** At process start: the last process's exits, if it had a call running. Cheap when it did not (one read). */
    fun report(ctx: Context) {
        val p = prefs(ctx)
        if (!p.getBoolean(CALL_RUNNING, false)) return
        p.edit().putBoolean(CALL_RUNNING, false).apply()
        if (Build.VERSION.SDK_INT < 30) return
        try {
            val am = ctx.getSystemService(ActivityManager::class.java) ?: return
            val seen = p.getLong(LAST_EXIT_SEEN, 0L)
            val exits = am.getHistoricalProcessExitReasons(ctx.packageName, 0, MAX_EXITS).filter { it.timestamp > seen }
            if (exits.isEmpty()) return
            p.edit().putLong(LAST_EXIT_SEEN, exits.maxOf { it.timestamp }).apply()
            // The newest is the process the call ran in; older ones since the last report came before it.
            val last = exits.maxBy { it.timestamp }
            SentryBoot.message(
                "[calls] process exit: ${reasonName(last.reason)}",
                SentryLevel.WARNING,
                mapOf(
                    // The system's own words (for a crash: its exception's class and message, never ours).
                    "description" to (last.description ?: ""),
                    "importance" to last.importance.toString(),
                    "status" to last.status.toString(),
                    "pss" to last.pss.toString(),
                    "rss" to last.rss.toString(),
                ),
            )
        } catch (e: Exception) {
            Log.w(TAG, "exit reasons: ${e.javaClass.simpleName}")
        }
    }

    private const val MAX_EXITS = 5

    private fun reasonName(r: Int): String = when (r) {
        ApplicationExitInfo.REASON_ANR -> "ANR"
        ApplicationExitInfo.REASON_CRASH -> "CRASH"
        ApplicationExitInfo.REASON_CRASH_NATIVE -> "CRASH_NATIVE"
        ApplicationExitInfo.REASON_DEPENDENCY_DIED -> "DEPENDENCY_DIED"
        ApplicationExitInfo.REASON_EXCESSIVE_RESOURCE_USAGE -> "EXCESSIVE_RESOURCE_USAGE"
        ApplicationExitInfo.REASON_EXIT_SELF -> "EXIT_SELF"
        ApplicationExitInfo.REASON_FREEZER -> "FREEZER"
        ApplicationExitInfo.REASON_INITIALIZATION_FAILURE -> "INITIALIZATION_FAILURE"
        ApplicationExitInfo.REASON_LOW_MEMORY -> "LOW_MEMORY"
        ApplicationExitInfo.REASON_OTHER -> "OTHER"
        ApplicationExitInfo.REASON_PACKAGE_STATE_CHANGE -> "PACKAGE_STATE_CHANGE"
        ApplicationExitInfo.REASON_PACKAGE_UPDATED -> "PACKAGE_UPDATED"
        ApplicationExitInfo.REASON_PERMISSION_CHANGE -> "PERMISSION_CHANGE"
        ApplicationExitInfo.REASON_SIGNALED -> "SIGNALED"
        ApplicationExitInfo.REASON_USER_REQUESTED -> "USER_REQUESTED"
        ApplicationExitInfo.REASON_USER_STOPPED -> "USER_STOPPED"
        else -> "UNKNOWN_$r"
    }
}
