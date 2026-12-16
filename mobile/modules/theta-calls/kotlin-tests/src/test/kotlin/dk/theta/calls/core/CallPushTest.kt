package dk.theta.calls.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/** The receiver's guard (Task 4): a ring the system would not show makes no call at all (RF2, iOS A-m3). */
class CallPushTest {
    private val p = RingPayload(
        type = "call_ring", callId = 482915736104827, conversationId = 7, media = Media.AUDIO, isGroup = false,
        caller = RingPayload.Person(11, "Mette", null), group = null, expiresAt = 1_800_000_060_000,
    )

    @Test
    fun notificationsOffPostsNothing() {
        assertFalse(CallPush.shouldPost(notificationsEnabled = false, channelEnabled = true, decision = RingDecision.Ring(p)))
    }

    /** The `calls` channel switched off (importance NONE): the system would not show the ring either. */
    @Test
    fun channelOffPostsNothing() {
        assertFalse(CallPush.shouldPost(notificationsEnabled = true, channelEnabled = false, decision = RingDecision.Ring(p)))
    }

    @Test
    fun ringPosts() {
        assertTrue(CallPush.shouldPost(notificationsEnabled = true, channelEnabled = true, decision = RingDecision.Ring(p)))
        for (why in IgnoreReason.entries) {
            assertFalse(CallPush.shouldPost(true, true, RingDecision.Ignore(why)), "$why")
            assertFalse(CallPush.shouldPost(false, false, RingDecision.Ignore(why)), "$why")
        }
    }

    @Test
    fun timeoutNeverNegative() {
        assertEquals(45_000L, ringTimeoutMs(expiresAt = 1_800_000_060_000, now = 1_800_000_015_000))
        assertEquals(0L, ringTimeoutMs(expiresAt = 1_800_000_060_000, now = 1_800_000_060_000))
        assertEquals(0L, ringTimeoutMs(expiresAt = 1_800_000_060_000, now = 1_800_000_090_000))
    }
}
