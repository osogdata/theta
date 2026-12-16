import XCTest
@testable import ThetaCallsCore

final class SVGPathTests: XCTestCase {
    func testAbsoluteLinesAndClose() throws {
        XCTAssertEqual(try SVGPath.parse("M2 6H13V8L4 4z"), [.move(2, 6), .line(13, 6), .line(13, 8), .line(4, 4), .close])
    }

    func testRelativeWithImplicitLines() throws {
        // The web's video icon's lens: a relative move, then pairs that are lines.
        XCTAssertEqual(try SVGPath.parse("m15 10 7-4v12l-7-4z"), [.move(15, 10), .line(22, 6), .line(22, 18), .line(15, 14), .close])
    }

    func testCompactNumbers() throws {
        XCTAssertEqual(try SVGPath.parse("M1-.25l.5.5"), [.move(1, -0.25), .line(1.5, 0.25)])
    }

    func testExponents() throws {
        XCTAssertEqual(try SVGPath.parse("M1e1 2E-1l5e+0-1e0"), [.move(10, 0.2), .line(15, -0.8)])
    }

    func testCloseGoesBackToTheSubpathStart() throws {
        XCTAssertEqual(try SVGPath.parse("M2 2h2zl1 1"), [.move(2, 2), .line(4, 2), .close, .line(3, 3)])
    }

    func testRelativeCubic() throws {
        XCTAssertEqual(try SVGPath.parse("M1 1c1 0 2 1 2 2"), [.move(1, 1), .cubic(2, 1, 3, 2, 3, 3)])
    }

    func testQuarterArcIsOneCubicOnTheCircle() throws {
        let ops = try SVGPath.parse("M12 3a9 9 0 0 1 9 9")
        XCTAssertEqual(ops.count, 2)
        guard case let .cubic(_, _, _, _, x, y) = ops[1] else { return XCTFail("not a cubic: \(ops[1])") }
        XCTAssertEqual(x, 21)
        XCTAssertEqual(y, 12)
        assertOnCircle(ops[1], from: (12, 3), cx: 12, cy: 12, r: 9)
    }

    func testCircleAsTwoHalvesEndsWhereItStarted() throws {
        let ops = try SVGPath.parse("M3 12a9 9 0 1 0 18 0a9 9 0 1 0-18 0")
        XCTAssertEqual(ops.count, 5) // move + 2 + 2
        var from = (3.0, 12.0)
        for op in ops.dropFirst() {
            assertOnCircle(op, from: from, cx: 12, cy: 12, r: 9)
            if case let .cubic(_, _, _, _, x, y) = op { from = (x, y) }
        }
        XCTAssertEqual(from.0, 3)
        XCTAssertEqual(from.1, 12)
    }

    func testSweepPicksTheSide() throws {
        // From the top to the right of a circle round 12,12: clockwise (sweep 1) passes x > 12, y < 12.
        guard case let .cubic(c1x, c1y, _, _, _, _) = try SVGPath.parse("M12 3a9 9 0 0 1 9 9")[1] else { return XCTFail() }
        XCTAssertGreaterThan(c1x, 12)
        XCTAssertLessThan(c1y, 12)
        // Sweep 0 with the large arc goes the long way round, through the left.
        let long = try SVGPath.parse("M12 3a9 9 0 1 0 9 9")
        XCTAssertEqual(long.count, 4) // three quarters
        guard case let .cubic(_, _, _, _, x, _) = long[1] else { return XCTFail() }
        XCTAssertLessThan(x, 12)
    }

    func testTooSmallRadiusIsScaledUp() throws {
        // rx 1 cannot span 18: SVG scales it to 9, a half circle.
        let ops = try SVGPath.parse("M3 12a1 1 0 0 1 18 0")
        XCTAssertEqual(ops.count, 3)
        var from = (3.0, 12.0)
        for op in ops.dropFirst() {
            assertOnCircle(op, from: from, cx: 12, cy: 12, r: 9)
            if case let .cubic(_, _, _, _, x, y) = op { from = (x, y) }
        }
    }

    func testUnsupportedAndBroken() {
        XCTAssertThrowsError(try SVGPath.parse("M1 1Q2 2 3 3"))
        XCTAssertThrowsError(try SVGPath.parse("M1 x"))
        XCTAssertThrowsError(try SVGPath.parse("1 1"))
        XCTAssertThrowsError(try SVGPath.parse("M1 1z2 2"))
    }

    /// Every icon the app ships parses, and stays inside the 24 grid.
    func testEveryCallIconParses() throws {
        let m = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        let data = try Data(contentsOf: m.appendingPathComponent("ios/Resources/CallIcons.json"))
        let icons = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: [String: Any]])
        XCTAssertFalse(icons.isEmpty)
        for (name, icon) in icons {
            let d = try XCTUnwrap(icon["d"] as? String, name)
            let ops = try SVGPath.parse(d)
            XCTAssertFalse(ops.isEmpty, name)
            for op in ops {
                let points: [Double]
                switch op {
                case let .move(x, y), let .line(x, y): points = [x, y]
                case let .cubic(a, b, c, d, e, f): points = [a, b, c, d, e, f]
                case .close: points = []
                }
                for p in points { XCTAssert(p > -1 && p < 25, "\(name) leaves the grid: \(op)") }
            }
        }
    }

    /// The cubic's points at t = ¼, ½, ¾ lie on the circle (within 0.05, a quarter-turn cubic's error is ~0.0003 r).
    private func assertOnCircle(_ op: PathOp, from: (Double, Double), cx: Double, cy: Double, r: Double, file: StaticString = #filePath, line: UInt = #line) {
        guard case let .cubic(c1x, c1y, c2x, c2y, x, y) = op else { return XCTFail("not a cubic: \(op)", file: file, line: line) }
        for t in [0.25, 0.5, 0.75] {
            let u = 1 - t
            let px = u * u * u * from.0 + 3 * u * u * t * c1x + 3 * u * t * t * c2x + t * t * t * x
            let py = u * u * u * from.1 + 3 * u * u * t * c1y + 3 * u * t * t * c2y + t * t * t * y
            XCTAssertEqual(((px - cx) * (px - cx) + (py - cy) * (py - cy)).squareRoot(), r, accuracy: 0.05, file: file, line: line)
        }
    }
}
