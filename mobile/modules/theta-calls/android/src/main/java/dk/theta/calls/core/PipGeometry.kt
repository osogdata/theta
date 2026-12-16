// Android's own (appendix §3.11, Signal's moveable local video): iOS rests its PiP on an edge (Geometry); no twin.
package dk.theta.calls.core

import dk.theta.calls.core.Geometry.Insets
import dk.theta.calls.core.Geometry.Point
import dk.theta.calls.core.Geometry.Rect
import dk.theta.calls.core.Geometry.Size
import kotlin.math.hypot
import kotlin.math.min

/**
 * The 1:1 self-PiP's sizes, corners and fling, in dp: it rests in one of four corners, 24 in from its area,
 * and a release goes to the corner nearest to where its momentum would carry it.
 */
object PipGeometry {
    enum class PipState { SMALL, MINI, EXPANDED, FOCUSED }

    enum class Corner { TOP_START, TOP_END, BOTTOM_START, BOTTOM_END }

    val DEFAULT_CORNER = Corner.BOTTOM_END
    const val MARGIN = 24

    /** The controls sheet's max width (ControlsSheet). */
    const val SHEET_MAX_WIDTH = 540.0

    /** SMALL, MINI and EXPANDED by window class; FOCUSED fills [area] less [MARGIN] each side at 9:16. */
    fun size(state: PipState, compact: Boolean, area: Size = Size(0.0, 0.0)): Size = when (state) {
        PipState.SMALL -> if (compact) Size(96.0, 171.0) else Size(132.0, 235.0)
        PipState.MINI -> if (compact) Size(96.0, 96.0) else Size(116.0, 116.0)
        PipState.EXPANDED -> if (compact) Size(148.0, 263.0) else Size(180.0, 321.0)
        PipState.FOCUSED -> {
            val w = min(area.width - 2 * MARGIN, (area.height - 2 * MARGIN) * 9 / 16).coerceAtLeast(0.0)
            Size(w, w * 16 / 9)
        }
    }

    fun radius(state: PipState): Int = when (state) {
        PipState.SMALL, PipState.MINI -> 24
        PipState.EXPANDED -> 28
        PipState.FOCUSED -> 32
    }

    /** Where momentum carries a release: `position + (v / 1000) × d / (1 − d)` per axis, d = 0.99 ([velocity] per second). */
    fun project(position: Point, velocity: Point): Point {
        val d = CallConstants.FLING_DECELERATION
        fun axis(p: Double, v: Double) = p + (v / 1000) * d / (1 - d)
        return Point(axis(position.x, velocity.x), axis(position.y, velocity.y))
    }

    /** The corner whose resting place's centre is nearest to the centre of a [size] box at [p]. */
    fun nearestCorner(p: Point, bounds: Rect, size: Size): Corner {
        val cx = p.x + size.width / 2
        val cy = p.y + size.height / 2
        return Corner.entries.minBy { c ->
            val o = cornerOrigin(c, bounds, size)
            hypot(o.x + size.width / 2 - cx, o.y + size.height / 2 - cy)
        }
    }

    /** The top-left of a [size] box resting in corner [c], [margin] in from [bounds]. */
    fun cornerOrigin(c: Corner, bounds: Rect, size: Size, margin: Int = MARGIN): Point {
        val start = c == Corner.TOP_START || c == Corner.BOTTOM_START
        val top = c == Corner.TOP_START || c == Corner.TOP_END
        return Point(
            if (start) bounds.minX + margin else bounds.maxX - margin - size.width,
            if (top) bounds.minY + margin else bounds.maxY - margin - size.height,
        )
    }

    /** FOCUSED sits in the middle. */
    fun centred(bounds: Rect, size: Size): Point = Point(bounds.midX - size.width / 2, bounds.midY - size.height / 2)

    /**
     * The safe area ([screen] less the system bars and cutout); lifted to end at [sheetTop] when the sides beside
     * the sheet are narrower than the PiP (a phone: always while the sheet shows).
     */
    fun bounds(screen: Rect, insets: Insets, sheetTop: Double, size: Size, sheetMaxWidth: Double = SHEET_MAX_WIDTH): Rect {
        val safe = screen.inset(insets)
        val side = (screen.width - min(screen.width, sheetMaxWidth)) / 2
        if (side >= size.width || sheetTop >= safe.maxY) return safe
        return Rect(safe.x, safe.y, safe.width, (sheetTop - safe.y).coerceAtLeast(0.0))
    }
}
