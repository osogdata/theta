import Foundation

/// Where the call's floating views go (iOS ref §3.4, §3.5, §3.11): the local PiP, the minimised call
/// window, the remote video's fit. All values in pt; the types are Core's own (Linux has no CoreGraphics),
/// nested so they never meet `Point`/`Rect` of the Darwin headers.
enum Geometry {
    struct Point: Equatable { var x: Double; var y: Double }
    struct Size: Equatable { var width: Double; var height: Double }
    /// pt/s
    struct Vector: Equatable { var dx: Double; var dy: Double }
    struct Insets: Equatable { var top: Double; var left: Double; var bottom: Double; var right: Double }

    struct Rect: Equatable {
        var x: Double, y: Double, width: Double, height: Double
        var minX: Double { x }
        var minY: Double { y }
        var maxX: Double { x + width }
        var maxY: Double { y + height }
        var midX: Double { x + width / 2 }
        var midY: Double { y + height / 2 }

        func inset(_ i: Insets) -> Rect {
            Rect(x: x + i.left, y: y + i.top, width: max(0, width - i.left - i.right), height: max(0, height - i.top - i.bottom))
        }
    }

    enum Fit: Equatable { case fill, fit }

    static let pip = Size(width: 90, height: 160)
    static let pipExpanded = Size(width: 170, height: 300)
    static let minimised = Size(width: 90, height: 160)
    /// A group's PiP with more than one person: 72 tall at 9:16 (spec §7.3).
    static let groupPip = Size(width: 40.5, height: 72)

    /// Where a released PiP comes to rest: per-axis velocities under `flingMinVelocity` count as 0; it
    /// travels along the rest until it meets the first bounds edge, then goes to the nearer side edge,
    /// at that height, kept inside the bounds. `origin` is its top-left.
    static func projectToEdge(origin: Point, velocity: Vector, size: Size, bounds: Rect) -> Point {
        let minV = Double(CallConstants.flingMinVelocity)
        let vx = abs(velocity.dx) < minV ? 0 : velocity.dx
        let vy = abs(velocity.dy) < minV ? 0 : velocity.dy
        let left = bounds.minX, right = max(left, bounds.maxX - size.width)
        let top = bounds.minY, bottom = max(top, bounds.maxY - size.height)
        let x0 = min(right, max(left, origin.x))
        let y0 = min(bottom, max(top, origin.y))
        func time(_ p: Double, _ v: Double, _ lo: Double, _ hi: Double) -> Double {
            v > 0 ? (hi - p) / v : v < 0 ? (lo - p) / v : .infinity
        }
        let t = min(time(x0, vx, left, right), time(y0, vy, top, bottom))
        let x = t.isFinite ? x0 + vx * t : x0
        let y = t.isFinite ? y0 + vy * t : y0
        return Point(x: x + size.width / 2 < bounds.midX ? left : right, y: min(bottom, max(top, y)))
    }

    /// The local PiP's area: the screen less the safe areas and margins of 16 top and bottom, 20 left
    /// and right; with the controls showing, from 46 − 14 pt above the header's bottom to 14 pt above the sheet.
    static func pipBounds(screen: Rect, safe: Insets, controlsVisible: Bool, headerHeight: Double, sheetHeight: Double) -> Rect {
        let base = screen.inset(Insets(top: safe.top + 16, left: safe.left + 20, bottom: safe.bottom + 16, right: safe.right + 20))
        guard controlsVisible else { return base }
        let top = max(base.minY, screen.minY + headerHeight - 46 + 14)
        let bottom = min(base.maxY, screen.maxY - sheetHeight - 14)
        return Rect(x: base.x, y: top, width: base.width, height: max(0, bottom - top))
    }

    /// The minimised call's area: the screen less the safe areas, 56 pt for the app's tab bar or composer
    /// (on the keyboard when it is up), inset 4.
    static func minimisedBounds(screen: Rect, safe: Insets, keyboard: Double) -> Rect {
        screen.inset(Insets(top: safe.top + 4, left: safe.left + 4, bottom: max(safe.bottom, keyboard) + 56 + 4, right: safe.right + 4))
    }

    /// The top-left of a `size` box in the corner of `r` nearest to `p`.
    static func nearestCorner(_ p: Point, in r: Rect, size: Size) -> Point {
        Point(x: p.x < r.midX ? r.minX : r.maxX - size.width, y: p.y < r.midY ? r.minY : r.maxY - size.height)
    }

    /// Fill, unless the other video is clearly portrait where we are landscape (or the reverse): then fit.
    static func remoteFit(remote: Size, local: Size) -> Fit {
        guard remote.width > 0, remote.height > 0, local.width > 0, local.height > 0 else { return .fill }
        let ratio = max(remote.width, remote.height) / min(remote.width, remote.height)
        if ratio <= 1.2 { return .fill }
        return (remote.height >= remote.width) == (local.height >= local.width) ? .fill : .fit
    }

    /// The bounds changed (the controls showed or hid): a PiP on their top or bottom edge stays on it,
    /// on its side edge stays on it, and it stays inside.
    static func follow(origin: Point, size: Size, from old: Rect, to new: Rect) -> Point {
        let near = 0.5
        var p = origin
        if abs(origin.y - old.minY) < near { p.y = new.minY } else if abs(origin.y + size.height - old.maxY) < near { p.y = new.maxY - size.height }
        if abs(origin.x - old.minX) < near { p.x = new.minX } else if abs(origin.x + size.width - old.maxX) < near { p.x = new.maxX - size.width }
        let right = max(new.minX, new.maxX - size.width), bottom = max(new.minY, new.maxY - size.height)
        return Point(x: min(right, max(new.minX, p.x)), y: min(bottom, max(new.minY, p.y)))
    }

    /// A spring's initial velocity, in distances per second: the release speed over the way left to go.
    static func springVelocity(from: Point, to: Point, velocity: Vector) -> Double {
        let distance = hypot(to.x - from.x, to.y - from.y)
        guard distance > 0.5 else { return 0 }
        return hypot(velocity.dx, velocity.dy) / distance
    }
}
