package dk.theta.calls.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

class IsoTest {
    @Test
    fun parsesMillis() {
        assertEquals(1796120130123L, Iso.parse("2026-12-01T10:15:30.123Z"))
        assertEquals("2026-12-01T10:15:30.123Z", Iso.format(1796120130123L))
    }

    @Test
    fun parsesWithoutMillis() {
        assertEquals(1796120130000L, Iso.parse("2026-12-01T10:15:30Z"))
    }

    @Test
    fun garbageIsNull() {
        assertNull(Iso.parse("yesterday"))
        assertNull(Iso.parse(""))
        assertNull(Iso.parse("2026-12-01T10:15:30.123Zjunk"))
    }
}
