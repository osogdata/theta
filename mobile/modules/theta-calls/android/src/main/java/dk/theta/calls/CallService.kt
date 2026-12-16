package dk.theta.calls

import android.Manifest
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.util.Log
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat

/**
 * The call's foreground service (A2, spike §4): type `microphone`, plus `camera` only for video with CAMERA
 * granted while the call screen is visible. Started synchronously from the answer tap or at the outgoing
 * start, before any network call and before LiveKit's AudioSwitch asks for focus. A refusal keeps the call
 * with the mic unpublished (`CallCenter.serviceStarted(micAllowed = false)`); CallActivity retries on resume.
 * Never sticky: a restart would come from the background and fail. Main thread only.
 */
class CallService : Service() {
    /** The call token this service is in the foreground for; null while it only waits for final requests (A22). */
    private var running: String? = null
    /**
     * The latest start this instance has received. Every stop is `stopSelfResult(lastStartId)`: a redial's
     * `startForegroundService` that has not reached `onStartCommand` yet makes it stale, so the stop does
     * nothing and the new start still gets its `startForeground` (no "did not then call startForeground").
     */
    private var lastStartId = 0

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        instance = this
    }

    override fun onDestroy() {
        if (instance === this) instance = null
        super.onDestroy()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        lastStartId = startId
        val token = intent?.getStringExtra(EXTRA_TOKEN)
        val video = intent?.getBooleanExtra(EXTRA_VIDEO, false) == true
        val mic = intent?.getBooleanExtra(EXTRA_MIC, true) != false
        // This call's: the live controller's, or a Besvar tap still asking the server about a ring the process lost.
        val current = token != null && CallCenter.ownsService(token)
        val wanted = types(this, video, mic)
        // At once, also for a call that is over: startForegroundService requires it.
        var fgs = "ok"
        var types = foreground(wanted)?.let { fgs = it; 0 } ?: wanted
        if (types == 0 && mic && wanted != MIC) {
            // The camera refused (WIU recomputed, or no permission): once more with the mic alone.
            types = foreground(MIC)?.let { fgs = it; 0 } ?: MIC
        }
        if (!current) {
            // The call ended (or another began) before the service came up: it goes again, unless it is
            // still in the foreground for the live call (whose own notification comes back with its next change).
            if (running == null) stopNow()
            return START_NOT_STICKY
        }
        if (types == 0) {
            // startForeground clears the start requirement before it throws: stopping now does not crash.
            if (running == null) stopSelfResult(lastStartId)
        } else {
            running = token
        }
        CallCenter.serviceStarted(token!!, micAllowed = types != 0, fgs = fgs)
        return START_NOT_STICKY
    }

    /** null when the service is in the foreground with [types]; else the refusal, for the debug line. */
    private fun foreground(types: Int): String? = try {
        ServiceCompat.startForeground(this, CallNotifications.ONGOING_ID, CallNotifications.ongoing(this, CallCenter.controller), types)
        null
    } catch (e: Exception) {
        // SecurityException (no while-in-use), ForegroundServiceStartNotAllowedException (API 31+, an
        // IllegalStateException), or the notification refused.
        Log.w(TAG, "startForeground refused: ${e.javaClass.simpleName}")
        describe(e)
    }

    private fun stopNow() {
        running = null
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        stopSelfResult(lastStartId)
    }

    companion object {
        private const val TAG = "ThetaCalls"
        private const val EXTRA_TOKEN = "token"
        private const val EXTRA_VIDEO = "video"
        private const val EXTRA_MIC = "mic"
        private const val MIC = ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
        private const val CAMERA = ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA
        private val main = Handler(Looper.getMainLooper())

        /** The running instance, main thread only. */
        var instance: CallService? = null
            private set

        fun granted(ctx: Context, permission: String) =
            ContextCompat.checkSelfPermission(ctx, permission) == PackageManager.PERMISSION_GRANTED

        /** The service's types: the mic unless the phone has none (the machine's `micAvailable`), the camera for video with CAMERA granted. */
        private fun types(ctx: Context, video: Boolean, mic: Boolean): Int =
            (if (mic) MIC else 0) or (if (video && granted(ctx, Manifest.permission.CAMERA)) CAMERA else 0)

        /** "ExceptionName: the message's first [chars] characters" (spike §5; the call log takes 120). */
        fun describe(e: Throwable, chars: Int = 60): String = "${e.javaClass.simpleName}: ${(e.message ?: "").take(chars)}"

        /**
         * Synchronously in the answer or start handler (A2). A refusal here (the background start rule) reaches
         * the controller as a service that did not start, on the next main-loop turn.
         */
        fun start(ctx: Context, token: String, video: Boolean, mic: Boolean = true) {
            if (types(ctx, video, mic) == 0) {
                // No microphone (listen-only, as the machine decided) and no camera: nothing to capture, no service.
                main.post { CallCenter.serviceStarted(token, micAllowed = true, fgs = "none", foreground = false) }
                return
            }
            val i = Intent(ctx, CallService::class.java).putExtra(EXTRA_TOKEN, token).putExtra(EXTRA_VIDEO, video).putExtra(EXTRA_MIC, mic)
            try {
                ContextCompat.startForegroundService(ctx, i)
            } catch (e: Exception) {
                Log.w(TAG, "startForegroundService refused: ${e.javaClass.simpleName}")
                val fgs = describe(e)
                main.post { CallCenter.serviceStarted(token, micAllowed = false, fgs = fgs) }
            }
        }

        /**
         * The `camera` type joins the service: only from the visible call screen (a later startForeground recomputes
         * while-in-use, spike §4), never without CAMERA granted (on 34+ that throws). It stays until the call ends: no
         * second startForeground to drop it, which from the background may be refused (Fable #6). False when refused
         * or not ours (the service keeps the types it had).
         */
        fun addCamera(ctx: Context, token: String, mic: Boolean): Boolean {
            val s = instance?.takeIf { it.running == token } ?: return false
            if (!granted(ctx, Manifest.permission.CAMERA)) return false
            if (Build.VERSION.SDK_INT >= 29 && s.foregroundServiceType and CAMERA != 0) return true
            return s.foreground(types(ctx, video = true, mic = mic)) == null
        }

        /** The foreground types now, as names (the debug line). */
        fun types(): String {
            val s = instance ?: return "none"
            if (Build.VERSION.SDK_INT < 29) return if (s.running != null) "microphone" else "none"
            val t = s.foregroundServiceType
            return listOfNotNull("microphone".takeIf { t and MIC != 0 }, "camera".takeIf { t and CAMERA != 0 })
                .joinToString("|").ifEmpty { "none" }
        }

        /**
         * The call is over: out of the foreground (its notification goes) at once; the service itself stays until
         * the final decline, cancel or stats request settles, at most [afterMs] (A22). Only this call's.
         */
        fun stop(token: String?, afterMs: Long) {
            val s = instance ?: return
            if (token == null || s.running != token) return
            s.running = null
            ServiceCompat.stopForeground(s, ServiceCompat.STOP_FOREGROUND_REMOVE)
            CallCenter.afterFinalRequests(afterMs) { if (instance === s && s.running == null) s.stopSelfResult(s.lastStartId) }
        }

        /** Spike T8 (debug builds): the service goes now and is started again in 5 s, from wherever the app is then. */
        fun debugRestart(ctx: Context, token: String, video: Boolean, mic: Boolean) {
            val s = instance?.takeIf { it.running == token } ?: return
            s.stopNow()
            main.postDelayed({ start(ctx.applicationContext, token, video, mic) }, 5_000)
        }
    }
}
