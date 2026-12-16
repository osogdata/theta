import UIKit

/// The call screen's round button (iOS ref §3.2): 56 pt (48 small), grey #4A4A4A at 63% with a white icon,
/// white with a black icon when selected, red #EB5545 for hang-up and decline, green for answer.
/// Pressed or drawn disabled it is at alpha 0.6, never scaled.
@MainActor
final class CallButton: UIButton {
    enum Style { case toggle, danger, accept }

    static let grey = UIColor(red: 0x4A / 255, green: 0x4A / 255, blue: 0x4A / 255, alpha: 0.63)
    static let red = UIColor(red: 0xEB / 255, green: 0x55 / 255, blue: 0x45 / 255, alpha: 1)
    static let green = UIColor(red: 0x34 / 255, green: 0xC7 / 255, blue: 0x59 / 255, alpha: 1)

    private let style: Style
    private var icon: String
    private var size: NSLayoutConstraint?

    var diameter: CGFloat = 56 {
        didSet { size?.constant = diameter; setIcon(icon) }
    }

    /// The selected look: white, black icon.
    var isOn = false { didSet { restyle() } }
    /// Looks off and says so, but stays tappable: a tap can explain why.
    var looksDisabled = false { didSet { restyle() } }

    init(icon: String, style: Style = .toggle) {
        self.style = style
        self.icon = icon
        super.init(frame: .zero)
        translatesAutoresizingMaskIntoConstraints = false
        let s = widthAnchor.constraint(equalToConstant: diameter)
        size = s
        NSLayoutConstraint.activate([s, heightAnchor.constraint(equalTo: widthAnchor)])
        layer.shadowColor = UIColor.black.cgColor
        layer.shadowOpacity = 0.25
        layer.shadowRadius = 4
        layer.shadowOffset = .zero
        // Our own look in every state: no system highlight, the press is alpha 0.6 (`restyle`).
        var config = UIButton.Configuration.plain()
        config.contentInsets = .zero
        configuration = config
        automaticallyUpdatesConfiguration = false
        setIcon(icon)
        restyle()
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    override var isHighlighted: Bool { didSet { restyle() } }

    func setIcon(_ name: String) {
        icon = name
        // The web's 24 pt icon (20 small): about half the circle.
        configuration?.image = CallIcons.image(name, size: diameter < 56 ? 20 : 24)
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        layer.cornerRadius = bounds.height / 2
    }

    private func restyle() {
        switch style {
        case .danger: backgroundColor = Self.red; configuration?.baseForegroundColor = .white
        case .accept: backgroundColor = Self.green; configuration?.baseForegroundColor = .white
        case .toggle:
            backgroundColor = isOn ? .white : Self.grey
            configuration?.baseForegroundColor = isOn ? .black : .white
        }
        alpha = isHighlighted || looksDisabled ? 0.6 : 1
        accessibilityTraits = looksDisabled ? [.button, .notEnabled] : .button
    }
}
