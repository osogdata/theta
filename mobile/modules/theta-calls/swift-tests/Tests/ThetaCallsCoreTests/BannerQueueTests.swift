import XCTest
@testable import ThetaCallsCore

final class BannerQueueTests: XCTestCase {
    func testBatchesTwoJoins() {
        var q = BannerQueue()
        q.add(joined: [2], left: [], youJoined: true)
        q.add(joined: [3], left: [], youJoined: true)
        XCTAssertEqual(q.next(), Banner(kind: .joined, people: [2, 3]))
        XCTAssertNil(q.next())
    }

    func testNothingBeforeYouJoined() {
        var q = BannerQueue()
        q.add(joined: [2, 3], left: [], youJoined: false)
        XCTAssertNil(q.next(), "those already there when you arrive are not news")
        q.add(joined: [4], left: [], youJoined: true)
        XCTAssertEqual(q.next(), Banner(kind: .joined, people: [4]))
    }

    func testJoinAndLeaveAreSeparateBanners() {
        var q = BannerQueue()
        q.add(joined: [2], left: [], youJoined: true)
        q.add(joined: [], left: [5], youJoined: true)
        q.add(joined: [3], left: [], youJoined: true)
        XCTAssertEqual(q.next(), Banner(kind: .joined, people: [2, 3]))
        XCTAssertEqual(q.next(), Banner(kind: .left, people: [5]))
        XCTAssertNil(q.next())
    }

    func testAJoinAfterNextIsTheNextBanner() {
        var q = BannerQueue()
        q.add(joined: [2], left: [], youJoined: true)
        _ = q.next()
        q.add(joined: [3], left: [], youJoined: true)
        XCTAssertEqual(q.next(), Banner(kind: .joined, people: [3]))
    }
}
