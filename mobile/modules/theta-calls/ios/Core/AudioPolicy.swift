import Foundation

/// Where a call's sound goes (iOS ref §6). The glue applies it to `AVAudioSession`.
enum AudioPolicy {
    /// `AVAudioSession.Mode`: `.voiceChat` is the earpiece with the proximity sensor, `.videoChat` the speaker.
    enum Mode: Equatable { case voiceChat, videoChat }

    /// More than two routes (the built-in receiver and speaker): a headset, AirPods, a car.
    /// The glue counts `availableInputs` plus one for the speaker.
    static func hasExternalRoute(inputCount: Int) -> Bool { inputCount > 2 }

    /// Your camera going off with nothing external connected moves the sound to the speaker.
    static func speakerOnCameraOff(external: Bool) -> Bool { !external }

    /// On video without a headset the sound is on the speaker already: nothing to choose.
    static func audioButtonVisible(external: Bool, cameraOn: Bool) -> Bool { external || !cameraOn }

    static func mode(media: Media, speaker: Bool) -> Mode { media == .video || speaker ? .videoChat : .voiceChat }
}
