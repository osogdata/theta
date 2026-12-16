package dk.theta.calls.core

import kotlin.test.Test
import kotlin.test.assertEquals

class ConstantsTest {
    @Test
    fun ringSecondsIs60() {
        assertEquals(60, CallConstants.RING_SECONDS)
        assertEquals(8, CallConstants.GROUP_RING_MAX_MEMBERS)
    }

    @Test
    fun androidEndTimings() {
        assertEquals(1.0, CallConstants.END_HOLD)
        assertEquals(2.0, CallConstants.BUSY_RESET)
    }

    @Test
    fun callsNeedsApi26() {
        assertEquals(emptyList<String>(), Capabilities.forSdk(25))
        assertEquals(listOf("calls"), Capabilities.forSdk(26))
    }
}
