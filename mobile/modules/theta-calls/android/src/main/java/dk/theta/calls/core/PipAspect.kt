// Android's own (A10, appendix §3.12): iOS has no system PiP for calls; no twin.
package dk.theta.calls.core

import kotlin.math.abs
import kotlin.math.roundToInt

/** The system picture-in-picture window's aspect: 9:16 at first, then the video's, kept in Android's limits. */
object PipAspect {
    fun initial(portrait: Boolean): Pair<Int, Int> = if (portrait) 9 to 16 else 16 to 9

    /** A frame's ratio clamped to [PIP_ASPECT_MIN, PIP_ASPECT_MAX], over 1000 (a frame not yet sized: square). */
    fun of(width: Int, height: Int): Pair<Int, Int> {
        val r = if (width <= 0 || height <= 0) 1.0 else width.toDouble() / height
        val clamped = r.coerceIn(CallConstants.PIP_ASPECT_MIN, CallConstants.PIP_ASPECT_MAX)
        return (clamped * 1000).roundToInt() to 1000
    }

    /** Worth a new window shape: more than `PIP_ASPECT_CHANGE` from the old ratio. */
    fun changed(old: Pair<Int, Int>, new: Pair<Int, Int>): Boolean {
        val o = old.first.toDouble() / old.second
        val n = new.first.toDouble() / new.second
        return abs(n - o) / o > CallConstants.PIP_ASPECT_CHANGE
    }
}
