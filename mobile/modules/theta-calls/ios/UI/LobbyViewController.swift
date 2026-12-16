import UIKit
#if canImport(LiveKitClient)
import LiveKitClient
#else
import LiveKit
#endif

/// The group lobby (F9, spec §7.1, iOS ref §4.1): your camera preview behind it all (or "Dit kamera er
/// slukket" over your blurred picture), the group's picture (96 pt, its bottom no lower than a quarter
/// of the screen), its name and who will be rung, notified or is in the call; the controls
/// `[lyd?] [vend kamera] [video] [mikrofon] [ring]` and, 30 pt under them, the green button. It comes in
/// with scale 1.5 → 1 and alpha 0 → 1 over 0.2 s. The back chevron leaves (it does not minimise).
/// What it shows is the controller's (`CallController.lobby`), whose running call is the machine's.
@MainActor
final class LobbyViewController: UIViewController {
    private weak var controller: CallController?
    private let strings: CallStrings

    private let preview = VideoView()
    private let backdrop = UIImageView()
    private let blur = UIVisualEffectView(effect: UIBlurEffect(style: .dark))
    private let dim = UIView()
    private let cameraOff = UIStackView()
    private let container = UIView()
    private let back = UIButton(type: .system)
    private let lost = UILabel()
    private let avatar = UIImageView()
    private let name = UILabel()
    private let status = UILabel()
    private let row = UIStackView()
    private let audio: AudioRouteButton
    private let flip = CallButton(icon: "flip")
    private let video = CallButton(icon: "video")
    private let mic = CallButton(icon: "mic")
    private let bell = CallButton(icon: "bell")
    private let start = UIButton(type: .custom)
    private let spinner = UIActivityIndicatorView(style: .medium)
    private let pill = TogglePill()
    private let toast = TogglePill()
    private var avatarURL: URL?
    private var backdropURL: URL?
    private var entered = false

