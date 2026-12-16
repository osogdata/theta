package dk.theta.calls.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

class HealthTest {
    @Test fun notificationsOffWinsFirst() {
        assertEquals("notifications", Health.problem(34, notificationsEnabled = false, callsChannelImportanceHigh = false, canUseFullScreenIntent = false))
    }

    @Test fun lowChannelIsChannel() {
        assertEquals("channel", Health.problem(34, notificationsEnabled = true, callsChannelImportanceHigh = false, canUseFullScreenIntent = false))
    }

    @Test fun fsiOnlyFromApi34() {
        assertNull(Health.problem(33, notificationsEnabled = true, callsChannelImportanceHigh = true, canUseFullScreenIntent = false))
        assertEquals("fullScreenIntent", Health.problem(34, notificationsEnabled = true, callsChannelImportanceHigh = true, canUseFullScreenIntent = false))
    }

    @Test fun allGoodIsNull() {
        assertNull(Health.problem(36, notificationsEnabled = true, callsChannelImportanceHigh = true, canUseFullScreenIntent = true))
    }
}
