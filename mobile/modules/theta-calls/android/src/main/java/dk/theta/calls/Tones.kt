package dk.theta.calls

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioManager
import android.media.MediaPlayer
import android.util.Log
import dk.theta.calls.core.Tone

/**
 * The call's own sounds, one at a time, main thread only. The machine asks for one only once CallService
 * is up (Review Focus 3). A23: the ringback is the web's render, `ringback_intro` once and then
 * `ringback_loop` looped (`setNextMediaPlayer`, gapless); busy loops `busy.wav`, end plays `end.wav` once.
 * All as voice communication, so they follow the call's route (the earpiece for a voice call).
 */
object Tones {
    private const val TAG = "ThetaCalls"
    private val players = mutableListOf<MediaPlayer>()

    private val attributes: AudioAttributes = AudioAttributes.Builder()
        .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
        .build()

    /** A tone replaces the one playing; null stops it. */
    fun play(ctx: Context, tone: Tone?) {
        stop()
        when (tone ?: return) {
            Tone.RINGBACK -> {
                val intro = player(ctx, R.raw.ringback_intro) ?: return
                val loop = player(ctx, R.raw.ringback_loop)
                if (loop != null) {
                    loop.isLooping = true
                    intro.setNextMediaPlayer(loop)
                }
                intro.start()
            }
            Tone.BUSY -> player(ctx, R.raw.busy)?.apply { isLooping = true }?.start()
            Tone.END -> player(ctx, R.raw.end)?.start()
        }
    }

    private fun stop() {
        for (p in players) {
            try {
                p.stop()
            } catch (_: IllegalStateException) {
            }
            p.release()
        }
        players.clear()
    }

    private fun player(ctx: Context, res: Int): MediaPlayer? {
        val am = ctx.getSystemService(AudioManager::class.java) ?: return null
        val p = try {
            MediaPlayer.create(ctx, res, attributes, am.generateAudioSessionId())
        } catch (e: Exception) {
            Log.w(TAG, "tone not played", e)
            null
        } ?: return null
        players += p
        return p
    }
}
