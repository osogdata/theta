package dk.theta.calls

import android.os.Handler
import android.os.Looper
import com.twilio.audioswitch.AudioDevice
import dk.theta.calls.core.AudioRoute
import io.livekit.android.room.Room

/** One output the system offers now; [name] is a Bluetooth device's own (the picker shows it). */
class OutputDevice(val output: AudioRoute.Output, val name: String?, internal val device: AudioDevice)

/** What the audio button and the "Lydudgang" picker show: the outputs there are, and the one in use. */
data class AudioOutputs(val devices: List<OutputDevice>, val current: AudioRoute.Output?) {
    val outputs: Set<AudioRoute.Output> get() = devices.mapTo(mutableSetOf()) { it.output }

    /** The outputs; before the handler has reported any, the phone's usual pair. */
    val known: Set<AudioRoute.Output> get() = outputs.ifEmpty { USUAL }

    private companion object {
        val USUAL = setOf(AudioRoute.Output.EARPIECE, AudioRoute.Output.SPEAKER)
    }
}

/**
 * The call's audio route through LiveKit's own `AudioSwitchHandler` (A9): it owns focus, the communication
 * mode and routing, and starts when the room goes CONNECTING (after CallService, A2). `AudioRoute` decides;
 * this applies. The default is a preference list (a headset plugged in mid-call still wins); only the
 * person's own pick in the picker or the cycle is a sticky `selectDevice` (accepted deviation, A9).
 */
object CallAudio {
    private val main = Handler(Looper.getMainLooper())

    private val voiceOrder = listOf(
        AudioDevice.BluetoothHeadset::class.java, AudioDevice.WiredHeadset::class.java,
        AudioDevice.Earpiece::class.java, AudioDevice.Speakerphone::class.java,
    )
    private val videoOrder = listOf(
        AudioDevice.BluetoothHeadset::class.java, AudioDevice.WiredHeadset::class.java,
        AudioDevice.Speakerphone::class.java, AudioDevice.Earpiece::class.java,
    )

    /** A9's default (`AudioRoute.default`) for the camera at connect, or a group call (ruling N), set before connect so
     *  it applies from the first sound. */
    fun applyDefault(room: Room, speakerFirst: Boolean) {
        room.audioSwitchHandler?.preferredDeviceList = if (speakerFirst) videoOrder else voiceOrder
    }

    /** The outputs and the one in use, on the main thread, from the handler's start on. Returns the unregister. */
    fun listen(room: Room, onChange: (AudioOutputs) -> Unit): () -> Unit {
        val h = room.audioSwitchHandler ?: return {}
        val listener = { devices: List<AudioDevice>, selected: AudioDevice? ->
            val list = devices.map { OutputDevice(output(it), (it as? AudioDevice.BluetoothHeadset)?.name, it) }
                // One per kind, as Signal's picker (WebRtcAudioPicker31).
                .distinctBy { it.output }
            val current = selected?.let(::output)
            main.post { onChange(AudioOutputs(list, current)) }
            Unit
        }
        h.registerAudioDeviceChangeListener(listener)
        return { h.unregisterAudioDeviceChangeListener(listener) }
    }

    /** The person's pick (picker or cycle): sticky, over the preference list. */
    fun select(room: Room, d: OutputDevice) {
        room.audioSwitchHandler?.selectDevice(d.device)
    }

    /**
     * The camera came on (A9, Signal §6.2): on the earpiece, the speaker. The preference becomes video's and
     * an earpiece the person picked is let go (Signal clears it too), so a headset plugged in later still
     * wins. Turning the camera off does not switch back.
     */
    fun cameraOn(room: Room, outputs: AudioOutputs) {
        val current = outputs.current ?: return
        if (AudioRoute.onCameraOn(current) == null) return
        val h = room.audioSwitchHandler ?: return
        h.preferredDeviceList = videoOrder
        h.selectDevice(null)
    }

    private fun output(d: AudioDevice): AudioRoute.Output = when (d) {
        is AudioDevice.BluetoothHeadset -> AudioRoute.Output.BLUETOOTH
        is AudioDevice.WiredHeadset -> AudioRoute.Output.WIRED
        is AudioDevice.Earpiece -> AudioRoute.Output.EARPIECE
        else -> AudioRoute.Output.SPEAKER
    }
}
