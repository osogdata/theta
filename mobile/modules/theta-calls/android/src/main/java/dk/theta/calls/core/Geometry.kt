// Ported from ios/Core/Geometry.swift at 6dac27d9e: only its types. iOS's floating-view math is not Android's (PipGeometry).
package dk.theta.calls.core

import kotlin.math.max

/** The plain geometry types the self-PiP's math (`PipGeometry`) works in, in dp. */
object Geometry {
    data class Point(val x: Double, val y: Double)
    data class Size(val width: Double, val height: Double)
    data class Insets(val top: Double, val left: Double, val bottom: Double, val right: Double)

    data class Rect(val x: Double, val y: Double, val width: Double, val height: Double) {
        val minX get() = x
        val minY get() = y
        val maxX get() = x + width
        val maxY get() = y + height
        val midX get() = x + width / 2
        val midY get() = y + height / 2

        fun inset(i: Insets) = Rect(x + i.left, y + i.top, max(0.0, width - i.left - i.right), max(0.0, height - i.top - i.bottom))
    }
}
