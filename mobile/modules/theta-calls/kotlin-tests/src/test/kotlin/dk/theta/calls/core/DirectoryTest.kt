package dk.theta.calls.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull

class DirectoryTest {
    private fun dir() = Directory.from(dataOf(fixture("conversation.json")))
    private fun strings() = CallStrings(stringsJson(), "da")

    @Test
    fun decodesActiveCallAndSeats() {
        val d = dir()
        assertEquals(3, d.participants.size)
        assertEquals(482910537261904L, d.activeCall?.id)
        assertEquals(false, d.activeCall?.joined)
        assertNull(d.name)
    }

    @Test
    fun titleFallsBackToOtherNames() {
        assertEquals("Mette og Bruger 12", dir().title(strings()) { it.user.name ?: "Bruger ${it.user.id}" })
    }

    @Test
    fun titleUsesNameWhenSet() {
        assertEquals("Fredagsbar", dir().copy(name = "Fredagsbar").title(strings()) { "x" })
    }

    @Test
    fun avatarUrlJoinsTheSiteOrigin() {
        assertEquals("https://theta.example.test/m/11l", Directory.avatarUrl("/m/11l", "https://theta.example.test/api/v1"))
        assertEquals("https://theta.example.test/m/11l", Directory.avatarUrl("/m/11l", "https://theta.example.test/api/v1/"))
        assertFalse(Directory.avatarUrl("https://cdn.example.test/a.png", "https://theta.example.test/api/v1").startsWith("https://theta"))
    }
}
