import XCTest
@testable import ThetaCallsCore

private let t0 = Date(timeIntervalSince1970: 1_800_000_000)

/// Remote `id`, joined `id` seconds in, last spoke at `spoke` seconds (nil: never).
private func r(_ id: Int, spoke: Double? = nil) -> GridLayout.Remote {
    GridLayout.Remote(userId: id, joinedAt: t0.addingTimeInterval(Double(id)), lastSpokeAt: spoke.map { t0.addingTimeInterval($0) })
}

final class GridLayoutTests: XCTestCase {
    func testShapesForOneToSix() {
        XCTAssertEqual(GridLayout.gridShape(0), [])
        XCTAssertEqual(GridLayout.gridShape(1), [1])
        XCTAssertEqual(GridLayout.gridShape(2), [1, 1])
        XCTAssertEqual(GridLayout.gridShape(3), [2, 1])
        XCTAssertEqual(GridLayout.gridShape(4), [2, 2])
        XCTAssertEqual(GridLayout.gridShape(5), [2, 2, 1])
        XCTAssertEqual(GridLayout.gridShape(6), [2, 2, 2])
    }

    func testPickTilesKeepsSixLatestSpeakersInJoinOrder() {
        // Eight people; 2 and 5 never spoke, the others did, 8 most recently.
        let all = [r(1, spoke: 10), r(2), r(3, spoke: 30), r(4, spoke: 40), r(5), r(6, spoke: 60), r(7, spoke: 70), r(8, spoke: 80)]
        let (grid, overflow) = GridLayout.pickTiles(all.shuffled())
        XCTAssertEqual(grid.map(\.userId), [1, 3, 4, 6, 7, 8], "the six latest speakers, in join order")
        XCTAssertEqual(overflow.map(\.userId), [2, 5], "the rest, in join order")
    }

    func testNeverSpokeTiesGoByJoinOrder() {
        let (grid, overflow) = GridLayout.pickTiles((1...8).map { r($0) })
        XCTAssertEqual(grid.map(\.userId), [1, 2, 3, 4, 5, 6])
        XCTAssertEqual(overflow.map(\.userId), [7, 8])
    }

    func testFifteenRemotesGiveSixAndNine() {
        let (grid, overflow) = GridLayout.pickTiles((1...15).map { r($0, spoke: Double($0)) })
        XCTAssertEqual(grid.count, 6)
        XCTAssertEqual(overflow.count, 9)
        XCTAssertEqual(grid.map(\.userId), [10, 11, 12, 13, 14, 15])
    }

    func testAvatarSizeThresholds() {
        XCTAssertEqual(GridLayout.avatarSize(tileWidth: 181), 112)
        XCTAssertEqual(GridLayout.avatarSize(tileWidth: 180), 96)
        XCTAssertEqual(GridLayout.avatarSize(tileWidth: 103), 96)
        XCTAssertEqual(GridLayout.avatarSize(tileWidth: 102), 66)
        XCTAssertEqual(GridLayout.avatarSize(tileWidth: 90), 54)
    }

    /// The web's group bug: a peer who joined with mic and camera off publishes nothing, and has media.
    func testHasMediaOnlyWaitsForAPublicationWithoutATrack() {
        XCTAssertTrue(GridLayout.hasMedia(publications: 0, withTrack: 0), "publishes nothing: nothing to wait for")
        XCTAssertFalse(GridLayout.hasMedia(publications: 2, withTrack: 0))
        XCTAssertTrue(GridLayout.hasMedia(publications: 2, withTrack: 1))
    }

    func testLobbyStatusRingsAllUpToEight() {
        let s = GridLayout.lobbyStatus(ringOn: true, members: ["Anna", "Bo"], memberCount: 8, inCall: [])
        XCTAssertEqual(s.key, "ringingAll")
        XCTAssertEqual(s.names, ["Anna", "Bo"])
        XCTAssertEqual(GridLayout.lobbyStatus(ringOn: false, members: ["Anna"], memberCount: 3, inCall: []).key, "notified")
    }

    func testLobbyStatusNotifiesAboveEight() {
        let s = GridLayout.lobbyStatus(ringOn: true, members: ["Anna", "Bo"], memberCount: 9, inCall: [])
        XCTAssertEqual(s.key, "notified")
        XCTAssertEqual(s.names, ["Anna", "Bo"])
    }

