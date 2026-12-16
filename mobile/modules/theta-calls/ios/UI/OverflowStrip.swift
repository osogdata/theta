import UIKit

/// The people past the grid's six (spec §7.3, iOS ref §4.4): 72×72 tiles, 4 apart, radius 10, laid out
/// right to left from the local PiP with a 16 pt side inset, scrolling sideways when they do not fit.
/// It fades in and out over 0.15 s. Tiles are keyed by user id, as in the grid.
@MainActor
final class OverflowStrip: UIScrollView {
    static let tile: CGFloat = 72
    private static let gap: CGFloat = 4
    private static let inset: CGFloat = 16

    private let strings: CallStrings
    private var tiles: [Int: GroupTile] = [:]
    private var order: [Int] = []
    /// The room the PiP takes at the right edge (its width plus the gap), 0 without one.
    var pipRoom: CGFloat = 0 { didSet { if pipRoom != oldValue { setNeedsLayout() } } }

    init(strings: CallStrings) {
        self.strings = strings
        super.init(frame: .zero)
        showsHorizontalScrollIndicator = false
        alwaysBounceHorizontal = false
        clipsToBounds = true
        alpha = 0
        isHidden = true
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    func render(_ peers: [RemotePeer], name: (Int) -> String, avatar: (Int) -> URL?) {
        let ids = peers.map(\.userId)
        for p in peers {
            let t: GroupTile
            if let existing = tiles[p.userId] {
                t = existing
            } else {
                t = GroupTile(userId: p.userId, compact: true, strings: strings)
                tiles[p.userId] = t
                addSubview(t)
            }
            t.render(p, name: name(p.userId), avatar: avatar(p.userId))
        }
        for (id, t) in tiles where !ids.contains(id) {
            t.removeFromSuperview()
            tiles[id] = nil
        }
        order = ids
        setNeedsLayout()
        let show = !ids.isEmpty
        guard show == isHidden else { return }
        if show { isHidden = false }
        UIView.animate(withDuration: 0.15, delay: 0, options: [.curveEaseInOut, .allowUserInteraction], animations: {
            self.alpha = show ? 1 : 0
        }, completion: { _ in if !show && self.order.isEmpty { self.isHidden = true } })
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        let n = CGFloat(order.count)
        let content = max(bounds.width, Self.inset * 2 + pipRoom + n * Self.tile + max(0, n - 1) * Self.gap)
        if contentSize.width != content {
            contentSize = CGSize(width: content, height: Self.tile)
            // Right to left: the first tiles sit by the PiP.
            contentOffset = CGPoint(x: content - bounds.width, y: 0)
        }
        for (i, id) in order.enumerated() {
            let x = content - Self.inset - pipRoom - CGFloat(i + 1) * Self.tile - CGFloat(i) * Self.gap
            tiles[id]?.frame = CGRect(x: x, y: 0, width: Self.tile, height: Self.tile)
        }
    }
}