    init(controller: CallController) {
        self.controller = controller
        strings = controller.strings
        audio = AudioRouteButton(label: controller.strings("audioRoute"))
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    override var supportedInterfaceOrientations: UIInterfaceOrientationMask { .portrait }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .black
        backdrop.contentMode = .scaleAspectFill
        backdrop.clipsToBounds = true
        preview.layoutMode = .fill
        preview.mirrorMode = .auto
        dim.backgroundColor = UIColor(white: 0, alpha: 0.3)
        for v in [backdrop, blur, preview, dim] as [UIView] {
            v.frame = view.bounds
            v.autoresizingMask = [.flexibleWidth, .flexibleHeight]
            v.isUserInteractionEnabled = false
            view.addSubview(v)
        }

        // Camera off: the video-slash icon and "Dit kamera er slukket" in the middle.
        let icon = UIImageView(image: CallIcons.image("video_off", size: 32))
        icon.tintColor = .white
        let offLabel = UILabel()
        offLabel.text = strings("cameraIsOff")
        offLabel.font = .preferredFont(forTextStyle: .subheadline)
        offLabel.adjustsFontForContentSizeCategory = true
        offLabel.textColor = UIColor(white: 1, alpha: 0.8)
        cameraOff.axis = .vertical
        cameraOff.alignment = .center
        cameraOff.spacing = 8
        cameraOff.addArrangedSubview(icon)
        cameraOff.addArrangedSubview(offLabel)

        // Placed by bounds and centre (`viewDidLayoutSubviews`): right under its entry transform too.
        container.bounds = view.bounds
        container.center = CGPoint(x: view.bounds.midX, y: view.bounds.midY)
        view.addSubview(container)
        container.alpha = 0
        if !Spring.reduced { container.transform = CGAffineTransform(scaleX: 1.5, y: 1.5) }

        back.setImage(CallIcons.image("back", size: 24), for: .normal)
        back.tintColor = .white
        back.accessibilityLabel = strings("close")
        back.addTarget(self, action: #selector(backTapped), for: .touchUpInside)

        lost.text = strings("connectionLost")
        lost.font = .preferredFont(forTextStyle: .subheadline)
        lost.adjustsFontForContentSizeCategory = true
        lost.textColor = .white
        lost.numberOfLines = 0
        lost.textAlignment = .center
        lost.backgroundColor = UIColor(red: 0xEB / 255, green: 0x55 / 255, blue: 0x45 / 255, alpha: 0.85)
        lost.layer.cornerRadius = 10
        lost.clipsToBounds = true
        lost.isHidden = true

        avatar.contentMode = .scaleAspectFill
        avatar.clipsToBounds = true
        avatar.layer.cornerRadius = 48
        avatar.backgroundColor = UIColor(white: 1, alpha: 0.15)
        avatar.isAccessibilityElement = false
        name.font = UIFontMetrics(forTextStyle: .title2).scaledFont(for: .systemFont(ofSize: 22, weight: .semibold))
        name.adjustsFontForContentSizeCategory = true
        name.textColor = .white
        name.textAlignment = .center
        name.accessibilityTraits = .header
        status.font = .preferredFont(forTextStyle: .body)
        status.adjustsFontForContentSizeCategory = true
        status.textColor = UIColor(white: 1, alpha: 0.85)
        status.textAlignment = .center
        status.numberOfLines = 3
        for l in [name, status] {
            l.layer.shadowColor = UIColor.black.cgColor
            l.layer.shadowOpacity = 0.5
            l.layer.shadowRadius = 3
            l.layer.shadowOffset = .zero
        }

        row.axis = .horizontal
        row.alignment = .center
        audio.button.addTarget(self, action: #selector(audioTapped), for: .touchUpInside)
        flip.addTarget(self, action: #selector(flipTapped), for: .touchUpInside)
        video.addTarget(self, action: #selector(videoTapped), for: .touchUpInside)
        mic.addTarget(self, action: #selector(micTapped), for: .touchUpInside)
        bell.addTarget(self, action: #selector(bellTapped), for: .touchUpInside)
        flip.accessibilityLabel = strings("flipCamera")

        var config = UIButton.Configuration.filled()
        config.cornerStyle = .capsule
        config.baseForegroundColor = .white
        config.contentInsets = NSDirectionalEdgeInsets(top: 0, leading: 24, bottom: 0, trailing: 24)
        config.titleTextAttributesTransformer = UIConfigurationTextAttributesTransformer { attrs in
            var a = attrs
            a.font = UIFontMetrics(forTextStyle: .headline).scaledFont(for: .systemFont(ofSize: 17, weight: .semibold))
            return a
        }
        start.configuration = config
        start.addTarget(self, action: #selector(startTapped), for: .touchUpInside)
        spinner.color = .white
        spinner.hidesWhenStopped = true
        spinner.isUserInteractionEnabled = false

        for v in [cameraOff, back, lost, avatar, name, status, row, start, spinner, pill, toast] as [UIView] {
            v.translatesAutoresizingMaskIntoConstraints = false
            container.addSubview(v)
        }
        let g = container.safeAreaLayoutGuide
        let avatarHigh = avatar.topAnchor.constraint(equalTo: g.topAnchor, constant: 56)
        avatarHigh.priority = .defaultHigh
        let startWidth = start.widthAnchor.constraint(equalTo: container.widthAnchor, constant: -64)
        startWidth.priority = .defaultLow
        NSLayoutConstraint.activate([
            back.topAnchor.constraint(equalTo: g.topAnchor, constant: 4),
            back.leadingAnchor.constraint(equalTo: g.leadingAnchor, constant: 8),
            back.widthAnchor.constraint(equalToConstant: 40),
            back.heightAnchor.constraint(equalToConstant: 40),
            lost.topAnchor.constraint(equalTo: back.bottomAnchor, constant: 4),
            lost.leadingAnchor.constraint(equalTo: g.leadingAnchor, constant: 16),
            lost.trailingAnchor.constraint(equalTo: g.trailingAnchor, constant: -16),

            // The picture's bottom no lower than a quarter of the screen.
            avatarHigh,
            NSLayoutConstraint(item: avatar, attribute: .bottom, relatedBy: .lessThanOrEqual, toItem: container, attribute: .bottom, multiplier: 0.25, constant: 0),
            avatar.topAnchor.constraint(greaterThanOrEqualTo: g.topAnchor, constant: 8),
            avatar.centerXAnchor.constraint(equalTo: container.centerXAnchor),
            avatar.widthAnchor.constraint(equalToConstant: 96),
            avatar.heightAnchor.constraint(equalToConstant: 96),
            name.topAnchor.constraint(equalTo: avatar.bottomAnchor, constant: 12),
            name.leadingAnchor.constraint(equalTo: g.leadingAnchor, constant: 24),
            name.trailingAnchor.constraint(equalTo: g.trailingAnchor, constant: -24),
            status.topAnchor.constraint(equalTo: name.bottomAnchor, constant: 4),
            status.leadingAnchor.constraint(equalTo: g.leadingAnchor, constant: 24),
            status.trailingAnchor.constraint(equalTo: g.trailingAnchor, constant: -24),

            cameraOff.centerXAnchor.constraint(equalTo: container.centerXAnchor),
            cameraOff.centerYAnchor.constraint(equalTo: container.centerYAnchor, constant: 40),

            // The green button: at least 168 wide, 56 tall, 30 under the row.
            start.centerXAnchor.constraint(equalTo: container.centerXAnchor),
            start.widthAnchor.constraint(greaterThanOrEqualToConstant: 168),
            start.widthAnchor.constraint(lessThanOrEqualToConstant: 400),
            startWidth,
            start.heightAnchor.constraint(equalToConstant: 56),
            start.bottomAnchor.constraint(equalTo: g.bottomAnchor, constant: -16),
            row.bottomAnchor.constraint(equalTo: start.topAnchor, constant: -30),
            row.centerXAnchor.constraint(equalTo: container.centerXAnchor),
            row.leadingAnchor.constraint(greaterThanOrEqualTo: container.leadingAnchor, constant: 8),
            spinner.centerXAnchor.constraint(equalTo: start.centerXAnchor),
            spinner.centerYAnchor.constraint(equalTo: start.centerYAnchor),

            pill.centerXAnchor.constraint(equalTo: container.centerXAnchor),
            pill.leadingAnchor.constraint(greaterThanOrEqualTo: container.leadingAnchor, constant: 24),
            pill.bottomAnchor.constraint(equalTo: row.topAnchor, constant: -16),
            toast.centerXAnchor.constraint(equalTo: container.centerXAnchor),
            toast.leadingAnchor.constraint(greaterThanOrEqualTo: container.leadingAnchor, constant: 24),
            toast.topAnchor.constraint(equalTo: g.topAnchor, constant: 8),
        ])
        render()
    }

    /// In: scale 1.5 → 1 and alpha 0 → 1 over 0.2 s (Reduce Motion: the fade alone), once it is in a
    /// window: not tied to `viewDidAppear`, which a root swap in the call window may not deliver.
    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        container.bounds = view.bounds
        container.center = CGPoint(x: view.bounds.midX, y: view.bounds.midY)
        guard !entered, view.window != nil else { return }
        entered = true
        DispatchQueue.main.async { [weak self] in
            MainActor.assumeIsolated {
                guard let self else { return }
                UIView.animate(withDuration: 0.2, delay: 0, options: [.curveEaseOut, .allowUserInteraction]) {
                    self.container.alpha = 1
                    self.container.transform = .identity
                }
            }
        }
    }

    // MARK: - Rendering

    func render() {
        guard isViewLoaded, let c = controller else { return }
        let s = c.state
        let l = c.lobby
        name.text = c.peer.name
        status.text = l.status
        status.isHidden = l.status.isEmpty
        lost.isHidden = !l.connectionLost
        let groupPicture = c.peer.avatar
        if groupPicture != avatarURL {
            avatarURL = groupPicture
            AvatarCache.load(groupPicture) { [weak self] image in self?.avatar.image = image }
        }
        // Camera off: your own picture, blurred (the group's until yours is known).
        let own = c.me.flatMap { c.avatar($0.user.id) } ?? groupPicture
        if own != backdropURL {
            backdropURL = own
            AvatarCache.load(own) { [weak self] image in self?.backdrop.image = image }
        }

        // The row: `[lyd?] [vend kamera] [video] [mikrofon] [ring]`.
        let external = AudioSession.hasExternalRoute
        var views: [UIView] = []
        if AudioPolicy.audioButtonVisible(external: external, cameraOn: s.cameraOn) { views.append(audio) }
        if s.cameraOn { views.append(flip) }
        views += [video, mic]
        if l.bell != .hidden { views.append(bell) }
        if row.arrangedSubviews != views {
            for v in row.arrangedSubviews { row.removeArrangedSubview(v); v.removeFromSuperview() }
            for v in views { row.addArrangedSubview(v) }
        }
        let compact = traitCollection.horizontalSizeClass == .compact
        let size = CGFloat(CallLayout.buttonSize(count: views.count, compactWidth: compact))
        row.spacing = CGFloat(CallLayout.buttonSpacing(width: Double(view.bounds.width)))
        for b in [flip, video, mic, bell] { b.diameter = size }
        audio.render(diameter: size, external: external, speakerOn: c.speaker, output: AudioSession.output)
        video.isOn = !s.cameraOn
        video.setIcon(s.cameraOn ? "video" : "video_off")
        video.accessibilityLabel = strings(s.cameraOn ? "cameraOff" : "cameraOn")
        if s.micAvailable {
            mic.isOn = !s.micOn
            mic.looksDisabled = false
            mic.setIcon(s.micOn ? "mic" : "mic_off")
            mic.accessibilityLabel = strings(s.micOn ? "micOff" : "micOn")
        } else {
            mic.isOn = false
            mic.looksDisabled = true
            mic.setIcon("mic_off")
            mic.accessibilityLabel = strings("noMicrophone")
        }
        // The bell: white while it rings everyone; drawn disabled above eight members.
        bell.isOn = l.bell == .on
        bell.looksDisabled = l.bell == .disabled
        bell.setIcon(l.bell == .on ? "bell" : "bell_off")
        bell.accessibilityLabel = strings(l.bell == .on ? "ringOn" : "ringOff")

        // The green button: a spinner while joining (not tappable); full, grey and still tappable.
        let title: String
        switch l.button {
        case .start: title = strings("startCall")
        case .join: title = strings("join")
        case .full: title = strings("callFull")
        }
        start.configuration?.title = l.joining ? nil : title
        start.configuration?.baseBackgroundColor = l.button == .full && !l.joining ? UIColor(white: 1, alpha: 0.25) : CallButton.green
        start.isUserInteractionEnabled = !l.joining
        start.accessibilityLabel = l.joining ? strings("connecting") : title
        if l.joining { spinner.startAnimating() } else { spinner.stopAnimating() }
        renderVideo()
    }

    func videoChanged() { renderVideo() }

    private func renderVideo() {
        guard isViewLoaded, let c = controller else { return }
        let track = c.state.cameraOn ? c.shownLocalVideo : nil
        if preview.track !== track { preview.track = track }
        preview.isHidden = track == nil
        cameraOff.isHidden = c.state.cameraOn
    }

    func showPill(_ text: String, hold: Double = CallConstants.togglePill) { pill.show(text, hold: hold) }

    /// At the top for 8 s: "Der kan højst være 16 i opkaldet. Prøv igen senere."
    func showToast(_ text: String) { toast.show(text, hold: CallConstants.callFullToast) }

    // MARK: - Actions

    @objc private func backTapped() { controller?.hangUpTapped() }
    @objc private func audioTapped() { controller?.speakerTapped() }
    @objc private func flipTapped() { controller?.flipTapped() }
    @objc private func videoTapped() { controller?.cameraButtonTapped() }
    @objc private func micTapped() { controller?.micButtonTapped() }
    @objc private func bellTapped() { controller?.bellTapped() }
    @objc private func startTapped() { controller?.lobbyStartTapped() }
}
