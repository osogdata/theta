import UIKit

/// "Anna og Bo deltager nu" / "… har forladt opkaldet" (spec §7.4, iOS ref §4.7): at least 64 tall,
/// radius 8, a dark blur under black 40%, at most 512 wide, a 40 pt picture when it is about one
/// person. One at a time from a `BannerQueue`: slides down over 0.35 s, holds 2 s, slides up over
/// 0.35 s, ease in-out; with Reduce Motion it fades. Only what happens after you joined.
@MainActor
final class JoinLeaveBanner: UIView {
    /// Arrivals this close together share a banner.
    private static let batch: TimeInterval = 0.15
    private static let slide: TimeInterval = 0.35
    private static let hold: TimeInterval = 2

    private let strings: CallStrings
    private let card = UIView()
    private let blur = UIVisualEffectView(effect: UIBlurEffect(style: .dark))
    private let picture = UIImageView()
    private let label = UILabel()
    private var queue = BannerQueue()
    private var busy = false
    private var scheduled = false
    /// Names and pictures, from the call's directory.
    var name: (Int) -> String = { _ in "" }
    var avatar: (Int) -> URL? = { _ in nil }

    init(strings: CallStrings) {
        self.strings = strings
        super.init(frame: .zero)
        isUserInteractionEnabled = false
        card.layer.cornerRadius = 8
        card.clipsToBounds = true
        card.backgroundColor = UIColor(white: 0, alpha: 0.4)
        card.isHidden = true
        blur.frame = card.bounds
        blur.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        card.addSubview(blur)
        picture.contentMode = .scaleAspectFill
        picture.clipsToBounds = true
        picture.layer.cornerRadius = 20
        label.font = .preferredFont(forTextStyle: .body)
        label.adjustsFontForContentSizeCategory = true
        label.textColor = .white
        label.numberOfLines = 0
        card.addSubview(picture)
        card.addSubview(label)
        card.isAccessibilityElement = false
        addSubview(card)
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    func add(joined: [Int], left: [Int], youJoined: Bool) {
        queue.add(joined: joined, left: left, youJoined: youJoined)
        guard !busy, !scheduled, !queue.isEmpty else { return }
        scheduled = true
        DispatchQueue.main.asyncAfter(deadline: .now() + Self.batch) { [weak self] in
            MainActor.assumeIsolated {
                self?.scheduled = false
                self?.next()
            }
        }
    }

    private func next() {
        guard !busy, let b = queue.next() else { return }
        busy = true
        let names = strings.names(b.people.map(name))
        label.text = strings(b.kind == .joined ? "joinedBanner" : "leftBanner", names)
        UIAccessibility.post(notification: .announcement, argument: label.text)
        picture.isHidden = b.people.count != 1
        picture.image = nil
        if b.people.count == 1 {
            let url = avatar(b.people[0])
            AvatarCache.load(url) { [weak self] image in self?.picture.image = image }
        }
        layoutCard()
        let shown = card.frame
        var hidden = shown
        // Above the screen's top edge (this view sits under the header).
        hidden.origin.y = -(frame.minY + shown.maxY + 8)
        let reduced = Spring.reduced
        card.isHidden = false
        card.alpha = reduced ? 0 : 1
        card.frame = reduced ? shown : hidden
        UIView.animate(withDuration: Self.slide, delay: 0, options: .curveEaseInOut, animations: {
            if reduced { self.card.alpha = 1 } else { self.card.frame = shown }
        }, completion: { _ in
            UIView.animate(withDuration: Self.slide, delay: Self.hold, options: .curveEaseInOut, animations: {
                if reduced { self.card.alpha = 0 } else { self.card.frame = hidden }
            }, completion: { _ in
                self.card.isHidden = true
                self.busy = false
                self.next()
            })
        })
    }

    /// Centred, at most 512 wide, 16 pt from the sides; at least 64 tall.
    private func layoutCard() {
        let width = min(512, bounds.width - 16)
        let one = !picture.isHidden
        let textX: CGFloat = one ? 16 + 40 + 12 : 16
        let textWidth = max(0, width - textX - 16)
        let textHeight = ceil(label.sizeThatFits(CGSize(width: textWidth, height: .greatestFiniteMagnitude)).height)
        let height = max(64, textHeight + 24)
        card.frame = CGRect(x: (bounds.width - width) / 2, y: 0, width: width, height: height)
        picture.frame = CGRect(x: 16, y: (height - 40) / 2, width: 40, height: 40)
        label.frame = CGRect(x: textX, y: (height - textHeight) / 2, width: textWidth, height: textHeight)
    }

    /// The banner may hang below this view's own bounds.
    override func point(inside point: CGPoint, with event: UIEvent?) -> Bool { false }
}
