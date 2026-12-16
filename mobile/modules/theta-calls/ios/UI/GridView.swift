import UIKit

/// The group grid (spec §7.3, iOS ref §4.4): up to six tiles in `GridLayout.gridShape` rows, inset 6,
/// spacing 6. Tiles are keyed by user id, so a person's video view is never made again as others come
/// and go; the layout changes spring(R 0.3, D 1), new tiles fade in, gone ones fade out.
@MainActor
final class GridView: UIView {
    private let strings: CallStrings
    private(set) var tiles: [Int: GroupTile] = [:]
    /// The ids in grid order, as last laid out.
    private var order: [Int] = []

    init(strings: CallStrings) {
        self.strings = strings
        super.init(frame: .zero)
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    /// `peers`: the grid's people in join order (`GridLayout.pickTiles`).
    func render(_ peers: [RemotePeer], name: (Int) -> String, avatar: (Int) -> URL?, animated: Bool) {
        let ids = peers.map(\.userId)
        var added: [GroupTile] = []
        for p in peers {
            let t: GroupTile
            if let existing = tiles[p.userId] {
                t = existing
            } else {
                t = GroupTile(userId: p.userId, compact: false, strings: strings)
                tiles[p.userId] = t
                addSubview(t)
                added.append(t)
            }
            t.render(p, name: name(p.userId), avatar: avatar(p.userId))
        }
        let gone = tiles.filter { !ids.contains($0.key) }
        for (id, _) in gone { tiles[id] = nil }
        let changed = ids != order
        order = ids
        let frames = Self.frames(count: ids.count, in: bounds)
        // A new tile starts where it will be, transparent.
        for t in added {
            if let i = ids.firstIndex(of: t.userId), i < frames.count { t.frame = frames[i] }
            t.alpha = 0
        }
        let place = {
            for (i, id) in ids.enumerated() where i < frames.count {
                self.tiles[id]?.frame = frames[i]
                self.tiles[id]?.layoutIfNeeded()
            }
        }
        let fade = {
            for t in added { t.alpha = 1 }
            for (_, t) in gone { t.alpha = 0 }
        }
        let remove = { for (_, t) in gone { t.removeFromSuperview() } }
        guard animated, changed || !added.isEmpty || !gone.isEmpty, window != nil else {
            place(); fade(); remove()
            return
        }
        if Spring.reduced { place() }
        let a = Spring.animator(response: 0.3, damping: 1) {
            if !Spring.reduced { place() }
            fade()
        }
        a.addCompletion { _ in remove() }
        a.startAnimation()
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        let frames = Self.frames(count: order.count, in: bounds)
        for (i, id) in order.enumerated() where i < frames.count { tiles[id]?.frame = frames[i] }
    }

    /// Rows of one or two, filling `bounds` less the 6 pt inset, 6 pt apart.
    static func frames(count: Int, in bounds: CGRect) -> [CGRect] {
        let rows = GridLayout.gridShape(count)
        guard !rows.isEmpty else { return [] }
        let inset: CGFloat = 6, gap: CGFloat = 6
        let area = bounds.insetBy(dx: inset, dy: inset)
        let h = max(0, (area.height - gap * CGFloat(rows.count - 1)) / CGFloat(rows.count))
        var out: [CGRect] = []
        for (r, cols) in rows.enumerated() {
            let w = max(0, (area.width - gap * CGFloat(cols - 1)) / CGFloat(cols))
            for c in 0..<cols {
                out.append(CGRect(x: area.minX + CGFloat(c) * (w + gap), y: area.minY + CGFloat(r) * (h + gap), width: w, height: h))
            }
        }
        return out
    }
}
