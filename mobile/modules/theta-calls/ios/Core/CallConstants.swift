import Foundation

/// The call timings and limits, named as on the web (next-app/experiments/calls).
enum CallConstants {
    static let ringSeconds = 60
    static let endHold = 1.5
    static let ringbackDelay = 0.2
    static let calleePoll = 1.0
    static let callerPoll = 2.0
    static let autoHide = 5.0
    static let togglePill = 2.0
    static let callFullToast = 8.0
    static let noMediaTimeout = 5.0
    static let busyReset = 4.0
    static let groupRingMaxMembers = 8
    static let callMaxParticipants = 16
    static let signalTopic = "theta.call"
    /// pt/s
    static let flingMinVelocity = 500
    static let flingDuration = 0.35
    static let answerActionTimeout = 5.0
    static let remoteVideoHapticThrottle = 5.0
}
