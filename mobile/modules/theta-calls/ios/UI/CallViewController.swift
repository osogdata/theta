import AVFoundation
import UIKit

/// The 1:1 call (iOS ref §2.4, §3), back to front: the blurred avatar on black, the other person's
/// video, the top gradient with the back chevron, the name and the status, your own video (the PiP),
/// then either the incoming buttons (ringing) or the controls sheet. Portrait only; the icons turn with
/// the phone. All of it is in `content`, which keeps the screen's size: minimised (F8), the window
/// shrinks to the `MinimisedWindow`, which holds the same two video views meanwhile.
@MainActor
final class CallViewController: UIViewController, UIGestureRecognizerDelegate {
    private weak var controller: CallController?
    private weak var callWindow: CallWindow?
    private let strings: CallStrings

    private let content = UIView()
    private let avatar = UIImageView()
    private let blur = UIVisualEffectView(effect: UIBlurEffect(style: .dark))
    private let remoteVideo = RemoteVideoView()
    private let pip: LocalPipView
    private let mini: MinimisedWindow
    private var tooltip: FlipTooltip?
    private var tooltipItem: DispatchWorkItem?
    private let top = GradientView()
    private let back = UIButton(type: .system)
    private let name = MarqueeLabel()
    private let status = UILabel()
    private let sheet: ControlsSheet
    private let pill = TogglePill()
    private var incoming: IncomingView?

    // A group call (spec §7): the stage (grid, speaker page, strip, banners), the header's ⓘ and the
    // participant sheet behind the controls.
    private let group: Bool
    private var stage: GroupCallViewController?
    private let info = UIButton(type: .system)
    private var participants: ParticipantSheet?

    private var ticker: Timer?
    private var avatarURL: URL?
    private var controlsVisible = true
    private var hideItem: DispatchWorkItem?
    private var blinking = false
    private var lastHaptic: Date?
    private var seenMic: Bool?
    private var routeObserver: NSObjectProtocol?
    /// Our camera shows (in the PiP, the vanity view or the minimised window).
    private var localOn = false
    /// `beginGeneratingDeviceOrientationNotifications` is counted: one begin, one end.
    private var orientationOn = false

    // The PiP's place: its top-left in `content`, nil for the start (top-right), and the area it was in.
    private var pipOrigin: CGPoint?
    private var pipArea: CGRect = .zero
    private var pipDragOffset: CGPoint?
    private let pipPan = UIPanGestureRecognizer()
    private let pipTap = UITapGestureRecognizer()

    // Minimised: the window's top-left on the screen (nil: bottom-right), the drag, the keyboard.
    private var minimised = false
    /// A minimise or a restore is animating: the layout leaves `content` and `mini` alone.
    private var transitioning = false
    private var miniOrigin: CGPoint?
    private var miniDrag: (origin: CGPoint, finger: CGPoint)?
    private var miniTracker = DragTracker()
    private var keyboard: CGFloat = 0
    /// The safe area of the full screen, kept while the window is small.
    private var screenSafe: UIEdgeInsets = .zero

