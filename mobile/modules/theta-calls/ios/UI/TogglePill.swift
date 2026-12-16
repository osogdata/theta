import UIKit

/// "Mikrofon fra", "Højttaler til" …: in with spring(0.2, 0.8), alpha 0→1 and scale 0.8→1, held
/// `CallConstants.togglePill`, out the same way. A new message replaces the one showing.
@MainActor
final class TogglePill: UIView {
    private let label = UILabel()
    private var out: DispatchWorkItem?
    private var animator: UIViewPropertyAnimator?

    override init(frame: CGRect) {
        super.init(frame: frame)
        translatesAutoresizingMaskIntoConstraints = false
        backgroundColor = UIColor(white: 0, alpha: 0.7)
        isUserInteractionEnabled = false
        alpha = 0
        label.translatesAutoresizingMaskIntoConstraints = false
        label.font = .preferredFont(forTextStyle: .subheadline)
        label.adjustsFontForContentSizeCategory = true
        label.textColor = .white
        label.textAlignment = .center
        label.numberOfLines = 0
        addSubview(label)
        NSLayoutConstraint.activate([
            label.topAnchor.constraint(equalTo: topAnchor, constant: 8),
            label.bottomAnchor.constraint(equalTo: bottomAnchor, constant: -8),
            label.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 16),
            label.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -16),
        ])
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    override func layoutSubviews() {
        super.layoutSubviews()
        layer.cornerRadius = min(bounds.height / 2, 20)
    }

    func show(_ text: String, hold: Double = CallConstants.togglePill) {
        out?.cancel()
        animator?.stopAnimation(true)
        label.text = text
        UIAccessibility.post(notification: .announcement, argument: text)
        let scales = !Spring.reduced
        if alpha == 0 && scales { transform = CGAffineTransform(scaleX: 0.8, y: 0.8) }
        let a = Spring.animator(response: 0.2, damping: 0.8) { [weak self] in
            self?.alpha = 1
            self?.transform = .identity
        }
        animator = a
        a.startAnimation()
        let item = DispatchWorkItem { [weak self] in MainActor.assumeIsolated { self?.hide() } }
        out = item
        DispatchQueue.main.asyncAfter(deadline: .now() + hold, execute: item)
    }

    private func hide() {
        let scales = !Spring.reduced
        let a = Spring.animator(response: 0.2, damping: 0.8) { [weak self] in
            self?.alpha = 0
            if scales { self?.transform = CGAffineTransform(scaleX: 0.8, y: 0.8) }
        }
        animator = a
        a.startAnimation()
    }
}
