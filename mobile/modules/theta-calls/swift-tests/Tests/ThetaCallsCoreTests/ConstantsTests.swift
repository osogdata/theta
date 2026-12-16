import XCTest
@testable import ThetaCallsCore

final class ConstantsTests: XCTestCase {
    func testRingSecondsIs60() {
        XCTAssertEqual(CallConstants.ringSeconds, 60)
        XCTAssertEqual(CallConstants.groupRingMaxMembers, 8)
    }
}
