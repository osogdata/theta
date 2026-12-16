import XCTest
@testable import ThetaCallsCore

final class CallLayoutTests: XCTestCase {
    func testAudioCallRow() {
        XCTAssertEqual(CallLayout.controls(audioVisible: true, cameraOn: false, connected: true), [.audio, .video, .mic, .hangUp])
    }

    func testFlipOnlyBeforeConnectWithTheCameraOn() {
        XCTAssertEqual(CallLayout.controls(audioVisible: false, cameraOn: true, connected: false), [.flip, .video, .mic, .hangUp])
        XCTAssertEqual(CallLayout.controls(audioVisible: false, cameraOn: true, connected: true), [.video, .mic, .hangUp])
        XCTAssertEqual(CallLayout.controls(audioVisible: true, cameraOn: true, connected: false), [.audio, .flip, .video, .mic, .hangUp])
    }

    func testSmallButtonsOnlyForMoreThanFourInCompactWidth() {
        XCTAssertEqual(CallLayout.buttonSize(count: 4, compactWidth: true), 56)
        XCTAssertEqual(CallLayout.buttonSize(count: 5, compactWidth: true), 48)
        XCTAssertEqual(CallLayout.buttonSize(count: 5, compactWidth: false), 56)
    }

    func testSpacingTightensUnder375() {
        XCTAssertEqual(CallLayout.buttonSpacing(width: 375), 16)
        XCTAssertEqual(CallLayout.buttonSpacing(width: 320), 12)
    }

    func testIncomingBottomMarginScalesWithHeight() {
        XCTAssertEqual(CallLayout.incomingBottomMargin(screenHeight: 667), 23)
        XCTAssertEqual(CallLayout.incomingBottomMargin(screenHeight: 932), 41)
        XCTAssertEqual(CallLayout.incomingBottomMargin(screenHeight: 799.5), 32, accuracy: 0.001)
        XCTAssertEqual(CallLayout.incomingBottomMargin(screenHeight: 568), 23)
        XCTAssertEqual(CallLayout.incomingBottomMargin(screenHeight: 1366), 41)
    }
}

final class NavigationMinimiseTests: XCTestCase {
    /// A navigation (openPath, a notification tap) shrinks only a call on its way or live; never the ring's
    /// answer buttons, the lobby, nor a call that is ending.
    func testOnlyLiveOrOutgoingPhasesMinimiseOnNavigation() {
        for p: Phase in [.connecting, .ringing, .active, .reconnecting] { XCTAssertTrue(p.minimisesOnNavigation, "\(p)") }
        for p: Phase in [.incoming, .accepting, .lobby, .preflight, .ending, .ended] { XCTAssertFalse(p.minimisesOnNavigation, "\(p)") }
    }
}
