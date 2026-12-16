import Foundation

/// One step of a path in its own units. Arcs come out as cubics, so a drawing layer needs only these four.
enum PathOp: Equatable {
    case move(Double, Double)
    case line(Double, Double)
    case cubic(Double, Double, Double, Double, Double, Double)
    case close
}

/// SVG path data, as far as the call icons use it (`ios/Resources/CallIcons.json`, scripts/gen-call-icons.cjs):
/// M L H V C A Z, absolute and relative, with implicit repeats and exponents. Anything else is a `ParseError`,
/// so a new icon that needs more fails the Swift tests rather than drawing half a shape.
enum SVGPath {
    struct ParseError: Error, Equatable { let message: String }

    static func parse(_ d: String) throws -> [PathOp] {
        var s = Scanner(Array(d))
        var ops: [PathOp] = []
        var x = 0.0, y = 0.0, startX = 0.0, startY = 0.0
        var command: Character?
        while true {
            s.skipSeparators()
            guard s.i < s.chars.count else { break }
            let ch = s.chars[s.i]
            if ch.isLetter {
                command = ch
                s.i += 1
            } else if command == nil {
                throw ParseError(message: "number before a command at \(s.i)")
            }
            guard let c = command else { break }
            let rel = c.isLowercase
            let dx = rel ? x : 0, dy = rel ? y : 0
            switch Character(c.uppercased()) {
            case "M":
                x = try s.number() + dx
                y = try s.number() + dy
                startX = x
                startY = y
                ops.append(.move(x, y))
                command = rel ? "l" : "L" // pairs after a move are lines
            case "L":
                x = try s.number() + dx
                y = try s.number() + dy
                ops.append(.line(x, y))
            case "H":
                x = try s.number() + dx
                ops.append(.line(x, y))
            case "V":
                y = try s.number() + dy
                ops.append(.line(x, y))
            case "C":
                let c1x = try s.number() + dx, c1y = try s.number() + dy
                let c2x = try s.number() + dx, c2y = try s.number() + dy
                x = try s.number() + dx
                y = try s.number() + dy
                ops.append(.cubic(c1x, c1y, c2x, c2y, x, y))
            case "A":
                let rx = try s.number(), ry = try s.number(), rotation = try s.number()
                let large = try s.flag(), sweep = try s.flag()
                let ex = try s.number() + dx, ey = try s.number() + dy
                ops += arc(fromX: x, fromY: y, rx: rx, ry: ry, rotation: rotation, large: large, sweep: sweep, toX: ex, toY: ey)
                x = ex
                y = ey
            case "Z":
                ops.append(.close)
                x = startX
                y = startY
                command = nil // a number after Z is an error, not a repeat
            default:
                throw ParseError(message: "unsupported command \(c)")
            }
        }
        return ops
    }

