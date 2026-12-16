import UIKit

/// "Deltagere" (spec §7.4, iOS ref §4.6): the controls sheet dragged up, or the header's ⓘ, opens it.
/// It lies behind the controls, the same dark grey, and grows from their height to half the screen
/// (up to two thirds for a long list). While it moves, the controls fade 1 → 0.1 up to 20% of the way
/// (`SheetMotion`), then the list fades 0.1 → 1 and slides 25 pt → 0. Released: a fling up of 500 pt/s
/// opens it, over 200 pt/s goes its way, else the nearest; the snap is 0.3 s, overdamped.
@MainActor
final class ParticipantSheet: UIView {
    struct Row: Equatable {
        var name: String
        var avatar: URL?
        var muted: Bool
    }

    /// Opened or closed (true: open), for the screen's auto-hide.
    var onChange: ((Bool) -> Void)?
    private(set) var progress: CGFloat = 0
    private weak var controls: UIView?
    private let strings: CallStrings
    private let list = UIView()
    private let titleLabel = UILabel()
    private let done = UIButton(type: .system)
    private let section = UILabel()
    private let scroll = UIScrollView()
    private let stack = UIStackView()
    private var rows: [Row] = []
    private var dragStart: CGFloat?
    private var animator: UIViewPropertyAnimator?

