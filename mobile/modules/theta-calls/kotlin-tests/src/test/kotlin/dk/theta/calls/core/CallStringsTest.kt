package dk.theta.calls.core

import kotlin.test.Test
import kotlin.test.assertEquals

class CallStringsTest {
    private fun strings(locale: String) = CallStrings(stringsJson(), locale)

    @Test
    fun daFormatsName() {
        val s = strings("da")
        assertEquals("Kan ikke modtage lyd og video fra Mette", s("noMedia", "Mette"))
        assertEquals("I opkaldet (3)", s("inCallCount", 3))
    }

    @Test
    fun enIsEnglish() {
        assertEquals("Answer", strings("en")("answer"))
    }

    @Test
    fun klFallsBackToDanishForPendingKeys() {
        assertEquals(strings("da")("hangUp"), strings("kl")("hangUp"))
        assertEquals("Læg på", strings("kl")("hangUp"))
    }

    @Test
    fun unknownLocaleIsDanish() {
        assertEquals("Læg på", strings("fr")("hangUp"))
    }

    @Test
    fun namesListsLikeTheWeb() {
        val s = strings("da")
        assertEquals("", s.names(listOf()))
        assertEquals("Mette", s.names(listOf("Mette")))
        assertEquals("Mette og Jens", s.names(listOf("Mette", "Jens")))
        assertEquals("Mette, Jens og Ole", s.names(listOf("Mette", "Jens", "Ole")))
    }

    @Test
    fun namesFour() {
        assertEquals("Mette, Jens og 2 andre", strings("da").names(listOf("Mette", "Jens", "Ole", "Pia")))
        assertEquals("A, B and 3 others", strings("en").names(listOf("A", "B", "C", "D", "E")))
    }

    @Test
    fun atSignBecomesPercentS() {
        val s = strings("da")
        assertEquals("Kan ikke modtage lyd og video fra Mette", s("noMedia", "Mette"))
        assertEquals("Mette kan ikke høre dig, før du åbner Theta", s("cantHearYou", "Mette"))
    }

    @Test
    fun anUnknownKeyReturnsTheKey() {
        assertEquals("noSuchKey", strings("da")("noSuchKey"))
    }

    @Test
    fun numberedPlaceholdersAreConverted() {
        val s = CallStrings("""{"da":{"x":"%2${'$'}@ before %1${'$'}@"}}""", "da")
        assertEquals("b before a", s("x", "a", "b"))
    }
}
