package dk.theta.calls.core

import kotlin.test.Test
import kotlin.test.assertEquals

class FormatTest {
    @Test
    fun underAnHourIsMinutesAndSeconds() {
        assertEquals("00:00", callDuration(0))
        assertEquals("01:05", callDuration(65))
        assertEquals("05:07", callDuration(307))
        assertEquals("59:59", callDuration(3599))
    }

    @Test
    fun fromAnHourHasNoLeadingHourZero() {
        assertEquals("1:00:00", callDuration(3600))
        assertEquals("1:02:03", callDuration(3723))
    }
}
