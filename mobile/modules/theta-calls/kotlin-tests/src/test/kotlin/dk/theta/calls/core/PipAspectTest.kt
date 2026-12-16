package dk.theta.calls.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class PipAspectTest {
    @Test
    fun portraitStartsNineBySixteen() {
        assertEquals(9 to 16, PipAspect.initial(portrait = true))
        assertEquals(16 to 9, PipAspect.initial(portrait = false))
        // A 720p portrait frame, over 1000.
        assertEquals(563 to 1000, PipAspect.of(720, 1280))
    }

    @Test
    fun clampsTallVideoTo042() {
        assertEquals(420 to 1000, PipAspect.of(100, 1000))
    }

    @Test
    fun clampsWideVideoTo238() {
        assertEquals(2380 to 1000, PipAspect.of(3000, 1000))
        // No frame size yet: square, never a division by zero.
        assertEquals(1000 to 1000, PipAspect.of(0, 0))
    }

    @Test
    fun smallChangeIsIgnored() {
        // 0.59 against 0.5625: 4.9 %.
        assertFalse(PipAspect.changed(9 to 16, 590 to 1000))
        assertFalse(PipAspect.changed(1000 to 1000, 1090 to 1000))
        assertFalse(PipAspect.changed(1000 to 1000, 910 to 1000))
    }

    @Test
    fun elevenPercentChangeUpdates() {
        assertTrue(PipAspect.changed(1000 to 1000, 1110 to 1000))
        assertTrue(PipAspect.changed(1000 to 1000, 890 to 1000))
        // Portrait to landscape.
        assertTrue(PipAspect.changed(9 to 16, 1778 to 1000))
    }
}
