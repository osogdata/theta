package dk.theta.calls.core

import kotlin.test.Test
import kotlin.test.assertEquals

/** Appendix §10: which lock a call holds. */
class PhoneStateTest {
    @Test
    fun earpieceAudioIsProximity() {
        assertEquals(PhoneState.Lock.IN_CALL, PhoneState.of(videoOn = false, output = AudioRoute.Output.EARPIECE))
    }

    @Test
    fun speakerIsHandsFree() {
        for (o in listOf(AudioRoute.Output.SPEAKER, AudioRoute.Output.WIRED, AudioRoute.Output.BLUETOOTH)) {
            assertEquals(PhoneState.Lock.HANDS_FREE, PhoneState.of(videoOn = false, output = o), o.name)
        }
    }

    @Test
    fun videoIsInVideo() {
        assertEquals(PhoneState.Lock.IN_VIDEO, PhoneState.of(videoOn = true, output = AudioRoute.Output.EARPIECE))
        assertEquals(PhoneState.Lock.IN_VIDEO, PhoneState.of(videoOn = true, output = AudioRoute.Output.SPEAKER))
    }
}
