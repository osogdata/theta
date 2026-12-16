import XCTest
@testable import ThetaCallsCore

private typealias G = Geometry

/// A 390×844 iPhone: safe area 47 at the top, 34 at the bottom.
private let screen = G.Rect(x: 0, y: 0, width: 390, height: 844)
private let safe = G.Insets(top: 47, left: 0, bottom: 34, right: 0)
private let bounds = G.Rect(x: 20, y: 100, width: 350, height: 600)
private let pip = G.Size(width: 90, height: 160)

final class GeometryTests: XCTestCase {
    func testSlowReleaseSnapsToNearestEdge() {
        // Center x 120 is left of the middle (195): the left edge, at the same height.
        XCTAssertEqual(G.projectToEdge(origin: .init(x: 75, y: 300), velocity: .init(dx: 200, dy: -300), size: pip, bounds: bounds),
                       .init(x: 20, y: 300))
        // Center x 245 is right of it: the right edge (370 − 90).
        XCTAssertEqual(G.projectToEdge(origin: .init(x: 200, y: 300), velocity: .init(dx: 0, dy: 0), size: pip, bounds: bounds),
                       .init(x: 280, y: 300))
    }

    func testFastRightFlingLandsRight() {
        XCTAssertEqual(G.projectToEdge(origin: .init(x: 20, y: 300), velocity: .init(dx: 1500, dy: 0), size: pip, bounds: bounds),
                       .init(x: 280, y: 300))
        // Thrown up and right: it travels until the top edge stops it (40 pt up at 2000 pt/s: 0.02 s,
        // 20 pt right), lands at the top, then on the nearer side edge.
        XCTAssertEqual(G.projectToEdge(origin: .init(x: 20, y: 140), velocity: .init(dx: 1000, dy: -2000), size: pip, bounds: bounds),
                       .init(x: 20, y: 100))
        XCTAssertEqual(G.projectToEdge(origin: .init(x: 100, y: 140), velocity: .init(dx: 1000, dy: -500), size: pip, bounds: bounds),
                       .init(x: 280, y: 100))
    }

    func testYClampsInsideBounds() {
        // Dragged below the bounds' bottom (700 − 160 = 540) and above their top.
        XCTAssertEqual(G.projectToEdge(origin: .init(x: 280, y: 650), velocity: .init(dx: 0, dy: 0), size: pip, bounds: bounds),
                       .init(x: 280, y: 540))
        XCTAssertEqual(G.projectToEdge(origin: .init(x: 280, y: 20), velocity: .init(dx: 0, dy: 0), size: pip, bounds: bounds),
                       .init(x: 280, y: 100))
        // A fast downward fling stops at the bottom.
        XCTAssertEqual(G.projectToEdge(origin: .init(x: 280, y: 200), velocity: .init(dx: 0, dy: 3000), size: pip, bounds: bounds),
                       .init(x: 280, y: 540))
    }

    func testVelocityUnder500IsZero() {
        // 499 pt/s to the right from the left half stays left; 500 throws it right.
        XCTAssertEqual(G.projectToEdge(origin: .init(x: 30, y: 300), velocity: .init(dx: 499, dy: 499), size: pip, bounds: bounds),
                       .init(x: 20, y: 300))
        XCTAssertEqual(G.projectToEdge(origin: .init(x: 30, y: 300), velocity: .init(dx: 500, dy: 0), size: pip, bounds: bounds),
                       .init(x: 280, y: 300))
    }

    func testPipBoundsUseTheMarginsOrTheControls() {
        XCTAssertEqual(G.pipBounds(screen: screen, safe: safe, controlsVisible: false, headerHeight: 190, sheetHeight: 140),
                       G.Rect(x: 20, y: 63, width: 350, height: 844 - 63 - 50))
        // Controls showing: top = 190 − 46 + 14, bottom = 140 + 14 above the screen's bottom.
        XCTAssertEqual(G.pipBounds(screen: screen, safe: safe, controlsVisible: true, headerHeight: 190, sheetHeight: 140),
                       G.Rect(x: 20, y: 158, width: 350, height: 844 - 154 - 158))
    }

    func testMinimisedBoundsLeave56ForComposer() {
        XCTAssertEqual(G.minimisedBounds(screen: screen, safe: safe, keyboard: 0),
                       G.Rect(x: 4, y: 51, width: 382, height: 844 - 34 - 56 - 4 - 51))
        // The keyboard covers the home indicator: the composer sits on the keyboard.
        XCTAssertEqual(G.minimisedBounds(screen: screen, safe: safe, keyboard: 336),
                       G.Rect(x: 4, y: 51, width: 382, height: 844 - 336 - 56 - 4 - 51))
    }

    func testNearestCornerAnchorsTheExpandedPip() {
        let big = G.Size(width: 170, height: 300)
        XCTAssertEqual(G.nearestCorner(.init(x: 325, y: 180), in: bounds, size: big), .init(x: 200, y: 100))
        XCTAssertEqual(G.nearestCorner(.init(x: 65, y: 620), in: bounds, size: big), .init(x: 20, y: 400))
    }

    func testSquareishRatioFills() {
        XCTAssertEqual(G.remoteFit(remote: .init(width: 640, height: 600), local: .init(width: 390, height: 844)), .fill)
        XCTAssertEqual(G.remoteFit(remote: .init(width: 720, height: 1280), local: .init(width: 390, height: 844)), .fill)
        // No frame yet: fill.
        XCTAssertEqual(G.remoteFit(remote: .init(width: 0, height: 0), local: .init(width: 390, height: 844)), .fill)
    }

    func testCrossedOrientationFits() {
        XCTAssertEqual(G.remoteFit(remote: .init(width: 1280, height: 720), local: .init(width: 390, height: 844)), .fit)
        XCTAssertEqual(G.remoteFit(remote: .init(width: 720, height: 1280), local: .init(width: 844, height: 390)), .fit)
    }

    func testFollowKeepsTheEdgeItTouches() {
        let shown = G.Rect(x: 20, y: 158, width: 350, height: 532)
        let hidden = G.Rect(x: 20, y: 63, width: 350, height: 731)
        // At the top: stays at the top.
        XCTAssertEqual(G.follow(origin: .init(x: 280, y: 158), size: pip, from: shown, to: hidden), .init(x: 280, y: 63))
        // At the bottom: stays at the bottom (794 − 160).
        XCTAssertEqual(G.follow(origin: .init(x: 20, y: 530), size: pip, from: shown, to: hidden), .init(x: 20, y: 634))
        // In between: keeps its height, clamped.
        XCTAssertEqual(G.follow(origin: .init(x: 280, y: 300), size: pip, from: shown, to: hidden), .init(x: 280, y: 300))
        XCTAssertEqual(G.follow(origin: .init(x: 280, y: 100), size: pip, from: hidden, to: shown), .init(x: 280, y: 158))
    }

    func testSpringVelocityIsSpeedOverDistance() {
        XCTAssertEqual(G.springVelocity(from: .init(x: 0, y: 0), to: .init(x: 300, y: 400), velocity: .init(dx: 1200, dy: 1600)), 4, accuracy: 0.0001)
        XCTAssertEqual(G.springVelocity(from: .init(x: 5, y: 5), to: .init(x: 5, y: 5), velocity: .init(dx: 1200, dy: 0)), 0)
    }
}
