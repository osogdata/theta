// Android's own (appendix §10, Signal's LockManager states): no Swift twin, iOS's audio session does this.
package dk.theta.calls.core

/** Which lock a live call holds: the proximity lock only for a voice call at the ear. */
object PhoneState {
    enum class Lock { IN_CALL, HANDS_FREE, IN_VIDEO }

    fun of(videoOn: Boolean, output: AudioRoute.Output): Lock = when {
        videoOn -> Lock.IN_VIDEO
        output == AudioRoute.Output.EARPIECE -> Lock.IN_CALL
        else -> Lock.HANDS_FREE
    }
}
