package dk.theta.calls.core

import kotlin.test.Test
import kotlin.test.assertEquals

class SheetMotionTest {
    /** Appendix §3.2: the controls fade out and the list in, linear in the drag, clamped to the sheet's travel. */
    @Test
    fun linearCrossFade() {
        assertEquals(1f, SheetMotion.controlsAlpha(0f))
        assertEquals(0f, SheetMotion.infoAlpha(0f))
        assertEquals(0.75f, SheetMotion.controlsAlpha(0.25f), 1e-6f)
        assertEquals(0.25f, SheetMotion.infoAlpha(0.25f), 1e-6f)
        assertEquals(0f, SheetMotion.controlsAlpha(1f))
        assertEquals(1f, SheetMotion.infoAlpha(1f))
        assertEquals(1f, SheetMotion.controlsAlpha(-0.2f), "overscroll below the peek")
        assertEquals(1f, SheetMotion.infoAlpha(1.3f))
    }
}
