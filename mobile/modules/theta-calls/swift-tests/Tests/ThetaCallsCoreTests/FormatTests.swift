import XCTest
@testable import ThetaCallsCore

final class FormatTests: XCTestCase {
    func testUnderAnHourIsMinutesAndSeconds() {
        XCTAssertEqual(callDuration(0), "00:00")
        XCTAssertEqual(callDuration(65), "01:05")
        XCTAssertEqual(callDuration(307), "05:07")
        XCTAssertEqual(callDuration(3599), "59:59")
    }

    func testFromAnHourHasNoLeadingHourZero() {
        XCTAssertEqual(callDuration(3600), "1:00:00")
        XCTAssertEqual(callDuration(3723), "1:02:03")
    }
}