    init(strings: CallStrings) {
        self.strings = strings
        super.init(frame: .zero)
        backgroundColor = UIColor(red: 0x1C / 255, green: 0x1C / 255, blue: 0x1E / 255, alpha: 1)
        layer.cornerRadius = 16
        layer.maskedCorners = [.layerMinXMinYCorner, .layerMaxXMinYCorner]
        clipsToBounds = true
        isHidden = true
        titleLabel.text = strings("participants")
        titleLabel.font = .preferredFont(forTextStyle: .headline)
        titleLabel.adjustsFontForContentSizeCategory = true
        titleLabel.textColor = .white
        titleLabel.accessibilityTraits = .header
        done.setTitle(strings("done"), for: .normal)
        done.titleLabel?.font = .preferredFont(forTextStyle: .headline)
        done.tintColor = .white
        done.addTarget(self, action: #selector(doneTapped), for: .touchUpInside)
        section.font = .preferredFont(forTextStyle: .footnote)
        section.adjustsFontForContentSizeCategory = true
        section.textColor = UIColor(white: 1, alpha: 0.6)
        stack.axis = .vertical
        scroll.addSubview(stack)
        scroll.alwaysBounceVertical = false
        for v in [titleLabel, done, section, scroll] as [UIView] { list.addSubview(v) }
        addSubview(list)
        addGestureRecognizer(UIPanGestureRecognizer(target: self, action: #selector(panned(_:))))
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    /// The controls sheet it grows out of: dragging it up opens the list.
    func attach(to controls: UIView) {
        self.controls = controls
        controls.addGestureRecognizer(UIPanGestureRecognizer(target: self, action: #selector(panned(_:))))
    }

    var isOpen: Bool { progress > 0 }

    func setRows(_ r: [Row]) {
        guard r != rows else { return }
        rows = r
        section.text = strings("inCallCount", r.count)
        for v in stack.arrangedSubviews { stack.removeArrangedSubview(v); v.removeFromSuperview() }
        for row in r { stack.addArrangedSubview(Self.rowView(row, strings: strings)) }
        setNeedsLayout()
    }

    private static func rowView(_ r: Row, strings: CallStrings) -> UIView {
        let v = UIView()
        let picture = UIImageView()
        picture.contentMode = .scaleAspectFill
        picture.clipsToBounds = true
        picture.layer.cornerRadius = 18
        picture.backgroundColor = UIColor(white: 1, alpha: 0.15)
        AvatarCache.load(r.avatar) { picture.image = $0 }
        let name = UILabel()
        name.text = r.name
        name.font = .preferredFont(forTextStyle: .body)
        name.adjustsFontForContentSizeCategory = true
        name.textColor = .white
        let mic = UIImageView(image: CallIcons.image("mic_off", size: 20))
        mic.tintColor = UIColor(white: 1, alpha: 0.7)
        mic.isHidden = !r.muted
        for x in [picture, name, mic] as [UIView] {
            x.translatesAutoresizingMaskIntoConstraints = false
            v.addSubview(x)
        }
        NSLayoutConstraint.activate([
            v.heightAnchor.constraint(greaterThanOrEqualToConstant: 52),
            picture.leadingAnchor.constraint(equalTo: v.leadingAnchor, constant: 16),
            picture.centerYAnchor.constraint(equalTo: v.centerYAnchor),
            picture.widthAnchor.constraint(equalToConstant: 36),
            picture.heightAnchor.constraint(equalToConstant: 36),
            name.leadingAnchor.constraint(equalTo: picture.trailingAnchor, constant: 12),
            name.centerYAnchor.constraint(equalTo: v.centerYAnchor),
            name.topAnchor.constraint(greaterThanOrEqualTo: v.topAnchor, constant: 8),
            mic.leadingAnchor.constraint(greaterThanOrEqualTo: name.trailingAnchor, constant: 8),
            mic.trailingAnchor.constraint(equalTo: v.trailingAnchor, constant: -16),
            mic.centerYAnchor.constraint(equalTo: v.centerYAnchor),
        ])
        v.isAccessibilityElement = true
        v.accessibilityLabel = r.muted ? "\(r.name), \(strings("micOff"))" : r.name
        return v
    }

    /// The list's own height: the title row, the section line, the rows.
    private var contentHeight: CGFloat {
        let width = max(0, bounds.width)
        let rowsHeight = stack.systemLayoutSizeFitting(CGSize(width: width, height: 0), withHorizontalFittingPriority: .required, verticalFittingPriority: .fittingSizeLevel).height
        return 56 + 32 + rowsHeight + (superview?.safeAreaInsets.bottom ?? 0) + 8
    }

    // MARK: - Geometry

    private var collapsedHeight: CGFloat { controls?.frame.height ?? 0 }

    private var expandedHeight: CGFloat {
        let screen = superview?.bounds.height ?? 0
        return CGFloat(SheetMotion.expandedHeight(screen: Double(screen), content: Double(contentHeight)))
    }

    private var travel: CGFloat { max(1, expandedHeight - collapsedHeight) }

    /// Where it is now: its frame from the controls' width and the bottom edge, the cross-fade.
    func apply(frames: Bool = true, alphas: Bool = true) {
        guard let controls, let container = superview else { return }
        let p = Double(progress)
        if frames {
            let h = collapsedHeight + progress * travel
            frame = CGRect(x: controls.frame.minX, y: container.bounds.height - h, width: controls.frame.width, height: h)
            list.frame = CGRect(x: 0, y: 0, width: bounds.width, height: expandedHeight)
            list.transform = CGAffineTransform(translationX: 0, y: CGFloat(SheetMotion.listOffset(p)))
        }
        if alphas {
            if progress > 0 { isHidden = false }
            controls.alpha = CGFloat(SheetMotion.controlsAlpha(p))
            list.alpha = CGFloat(SheetMotion.listAlpha(p))
            controls.isUserInteractionEnabled = progress < 1
        }
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        let w = list.bounds.width
        titleLabel.frame = CGRect(x: 16, y: 16, width: w - 120, height: 24)
        done.frame = CGRect(x: w - 96, y: 10, width: 80, height: 36)
        section.frame = CGRect(x: 16, y: 56, width: w - 32, height: 20)
        scroll.frame = CGRect(x: 0, y: 84, width: w, height: max(0, list.bounds.height - 84))
        let rowsHeight = stack.systemLayoutSizeFitting(CGSize(width: w, height: 0), withHorizontalFittingPriority: .required, verticalFittingPriority: .fittingSizeLevel).height
        stack.frame = CGRect(x: 0, y: 0, width: w, height: rowsHeight)
        scroll.contentSize = CGSize(width: w, height: rowsHeight + (superview?.safeAreaInsets.bottom ?? 0))
    }

    // MARK: - Moving

    func open() { settle(open: true, velocity: 0) }
    func close(animated: Bool = true) {
        guard animated else {
            animator?.stopAnimation(true)
            progress = 0
            apply()
            isHidden = true
            onChange?(false)
            return
        }
        settle(open: false, velocity: 0)
    }

    @objc private func doneTapped() { close() }

    @objc private func panned(_ g: UIPanGestureRecognizer) {
        guard let container = superview else { return }
        switch g.state {
        case .began:
            animator?.stopAnimation(true)
            dragStart = progress
            onChange?(true)
        case .changed:
            guard let start = dragStart else { return }
            progress = min(1, max(0, start - g.translation(in: container).y / travel))
            apply()
        default:
            guard dragStart != nil else { return }
            dragStart = nil
            let v = g.state == .ended ? -g.velocity(in: container).y : 0
            settle(open: SheetMotion.expands(progress: Double(progress), upwardVelocity: Double(v)), velocity: v)
        }
    }

    /// 0.3 s, overdamped; with Reduce Motion the sizes snap and only the fades run.
    private func settle(open: Bool, velocity: CGFloat) {
        animator?.stopAnimation(true)
        if open && progress == 0 { onChange?(true) }
        progress = open ? 1 : 0
        if open { UIAccessibility.post(notification: .screenChanged, argument: titleLabel) }
        let finished = { [weak self] in
            guard let self, self.progress == 0 else { return }
            self.isHidden = true
            self.onChange?(false)
        }
        if Spring.reduced {
            apply(alphas: false)
            UIView.animate(withDuration: 0.2, animations: { self.apply(frames: false) }, completion: { _ in finished() })
            return
        }
        if open && isHidden { isHidden = false }
        // Overdamped: no overshoot, settling within the 0.3 s.
        let a = UIViewPropertyAnimator(duration: 0.3, timingParameters: UISpringTimingParameters(dampingRatio: 1.2, initialVelocity: .zero))
        a.addAnimations { self.apply() }
        a.addCompletion { _ in finished() }
        animator = a
        a.startAnimation()
    }
}
