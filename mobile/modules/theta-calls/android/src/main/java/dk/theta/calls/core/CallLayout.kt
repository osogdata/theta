// Android's own (appendix §3.4): Swift's CallLayout is iOS's row and sizes; no twin.
package dk.theta.calls.core

/** The control row of the call sheet, and its button size, in dp. */
object CallLayout {
    enum class Control { AUDIO, VIDEO, MIC, RING, HANG_UP }

    /** `[lyd?] [video] [mikrofon] [ring?] [læg på?]`: ring only in a group lobby that may ring, hang-up never in the lobby. */
    fun controls(audioVisible: Boolean, lobby: Boolean, ringToggle: Boolean): List<Control> = buildList {
        if (audioVisible) add(Control.AUDIO)
        add(Control.VIDEO)
        add(Control.MIC)
        if (lobby && ringToggle) add(Control.RING)
        if (!lobby) add(Control.HANG_UP)
    }

    /** 56, or 48 on a screen whose smallest width is under 360 (Signal's `webrtc_button_size`). */
    fun buttonSize(smallestWidthDp: Int): Int = if (smallestWidthDp < 360) 48 else 56
}