    func testLobbyStatusInCallWins() {
        let s = GridLayout.lobbyStatus(ringOn: true, members: ["Anna", "Bo", "Cai"], memberCount: 4, inCall: ["Cai"], running: true, starter: "Bo")
        XCTAssertEqual(s.key, "inCall")
        XCTAssertEqual(s.names, ["Cai"])
    }

    /// A running call never shows an empty name list: until the names load, the starter's line.
    func testLobbyStatusRunningWithoutNamesIsTheStartersLine() {
        let s = GridLayout.lobbyStatus(ringOn: true, members: ["Anna", "Bo"], memberCount: 3, inCall: [], running: true, starter: "Bo")
        XCTAssertEqual(s.key, "someoneStarted")
        XCTAssertEqual(s.names, ["Bo"])
    }

    func testBellAndRingField() {
        XCTAssertEqual(GridLayout.bell(ringOn: true, memberCount: 8, running: false), .on)
        XCTAssertEqual(GridLayout.bell(ringOn: false, memberCount: 8, running: false), .off)
        XCTAssertEqual(GridLayout.bell(ringOn: true, memberCount: 9, running: false), .disabled)
        XCTAssertEqual(GridLayout.bell(ringOn: true, memberCount: 3, running: true), .hidden)
        XCTAssertEqual(GridLayout.ring(ringOn: true, memberCount: 8, running: false), true)
        XCTAssertEqual(GridLayout.ring(ringOn: false, memberCount: 8, running: false), false)
        XCTAssertEqual(GridLayout.ring(ringOn: true, memberCount: 9, running: false), false, "too big: notify")
        XCTAssertNil(GridLayout.ring(ringOn: true, memberCount: 3, running: true), "a join sends no ring")
    }

    func testStartButtonLabel() {
        XCTAssertEqual(GridLayout.startButton(running: false, joinedCount: 0, refusedFull: false), .start)
        XCTAssertEqual(GridLayout.startButton(running: true, joinedCount: 15, refusedFull: false), .join)
        XCTAssertEqual(GridLayout.startButton(running: true, joinedCount: 16, refusedFull: false), .full)
        XCTAssertEqual(GridLayout.startButton(running: true, joinedCount: 3, refusedFull: true), .full)
    }
}

final class SheetMotionTests: XCTestCase {
    func testCrossFadePivotsAtTwentyPercent() {
        XCTAssertEqual(SheetMotion.controlsAlpha(0), 1)
        XCTAssertEqual(SheetMotion.controlsAlpha(0.1), 0.55, accuracy: 1e-9)
        XCTAssertEqual(SheetMotion.controlsAlpha(0.2), 0.1, accuracy: 1e-9)
        XCTAssertEqual(SheetMotion.controlsAlpha(1), 0.1, accuracy: 1e-9)
        XCTAssertEqual(SheetMotion.listAlpha(0.1), 0)
        XCTAssertEqual(SheetMotion.listAlpha(0.2), 0.1, accuracy: 1e-9)
        XCTAssertEqual(SheetMotion.listAlpha(1), 1, accuracy: 1e-9)
        XCTAssertEqual(SheetMotion.listOffset(0.2), 25, accuracy: 1e-9)
        XCTAssertEqual(SheetMotion.listOffset(0.6), 12.5, accuracy: 1e-9)
        XCTAssertEqual(SheetMotion.listOffset(1), 0, accuracy: 1e-9)
    }

    /// Velocities in pt/s, positive upward.
    func testReleaseSnaps() {
        XCTAssertTrue(SheetMotion.expands(progress: 0.05, upwardVelocity: 500), "a fling up expands")
        XCTAssertTrue(SheetMotion.expands(progress: 0.1, upwardVelocity: 250), "over 200: its direction")
        XCTAssertFalse(SheetMotion.expands(progress: 0.9, upwardVelocity: -250))
        XCTAssertTrue(SheetMotion.expands(progress: 0.6, upwardVelocity: 100), "else the nearest")
        XCTAssertFalse(SheetMotion.expands(progress: 0.4, upwardVelocity: -100))
    }

    func testHeightIsHalfTheScreenUpToTwoThirds() {
        XCTAssertEqual(SheetMotion.expandedHeight(screen: 800, content: 200), 400)
        XCTAssertEqual(SheetMotion.expandedHeight(screen: 800, content: 500), 500)
        XCTAssertEqual(SheetMotion.expandedHeight(screen: 900, content: 900), 600)
    }
}
