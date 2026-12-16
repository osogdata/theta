package dk.theta.calls.core

import kotlin.test.Test
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class AutoHideTest {
    @Test
    fun audioOnlyNeverHides() {
        assertFalse(AutoHide.runs(remoteVideoOn = false, phase = Phase.ACTIVE, controlsForced = false))
    }

    @Test
    fun reconnectingNeverHides() {
        assertFalse(AutoHide.runs(remoteVideoOn = true, phase = Phase.RECONNECTING, controlsForced = false))
    }

    @Test
    fun ringingNeverHides() {
        assertFalse(AutoHide.runs(remoteVideoOn = true, phase = Phase.RINGING, controlsForced = false))
        assertFalse(AutoHide.runs(remoteVideoOn = true, phase = Phase.INCOMING, controlsForced = false))
    }

    @Test
    fun forcedControlsNeverHide() {
        assertFalse(AutoHide.runs(remoteVideoOn = true, phase = Phase.ACTIVE, controlsForced = true))
    }

    @Test
    fun remoteVideoHides() {
        assertTrue(AutoHide.runs(remoteVideoOn = true, phase = Phase.ACTIVE, controlsForced = false))
    }

    /** Android (appendix §3.3): the system bars go only over one full-bleed remote video on a compact window. */
    @Test
    fun immersiveOnlyFullBleedOneToOneVideo() {
        assertTrue(AutoHide.immersive(remoteCount = 1, remoteVideoOn = true, compact = true, hidden = true))
        assertFalse(AutoHide.immersive(remoteCount = 1, remoteVideoOn = true, compact = true, hidden = false), "controls shown")
        assertFalse(AutoHide.immersive(remoteCount = 2, remoteVideoOn = true, compact = true, hidden = true), "a grid")
        assertFalse(AutoHide.immersive(remoteCount = 1, remoteVideoOn = false, compact = true, hidden = true), "an avatar")
        assertFalse(AutoHide.immersive(remoteCount = 1, remoteVideoOn = true, compact = false, hidden = true), "a large window")
        assertFalse(AutoHide.immersive(remoteCount = 0, remoteVideoOn = true, compact = true, hidden = true))
    }
}
