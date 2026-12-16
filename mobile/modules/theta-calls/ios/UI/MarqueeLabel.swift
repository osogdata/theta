import UIKit

/// The name in the call's header (iOS ref §3.6): a line that, when wider than its box, scrolls
/// continuously: 30 s a pass, linear, 5 s before each, 80 pt between the copies, edges faded over 10 pt.
/// Static and truncated when it fits, while `scrolls` is false (your camera is on) and with Reduce Motion.
@MainActor
final class MarqueeLabel: UIView {
    private let first = UILabel()
    private let second = UILabel()
    private let fade = CAGradientLayer()
    private var drawn: (text: String?, width: CGFloat, scrolls: Bool)?

    var text: String? { didSet { setNeedsLayout() } }
    var scrolls = true { didSet { setNeedsLayout() } }

    override init(frame: CGRect) {
        super.init(frame: frame)
        clipsToBounds = true
        for l in [first, second] {
            l.font = .preferredFont(forTextStyle: .title1)
            l.textColor = .white
            l.layer.shadowColor = UIColor.black.cgColor
            l.layer.shadowOpacity = 0.25
            l.layer.shadowRadius = 4
            l.layer.shadowOffset = .zero
            l.layer.masksToBounds = false
            addSubview(l)
        }
        first.lineBreakMode = .byTruncatingTail
        isAccessibilityElement = true
        accessibilityTraits = .header
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    override var intrinsicContentSize: CGSize {
        CGSize(width: UIView.noIntrinsicMetric, height: first.font.lineHeight + 8)
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        let state = (text, bounds.width, scrolls && !Spring.reduced)
        if let d = drawn, d.text == state.0, d.width == state.1, d.scrolls == state.2 { return }
        drawn = state
        accessibilityLabel = text
        first.layer.removeAllAnimations()
        second.layer.removeAllAnimations()
        first.text = text
        second.text = text
        let textWidth = ceil(first.intrinsicContentSize.width)
        let h = bounds.height
        guard state.2, textWidth > bounds.width, bounds.width > 0 else {
            second.isHidden = true
            layer.mask = nil
            first.textAlignment = .center
            first.frame = CGRect(x: 0, y: 0, width: bounds.width, height: h)
            return
        }
        let gap: CGFloat = 80
        first.textAlignment = .left
        first.frame = CGRect(x: 0, y: 0, width: textWidth, height: h)
        second.frame = CGRect(x: textWidth + gap, y: 0, width: textWidth, height: h)
        second.isHidden = false
        let edge = NSNumber(value: Double(min(0.5, 10 / bounds.width)))
        fade.frame = bounds
        fade.startPoint = CGPoint(x: 0, y: 0.5)
        fade.endPoint = CGPoint(x: 1, y: 0.5)
        fade.colors = [UIColor.clear.cgColor, UIColor.black.cgColor, UIColor.black.cgColor, UIColor.clear.cgColor]
        fade.locations = [0, edge, NSNumber(value: 1 - edge.doubleValue), 1]
        layer.mask = fade
        for l in [first, second] {
            let move = CABasicAnimation(keyPath: "transform.translation.x")
            move.fromValue = 0
            move.toValue = -(textWidth + gap)
            move.beginTime = 5
            move.duration = 30
            move.timingFunction = CAMediaTimingFunction(name: .linear)
            let pass = CAAnimationGroup()
            pass.animations = [move]
            pass.duration = 35
            pass.repeatCount = .infinity
            pass.isRemovedOnCompletion = false // kept through the app's trips to the background
            l.layer.add(pass, forKey: "marquee")
        }
    }
}
