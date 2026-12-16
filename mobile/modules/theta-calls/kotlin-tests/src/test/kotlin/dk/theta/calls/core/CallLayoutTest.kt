package dk.theta.calls.core

import dk.theta.calls.core.CallLayout.Control.AUDIO
import dk.theta.calls.core.CallLayout.Control.HANG_UP
import dk.theta.calls.core.CallLayout.Control.MIC
import dk.theta.calls.core.CallLayout.Control.RING
import dk.theta.calls.core.CallLayout.Control.VIDEO
import kotlin.test.Test
import kotlin.test.assertEquals

/** Appendix §3.4: the Android control row. */
class CallLayoutTest {
    @Test
    fun oneToOneRowOrder() {
        assertEquals(listOf(AUDIO, VIDEO, MIC, HANG_UP), CallLayout.controls(audioVisible = true, lobby = false, ringToggle = false))
        // The lobby: ring for a group that may ring, no hang-up.
        assertEquals(listOf(AUDIO, VIDEO, MIC, RING), CallLayout.controls(audioVisible = true, lobby = true, ringToggle = true))
        assertEquals(listOf(VIDEO, MIC), CallLayout.controls(audioVisible = false, lobby = true, ringToggle = false))
    }

    @Test
    fun audioHiddenWithCameraOnAndNoHeadset() {
        val outputs = setOf(AudioRoute.Output.EARPIECE, AudioRoute.Output.SPEAKER)
        val audio = AudioRoute.buttonVisible(cameraOn = true, outputs = outputs)
        assertEquals(listOf(VIDEO, MIC, HANG_UP), CallLayout.controls(audioVisible = audio, lobby = false, ringToggle = false))
    }

    @Test
    fun buttonsShrinkUnder360() {
        assertEquals(48, CallLayout.buttonSize(320))
        assertEquals(48, CallLayout.buttonSize(359))
        assertEquals(56, CallLayout.buttonSize(360))
        assertEquals(56, CallLayout.buttonSize(411))
    }
}
