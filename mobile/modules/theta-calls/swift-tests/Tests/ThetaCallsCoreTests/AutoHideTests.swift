import XCTest
@testable import ThetaCallsCore

final class AutoHideTests: XCTestCase {
    func testAudioOnlyNeverHides() {
        XCTAssertFalse(AutoHide.runs(remoteVideoOn: false, phase: .active, controlsForced: false))
    }

    func testReconnectingNeverHides() {
        XCTAssertFalse(AutoHide.runs(remoteVideoOn: true, phase: .reconnecting, controlsForced: false))
    }

    func testRingingNeverHides() {
        XCTAssertFalse(AutoHide.runs(remoteVideoOn: true, phase: .ringing, controlsForced: false))
        XCTAssertFalse(AutoHide.runs(remoteVideoOn: true, phase: .incoming, controlsForced: false))
    }

    func testForcedControlsNeverHide() {
        XCTAssertFalse(AutoHide.runs(remoteVideoOn: true, phase: .active, controlsForced: true))
    }

    func testRemoteVideoHides() {
        XCTAssertTrue(AutoHide.runs(remoteVideoOn: true, phase: .active, controlsForced: false))
    }
}
