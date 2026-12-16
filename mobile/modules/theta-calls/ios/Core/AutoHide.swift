import Foundation

/// Whether the call's controls hide `CallConstants.autoHide` after they were last shown (iOS ref §3.3):
/// only over the other person's video, never while it rings or reconnects, never when they must stay.
/// An audio-only call keeps them.
enum AutoHide {
    static func runs(remoteVideoOn: Bool, phase: Phase, controlsForced: Bool) -> Bool {
        remoteVideoOn && !controlsForced && ![.reconnecting, .ringing, .incoming].contains(phase)
    }
}
