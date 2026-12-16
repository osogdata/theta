import AVFoundation
// The pod's module is LiveKitClient; SwiftPM's (R5's fallback) is LiveKit.
#if canImport(LiveKitClient)
import LiveKitClient
#else
import LiveKit
#endif

/// The audio session belongs to CallKit, never to LiveKit (Review Focus 4): we set the category before
/// an answer or start action is fulfilled, CallKit activates it, and only then may LiveKit's engine run.
@MainActor
enum AudioSession {
    /// CallKit has activated the session and not deactivated it since.
    private(set) static var isActive = false
    private static var prepared = false

    /// LiveKit leaves `AVAudioSession` alone, and its engine stays off until CallKit activates the session.
    static func prepare() {
        if !prepared {
            prepared = true
            AudioManager.shared.audioSession.isAutomaticConfigurationEnabled = false
        }
        setEngine(on: isActive)
    }

    /// Before fulfilling a `CXAnswerCallAction` or `CXStartCallAction`.
    static func configure(videoChat: Bool) {
        // Renamed in the iOS 26 SDK (Xcode 26, Swift 6.2); the same option.
        #if compiler(>=6.2)
        let hfp: AVAudioSession.CategoryOptions = .allowBluetoothHFP
        #else
        let hfp: AVAudioSession.CategoryOptions = .allowBluetooth
        #endif
        do {
            try AVAudioSession.sharedInstance().setCategory(
                .playAndRecord, mode: videoChat ? .videoChat : .voiceChat, options: [hfp, .allowBluetoothA2DP])
        } catch {
            NSLog("[ThetaCalls] audio session category: \(error)")
        }
    }

    /// The group lobby (spec §7.1): ambient, capturing nothing, until Start hands the session to CallKit.
    static func ambient() {
        guard !isActive else { return }
        do {
            try AVAudioSession.sharedInstance().setCategory(.ambient)
        } catch {
            NSLog("[ThetaCalls] audio session ambient: \(error)")
        }
    }

    /// The mode and the speaker mid-call (iOS ref §6): `.videoChat` for video or the speaker, `.voiceChat`
    /// (the earpiece, with the proximity sensor) otherwise.
    static func route(mode: AudioPolicy.Mode, speaker: Bool) {
        let s = AVAudioSession.sharedInstance()
        do {
            try s.setMode(mode == .videoChat ? .videoChat : .voiceChat)
            try s.overrideOutputAudioPort(speaker ? .speaker : .none)
        } catch {
            NSLog("[ThetaCalls] audio route: \(error)")
        }
    }

    /// A headset, AirPods or a car: the inputs plus the built-in speaker make more than two routes.
    static var hasExternalRoute: Bool {
        AudioPolicy.hasExternalRoute(inputCount: (AVAudioSession.sharedInstance().availableInputs?.count ?? 1) + 1)
    }

    /// "speaker", "receiver" or "other": the audio button's icon.
    static var output: String {
        switch AVAudioSession.sharedInstance().currentRoute.outputs.first?.portType {
        case .builtInSpeaker?: return "speaker"
        case .builtInReceiver?: return "receiver"
        default: return "other"
        }
    }

    /// `provider(_:didActivate:)`.
    static func activated() {
        isActive = true
        setEngine(on: true)
    }

    /// `provider(_:didDeactivate:)`.
    static func deactivated() {
        isActive = false
        Tones.play(nil)
        setEngine(on: false)
    }

    private static func setEngine(on: Bool) {
        guard prepared else { return }
        do {
            try AudioManager.shared.setEngineAvailability(on ? .default : .none)
        } catch {
            NSLog("[ThetaCalls] engine availability: \(error)")
        }
    }
}
