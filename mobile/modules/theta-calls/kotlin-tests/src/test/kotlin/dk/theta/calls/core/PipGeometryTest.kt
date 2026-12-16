package dk.theta.calls.core

import dk.theta.calls.core.Geometry.Insets
import dk.theta.calls.core.Geometry.Point
import dk.theta.calls.core.Geometry.Rect
import dk.theta.calls.core.Geometry.Size
import dk.theta.calls.core.PipGeometry.Corner
import dk.theta.calls.core.PipGeometry.PipState
import kotlin.test.Test
import kotlin.test.assertEquals

/** A 412 dp wide phone's safe area under its status bar, 700 tall. */
private val bounds = Rect(0.0, 24.0, 412.0, 700.0)
private val small = PipGeometry.size(PipState.SMALL, compact = true)

class PipGeometryTest {
    @Test
    fun smallIs96By171() {
        assertEquals(Size(96.0, 171.0), small)
        assertEquals(Size(132.0, 235.0), PipGeometry.size(PipState.SMALL, compact = false))
        assertEquals(Size(96.0, 96.0), PipGeometry.size(PipState.MINI, compact = true))
        assertEquals(Size(116.0, 116.0), PipGeometry.size(PipState.MINI, compact = false))
        assertEquals(24, PipGeometry.radius(PipState.SMALL))
        assertEquals(24, PipGeometry.radius(PipState.MINI))
    }

    @Test
    fun expandedIs148By263Radius28() {
        assertEquals(Size(148.0, 263.0), PipGeometry.size(PipState.EXPANDED, compact = true))
        assertEquals(Size(180.0, 321.0), PipGeometry.size(PipState.EXPANDED, compact = false))
        assertEquals(28, PipGeometry.radius(PipState.EXPANDED))
        // Focused: the area less 24 on each side, at 9:16 (364 wide fits under 652 × 9/16).
        val focused = PipGeometry.size(PipState.FOCUSED, compact = true, area = bounds.let { Size(it.width, it.height) })
        assertEquals(364.0, focused.width, 0.0001)
        assertEquals(364.0 * 16 / 9, focused.height, 0.0001)
        assertEquals(32, PipGeometry.radius(PipState.FOCUSED))
        // A short area: the height decides.
        assertEquals(Size(117.0, 208.0), PipGeometry.size(PipState.FOCUSED, compact = true, area = Size(412.0, 256.0)))
    }

    @Test
    fun flingProjectsWithDeceleration099() {
        // (v / 1000) × 0.99 / 0.01: 99 per 1000/s.
        val p = PipGeometry.project(Point(100.0, 200.0), Point(1000.0, -500.0))
        assertEquals(199.0, p.x, 0.0001)
        assertEquals(150.5, p.y, 0.0001)
        assertEquals(Point(100.0, 200.0), PipGeometry.project(Point(100.0, 200.0), Point(0.0, 0.0)))
    }

    @Test
    fun slowReleaseGoesToNearestCorner() {
        assertEquals(Corner.TOP_START, PipGeometry.nearestCorner(Point(50.0, 60.0), bounds, small))
        assertEquals(Corner.TOP_END, PipGeometry.nearestCorner(Point(250.0, 100.0), bounds, small))
        assertEquals(Corner.BOTTOM_START, PipGeometry.nearestCorner(Point(90.0, 500.0), bounds, small))
        assertEquals(Corner.BOTTOM_END, PipGeometry.nearestCorner(Point(260.0, 420.0), bounds, small))
    }

    @Test
    fun fastFlingCrossesToTheFarCorner() {
        val start = PipGeometry.cornerOrigin(Corner.BOTTOM_END, bounds, small)
        // 1000/s to the left carries it 99: still nearer the end.
        assertEquals(Corner.BOTTOM_END, PipGeometry.nearestCorner(PipGeometry.project(start, Point(-1000.0, 0.0)), bounds, small))
        // 3000/s carries it 297: across to the start.
        assertEquals(Corner.BOTTOM_START, PipGeometry.nearestCorner(PipGeometry.project(start, Point(-3000.0, 0.0)), bounds, small))
        // Thrown up and across.
        assertEquals(Corner.TOP_START, PipGeometry.nearestCorner(PipGeometry.project(start, Point(-3000.0, -4000.0)), bounds, small))
    }

    @Test
    fun defaultIsBottomEnd() {
        assertEquals(Corner.BOTTOM_END, PipGeometry.DEFAULT_CORNER)
        // 24 in from the safe area's end and bottom: 412 − 24 − 96, 724 − 24 − 171.
        assertEquals(Point(292.0, 529.0), PipGeometry.cornerOrigin(Corner.BOTTOM_END, bounds, small))
        assertEquals(Point(24.0, 48.0), PipGeometry.cornerOrigin(Corner.TOP_START, bounds, small))
        // Focused: centred.
        assertEquals(Point(100.0, 274.0), PipGeometry.centred(bounds, Size(212.0, 200.0)))
    }

    @Test
    fun liftsAboveANarrowSheet() {
        val phone = Rect(0.0, 0.0, 412.0, 915.0)
        val insets = Insets(top = 24.0, left = 0.0, bottom = 48.0, right = 0.0)
        // The sheet spans the phone: the PiP's area ends where the sheet begins.
        assertEquals(Rect(0.0, 24.0, 412.0, 756.0), PipGeometry.bounds(phone, insets, sheetTop = 780.0, size = small))
        // Hidden below the screen: the safe area.
        assertEquals(Rect(0.0, 24.0, 412.0, 843.0), PipGeometry.bounds(phone, insets, sheetTop = 915.0, size = small))
        // A tablet: 370 beside the 540 dp sheet, room for the PiP; it may sit beside the sheet.
        val tablet = Rect(0.0, 0.0, 1280.0, 800.0)
        assertEquals(Rect(0.0, 24.0, 1280.0, 728.0), PipGeometry.bounds(tablet, insets, sheetTop = 680.0, size = small))
    }
}
