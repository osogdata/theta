// Android's own (A9, appendix §6): iOS asks the system's route picker (AudioPolicy); no Swift twin.
package dk.theta.calls.core

/**
 * The audio button's rules (A9): whether it shows, a picker sheet ("Lydudgang") or a cycle, the default
 * output, and the camera rule. LiveKit's `AudioSwitchHandler` routes; this only decides.
 */
object AudioRoute {
    /** In the cycle's order. */
    enum class Output { EARPIECE, SPEAKER, WIRED, BLUETOOTH }

    /** Shown with the camera off, or with a headset to choose (Signal §3.4). */
    fun buttonVisible(cameraOn: Boolean, outputs: Set<Output>): Boolean =
        !cameraOn || Output.WIRED in outputs || Output.BLUETOOTH in outputs

    /** Three or more outputs, or no earpiece (a tablet): the sheet. Otherwise a tap cycles. */
    fun usesPicker(outputs: Set<Output>): Boolean = outputs.size >= 3 || Output.EARPIECE !in outputs

    /** The next present output after [current], in EARPIECE, SPEAKER, WIRED, BLUETOOTH order, wrapping. */
    fun next(current: Output, outputs: Set<Output>): Output {
        val present = Output.entries.filter { it in outputs }
        if (present.isEmpty()) return current
        val i = present.indexOf(current)
        return present[(i + 1) % present.size]
    }

    /**
     * Bluetooth, then wired, then the speaker for video or a group call (ruling N, spec §7.2, as iOS) and the
     * earpiece for a 1:1 voice call (speaker with no earpiece).
     */
    fun default(video: Boolean, outputs: Set<Output>, group: Boolean = false): Output = when {
        Output.BLUETOOTH in outputs -> Output.BLUETOOTH
        Output.WIRED in outputs -> Output.WIRED
        video || group -> Output.SPEAKER
        Output.EARPIECE in outputs -> Output.EARPIECE
        else -> Output.SPEAKER
    }

    /** The camera turned on while on the earpiece: the speaker. Turning it off never switches back (Signal §6.2). */
    fun onCameraOn(current: Output): Output? = if (current == Output.EARPIECE) Output.SPEAKER else null
}
