import UIKit

/// F13: Theta may not use the microphone or the camera. Says so, gives the steps in iOS Settings, and
/// offers "Åbn Indstillinger", "Prøv igen" and "Luk". Shown in its own window by `CallCenter`, so it
/// outlives a call that could not start.
@MainActor
final class PermissionSheet: UIViewController {
    private let device: Device
    private let strings: CallStrings
    private let onRetry: () -> Void
    private let onClose: () -> Void

    init(device: Device, strings: CallStrings, onRetry: @escaping () -> Void, onClose: @escaping () -> Void) {
        self.device = device
        self.strings = strings
        self.onRetry = onRetry
        self.onClose = onClose
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    override var supportedInterfaceOrientations: UIInterfaceOrientationMask { .portrait }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = UIColor(white: 0, alpha: 0.6)
        let dim = UITapGestureRecognizer(target: self, action: #selector(closeTapped))
        dim.delegate = self
        view.addGestureRecognizer(dim)

        let card = UIView()
        card.backgroundColor = .secondarySystemBackground
        card.layer.cornerRadius = 16
        card.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(card)

        let mic = device == .microphone
        let title = label(strings(mic ? "micDeniedTitle" : "cameraDeniedTitle"), .headline, .label)
        title.accessibilityTraits = .header
        let body = label(strings("deniedBodyIos"), .subheadline, .secondaryLabel)
        let steps = [strings("stepOpenSettings"), strings(mic ? "stepMicOn" : "stepCameraOn"), strings("stepRetry")]
        let list = label(steps.enumerated().map { "\($0.offset + 1). \($0.element)" }.joined(separator: "\n"), .subheadline, .secondaryLabel)

        let settings = button(strings("openSettings"), filled: true, #selector(settingsTapped))
        let retry = button(strings("retry"), filled: false, #selector(retryTapped))
        let close = button(strings("close"), filled: false, #selector(closeTapped))

        let stack = UIStackView(arrangedSubviews: [title, body, list, settings, retry, close])
        stack.axis = .vertical
        stack.spacing = 8
        stack.setCustomSpacing(16, after: list)
        stack.translatesAutoresizingMaskIntoConstraints = false
        card.addSubview(stack)

        let g = view.safeAreaLayoutGuide
        NSLayoutConstraint.activate([
            card.leadingAnchor.constraint(greaterThanOrEqualTo: g.leadingAnchor, constant: 16),
            card.trailingAnchor.constraint(lessThanOrEqualTo: g.trailingAnchor, constant: -16),
            card.centerXAnchor.constraint(equalTo: g.centerXAnchor),
            card.widthAnchor.constraint(lessThanOrEqualToConstant: 400),
            card.bottomAnchor.constraint(equalTo: g.bottomAnchor, constant: -16),
            stack.topAnchor.constraint(equalTo: card.topAnchor, constant: 20),
            stack.bottomAnchor.constraint(equalTo: card.bottomAnchor, constant: -20),
            stack.leadingAnchor.constraint(equalTo: card.leadingAnchor, constant: 20),
            stack.trailingAnchor.constraint(equalTo: card.trailingAnchor, constant: -20),
        ])
        let wide = card.widthAnchor.constraint(equalToConstant: 400)
        wide.priority = .defaultHigh
        wide.isActive = true
        UIAccessibility.post(notification: .screenChanged, argument: title)
    }

    private func label(_ text: String, _ style: UIFont.TextStyle, _ color: UIColor) -> UILabel {
        let l = UILabel()
        l.text = text
        l.font = .preferredFont(forTextStyle: style)
        l.adjustsFontForContentSizeCategory = true
        l.textColor = color
        l.numberOfLines = 0
        return l
    }

    private func button(_ title: String, filled: Bool, _ action: Selector) -> UIButton {
        let b = UIButton(type: .system)
        b.setTitle(title, for: .normal)
        b.titleLabel?.font = .preferredFont(forTextStyle: .headline)
        b.titleLabel?.adjustsFontForContentSizeCategory = true
        b.layer.cornerRadius = 12
        b.backgroundColor = filled ? .systemBlue : .tertiarySystemFill
        b.setTitleColor(filled ? .white : .label, for: .normal)
        b.heightAnchor.constraint(greaterThanOrEqualToConstant: 48).isActive = true
        b.addTarget(self, action: action, for: .touchUpInside)
        return b
    }

    @objc private func settingsTapped() {
        guard let url = URL(string: UIApplication.openSettingsURLString) else { return }
        UIApplication.shared.open(url)
    }

    @objc private func retryTapped() { onRetry() }

    @objc private func closeTapped() { onClose() }
}

extension PermissionSheet: UIGestureRecognizerDelegate {
    /// Only a tap on the dim itself closes; the card's taps are its own.
    func gestureRecognizer(_ g: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
        touch.view === view
    }
}
