import UIKit
#if canImport(LiveKitClient)
import LiveKitClient
#else
import LiveKit
#endif

/// Your own camera over the 1:1 call (iOS ref §3.4): 90×160, radius 10, shadow 0.25 r4; a tap expands
/// it to 170×300 with the flip-camera button. The screen places it (`CallViewController`); this view
/// draws it. Its `video` moves into the minimised window and back, never detached.
@MainActor
final class LocalPipView: UIView {
    let video = VideoView()
    var onFlip: (() -> Void)?

    private(set) var expanded = false
    /// The size is springing: no fixed shadow path meanwhile (it would not follow).
    var resizing = false { didSet { setNeedsLayout() } }
    private let clip = UIView()
    /// 28 pt, black 70%, a hint that does nothing; 48 pt with a blur when expanded, and it flips.
    private let flipHint = UIView()
    private let flipButton = UIButton(type: .system)
    private let flipBlur = UIVisualEffectView(effect: UIBlurEffect(style: .light))
    private let micBadge = UIView()
    private var connected = false

    init(strings: CallStrings) {
        super.init(frame: CGRect(origin: .zero, size: CGSize(width: Geometry.pip.width, height: Geometry.pip.height)))
        layer.shadowColor = UIColor.black.cgColor
        layer.shadowOpacity = 0.25
        layer.shadowRadius = 4
        layer.shadowOffset = .zero
        clip.backgroundColor = .black
        clip.layer.cornerRadius = 10
        clip.clipsToBounds = true
        clip.isUserInteractionEnabled = false
        addSubview(clip)
        video.layoutMode = .fill
        video.mirrorMode = .auto
        clip.addSubview(video)

        flipHint.backgroundColor = UIColor(white: 0, alpha: 0.7)
        flipHint.layer.cornerRadius = 14
        flipHint.isUserInteractionEnabled = false
        flipHint.isAccessibilityElement = false
        let hintIcon = UIImageView(image: CallIcons.image("flip", size: 20))
        hintIcon.tintColor = .white
        hintIcon.contentMode = .center
        hintIcon.frame = CGRect(x: 0, y: 0, width: 28, height: 28)
        flipHint.addSubview(hintIcon)
        addSubview(flipHint)

        flipBlur.isUserInteractionEnabled = false
        flipBlur.layer.cornerRadius = 24
        flipBlur.clipsToBounds = true
        flipBlur.backgroundColor = UIColor(white: 1, alpha: 0.4)
        flipButton.insertSubview(flipBlur, at: 0)
        flipButton.setImage(CallIcons.image("flip", size: 28), for: .normal)
        flipButton.tintColor = .white
        flipButton.accessibilityLabel = strings("flipCamera")
        flipButton.addTarget(self, action: #selector(flipTapped), for: .touchUpInside)
        flipButton.alpha = 0
        flipButton.isHidden = true
        addSubview(flipButton)

        micBadge.backgroundColor = UIColor(white: 0, alpha: 0.7)
        micBadge.layer.cornerRadius = 14
        micBadge.isUserInteractionEnabled = false
        let micIcon = UIImageView(image: CallIcons.image("mic_off", size: 20))
        micIcon.tintColor = .white
        micIcon.contentMode = .center
        micIcon.frame = CGRect(x: 0, y: 0, width: 28, height: 28)
        micBadge.addSubview(micIcon)
        micBadge.isHidden = true
        addSubview(micBadge)

        isAccessibilityElement = false
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    /// A group's small fixed PiP (`Geometry.groupPip`).
    var small = false
    var size: Geometry.Size { small ? Geometry.groupPip : expanded ? Geometry.pipExpanded : Geometry.pip }

    override func layoutSubviews() {
        super.layoutSubviews()
        clip.frame = bounds
        layer.shadowPath = resizing ? nil : UIBezierPath(roundedRect: bounds, cornerRadius: 10).cgPath
        if video.superview === clip { video.frame = clip.bounds }
        let inset: CGFloat = expanded ? 8 : 4
        flipHint.frame = CGRect(x: bounds.width - 28 - inset, y: inset, width: 28, height: 28)
        flipButton.frame = CGRect(x: bounds.width - 48 - inset, y: inset, width: 48, height: 48)
        flipBlur.frame = flipButton.bounds
        micBadge.frame = CGRect(x: inset, y: bounds.height - 28 - inset, width: 28, height: 28)
    }

    func render(micOn: Bool, connected: Bool) {
        micBadge.isHidden = micOn
        guard connected != self.connected else { return }
        self.connected = connected
        // Before connect the flip button is in the control row.
        setExpanded(expanded, animated: false)
    }

    /// The flip button's two sizes fade over 0.3 s; the frame is the screen's to animate.
    func setExpanded(_ on: Bool, animated: Bool) {
        expanded = on
        flipButton.isHidden = false
        let change = {
            self.flipHint.alpha = self.connected && !on ? 1 : 0
            self.flipButton.alpha = self.connected && on ? 1 : 0
        }
        let done: (Bool) -> Void = { _ in self.flipButton.isHidden = !(self.connected && self.expanded) }
        if animated {
            UIView.animate(withDuration: 0.3, delay: 0, options: [.allowUserInteraction, .beginFromCurrentState], animations: change, completion: done)
        } else {
            change()
            done(true)
        }
    }

    /// The video back from the minimised window, under the badges.
    func takeBackVideo() {
        guard video.superview !== clip else { return }
        clip.insertSubview(video, at: 0)
        video.transform = .identity
        video.autoresizingMask = []
        video.layer.cornerRadius = 0
        setNeedsLayout()
    }

    /// The icons stay upright as the phone turns (the screen stays portrait).
    func rotateIcons(_ t: CGAffineTransform) {
        flipHint.transform = t
        flipButton.transform = t
        micBadge.transform = t
    }

    @objc private func flipTapped() { onFlip?() }
}

/// The finger's way across the screen, for the speed of a release: the last 0.1 s of it.
struct DragTracker {
    private var samples: [(t: TimeInterval, p: CGPoint)] = []

    mutating func add(_ p: CGPoint, at t: TimeInterval = ProcessInfo.processInfo.systemUptime) {
        samples.append((t, p))
        while samples.count > 2, let first = samples.first, t - first.t > 0.1 { samples.removeFirst() }
    }

    mutating func reset() { samples = [] }

    /// pt/s
    var velocity: CGVector {
        guard let a = samples.first, let b = samples.last, b.t - a.t > 0.001 else { return .zero }
        let dt = CGFloat(b.t - a.t)
        return CGVector(dx: (b.p.x - a.p.x) / dt, dy: (b.p.y - a.p.y) / dt)
    }
}

/// The local PiP's and the minimised window's moves (iOS ref §5 A8, A9, A14), Reduce Motion aware.
@MainActor
enum FloatMotion {
    /// A release: spring, damping 1, initial velocity |v| / distance, 0.35 s, ease out.
    static func fling(from: CGPoint, to: CGPoint, velocity: CGVector, _ apply: @escaping () -> Void) {
        guard !Spring.reduced else { return apply() }
        let v = Geometry.springVelocity(
            from: .init(x: Double(from.x), y: Double(from.y)), to: .init(x: Double(to.x), y: Double(to.y)),
            velocity: .init(dx: Double(velocity.dx), dy: Double(velocity.dy)))
        UIView.animate(
            withDuration: CallConstants.flingDuration, delay: 0, usingSpringWithDamping: 1, initialSpringVelocity: CGFloat(v),
            options: [.curveEaseOut, .allowUserInteraction, .beginFromCurrentState], animations: apply)
    }

    /// A re-layout (the controls showed or hid, the keyboard moved): 0.25 s, the default curve.
    static func relayout(duration: TimeInterval = 0.25, curve: UIView.AnimationOptions = [], _ apply: @escaping () -> Void) {
        guard !Spring.reduced else { return apply() }
        UIView.animate(withDuration: duration, delay: 0, options: curve.union([.allowUserInteraction, .beginFromCurrentState]), animations: apply)
    }
}

extension CGPoint {
    init(_ p: Geometry.Point) { self.init(x: p.x, y: p.y) }
    var geometry: Geometry.Point { .init(x: Double(x), y: Double(y)) }
}

extension CGRect {
    var geometry: Geometry.Rect { .init(x: Double(minX), y: Double(minY), width: Double(width), height: Double(height)) }
}

extension CGSize {
    init(_ s: Geometry.Size) { self.init(width: s.width, height: s.height) }
}

extension CGVector {
    var geometry: Geometry.Vector { .init(dx: Double(dx), dy: Double(dy)) }
}

extension UIEdgeInsets {
    var geometry: Geometry.Insets { .init(top: Double(top), left: Double(left), bottom: Double(bottom), right: Double(right)) }
}

/// The one-time "flip camera has moved here" bubble next to the PiP (`theta.calls.flipTooltip`).
@MainActor
final class FlipTooltip: UIView {
    static let key = "theta.calls.flipTooltip"
    /// How long it stays unless a tap or a drag ends it sooner.
    static let hold: TimeInterval = 5
    static var shown: Bool {
        get { UserDefaults.standard.bool(forKey: key) }
        set { UserDefaults.standard.set(newValue, forKey: key) }
    }

    private let label = UILabel()

    init(text: String) {
        super.init(frame: .zero)
        backgroundColor = UIColor(white: 0.12, alpha: 0.92)
        layer.cornerRadius = 10
        label.text = text
        label.numberOfLines = 0
        label.textColor = .white
        label.font = UIFont.preferredFont(forTextStyle: .footnote)
        label.adjustsFontForContentSizeCategory = true
        addSubview(label)
        isUserInteractionEnabled = false
        accessibilityLabel = text
        isAccessibilityElement = true
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    /// Beside `pip`, on the screen's side away from the edge it rests on, at most 200 wide.
    func place(beside pip: CGRect, in area: CGRect) {
        let width = min(200, max(120, area.width - pip.width - 48))
        let text = ceil(label.sizeThatFits(CGSize(width: width - 20, height: .greatestFiniteMagnitude)).height)
        let size = CGSize(width: width, height: text + 16)
        let x = pip.midX > area.midX ? pip.minX - 8 - size.width : pip.maxX + 8
        let y = min(max(area.minY + 8, pip.minY), area.maxY - size.height - 8)
        frame = CGRect(origin: CGPoint(x: x, y: y), size: size)
        label.frame = CGRect(x: 10, y: 8, width: width - 20, height: text)
    }
}
