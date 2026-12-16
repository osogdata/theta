// Ported from ios/Core/AutoHide.swift at 6dac27d9e (immersive is Android's, appendix §3.3)
package dk.theta.calls.core

/**
 * Whether the call's controls hide `CallConstants.AUTO_HIDE` after they were last shown: only over the
 * other person's video, never while it rings or reconnects, never when they must stay (Android: while the
 * audio picker is open). An audio-only call keeps them.
 */
object AutoHide {
    fun runs(remoteVideoOn: Boolean, phase: Phase, controlsForced: Boolean): Boolean =
        remoteVideoOn && !controlsForced && phase != Phase.RECONNECTING && phase != Phase.RINGING && phase != Phase.INCOMING

    /** Hidden controls take the system bars with them only over one full-bleed remote video on a compact window. */
    fun immersive(remoteCount: Int, remoteVideoOn: Boolean, compact: Boolean, hidden: Boolean): Boolean =
        hidden && remoteCount == 1 && remoteVideoOn && compact
}
