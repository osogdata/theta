package dk.theta.calls.core

import kotlin.test.Test
import kotlin.test.assertEquals

class SpeakingTest {
    @Test
    fun bucketsAtThresholds() {
        assertEquals(0, Speaking.bucket(0))
        assertEquals(0, Speaking.bucket(499))
        assertEquals(1, Speaking.bucket(500))
        assertEquals(1, Speaking.bucket(999))
        assertEquals(2, Speaking.bucket(1000))
        assertEquals(3, Speaking.bucket(15999))
        assertEquals(4, Speaking.bucket(16000))
        // LiveKit's 0–1 level, scaled to 16 bits.
        assertEquals(4, Speaking.bucketOf(1f))
        assertEquals(0, Speaking.bucketOf(0f))
    }

    @Test
    fun sideBarsAreThreeQuarters() {
        assertEquals(listOf(0.6f, 0.8f, 0.6f), Speaking.barHeights(4).map { (it * 1000).toInt() / 1000f })
        assertEquals(listOf(0.375f, 0.5f, 0.375f), Speaking.barHeights(2))
    }

    @Test
    fun lowestHasEqualBars() {
        assertEquals(listOf(0.1f, 0.1f, 0.1f), Speaking.barHeights(0))
    }
}