    init(controller: CallController, window: CallWindow) {
        self.controller = controller
        callWindow = window
        strings = controller.strings
        sheet = ControlsSheet(strings: controller.strings)
        pip = LocalPipView(strings: controller.strings)
        mini = MinimisedWindow(strings: controller.strings)
        group = controller.state.isGroup
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    override var supportedInterfaceOrientations: UIInterfaceOrientationMask { .portrait }
    /// Light over the call; minimised, the app's own (the small window must not restyle the app's bar).
    override var preferredStatusBarStyle: UIStatusBarStyle {
        minimised ? (appStatusBarController?.preferredStatusBarStyle ?? .default) : .lightContent
    }

    override var prefersStatusBarHidden: Bool {
        minimised ? (appStatusBarController?.prefersStatusBarHidden ?? false) : false
    }

    /// The view controller that decides the app's status bar, as UIKit would find it.
    private var appStatusBarController: UIViewController? {
        var vc = callWindow?.appRootViewController
        while let child = vc?.childForStatusBarStyle { vc = child }
        return vc
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .clear
        content.backgroundColor = .black
        content.frame = view.bounds
        view.addSubview(content)
        let view = content
        avatar.contentMode = .scaleAspectFill
        avatar.clipsToBounds = true
        avatar.isAccessibilityElement = false
        for v in [avatar, blur] {
            v.translatesAutoresizingMaskIntoConstraints = false
            view.addSubview(v)
            NSLayoutConstraint.activate([
                v.topAnchor.constraint(equalTo: view.topAnchor),
                v.bottomAnchor.constraint(equalTo: view.bottomAnchor),
                v.leadingAnchor.constraint(equalTo: view.leadingAnchor),
                v.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            ])
        }
        remoteVideo.frame = view.bounds
        remoteVideo.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(remoteVideo)
        if group, let c = controller {
            let st = GroupCallViewController(controller: c)
            addChild(st)
            st.view.frame = view.bounds
            st.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
            view.addSubview(st.view)
            st.didMove(toParent: self)
            stage = st
        }

        // The header: black 60% to clear, the chevron 40×40, the name, the status 3 pt under it.
        top.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(top)
        back.setImage(CallIcons.image("back", size: 24), for: .normal)
        back.tintColor = .white
        back.accessibilityLabel = strings("minimise")
        back.addTarget(self, action: #selector(backTapped), for: .touchUpInside)
        status.font = UIFontMetrics(forTextStyle: .body).scaledFont(for: .monospacedDigitSystemFont(ofSize: 17, weight: .regular))
        status.adjustsFontForContentSizeCategory = true
        status.textColor = .white
        status.textAlignment = .center
        status.layer.shadowColor = UIColor.black.cgColor
        status.layer.shadowOpacity = 0.25
        status.layer.shadowRadius = 4
        status.layer.shadowOffset = .zero
        info.setImage(CallIcons.image("info", size: 24), for: .normal)
        info.tintColor = .white
        info.accessibilityLabel = strings("participants")
        info.addTarget(self, action: #selector(infoTapped), for: .touchUpInside)
        info.isHidden = !group
        for v in [back, name, status, info] as [UIView] {
            v.translatesAutoresizingMaskIntoConstraints = false
            top.addSubview(v)
        }
        let g = view.safeAreaLayoutGuide
        NSLayoutConstraint.activate([
            top.topAnchor.constraint(equalTo: view.topAnchor),
            top.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            top.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            back.topAnchor.constraint(equalTo: g.topAnchor, constant: 4),
            back.leadingAnchor.constraint(equalTo: g.leadingAnchor, constant: 8),
            back.widthAnchor.constraint(equalToConstant: 40),
            back.heightAnchor.constraint(equalToConstant: 40),
            info.topAnchor.constraint(equalTo: g.topAnchor, constant: 4),
            info.trailingAnchor.constraint(equalTo: g.trailingAnchor, constant: -8),
            info.widthAnchor.constraint(equalToConstant: 40),
            info.heightAnchor.constraint(equalToConstant: 40),
            name.topAnchor.constraint(equalTo: back.bottomAnchor, constant: 8),
            name.leadingAnchor.constraint(equalTo: g.leadingAnchor, constant: 24),
            name.trailingAnchor.constraint(equalTo: g.trailingAnchor, constant: -24),
            status.topAnchor.constraint(equalTo: name.bottomAnchor, constant: 3),
            status.leadingAnchor.constraint(equalTo: g.leadingAnchor, constant: 24),
            status.trailingAnchor.constraint(equalTo: g.trailingAnchor, constant: -24),
            top.bottomAnchor.constraint(equalTo: status.bottomAnchor, constant: 32),
        ])

        // The PiP: placed by frame (`layoutPip`), over the header's fade, under the sheet.
        pip.isHidden = true
        view.addSubview(pip)
        pip.onFlip = { [weak self] in self?.controller?.flipTapped() }
        pipPan.addTarget(self, action: #selector(pipPanned(_:)))
        pipTap.addTarget(self, action: #selector(pipTapped))
        pip.addGestureRecognizer(pipPan)
        pip.addGestureRecognizer(pipTap)

        // The sheet: at most 512 wide, on the bottom edge.
        view.addSubview(sheet)
        let full = sheet.widthAnchor.constraint(equalTo: view.widthAnchor)
        full.priority = .defaultHigh
        NSLayoutConstraint.activate([
            sheet.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            sheet.centerXAnchor.constraint(equalTo: view.centerXAnchor),
            sheet.widthAnchor.constraint(lessThanOrEqualToConstant: 512),
            full,
        ])
        sheet.onAudio = { [weak self] in self?.controller?.speakerTapped(); self?.poke() }
        sheet.onFlip = { [weak self] in self?.controller?.flipTapped(); self?.poke() }
        sheet.onVideo = { [weak self] in self?.controller?.cameraButtonTapped(); self?.poke() }
        sheet.onMic = { [weak self] in self?.controller?.micButtonTapped(); self?.poke() }
        sheet.onHangUp = { [weak self] in self?.controller?.hangUpTapped() }
        if group {
            // Behind the controls: dragging them up opens it.
            let p = ParticipantSheet(strings: strings)
            view.insertSubview(p, belowSubview: sheet)
            p.attach(to: sheet)
            p.onChange = { [weak self] open in
                guard let self else { return }
                if open { self.setControls(visible: true) }
                self.scheduleAutoHide()
            }
            participants = p
        }

        view.addSubview(pill)
        NSLayoutConstraint.activate([
            pill.centerXAnchor.constraint(equalTo: view.centerXAnchor),
            pill.leadingAnchor.constraint(greaterThanOrEqualTo: view.leadingAnchor, constant: 24),
            pill.bottomAnchor.constraint(equalTo: sheet.topAnchor, constant: -16),
        ])

        let tap = UITapGestureRecognizer(target: self, action: #selector(callTapped))
        tap.delegate = self
        view.addGestureRecognizer(tap)

        // The minimised window: a tap brings the call back, a drag moves the window.
        mini.addGestureRecognizer(UITapGestureRecognizer(target: self, action: #selector(miniTapped)))
        mini.addGestureRecognizer(UIPanGestureRecognizer(target: self, action: #selector(miniPanned(_:))))

        let center = NotificationCenter.default
        center.addObserver(self, selector: #selector(keyboardWillChange(_:)), name: UIResponder.keyboardWillChangeFrameNotification, object: nil)
        center.addObserver(self, selector: #selector(orientationChanged), name: UIDevice.orientationDidChangeNotification, object: nil)
        render()
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        guard !transitioning else { return }
        if minimised {
            // The window stays where the minimised area allows (a safe area or the screen changed).
            if miniDrag == nil, let w = view.window {
                let target = miniTarget()
                if w.frame != target { w.frame = target }
            }
            mini.frame = view.bounds
        } else {
            content.bounds = view.bounds
            content.center = CGPoint(x: view.bounds.midX, y: view.bounds.midY)
            content.layoutIfNeeded()
            layoutStage()
            layoutPip(animated: false)
        }
    }

    /// The stage fills the room between the header's name row and the controls; the participant
    /// sheet keeps to the controls' width.
    private func layoutStage() {
        guard group else { return }
        let topInset = content.safeAreaInsets.top + 52
        stage?.setInsets(UIEdgeInsets(top: topInset, left: 0, bottom: max(0, content.bounds.height - sheet.frame.minY), right: 0))
        if let p = participants, p.isOpen { p.apply(alphas: false) }
    }

    override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)
        ticker?.invalidate()
        if !orientationOn {
            orientationOn = true
            UIDevice.current.beginGeneratingDeviceOrientationNotifications()
        }
        // The timer refreshes every 1/20 s.
        ticker = Timer.scheduledTimer(withTimeInterval: 0.05, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated { self?.renderStatus() }
        }
        // A headset in or out: the audio button follows.
        if routeObserver == nil {
            routeObserver = NotificationCenter.default.addObserver(
                forName: AVAudioSession.routeChangeNotification, object: nil, queue: .main
            ) { [weak self] _ in
                MainActor.assumeIsolated { self?.render() }
            }
        }
    }

    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        ticker?.invalidate()
        ticker = nil
        if let o = routeObserver { NotificationCenter.default.removeObserver(o) }
        routeObserver = nil
        if orientationOn {
            orientationOn = false
            UIDevice.current.endGeneratingDeviceOrientationNotifications()
        }
    }

    override func viewSafeAreaInsetsDidChange() {
        super.viewSafeAreaInsetsDidChange()
        guard !minimised else { return }
        screenSafe = view.safeAreaInsets
        sheet.setSafeBottom(view.safeAreaInsets.bottom)
    }

    // MARK: - Rendering

    func render() {
        guard isViewLoaded, let c = controller else { return }
        let s = c.state
        name.text = c.peer.name
        name.scrolls = !s.cameraOn
        loadAvatar(c.peer.avatar)
        renderStatus()

        let ringing = s.phase == .incoming
        info.isHidden = !group || ringing
        if ringing && incoming == nil {
            let v = IncomingView(video: s.isGroup || s.media == .video, group: s.isGroup, strings: strings)
            v.onAnswer = { [weak self] video in self?.controller?.answerInApp(withVideo: video) }
            v.onDecline = { [weak self] in self?.controller?.hangUpTapped() }
            content.insertSubview(v, belowSubview: pill)
            NSLayoutConstraint.activate([
                v.leadingAnchor.constraint(equalTo: content.leadingAnchor),
                v.trailingAnchor.constraint(equalTo: content.trailingAnchor),
                v.bottomAnchor.constraint(equalTo: content.bottomAnchor),
            ])
            incoming = v
        } else if !ringing, let v = incoming {
            v.removeFromSuperview()
            incoming = nil
        }
        sheet.isHidden = ringing

        let external = AudioSession.hasExternalRoute
        let audio = AudioPolicy.audioButtonVisible(external: external, cameraOn: s.cameraOn)
        sheet.render(.init(
            controls: CallLayout.controls(audioVisible: audio, cameraOn: s.cameraOn, connected: joined),
            micOn: s.micOn, micAvailable: s.micAvailable, cameraOn: s.cameraOn, externalRoute: external,
            speakerOn: c.speaker, output: AudioSession.output),
            width: content.bounds.width, compact: traitCollection.horizontalSizeClass == .compact)
        renderVideo()
        renderGroup()

        // The pill names a mic that changed; without a microphone the notice says it.
        if let seen = seenMic, seen != s.micOn, s.micAvailable {
            pill.show(strings(s.micOn ? "micOn" : "micOff"))
        }
        seenMic = s.micOn
        scheduleAutoHide()
    }

    private func renderStatus() {
        guard let c = controller else { return }
        let s = c.state
        if group, let text = groupStatus(c) {
            status.text = text
        } else if let key = s.status {
            status.text = strings(key.rawValue)
        } else if let at = s.connectedAt {
            status.text = callDuration(Int(Date().timeIntervalSince(at)))
        } else {
            status.text = nil
        }
        // Reconnecting blinks: alpha 1 to 0.2 over 0.7 s and back, until it is over; then 1 at once.
        let blink = s.status == .reconnecting
        guard blink != blinking else { return }
        blinking = blink
        if blink {
            let a = CABasicAnimation(keyPath: "opacity")
            a.fromValue = 1
            a.toValue = 0.2
            a.duration = 0.7
            a.autoreverses = true
            a.repeatCount = .infinity
            a.isRemovedOnCompletion = false
            status.layer.add(a, forKey: "blink")
        } else {
            status.layer.removeAnimation(forKey: "blink")
            status.layer.opacity = 1
        }
    }

    /// A group's header: "%@ ringer til gruppen" while it rings here; "Ringer til …" while you ring
    /// and nobody has joined; reconnecting and the end as for 1:1; otherwise nothing (no timer, §7.2).
    private func groupStatus(_ c: CallController) -> String? {
        let s = c.state
        switch s.phase {
        case .incoming:
            return strings("groupCalling", c.ringCaller ?? c.peer.name)
        case .ringing where s.remotes.isEmpty:
            let rung = (c.lastCall?.participants ?? []).filter { ["ringing", "invited"].contains($0.state) }.map { c.name($0.userId) }
            return strings("ringingGroup", strings.names(rung.isEmpty ? c.others : rung))
        case .reconnecting, .ending, .connecting, .accepting:
            return s.status.map { strings($0.rawValue) } ?? ""
        default:
            return ""
        }
    }

    /// Someone is there: a group's version of "connected" (its flip moves into the PiP, the vanity view ends).
    private var joined: Bool {
        guard let s = controller?.state else { return false }
        return group ? !s.remotes.isEmpty : s.connectedAt != nil
    }

    /// The group's PiP is the small one (72 tall, 9:16, bottom-right, fixed) with more than one person.
    private var smallPip: Bool { group && (controller?.remotePeers.count ?? 0) > 1 }

    /// The stage and the participant sheet.
    private func renderGroup() {
        guard group, let c = controller else { return }
        let pipRoom: CGFloat = smallPip && !pip.isHidden ? CGFloat(Geometry.groupPip.width) + 4 : 0
        stage?.render(pipRoom: pipRoom)
        let you = c.me
        var rows = [ParticipantSheet.Row(
            name: you.map { c.name($0.user.id) } ?? "", avatar: you.flatMap { c.avatar($0.user.id) }, muted: !c.state.micOn)]
        rows += c.state.remotes.map { id in
            ParticipantSheet.Row(name: c.name(id), avatar: c.avatar(id), muted: !(c.remotePeers.first { $0.userId == id }?.audioOn ?? true))
        }
        participants?.setRows(rows)
    }

    func peopleChanged(joined: [Int], left: [Int], youJoined: Bool) {
        stage?.peopleChanged(joined: joined, left: left, youJoined: youJoined)
    }

    /// The call is going (or back to the lobby): the participant sheet goes first.
    func prepareToLeave() {
        participants?.close(animated: false)
    }

    @objc private func infoTapped() {
        poke()
        participants?.open()
    }

    private func loadAvatar(_ url: URL?) {
        guard let url, url != avatarURL else { return }
        avatarURL = url
        Task { @MainActor [weak self] in
            guard let loaded = try? await URLSession.shared.data(from: url), let image = UIImage(data: loaded.0) else { return }
            guard let self, self.avatarURL == url else { return }
            self.avatar.image = image
            self.mini.image = image
        }
    }

    func showPill(_ text: String) { pill.show(text) }

    /// Longer than a toggle's pill: a sentence.
    func showNotice(_ text: String) { pill.show(text, hold: 2 * CallConstants.togglePill) }

    // MARK: - Controls: auto-hide (iOS ref §3.3)

    private var autoHides: Bool {
        guard let c = controller, participants?.isOpen != true else { return false }
        return AutoHide.runs(remoteVideoOn: c.remoteVideoOn, phase: c.state.phase, controlsForced: UIAccessibility.isVoiceOverRunning)
    }

    /// Shows them, and starts the 5 s again.
    func showControls() {
        setControls(visible: true)
        scheduleAutoHide()
    }

    // MARK: - Video

    /// LiveKit's tracks changed (`CallController.videoChanged`).
    func videoChanged() {
        renderVideo()
        renderGroup()
    }

    private func renderVideo() {
        guard isViewLoaded, let c = controller else { return }
        // A group's people are on the stage; minimised, the window shows who spoke last.
        remoteVideo.videoTrack = group ? (minimised ? c.activeSpeaker?.video : nil) : c.remoteVideo
        let local = c.shownLocalVideo
        if local !== pip.video.track { pip.video.track = local }
        localOn = c.state.cameraOn && local != nil
        let connected = joined
        let small = smallPip
        if small != pip.small {
            pip.small = small
            if small && pip.expanded { pip.setExpanded(false, animated: false) }
            layoutPip(animated: !pip.isHidden)
        }
        // Before connect your camera fills the screen behind the call (spec §6.1); then it is the PiP.
        let vanity = localOn && !connected
        if !minimised {
            if vanity, pip.video.superview !== content {
                content.insertSubview(pip.video, aboveSubview: remoteVideo)
                pip.video.frame = content.bounds
                pip.video.autoresizingMask = [.flexibleWidth, .flexibleHeight]
            } else if !vanity, pip.video.superview === content {
                pip.takeBackVideo()
            }
        }
        let wasHidden = pip.isHidden
        pip.isHidden = !localOn || vanity
        // The small group PiP has no badges and does not move.
        pip.render(micOn: small || c.state.micOn, connected: connected && !small)
        pipPan.isEnabled = connected && !small
        pipTap.isEnabled = connected && !small
        mini.setLocalOn(localOn)
        if wasHidden && !pip.isHidden { layoutPip(animated: false) }
        if pip.isHidden { dismissTooltip() }
        if !pip.isHidden && connected && !small && !minimised && !FlipTooltip.shown { showTooltip() }
    }

    /// The PiP's area now: the margins, or between the header and the sheet while they show.
    private func currentPipArea() -> CGRect {
        let area = Geometry.pipBounds(
            screen: content.bounds.geometry, safe: content.safeAreaInsets.geometry, controlsVisible: controlsVisible,
            headerHeight: Double(top.frame.maxY), sheetHeight: Double(content.bounds.height - sheet.frame.minY))
        return CGRect(x: area.x, y: area.y, width: area.width, height: area.height)
    }

    /// Where the PiP rests: top-right at first; then on the edge it touches as the area changes (0.25 s).
    private func layoutPip(animated: Bool) {
        guard content.bounds.width > 0, pipDragOffset == nil else { return }
        if pip.small {
            // Bottom-right above the controls, 16 in, the overflow strip beside it.
            let size = CGSize(Geometry.groupPip)
            let frame = CGRect(x: content.bounds.width - content.safeAreaInsets.right - 16 - size.width,
                               y: sheet.frame.minY - 16 - size.height, width: size.width, height: size.height)
            pipOrigin = nil
            if animated && !Spring.reduced { FloatMotion.relayout { self.pip.frame = frame; self.pip.layoutIfNeeded() } } else { pip.frame = frame }
            return
        }
        let area = currentPipArea()
        let size = CGSize(pip.size)
        let origin: CGPoint
        if let o = pipOrigin, !pipArea.isEmpty {
            origin = CGPoint(Geometry.follow(origin: o.geometry, size: pip.size, from: pipArea.geometry, to: area.geometry))
        } else {
            origin = CGPoint(x: area.maxX - size.width, y: area.minY)
        }
        pipArea = area
        pipOrigin = origin
        let frame = CGRect(origin: origin, size: size)
        guard pip.frame != frame else { return }
        if animated && !pip.isHidden {
            FloatMotion.relayout { self.pip.frame = frame; self.pip.layoutIfNeeded() }
        } else {
            pip.frame = frame
        }
        if let t = tooltip { t.place(beside: frame, in: content.bounds.inset(by: content.safeAreaInsets)) }
    }

    /// 1:1 with the finger, only once connected; released, it flings onto a side edge.
    @objc private func pipPanned(_ g: UIPanGestureRecognizer) {
        let p = g.location(in: content)
        switch g.state {
        case .began:
            dismissTooltip()
            pipDragOffset = CGPoint(x: p.x - pip.frame.minX, y: p.y - pip.frame.minY)
            poke()
        case .changed:
            guard let o = pipDragOffset else { return }
            pip.frame.origin = CGPoint(x: p.x - o.x, y: p.y - o.y)
        default:
            // Ended, or cancelled by the system: onto an edge all the same, thrown only by a real release.
            guard pipDragOffset != nil else { return }
            pipDragOffset = nil
            let v = g.state == .ended ? g.velocity(in: content) : .zero
            let area = currentPipArea()
            let from = pip.frame.origin
            let to = CGPoint(Geometry.projectToEdge(
                origin: from.geometry, velocity: .init(dx: Double(v.x), dy: Double(v.y)), size: pip.size, bounds: area.geometry))
            pipArea = area
            pipOrigin = to
            FloatMotion.fling(from: from, to: to, velocity: CGVector(dx: v.x, dy: v.y)) { self.pip.frame.origin = to }
        }
    }

    /// Expands to 170×300 (the flip button grows to 48) or back, anchored at the nearest corner:
    /// spring(R 0.3, D 1). The radius stays 10 as the frame (not a scale) changes.
    @objc private func pipTapped() {
        dismissTooltip()
        poke()
        let next = !pip.expanded
        let size = next ? Geometry.pipExpanded : Geometry.pip
        let area = currentPipArea()
        let origin = CGPoint(Geometry.nearestCorner(pip.center.geometry, in: area.geometry, size: size))
        pipArea = area
        pipOrigin = origin
        pip.setExpanded(next, animated: true)
        let frame = CGRect(origin: origin, size: CGSize(size))
        guard !Spring.reduced else { pip.frame = frame; return }
        // The shadow follows the layer's shape while the size springs; its path again at the end.
        pip.resizing = true
        let a = Spring.animator(response: 0.3, damping: 1) {
            self.pip.frame = frame
            self.pip.layoutIfNeeded()
        }
        a.addCompletion { [weak self] _ in self?.pip.resizing = false }
        a.startAnimation()
    }

    /// Once ever, with the camera on after connect: the flip button is in your video now.
    private func showTooltip() {
        guard tooltip == nil else { return }
        FlipTooltip.shown = true
        let t = FlipTooltip(text: strings("flipMoved"))
        content.insertSubview(t, aboveSubview: pip)
        tooltip = t
        t.place(beside: pip.frame, in: content.bounds.inset(by: content.safeAreaInsets))
        t.alpha = 0
        UIView.animate(withDuration: 0.2) { t.alpha = 1 }
        let item = DispatchWorkItem { [weak self] in MainActor.assumeIsolated { self?.dismissTooltip() } }
        tooltipItem = item
        DispatchQueue.main.asyncAfter(deadline: .now() + FlipTooltip.hold, execute: item)
    }

    private func dismissTooltip() {
        tooltipItem?.cancel()
        tooltipItem = nil
        guard let t = tooltip else { return }
        tooltip = nil
        UIView.animate(withDuration: 0.2, animations: { t.alpha = 0 }, completion: { _ in t.removeFromSuperview() })
    }

    // MARK: - Minimise and return (F8, iOS ref §3.11)

    private var screenBounds: CGRect {
        view.window?.windowScene?.coordinateSpace.bounds ?? UIScreen.main.bounds
    }

    private func minimisedArea() -> CGRect {
        let r = Geometry.minimisedBounds(screen: screenBounds.geometry, safe: screenSafe.geometry, keyboard: Double(keyboard))
        return CGRect(x: r.x, y: r.y, width: r.width, height: r.height)
    }

    /// Where the window goes: where it was (on its side edge, inside the area as it is now), else bottom-right.
    private func miniTarget() -> CGRect {
        let area = minimisedArea()
        let size = CGSize(Geometry.minimised)
        let start = miniOrigin ?? CGPoint(x: area.maxX - size.width, y: area.maxY - size.height)
        let origin = CGPoint(Geometry.projectToEdge(origin: start.geometry, velocity: .init(dx: 0, dy: 0), size: Geometry.minimised, bounds: area.geometry))
        miniOrigin = origin
        return CGRect(origin: origin, size: size)
    }

    /// Full screen to the floating window in 0.2 s, a snapshot of the call's chrome fading out under the
    /// live videos; then the window itself is that small, and the app's window is key again. false: not
    /// shown, so not minimised.
    func minimise() -> Bool {
        guard isViewLoaded, !minimised, let w = view.window else { return false }
        minimised = true
        // A group's window shows who spoke last.
        if group { remoteVideo.videoTrack = controller?.activeSpeaker?.video }
        transitioning = true
        dismissTooltip()
        hideItem?.cancel()
        hideItem = nil
        screenSafe = view.safeAreaInsets
        let snap = content.snapshotView(afterScreenUpdates: false)
        mini.frame = view.bounds
        mini.layer.cornerRadius = 0
        mini.image = avatar.image
        view.addSubview(mini)
        mini.hold(remote: remoteVideo, local: pip.video, localOn: localOn)
        if let snap {
            snap.frame = mini.bounds
            snap.autoresizingMask = [.flexibleWidth, .flexibleHeight]
            mini.insertSubview(snap, belowSubview: remoteVideo)
        }
        content.isHidden = true
        let target = miniTarget()
        let finish = { [weak self] in
            guard let self else { return }
            snap?.removeFromSuperview()
            // Restored meanwhile: the restore owns `transitioning` now.
            guard self.minimised else { return }
            self.transitioning = false
            w.frame = target
            self.mini.frame = self.view.bounds
            self.callWindow?.releaseKey()
            self.setNeedsStatusBarAppearanceUpdate()
        }
        let shrink = {
            self.mini.frame = target
            self.mini.layer.cornerRadius = 8
            self.mini.layoutIfNeeded()
        }
        if Spring.reduced { shrink() }
        UIView.animate(withDuration: 0.2, animations: {
            if !Spring.reduced { shrink() }
            snap?.alpha = 0
        }, completion: { _ in finish() })
        return true
    }

    /// The floating window grows back to the call in 0.2 s, its snapshot fading out; the controls show.
    func restore() {
        guard isViewLoaded, minimised, let w = view.window else { return }
        minimised = false
        transitioning = true
        let from = w.frame
        let snap = mini.snapshotView(afterScreenUpdates: false)
        let full = screenBounds
        w.frame = full
        callWindow?.takeKey()
        view.frame = CGRect(origin: .zero, size: full.size)
        content.transform = .identity
        content.bounds = view.bounds
        content.center = CGPoint(x: view.bounds.midX, y: view.bounds.midY)
        content.isHidden = false
        content.insertSubview(remoteVideo, aboveSubview: blur)
        remoteVideo.frame = content.bounds
        pip.takeBackVideo()
        mini.removeFromSuperview()
        renderVideo()
        sheet.setSafeBottom(view.safeAreaInsets.bottom)
        setControls(visible: true)
        content.layoutIfNeeded()
        layoutPip(animated: false)
        content.transform = Self.transform(from: view.bounds, to: from)
        // The small window's picture fades under the live videos as the call grows.
        if let snap {
            snap.frame = content.bounds
            content.insertSubview(snap, belowSubview: remoteVideo)
        }
        let grow = { self.content.transform = .identity }
        if Spring.reduced { grow() }
        UIView.animate(withDuration: 0.2, animations: {
            if !Spring.reduced { grow() }
            snap?.alpha = 0
        }, completion: { [weak self] _ in
            snap?.removeFromSuperview()
            guard let self else { return }
            self.transitioning = false
            self.content.transform = .identity
            self.setNeedsStatusBarAppearanceUpdate()
            self.view.setNeedsLayout()
            self.showControls()
        })
    }

    /// Maps the rect `a` onto `b` (about the centre).
    private static func transform(from a: CGRect, to b: CGRect) -> CGAffineTransform {
        guard a.width > 0, a.height > 0 else { return .identity }
        return CGAffineTransform(translationX: b.midX - a.midX, y: b.midY - a.midY).scaledBy(x: b.width / a.width, y: b.height / a.height)
    }

    @objc private func miniTapped() {
        guard minimised, !transitioning else { return }
        controller?.unminimise()
    }

    /// The window follows the finger (in screen points: the window moves under it), then flings onto a
    /// side edge of the minimised area.
    @objc private func miniPanned(_ g: UIPanGestureRecognizer) {
        guard minimised, !transitioning, let w = view.window else { return }
        let local = g.location(in: nil)
        let finger = CGPoint(x: local.x + w.frame.minX, y: local.y + w.frame.minY)
        switch g.state {
        case .began:
            miniDrag = (w.frame.origin, finger)
            miniTracker.reset()
            miniTracker.add(finger)
        case .changed:
            guard let d = miniDrag else { return }
            miniTracker.add(finger)
            w.frame.origin = CGPoint(x: d.origin.x + finger.x - d.finger.x, y: d.origin.y + finger.y - d.finger.y)
        default:
            guard miniDrag != nil else { return }
            miniDrag = nil
            let v = g.state == .ended ? miniTracker.velocity : .zero
            let from = w.frame.origin
            let to = CGPoint(Geometry.projectToEdge(origin: from.geometry, velocity: v.geometry, size: Geometry.minimised, bounds: minimisedArea().geometry))
            miniOrigin = to
            FloatMotion.fling(from: from, to: to, velocity: v) { w.frame.origin = to }
        }
    }

    /// The keyboard came, went or changed: the window stays clear of it and of the composer on it,
    /// moving with the keyboard's own duration and curve.
    @objc private func keyboardWillChange(_ n: Notification) {
        guard let end = (n.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? NSValue)?.cgRectValue else { return }
        let screen = screenBounds
        let docked = end.width >= screen.width - 1 && end.maxY >= screen.maxY - 1
        keyboard = docked ? max(0, screen.maxY - end.minY) : 0
        guard minimised, !transitioning, miniDrag == nil, let w = view.window else { return }
        let to = miniTarget().origin
        guard to != w.frame.origin else { return }
        let duration = (n.userInfo?[UIResponder.keyboardAnimationDurationUserInfoKey] as? Double) ?? 0
        let curve = (n.userInfo?[UIResponder.keyboardAnimationCurveUserInfoKey] as? UInt).map { UIView.AnimationOptions(rawValue: $0 << 16) } ?? []
        FloatMotion.relayout(duration: duration > 0 ? duration : 0.25, curve: duration > 0 ? curve : []) { w.frame.origin = to }
    }

    /// The UI stays portrait; the icons turn upright with the phone in 0.3 s.
    @objc private func orientationChanged() {
        let angle: CGFloat
        switch UIDevice.current.orientation {
        case .portrait: angle = 0
        case .landscapeLeft: angle = .pi / 2
        case .landscapeRight: angle = -.pi / 2
        default: return
        }
        let t = CGAffineTransform(rotationAngle: angle)
        let turn = { self.sheet.rotateIcons(t); self.pip.rotateIcons(t) }
        if Spring.reduced { return turn() }
        UIView.animate(withDuration: 0.3, delay: 0, options: [.allowUserInteraction, .beginFromCurrentState], animations: turn)
    }

    /// The other person's video came on: the controls show, with a success haptic at most every 5 s.
    func remoteVideoChanged(_ on: Bool) {
        if on, controller?.haptics == true, lastHaptic.map({ Date().timeIntervalSince($0) >= CallConstants.remoteVideoHapticThrottle }) ?? true {
            lastHaptic = Date()
            UINotificationFeedbackGenerator().notificationOccurred(.success)
        }
        showControls()
    }

    private func poke() {
        hideItem?.cancel()
        hideItem = nil
        scheduleAutoHide()
    }

    private func scheduleAutoHide() {
        guard autoHides else {
            hideItem?.cancel()
            hideItem = nil
            if !controlsVisible { setControls(visible: true) }
            return
        }
        guard controlsVisible, hideItem == nil else { return }
        let item = DispatchWorkItem { [weak self] in
            MainActor.assumeIsolated {
                guard let self else { return }
                self.hideItem = nil
                if self.autoHides { self.setControls(visible: false) }
            }
        }
        hideItem = item
        DispatchQueue.main.asyncAfter(deadline: .now() + CallConstants.autoHide, execute: item)
    }

    /// The header and the sheet fade over 0.15 s.
    private func setControls(visible: Bool) {
        guard visible != controlsVisible else { return }
        controlsVisible = visible
        if visible { hideItem?.cancel(); hideItem = nil } else { dismissTooltip() }
        UIView.animate(withDuration: 0.15, delay: 0, options: [.curveEaseInOut, .allowUserInteraction]) {
            self.top.alpha = visible ? 1 : 0
            self.sheet.alpha = visible ? 1 : 0
        }
        top.isUserInteractionEnabled = visible
        sheet.isUserInteractionEnabled = visible
        // The PiP's area grows and shrinks with them.
        layoutPip(animated: true)
    }

    @objc private func callTapped() {
        dismissTooltip()
        if controlsVisible {
            if autoHides { setControls(visible: false) }
        } else {
            showControls()
        }
    }

    /// A tap on a button, the sheet or the ring's buttons is theirs, not the call's.
    func gestureRecognizer(_ g: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
        var v = touch.view
        while let x = v {
            if x is UIControl || x === sheet || x === incoming || x === pip || x === participants || x === stage?.overflow { return false }
            v = x.superview
        }
        return true
    }

    @objc private func backTapped() { controller?.minimise() }
}

/// Black 60% at the top to clear.
@MainActor
final class GradientView: UIView {
    override class var layerClass: AnyClass { CAGradientLayer.self }

    override init(frame: CGRect) {
        super.init(frame: frame)
        guard let g = layer as? CAGradientLayer else { return }
        g.colors = [UIColor(white: 0, alpha: 0.6).cgColor, UIColor.clear.cgColor]
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }
}
