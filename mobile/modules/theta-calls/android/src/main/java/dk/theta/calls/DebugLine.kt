package dk.theta.calls

import android.Manifest
import android.app.KeyguardManager
import android.app.NotificationManager
import android.content.Context
import android.media.AudioManager
import android.os.Build

/**
 * The lock-screen spike's debug line (android-lockscreen-spike §5), debug builds only: the hosted emulator
 * has no logcat, so the app shows what the platform decided. Its fields, verbatim:
 * `api= path= locked=`, `fsi=`, `perm mic= cam=`, `fgs= types=`, `mic=live|silenced|none`, `lvl=`.
 */
object DebugLine {
    val enabled: Boolean = BuildConfig.DEBUG

    /** How a call came to be answered or made: inapp, fsi, notif-action, or out (an outgoing call). */
    data class Answer(val path: String, val locked: Boolean)

    fun locked(ctx: Context): Boolean = ctx.getSystemService(KeyguardManager::class.java)?.isKeyguardLocked == true

    data class Fields(
        val api: String, val path: String, val locked: String, val fsi: String, val mic: String, val cam: String,
        val fgs: String, val types: String, val recording: String, val level: String,
    ) {
        /** The screen's, in the spike's order. */
        val lines: String
            get() = "api=$api path=$path locked=$locked\nfsi=$fsi\nperm mic=$mic cam=$cam\nfgs=$fgs types=$types\nmic=$recording\nlvl=$level"

        /** The ongoing notification's one line: what decides T1–T8 first, so a cut-off line still shows it. */
        val compact: String
            get() = "fgs=$fgs types=$types mic=$recording path=$path locked=$locked lvl=$level api=$api fsi=$fsi perm mic=$mic cam=$cam"
    }

    fun fields(ctx: Context, answer: Answer?, fgs: String?, level: Int?): Fields {
        val fsi = if (Build.VERSION.SDK_INT >= 34) {
            ctx.getSystemService(NotificationManager::class.java)?.canUseFullScreenIntent()?.toString() ?: "?"
        } else {
            "n/a"
        }
        return Fields(
            api = Build.VERSION.SDK_INT.toString(), path = answer?.path ?: "-", locked = answer?.locked?.toString() ?: "-",
            fsi = fsi, mic = CallService.granted(ctx, Manifest.permission.RECORD_AUDIO).toString(),
            cam = CallService.granted(ctx, Manifest.permission.CAMERA).toString(),
            fgs = fgs ?: "-", types = CallService.types(), recording = recording(ctx), level = level?.toString() ?: "-",
        )
    }

    /** Our own recordings (an app sees only its own): silenced is what a missing while-in-use looks like. */
    private fun recording(ctx: Context): String {
        val configs = ctx.getSystemService(AudioManager::class.java)?.activeRecordingConfigurations ?: return "none"
        if (configs.isEmpty()) return "none"
        if (Build.VERSION.SDK_INT < 29) return "live"
        return if (configs.all { it.isClientSilenced }) "silenced" else "live"
    }
}
