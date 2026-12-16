package dk.theta.calls

import android.app.Application
import android.content.Context
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import android.util.Log
import dk.theta.calls.core.CallLog
import io.sentry.Breadcrumb
import io.sentry.Sentry
import io.sentry.SentryLevel
import io.sentry.android.core.SentryAndroid

/**
 * Native Sentry from the process's start (Application.onCreate, through [ThetaCallsPackage]): a call that runs before
 * React Native boots, or a process a call push started and that dies before JS runs, still reports its crash. The
 * DSN is the manifest's `dk.theta.calls.SENTRY_DSN` (app.plugin.js, from mobile/sentry-dsn.json); none, or a debuggable
 * build, starts nothing. The privacy line is mobile/src/sentry.ts's: no identity, no screenshot, no view hierarchy,
 * no tracing (no sample rate set at all). `@sentry/react-native`'s own init later starts the SDK again with its
 * options; that is expected. The SDK is the one `@sentry/react-native` ships (compileOnly here): a build without it
 * reports nothing and never crashes for it.
 */
object SentryBoot {
    private const val TAG = "ThetaCalls"
    const val DSN_KEY = "dk.theta.calls.SENTRY_DSN"

    /** Sentry's classes are in the app: false turns every report into nothing. */
    private val present: Boolean by lazy {
        try {
            Class.forName("io.sentry.Sentry")
            true
        } catch (_: Throwable) {
            false
        }
    }

    fun start(app: Application) {
        val dsn = dsn(app)
        if (dsn != null && present) {
            try {
                SentryAndroid.init(app) { o ->
                    o.dsn = dsn
                    o.isSendDefaultPii = false
                    o.isAttachScreenshot = false
                    o.isAttachViewHierarchy = false
                    o.isAnrEnabled = true
                    o.isTombstoneEnabled = true
                }
            } catch (t: Throwable) {
                Log.w(TAG, "native Sentry did not start: ${t.javaClass.simpleName}")
            }
        }
        // After the init: a call the last process died in is reported now (nothing is sent without a DSN).
        ExitReasons.report(app)
    }

    private fun dsn(ctx: Context): String? {
        if (ctx.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE != 0) return null
        return try {
            @Suppress("DEPRECATION")
            ctx.packageManager.getApplicationInfo(ctx.packageName, PackageManager.GET_META_DATA).metaData
                ?.getString(DSN_KEY)?.takeIf { it.isNotBlank() }
        } catch (_: Exception) {
            null
        }
    }

    /** A call log entry as a breadcrumb, category `calls`. */
    fun breadcrumb(e: CallLog.Entry) = guarded {
        Sentry.addBreadcrumb(Breadcrumb().apply {
            category = "calls"
            message = if (e.d != null) "${e.ev} ${e.d}" else e.ev
            level = SentryLevel.INFO
            setData("t", e.t)
        })
    }

    /** `[calls] call failed: <cause>`, the log as an extra, grouped by cause and platform. */
    fun callFailed(cause: String, callId: Long?, log: CallLog) = guarded {
        Sentry.captureMessage("[calls] call failed: $cause", SentryLevel.WARNING) { s ->
            s.setFingerprint(listOf("calls", cause, "android"))
            s.setTag("calls.cause", cause)
            callId?.let { s.setExtra("callId", it.toString()) }
            s.setExtra("log", log.toJson())
        }
    }

    /** A message with string extras (ExitReasons). */
    fun message(text: String, level: SentryLevel, extras: Map<String, String>) = guarded {
        Sentry.captureMessage(text, level) { s -> extras.forEach { (k, v) -> s.setExtra(k, v) } }
    }

    private inline fun guarded(work: () -> Unit) {
        if (!present) return
        try {
            work()
        } catch (t: Throwable) {
            Log.w(TAG, "Sentry: ${t.javaClass.simpleName}")
        }
    }
}
