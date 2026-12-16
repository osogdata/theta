package dk.theta.calls.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

class BannerQueueTest {
    @Test
    fun batchesTwoJoins() {
        val q = BannerQueue()
        q.add(joined = listOf(2), left = emptyList(), youJoined = true)
        q.add(joined = listOf(3), left = emptyList(), youJoined = true)
        assertEquals(Banner(Banner.Kind.JOINED, listOf(2L, 3L)), q.next())
        assertNull(q.next())
    }

    @Test
    fun nothingBeforeYouJoined() {
        val q = BannerQueue()
        q.add(joined = listOf(2, 3), left = emptyList(), youJoined = false)
        assertNull(q.next(), "those already there when you arrive are not news")
        q.add(joined = listOf(4), left = emptyList(), youJoined = true)
        assertEquals(Banner(Banner.Kind.JOINED, listOf(4L)), q.next())
    }

    @Test
    fun joinAndLeaveAreSeparateBanners() {
        val q = BannerQueue()
        q.add(joined = listOf(2), left = emptyList(), youJoined = true)
        q.add(joined = emptyList(), left = listOf(5), youJoined = true)
        q.add(joined = listOf(3), left = emptyList(), youJoined = true)
        assertEquals(Banner(Banner.Kind.JOINED, listOf(2L, 3L)), q.next())
        assertEquals(Banner(Banner.Kind.LEFT, listOf(5L)), q.next())
        assertNull(q.next())
        assertTrue(q.isEmpty)
    }

    @Test
    fun aJoinAfterNextIsTheNextBanner() {
        val q = BannerQueue()
        q.add(joined = listOf(2), left = emptyList(), youJoined = true)
        q.next()
        q.add(joined = listOf(3), left = emptyList(), youJoined = true)
        assertEquals(Banner(Banner.Kind.JOINED, listOf(3L)), q.next())
    }

    /** 15-digit public ids (OSO-883) stay exact. */
    @Test
    fun keepsPublicIds() {
        val q = BannerQueue()
        q.add(joined = listOf(482_915_736_104_827L), left = emptyList(), youJoined = true)
        assertEquals(listOf(482_915_736_104_827L), q.next()?.people)
    }
}
