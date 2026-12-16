package dk.theta.calls.core

import kotlin.test.Test
import kotlin.test.assertEquals

class CallStateEventTest {
    /** RF1: a 15-digit public id reaches JS exact, as a Long (Expo hands a Long over as a double, exact below 2^53). */
    @Test
    fun keepsFifteenDigitIds() {
        val m = callStateMap(482915736104827L, 739104826517394L, "active", answeredOutside = true)
        assertEquals(482915736104827L, m["callId"])
        assertEquals(739104826517394L, m["conversationId"])
        assertEquals("active", m["state"])
        assertEquals(true, m["answeredOutside"])
        assertEquals(482915736104827L, (m["callId"] as Long).toDouble().toLong())
    }
}
