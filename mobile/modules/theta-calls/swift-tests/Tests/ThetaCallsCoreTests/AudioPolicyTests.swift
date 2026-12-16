import XCTest
@testable import ThetaCallsCore

final class AudioPolicyTests: XCTestCase {
    func testTwoInputsIsNoExternalRoute() {
        XCTAssertFalse(AudioPolicy.hasExternalRoute(inputCount: 2))
    }

    func testThreeInputsIsExternal() {
        XCTAssertTrue(AudioPolicy.hasExternalRoute(inputCount: 3))
    }

    func testCameraOffWithoutExternalForcesSpeaker() {
        XCTAssertTrue(AudioPolicy.speakerOnCameraOff(external: false))
        XCTAssertFalse(AudioPolicy.speakerOnCameraOff(external: true))
    }

    func testAudioButtonHidesOnlyForCameraOnWithoutExternalRoute() {
        XCTAssertFalse(AudioPolicy.audioButtonVisible(external: false, cameraOn: true))
        XCTAssertTrue(AudioPolicy.audioButtonVisible(external: false, cameraOn: false))
        XCTAssertTrue(AudioPolicy.audioButtonVisible(external: true, cameraOn: true))
    }

    func testVideoUsesVideoChat() {
        XCTAssertEqual(AudioPolicy.mode(media: .video, speaker: false), .videoChat)
        XCTAssertEqual(AudioPolicy.mode(media: .audio, speaker: true), .videoChat)
        XCTAssertEqual(AudioPolicy.mode(media: .audio, speaker: false), .voiceChat)
    }
}
