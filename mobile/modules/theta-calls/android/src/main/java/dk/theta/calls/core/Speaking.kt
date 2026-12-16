// Android's own (appendix §4.7, §3.9): iOS draws no speaking indicator.
package dk.theta.calls.core

/** The tile's three audio bars: a level bucket, polled every 200 ms, and the bars' heights as a share of the tile. */
object Speaking {
    const val POLL_MS = 200L

    private val CENTRE = listOf(0.1f, 0.3f, 0.5f, 0.65f, 0.8f)

    /** A 16-bit level: <500 lowest … ≥16000 highest. */
    fun bucket(level: Int): Int = when {
        level < 500 -> 0
        level < 1000 -> 1
        level < 5000 -> 2
        level < 16000 -> 3
        else -> 4
    }

    /** LiveKit's `audioLevel` (0–1). */
    fun bucketOf(audioLevel: Float): Int = bucket((audioLevel.coerceIn(0f, 1f) * 32767).toInt())

    /** Side, centre, side: the sides at three quarters, except at the lowest bucket. */
    fun barHeights(bucket: Int): List<Float> {
        val c = CENTRE[bucket.coerceIn(0, CENTRE.lastIndex)]
        val side = if (bucket <= 0) c else c * 0.75f
        return listOf(side, c, side)
    }
}