    /// SVG's endpoint arc (spec F.6.5) as cubics of at most a quarter turn each. The last point is exactly the end.
    static func arc(fromX x0: Double, fromY y0: Double, rx rxIn: Double, ry ryIn: Double, rotation: Double,
                    large: Bool, sweep: Bool, toX x: Double, toY y: Double) -> [PathOp] {
        if x0 == x && y0 == y { return [] }
        var rx = abs(rxIn), ry = abs(ryIn)
        if rx == 0 || ry == 0 { return [.line(x, y)] }
        let phi = rotation * .pi / 180, cosP = cos(phi), sinP = sin(phi)
        let hx = (x0 - x) / 2, hy = (y0 - y) / 2
        let x1 = cosP * hx + sinP * hy, y1 = -sinP * hx + cosP * hy
        let lambda = (x1 * x1) / (rx * rx) + (y1 * y1) / (ry * ry)
        if lambda > 1 {
            rx *= lambda.squareRoot()
            ry *= lambda.squareRoot()
        }
        let num = rx * rx * ry * ry - rx * rx * y1 * y1 - ry * ry * x1 * x1
        let den = rx * rx * y1 * y1 + ry * ry * x1 * x1
        let coef = (large != sweep ? 1.0 : -1.0) * max(0, num / den).squareRoot()
        let cxp = coef * rx * y1 / ry, cyp = -coef * ry * x1 / rx
        let cx = cosP * cxp - sinP * cyp + (x0 + x) / 2
        let cy = sinP * cxp + cosP * cyp + (y0 + y) / 2
        func angle(_ ux: Double, _ uy: Double, _ vx: Double, _ vy: Double) -> Double { atan2(ux * vy - uy * vx, ux * vx + uy * vy) }
        let theta = angle(1, 0, (x1 - cxp) / rx, (y1 - cyp) / ry)
        var delta = angle((x1 - cxp) / rx, (y1 - cyp) / ry, (-x1 - cxp) / rx, (-y1 - cyp) / ry)
        if !sweep && delta > 0 { delta -= 2 * .pi }
        if sweep && delta < 0 { delta += 2 * .pi }
        // Quarter turns, rounded up; the epsilon keeps an exact half circle at two, not three.
        let n = max(1, Int((abs(delta) / (.pi / 2) - 1e-9).rounded(.up)))
        let step = delta / Double(n)
        let t = 4.0 / 3.0 * tan(step / 4)
        func point(_ u: Double, _ v: Double) -> (Double, Double) {
            (cx + rx * u * cosP - ry * v * sinP, cy + rx * u * sinP + ry * v * cosP)
        }
        var ops: [PathOp] = []
        for i in 0 ..< n {
            let a1 = theta + Double(i) * step, a2 = a1 + step
            let (c1x, c1y) = point(cos(a1) - t * sin(a1), sin(a1) + t * cos(a1))
            let (c2x, c2y) = point(cos(a2) + t * sin(a2), sin(a2) - t * cos(a2))
            let (ex, ey) = i == n - 1 ? (x, y) : point(cos(a2), sin(a2))
            ops.append(.cubic(c1x, c1y, c2x, c2y, ex, ey))
        }
        return ops
    }

    private struct Scanner {
        let chars: [Character]
        var i = 0

        init(_ chars: [Character]) { self.chars = chars }

        mutating func skipSeparators() {
            while i < chars.count, chars[i] == " " || chars[i] == "," || chars[i] == "\n" || chars[i] == "\t" || chars[i] == "\r" { i += 1 }
        }

        /// A number as SVG writes them: "-.25", "1.94.5" is 1.94 then .5, "1-2" is 1 then -2.
        mutating func number() throws -> Double {
            skipSeparators()
            let start = i
            if i < chars.count, chars[i] == "-" || chars[i] == "+" { i += 1 }
            var digits = false, dot = false
            while i < chars.count {
                let ch = chars[i]
                if ch.isASCII && ch.isNumber {
                    digits = true
                } else if ch == "." && !dot {
                    dot = true
                } else {
                    break
                }
                i += 1
            }
            // An exponent ("1e-3"), as optimisers write: only when digits follow, so an "e" is never eaten alone.
            if digits, i < chars.count, chars[i] == "e" || chars[i] == "E" {
                var j = i + 1
                if j < chars.count, chars[j] == "-" || chars[j] == "+" { j += 1 }
                if j < chars.count, chars[j].isASCII, chars[j].isNumber {
                    while j < chars.count, chars[j].isASCII, chars[j].isNumber { j += 1 }
                    i = j
                }
            }
            guard digits, let v = Double(String(chars[start ..< i])) else { throw ParseError(message: "expected a number at \(start)") }
            return v
        }

        /// An arc flag: one character, "0" or "1", which may touch the next number ("011" is 0, 1, 1).
        mutating func flag() throws -> Bool {
            skipSeparators()
            guard i < chars.count, chars[i] == "0" || chars[i] == "1" else { throw ParseError(message: "expected a flag at \(i)") }
            i += 1
            return chars[i - 1] == "1"
        }
    }
}
