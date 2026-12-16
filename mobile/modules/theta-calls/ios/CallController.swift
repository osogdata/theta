import AVFoundation
import AudioToolbox
import CallKit
import UIKit
#if canImport(LiveKitClient)
import LiveKitClient
#else
import LiveKit
#endif

/// Who the call is with, as the screen and CallKit show them.
struct Peer: Equatable {
    var name: String
    var avatar: URL?
}

/// Runs one `CallMachine`: feeds it events, performs its effects, owns its timers, its room, its screen
/// and its CallKit UUID (a new one per call). Main actor only.
@MainActor
final class CallController {
    /// The CallKit call's UUID: a new one for every dial (a lobby can start, drop and start again), so a
    /// late action or activation of an earlier one never reaches this one.
    private(set) var uuid: UUID
    /// This controller, for as long as it lives (the permission sheet's owner), whatever the dial.
    let id = UUID()
    private var machine: CallMachine
    private let session: SessionStore.Session
    private let api: CallApi
    private let deviceId = SessionStore.deviceId
    private(set) var peer: Peer
    private var room: LiveKitRoom?
    private let sampler = StatsSampler()
    /// This controller's event log (codes only): the stats' `log`, and Sentry's breadcrumbs.
    let log = CallLog(sink: CallSentry.breadcrumb)
    /// When the current dial reached `active`: a call that did and ends is the feedback prompt's.
    private var activeSince: Date?
    /// `state.connectedAt` as last seen (the machine clears it in the lobby).
    private var liveSince: Date?
    /// Whether this controller's call ever reached active: then the machine sends the stats itself.
    private var reachedActive = false
    /// The last `audio:` logged.
    private var loggedRoute: String?
    private var timers: [CallTimer: DispatchWorkItem] = [:]
    /// The poll's `meta.state`, sent back as `ifChanged`.
    private var pollState: String?
    /// The person's CallKit actions, answered by the machine's `.callKit` effects.
    private var answerAction: CXAnswerCallAction?
    private var endAction: CXEndCallAction?
    /// Answered on the lock screen or in CallKit's banner, not in the app.
    private var answeredOutside = false
    /// What the in-app Besvar chose; CallKit's own answer is without video.
    private var answerWithVideo = false
    /// The in-app answer is asking for permissions or waiting on CallKit.
    private var answering = false
    private(set) var closed = false
    private let window = CallWindow(lightStatusBar: true)
    private var screen: CallViewController?
    /// The group lobby (F9), while `machine.showsLobby`.
    private var lobbyScreen: LobbyViewController?
    /// The conversation (R15): names, avatars, the member count and its running call.
    private(set) var directory: Directory?
    /// The call as the server last told it (create, join, answer, poll): who is rung, who joined.
    private(set) var lastCall: Call?
    /// The lobby's running call, read (`GET /calls/:id`): its joined people and its starter.
    private(set) var lobbyCall: Call?
    private var lobbyTimer: Timer?
    /// The lobby's bell (spec §7.1): on by default; the machine gets it as the create's `ring`.
    private(set) var ringOn = true
    /// The server said `callFull`: the big button reads "Opkaldet er fuldt" until the lobby closes.
    private(set) var refusedFull = false
    /// Whoever rang this group (an incoming group ring's "%@ ringer til gruppen").
    var ringCaller: String?
    /// The group's people in the room (LiveKit), and who was there at the last look (banners, tones).
    private(set) var remotePeers: [RemotePeer] = []
    private var knownRemotes: [Int] = []
    /// The machine was in `.lobby` after the last event (`backInLobby` on the way back).
    private var inLobbyPhase: Bool
    /// The back chevron shrank the call to its floating window (F8).
    private(set) var minimised = false
    private var noMicNoticed = false
    /// The speaker is on: from the start for video (`.videoChat`), else when tapped or the camera went off.
    private(set) var speaker: Bool
    /// The other person's video is showing: the controls may auto-hide.
    private(set) var remoteVideoOn = false {
        didSet { if remoteVideoOn != oldValue { screen?.remoteVideoChanged(remoteVideoOn); render() } }
    }
    /// Their camera and ours, as LiveKit has them; drawn only through LiveKit's `VideoView`.
    private(set) var remoteVideo: VideoTrack?
    private(set) var localVideo: VideoTrack?
    /// Our camera before it is published (spec §6.1's vanity view): started once the camera may be used,
    /// published as it is when the machine says `.publishCamera(true)`, stopped on every other way out.
    private var preview: LocalVideoTrack?
    private var previewStarting = false
    /// A `.publishCamera` went out: from then on the room owns the camera.
    private var cameraHandedOver = false
    /// The preview on its way to being published: still shown, so the picture does not blink.
    private var handedPreview: LocalVideoTrack?
    /// Ours as the screen shows it: the published camera, else the preview.
    var shownLocalVideo: VideoTrack? { localVideo ?? preview ?? (state.cameraOn ? handedPreview : nil) }

    var state: CallState { machine.state }
    var haptics: Bool { session.haptics }
    private(set) lazy var strings = CallResources.strings(locale: session.locale)

    init(uuid: UUID, machine: CallMachine, session: SessionStore.Session, peer: Peer) {
        self.uuid = uuid
        inLobbyPhase = machine.state.phase == .lobby
        self.machine = machine
        self.session = session
        self.peer = peer
        speaker = machine.state.isGroup || machine.state.media == .video
        api = CallApi(base: session.apiBase, token: session.token, userAgent: HttpClient.userAgent)
        // A push wakes the app in the background: a remote end there closes at once, without a tone.
        _ = self.machine.handle(.appActive(UIApplication.shared.applicationState == .active), now: Date())
        log.add("phase:\(machine.state.phase.rawValue)")
    }

    /// The site's origin (`apiBase` without `/api/v1`), which avatar paths are relative to.
    static func avatarURL(_ path: String?, session: SessionStore.Session) -> URL? {
        guard let path, !path.isEmpty else { return nil }
        var base = session.apiBase.absoluteString
        if base.hasSuffix("/") { base.removeLast() }
        if base.hasSuffix("/api/v1") { base.removeLast("/api/v1".count) }
        return URL(string: path, relativeTo: URL(string: base))?.absoluteURL
    }

    // MARK: - Events

    func handle(_ e: Event) {
        let micWasOn = state.micOn
        let (phaseWas, causeWas) = (state.phase, machine.endCause)
        let fx = machine.handle(e, now: Date())
        // Logged before the effects: the stats they send carry the end.
        noteChanges(phase: phaseWas, cause: causeWas)
        for f in fx { perform(f) }
        if state.micOn != micWasOn { micChangedByMachine(e) }
        let lobbyNow = state.phase == .lobby
        if lobbyNow && !inLobbyPhase { backInLobby() }
        inLobbyPhase = lobbyNow
        syncPreview()
        peopleChanged()
        render()
    }

    /// The phase and the end in the log; a failed call to Sentry; a call that was active and ended to the
    /// feedback prompt (`CallCenter.callEnded`).
    private func noteChanges(phase: Phase, cause: EndCause?) {
        let now = state.phase
        if now != phase { log.add("phase:\(now.rawValue)") }
        if let c = machine.endCause, c != cause {
            log.add("end:\(c.rawValue)")
            if c == .failed { CallSentry.callFailed(c, log: log) }
        }
        if now == .active && activeSince == nil { activeSince = Date() }
        // The call's timer start (someone else is there), kept past the lobby clearing it: the feedback prompt's
        // seconds count from it, as on Android, so being alone in a group call is 0 and asks nothing.
        if let c = state.connectedAt { liveSince = c }
        if activeSince != nil, [.ending, .ended, .lobby].contains(now) {
            activeSince = nil
            let since = liveSince
            liveSince = nil
            if let id = state.callId {
                let end = Date()
                let seconds = since.map { max(0, Int(end.timeIntervalSince($0).rounded())) } ?? 0
                CallCenter.shared.callEnded(EndedCall(callId: id, media: state.media, seconds: seconds, endedAt: end))
            }
        }
        // A call that never reached active (unanswered, declined, failed while connecting) still reports its
        // end and its log; the machine's own stats effect only fires for a room that was active. Last report wins.
        if let c = machine.endCause, c != cause, !reachedActive { sendStats() }
        if now == .active { reachedActive = true }
    }

    /// R8: an idle lobby or an end hold lets a ring in (it closes for it); anything else turns the ring away.
    var blocksRing: Bool { machine.blocksRing }

    /// Back in the lobby (a lost connection, a failed start): the camera is ours again, for the preview,
    /// and the audio ambient once CallKit has let the session go (`CallCenter.audioDidDeactivate`).
    private func backInLobby() {
        cameraHandedOver = false
        handedPreview = nil
        AudioSession.ambient()
    }

    /// The machine's remotes changed: a group's join and leave banners (only once you are in) and,
    /// with the app not in front, its join and leave tones.
    private func peopleChanged() {
        let now = state.remotes
        guard now != knownRemotes else { return }
        let before = Set(knownRemotes)
        let after = Set(now)
        knownRemotes = now
        guard state.isGroup, !closed else { return }
        let joined = now.filter { !before.contains($0) }
        let left = before.subtracting(after).sorted()
        let youJoined = [.ringing, .active, .reconnecting].contains(state.phase)
        screen?.peopleChanged(joined: joined, left: left, youJoined: youJoined)
        if youJoined && UIApplication.shared.applicationState != .active {
            if !joined.isEmpty { Tones.cue("join") } else if !left.isEmpty { Tones.cue("leave") }
        }
    }

    /// An event fed back after the current one's effects, never inside them.
    private func later(_ e: Event) {
        DispatchQueue.main.async { [weak self] in MainActor.assumeIsolated { self?.handle(e) } }
    }

    /// An outgoing 1:1 call: the name and picture come from the conversation (R15); the machine asks
    /// for the microphone (and the camera for video) before it dials through CallKit. A group opens its
    /// lobby (F9): the camera preview, ambient audio, and Start.
    func start() {
        loadDirectory()
        if machine.showsLobby {
            AudioSession.ambient()
            render()
            lobbyCamera()
        } else {
            handle(.startTapped(ring: nil))
        }
    }

    /// The conversation (R15). A group's name and picture are the group's; the lobby hears of its running call.
    func loadDirectory() {
        let request = api.request(.conversation(id: state.conversationId))
        Task { @MainActor in
            let o: CallApi.Outcome<Directory> = await HttpClient.send(request, log: log, endpoint: "conversation")
            guard case let .ok(d, _) = o, !closed else { return }
            directory = d
            if state.isGroup {
                peer = Peer(name: d.title(strings: strings) { $0.user.name ?? "" }, avatar: Self.avatarURL(d.avatar.large, session: session))
            } else if state.role == .caller {
                let other = d.participants.first { !$0.isSelf }
                peer = Peer(
                    name: d.title(strings: strings) { $0.user.name ?? "" },
                    avatar: other.flatMap { Self.avatarURL($0.user.avatar.large, session: session) })
            }
            if state.phase == .lobby {
                handle(.lobbyCall(d.activeCall.flatMap { $0.kind == .group ? $0.id : nil }))
                loadLobbyCall()
            }
            reportName()
            render()
        }
    }

    /// Who is in the lobby's running call (`GET /calls/:id`): "Anna og Bo er i opkaldet" (R15 names them).
    private func loadLobbyCall() {
        guard let id = machine.joinCallId else { lobbyCall = nil; return render() }
        let request = api.request(.get(callId: id, ifChanged: nil, deviceId: deviceId))
        Task { @MainActor in
            let o: CallApi.Outcome<Call> = await HttpClient.send(request, log: log, endpoint: "get")
            guard !closed, machine.joinCallId == id else { return }
            if case let .ok(call, _) = o { lobbyCall = call.state == .ended ? nil : call }
            render()
        }
    }

    /// The lobby looks again every 5 s: a call started or ended meanwhile, people joined or left.
    private func syncLobbyTimer() {
        let wanted = !closed && state.phase == .lobby
        if wanted && lobbyTimer == nil {
            lobbyTimer = Timer.scheduledTimer(withTimeInterval: 5, repeats: true) { [weak self] _ in
                MainActor.assumeIsolated { self?.loadDirectory() }
            }
        } else if !wanted, let t = lobbyTimer {
            t.invalidate()
            lobbyTimer = nil
        }
    }

    // MARK: - People (group)

    /// A seat's name; someone the conversation does not know is "Ukendt", never an empty name.
    func name(_ userId: Int) -> String {
        let n = directory?.participants.first { $0.user.id == userId }?.user.name ?? ""
        return n.isEmpty ? strings("unknown") : n
    }

    func avatar(_ userId: Int) -> URL? {
        directory?.participants.first { $0.user.id == userId }.flatMap { Self.avatarURL($0.user.avatar.large, session: session) }
    }

    /// Who spoke last (never: who joined first): the speaker page, and the minimised group call's video.
    var activeSpeaker: RemotePeer? {
        remotePeers.max { a, b in
            switch (a.lastSpokeAt, b.lastSpokeAt) {
            case let (x?, y?): return x < y
            case (nil, .some): return true
            case (.some, nil): return false
            default: return a.joinedAt > b.joinedAt
            }
        }
    }

    /// Your own seat: the participant sheet's first row, the lobby's camera-off picture.
    var me: Directory.Seat? { directory?.participants.first { $0.isSelf } }

    /// Everyone else in the group, by name.
    var others: [String] {
        (directory?.participants ?? []).filter { !$0.isSelf }.map { name($0.user.id) }
    }

    // MARK: - The lobby (F9)

    /// What the lobby shows, from the machine (its running call) and the server.
    struct LobbyModel {
        var status: String
        var bell: GridLayout.Bell
        var button: GridLayout.StartButton
        var joining: Bool
        var connectionLost: Bool
    }

    var lobby: LobbyModel {
        let running = machine.joinCallId != nil
        let joined = (lobbyCall?.participants ?? []).filter { $0.state == "joined" }.map(\.userId)
        let memberCount = directory?.participantCount ?? 0
        let starter = (lobbyCall?.createdBy ?? directory?.activeCall?.startedBy).map { name($0) }
        let st = GridLayout.lobbyStatus(
            ringOn: ringOn, members: others, memberCount: memberCount, inCall: joined.map(name), running: running,
            starter: starter ?? strings("unknown"))
        // Before the conversation is read there is no one to name.
        let status = directory == nil ? "" : strings(st.key, strings.names(st.names))
        return LobbyModel(
            status: status, bell: GridLayout.bell(ringOn: ringOn, memberCount: memberCount, running: running),
            button: GridLayout.startButton(running: running, joinedCount: joined.count, refusedFull: refusedFull),
            joining: state.phase != .lobby, connectionLost: state.phase == .lobby && state.callId != nil)
    }

    /// The lobby asks for the camera as it opens (its background is the preview); a denial keeps the
    /// lobby with the camera off and the sheet over it; no camera, just off.
    private func lobbyCamera() {
        guard state.cameraOn else { return }
        guard Permission.cameraPresent else { return handle(.cameraTapped) }
        Permission.ask(.camera, log: log) { [weak self] granted in
            guard let self, !self.closed, self.state.phase == .lobby else { return }
            if granted {
                self.syncPreview()
                return self.render()
            }
            if self.state.cameraOn { self.handle(.cameraTapped) }
            self.showSheet(.camera) { [weak self] in self?.cameraButtonTapped() }
        }
    }

    /// The big green button: start or join; a full call says so for 8 s instead.
    func lobbyStartTapped() {
        guard state.phase == .lobby else { return }
        let l = lobby
        if l.button == .full {
            lobbyScreen?.showToast(strings("callFullToast", CallConstants.callMaxParticipants))
            return
        }
        let ring = GridLayout.ring(ringOn: ringOn, memberCount: directory?.participantCount ?? 0, running: machine.joinCallId != nil)
        handle(.startTapped(ring: ring))
    }

    /// The bell: ring everyone or notify them; above eight members it only says why not.
    func bellTapped() {
        switch lobby.bell {
        case .hidden: return
        case .disabled: lobbyScreen?.showPill(strings("groupTooBig"))
        case .on, .off:
            ringOn.toggle()
            render()
            lobbyScreen?.showPill(strings(ringOn ? "ringOn" : "ringOff"))
        }
    }

    /// CallKit's name for our outgoing call (Recents stay off, R3; the banner and the lock screen use it).
    func reportName() {
        // Not before the dial: CallKit has no call under this UUID yet.
        guard !peer.name.isEmpty, state.role == .caller, !outsideCallKit else { return }
        let u = CXCallUpdate()
        u.localizedCallerName = peer.name
        CallCenter.shared.callKit.reportUpdate(uuid, u)
    }

    /// CallKit's answer: fulfilled or failed by the machine (R9).
    func answer(_ action: CXAnswerCallAction) {
        log.add("callkit:answer")
        answerAction?.fail()
        answerAction = action
        answeredOutside = UIApplication.shared.applicationState != .active
        // CallKit's own answer of a group ring (always video there): the camera only if it is already
        // allowed, so no prompt comes before the call (spec §7.2).
        let video = answering ? answerWithVideo
            : state.isGroup && Permission.cameraPresent && Permission.status(.camera) == .authorized
        handle(.answerTapped(withVideo: video))
        // Not answerable any more (ended meanwhile): CallKit must not wait for it.
        if state.phase != .accepting, let a = answerAction { answerAction = nil; a.fail() }
    }

    /// CallKit's end: a decline while ringing, else a hang-up; fulfilled when the machine tells CallKit
    /// of the end, or at once when CallKit had already heard of it.
    func end(_ action: CXEndCallAction) {
        log.add("callkit:end")
        endAction?.fulfill()
        endAction = action
        handle(.hangUpTapped)
        if let a = endAction { endAction = nil; a.fulfill() }
    }

    /// The machine turned the mic on or off without a tap (auto-mute, a denial, no mic, a grant after a
    /// denial): CallKit's mute button follows. The `CXSetMutedCallAction` it sends back finds the mic
    /// already so and changes nothing (`mute(_:)`).
    private func micChangedByMachine(_ e: Event) {
        if case .micTapped = e { return }
        guard !outsideCallKit, ![.ending, .ended].contains(state.phase) else { return }
        CallCenter.shared.callKit.request(CXSetMutedCallAction(call: uuid, muted: !state.micOn)) {}
    }

    /// CallKit's mute button, or ours through CallKit.
    func mute(_ action: CXSetMutedCallAction) {
        log.add("callkit:mute")
        if action.isMuted == state.micOn { handle(.micTapped) }
        action.fulfill()
    }

    /// CallKit activated the audio session. A lock-screen answer never asked for the microphone. What is
    /// already known (no mic, denied) goes in first, so the mic is never published on; a mic never asked
    /// for is asked for now, so the call does not go out silent. The route chosen before (the speaker) applies.
    func audioActivated() {
        let status = Permission.status(.microphone)
        if !Permission.microphonePresent {
            handle(.microphoneMissing)
        } else if status == .denied || status == .restricted {
            log.add("perm:mic:denied")
            handle(.permissionResult(.microphone, granted: false))
        }
        handle(.audioActivated)
        guard !closed else { return }
        applyRoute()
        if Permission.microphonePresent && status == .notDetermined {
            Permission.ask(.microphone, log: log) { [weak self] granted in self?.handle(.permissionResult(.microphone, granted: granted)) }
        }
    }

    // MARK: - The screen's buttons (through CallKit where CallKit keeps the state)

    /// CallKit has no call yet (the lobby, its permission check): the machine hears it directly.
    private var outsideCallKit: Bool { state.phase == .lobby || state.phase == .preflight }

    func hangUpTapped() {
        if outsideCallKit { return handle(.hangUpTapped) }
        CallCenter.shared.callKit.request(CXEndCallAction(call: uuid)) { [weak self] in self?.handle(.hangUpTapped) }
    }

    func muteTapped() {
        if outsideCallKit { return handle(.micTapped) }
        CallCenter.shared.callKit.request(CXSetMutedCallAction(call: uuid, muted: state.micOn)) { [weak self] in self?.handle(.micTapped) }
    }

    /// In-app Besvar: the microphone first (denied: the sheet, the ring goes on), then the camera for
    /// video (denied: answered without video, no sheet), then CallKit's answer action.
    func answerInApp(withVideo: Bool) {
        guard state.phase == .incoming, !answering else { return }
        answering = true
        let go: (Bool) -> Void = { [weak self] video in
            guard let self else { return }
            guard self.state.phase == .incoming else { self.answering = false; return }
            self.answerWithVideo = video
            CallCenter.shared.callKit.request(CXAnswerCallAction(call: self.uuid)) { [weak self] in self?.answering = false }
        }
        guard Permission.microphonePresent else {
            handle(.microphoneMissing)
            return cameraForAnswer(withVideo, go)
        }
        Permission.ask(.microphone, log: log) { [weak self] granted in
            guard let self else { return }
            guard granted else {
                self.answering = false
                return self.showSheet(.microphone) { [weak self] in self?.answerInApp(withVideo: withVideo) }
            }
            self.cameraForAnswer(withVideo, go)
        }
    }

    /// A denied camera answers without video, with the camera sheet over the call; no camera, without video.
    private func cameraForAnswer(_ wanted: Bool, _ done: @escaping (Bool) -> Void) {
        guard wanted, Permission.cameraPresent else { return done(false) }
        Permission.ask(.camera, log: log) { [weak self] granted in
            done(granted)
            if !granted { self?.showSheet(.camera) { [weak self] in self?.cameraButtonTapped() } }
        }
    }

    /// No microphone: the notice. Turning it on asks again; denied: the sheet, and it stays off.
    func micButtonTapped() {
        guard state.micAvailable else { return notice(strings("noMicNotice")) }
        guard !state.micOn else { return muteTapped() }
        Permission.ask(.microphone, log: log) { [weak self] granted in
            guard let self else { return }
            if granted { self.muteTapped() } else { self.showSheet(.microphone) { [weak self] in self?.micButtonTapped() } }
        }
    }

    /// Turning the camera on asks for it; denied: the sheet, and it stays off. No camera: it stays off.
    func cameraButtonTapped() {
        guard !state.cameraOn else { return toggleCamera() }
        guard Permission.cameraPresent else { return }
        Permission.ask(.camera, log: log) { [weak self] granted in
            guard let self else { return }
            if granted { self.toggleCamera() } else { self.showSheet(.camera) { [weak self] in self?.cameraButtonTapped() } }
        }
    }

    /// The camera going off with nothing external connected moves the sound to the speaker.
    private func toggleCamera() {
        handle(.cameraTapped)
        if !state.cameraOn && AudioPolicy.speakerOnCameraOff(external: AudioSession.hasExternalRoute) { speaker = true }
        applyRoute()
    }

    /// Without an external route the audio button toggles the speaker, with a pill.
    func speakerTapped() {
        speaker.toggle()
        applyRoute()
        pill(strings(speaker ? "speakerOn" : "speakerOff"))
    }

    /// The preview's camera before it is published, the room's after.
    func flipTapped() {
        if let p = preview, let camera = p.capturer as? CameraCapturer {
            Task { @MainActor in
                do { _ = try await camera.switchCameraPosition() } catch { NSLog("[ThetaCalls] flip: \(error)") }
            }
        } else {
            room?.flipCamera()
        }
    }

    /// The preview runs while the camera is on, may be used, and is not yet the room's.
    private var previewWanted: Bool {
        !closed && state.cameraOn && !cameraHandedOver
            && ![.incoming, .ending, .ended].contains(state.phase)
            && Permission.cameraPresent && Permission.status(.camera) == .authorized
    }

    private func syncPreview() {
        if previewWanted {
            guard preview == nil, !previewStarting else { return }
            previewStarting = true
            Task { @MainActor [weak self] in
                let track = await LocalVideoTrack.createCameraTrack()
                // A capture that will not start shows a black vanity view: stop it and show none.
                do { try await track.start() } catch {
                    NSLog("[ThetaCalls] preview: \(error)")
                    self?.previewStarting = false
                    return CallController.stop(track)
                }
                guard let self else { return CallController.stop(track) }
                self.previewStarting = false
                // Turned off, ended or published meanwhile: this capture is not needed.
                guard self.previewWanted, self.preview == nil else { return CallController.stop(track) }
                self.preview = track
                self.screensVideoChanged()
            }
        } else if let p = preview {
            preview = nil
            Self.stop(p)
            screensVideoChanged()
        }
    }

    private func screensVideoChanged() {
        screen?.videoChanged()
        lobbyScreen?.videoChanged()
    }

    private static func stop(_ track: LocalVideoTrack) {
        Task { try? await track.stop() }
    }

    private func pill(_ text: String) {
        if let l = lobbyScreen, machine.showsLobby { l.showPill(text) } else { screen?.showPill(text) }
    }

    private func notice(_ text: String) {
        if let l = lobbyScreen, machine.showsLobby { l.showPill(text, hold: 2 * CallConstants.togglePill) } else { screen?.showNotice(text) }
    }

    /// Only once CallKit has activated the session; before that `AudioSession.configure` set it.
    private func applyRoute() {
        if state.audioActive {
            AudioSession.route(mode: AudioPolicy.mode(media: state.cameraOn ? .video : .audio, speaker: speaker), speaker: speaker)
            let route = AudioSession.hasExternalRoute ? "external" : speaker ? "speaker" : "receiver"
            if route != loggedRoute { loggedRoute = route; log.add("audio:\(route)") }
        }
        render()
    }

    /// The back chevron: the call shrinks to its floating window over the app (F8). A tap on it, or
    /// `startCall`/`joinCall` for its conversation, bring it back.
    func minimise() {
        guard !minimised, !machine.showsLobby, let s = screen else { return }
        minimised = s.minimise()
        if minimised { log.add("pip:enter") }
    }

    /// The app navigated (a notification tap, a link, `openPath`): a full-screen call shrinks (§6.7).
    func minimiseForNavigation() {
        guard !minimised, window.isShown, state.phase.minimisesOnNavigation else { return }
        minimise()
    }

    func unminimise() {
        guard minimised else {
            render()
            screen?.showControls()
            return
        }
        minimised = false
        log.add("pip:exit")
        render()
        screen?.restore()
    }

    /// The room published the handed preview, or gave up on it.
    func cameraSettled() {
        handedPreview = nil
        screensVideoChanged()
    }

    /// From `LiveKitRoom`, on the main queue. A group's controls auto-hide while anyone's video shows.
    func videoChanged(remote: VideoTrack?, local: VideoTrack?, peers: [RemotePeer] = []) {
        remoteVideo = remote
        localVideo = local
        remotePeers = peers
        if local != nil { handedPreview = nil }
        screensVideoChanged()
        remoteVideoOn = remote != nil
    }

    // MARK: - Effects

    private func perform(_ f: Effect) {
        switch f {
        case .api(.stats): sendStats()
        case let .api(call): send(call)
        case let .connect(url, token):
            let r = LiveKitRoom(controller: self, log: log)
            room = r
            r.connect(url: url, token: token)
            sampler.start(r.room)
        case .disconnect:
            sampler.stop()
            room?.leave()
            room = nil
            handedPreview = nil
            videoChanged(remote: nil, local: nil)
        case let .publishMic(on):
            log.add(on ? "mic:on" : "mic:off")
            room?.setMicrophone(on)
        case let .publishCamera(on):
            log.add(on ? "cam:on" : "cam:off")
            // The preview is published as it is (one capture); off, `syncPreview` stops it.
            cameraHandedOver = true
            let handed = on ? preview : nil
            if handed != nil { preview = nil; handedPreview = handed }
            if let room { room.setCamera(on, preview: handed) } else if let handed { Self.stop(handed) }
        case let .tone(t): Tones.play(t)
        case let .callKit(r): report(r)
        case let .start(t, seconds):
            timers[t]?.cancel()
            let item = DispatchWorkItem { [weak self] in
                MainActor.assumeIsolated { self?.handle(.timerFired(t)) }
            }
            timers[t] = item
            DispatchQueue.main.asyncAfter(deadline: .now() + seconds, execute: item)
        case let .cancel(t):
            timers.removeValue(forKey: t)?.cancel()
        case let .requestPermission(d):
            if d == .microphone && !Permission.microphonePresent { return later(.microphoneMissing) }
            if d == .camera && !Permission.cameraPresent { return later(.cameraMissing) }
            Permission.ask(d, log: log) { [weak self] granted in self?.handle(.permissionResult(d, granted: granted)) }
        case let .permissionSheet(d):
            if state.phase == .ended {
                // The call could not start: "Prøv igen" starts it again.
                let (id, media, group, join) = (state.conversationId, state.media, state.isGroup, machine.joinCallId)
                showSheet(d) {
                    if group, let join {
                        _ = try? CallCenter.shared.joinCall(callId: join, conversationId: id)
                    } else {
                        _ = try? CallCenter.shared.startCall(conversationId: id, media: media, isGroup: group)
                    }
                }
            } else if d == .camera {
                // Only the group lobby stays up after a denied camera (camera off): "Prøv igen" turns it on.
                showSheet(d) { [weak self] in self?.cameraButtonTapped() }
            } else {
                showSheet(d) { [weak self] in
                    Permission.ask(d, log: self?.log) { granted in self?.handle(.permissionResult(d, granted: granted)) }
                }
            }
        case .close:
            close()
        case .vibrate:
            if session.haptics { AudioServicesPlaySystemSound(kSystemSoundID_Vibrate) }
        case let .lobbyFailed(code):
            if code == "callFull" {
                refusedFull = true
                lobbyScreen?.showToast(strings("callFullToast", CallConstants.callMaxParticipants))
            } else {
                lobbyScreen?.showPill(strings("failed"))
            }
            loadDirectory()
        case let .emit(s):
            guard let callId = state.callId else { return }
            CallCenter.shared.emit(callId: callId, conversationId: state.conversationId, state: s, answeredOutside: answeredOutside)
            if s == "active" && answeredOutside {
                CallCenter.shared.openConversation(state.conversationId)
            }
        }
    }

    /// The sheet goes with this call, except for a call that could not start (`state.phase == .ended`):
    /// that one's sheet outlives it.
    private func showSheet(_ d: Device, retry: @escaping () -> Void) {
        CallCenter.shared.showPermissionSheet(d, strings: strings, owner: state.phase == .ended ? nil : id, retry: retry)
    }

    private func report(_ r: CallKitReport) {
        let callKit = CallCenter.shared.callKit
        switch r {
        case .startOutgoing:
            // The handle is the conversation: R15 gives the name, not a callee id, until the directory loads.
            let handle = state.isGroup ? "group-\(state.conversationId)" : "conversation-\(state.conversationId)"
            uuid = UUID()
            let start = CXStartCallAction(call: uuid, handle: CXHandle(type: .generic, value: handle))
            start.isVideo = state.isGroup || state.media == .video
            callKit.request(start) { [weak self] in self?.handle(.hangUpTapped) }
        case .outgoingConnecting: callKit.reportOutgoingConnecting(uuid)
        case .outgoingConnected: callKit.reportOutgoingConnected(uuid)
        case .answerFulfilled:
            guard let a = answerAction else { return }
            answerAction = nil
            AudioSession.configure(videoChat: state.isGroup || state.media == .video)
            CallCenter.shared.audioOwner = uuid
            a.fulfill()
        case .answerFailed:
            answerAction?.fail()
            answerAction = nil
        case let .ended(reason):
            // A late activation of this call's audio session must not reach the next dial (the lobby's Start).
            if CallCenter.shared.audioOwner == uuid { CallCenter.shared.audioOwner = nil }
            if let a = endAction {
                endAction = nil
                a.fulfill()
            } else {
                callKit.reportEnded(uuid, reason)
            }
        }
    }

    /// Sends an `.api` effect and feeds the answer back; a hang-up while it was on its way still hears
    /// of it (a created call is then cancelled).
    private func send(_ call: ApiCall) {
        guard let endpoint = machine.endpoint(for: call, deviceId: deviceId, ifChanged: pollState, idempotencyKey: UUID().uuidString) else { return }
        let request = api.request(endpoint)
        switch call {
        case .create, .join, .answer:
            Task { @MainActor in
                let o: CallApi.Outcome<CallJoin> = await HttpClient.send(request, log: log, endpoint: endpoint.name)
                if case let .ok(join, _) = o { lastCall = join.call }
                handle(call.event(o))
            }
        case .get:
            Task { @MainActor in
                let o: CallApi.Outcome<Call> = await HttpClient.send(request, log: log, endpoint: endpoint.name)
                if case let .ok(c, s) = o { pollState = s; lastCall = c }
                handle(ApiCall.polled(o))
            }
        case .decline, .cancel, .stats:
            // Sent as CallKit ends the call, maybe from the lock screen: the app may be suspended next.
            BackgroundTask.run("theta.call.api") { [log] in
                let _: CallApi.Outcome<Empty> = await HttpClient.send(request, log: log, endpoint: endpoint.name)
            }
        }
    }

    /// The call's quality, how it ended and its log, after the leave: best-effort, never awaited by the screen.
    private func sendStats() {
        guard let id = state.callId else { return }
        let version = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String
        var stats = sampler.summary.stats(appVersion: version)
        stats.endCause = machine.endCause?.rawValue
        stats.log = log.entries
        let request = api.request(.stats(callId: id, stats: stats))
        BackgroundTask.run("theta.call.stats") { [log] in
            let _: CallApi.Outcome<Empty> = await HttpClient.send(request, log: log, endpoint: "stats")
        }
    }

    // MARK: - Screen

    /// In the call window while the app is in front: the ring (CallKit shows it too), then the call.
    func render() {
        guard !closed else { return }
        syncLobbyTimer()
        let inLobby = machine.showsLobby
        if inLobby, let s = screen {
            // A lost group connection: back to the lobby, full screen (spec §7.4).
            s.prepareToLeave()
            screen = nil
            minimised = false
        }
        let shows = inLobby || ![.ended, .lobby, .preflight].contains(state.phase)
        if shows && !minimised && UIApplication.shared.applicationState == .active {
            if inLobby {
                let l = lobbyScreen ?? LobbyViewController(controller: self)
                lobbyScreen = l
                window.show(l)
            } else {
                let s = screen ?? CallViewController(controller: self, window: window)
                screen = s
                lobbyScreen = nil
                window.show(s)
            }
        }
        lobbyScreen?.render()
        screen?.render()
        if state.phase == .active && !state.micAvailable && !noMicNoticed, let s = screen {
            noMicNoticed = true
            s.showNotice(strings("noMicNotice"))
        }
    }

    /// CallKit would not show the ring (Do Not Disturb, a blocked handle): nothing of it may show, not
    /// even when its conversation loads.
    func discard() {
        closed = true
    }

    func appActive(_ active: Bool) {
        log.add(active ? "app:foreground" : "app:background")
        handle(.appActive(active))
        if active { screen?.showControls() }
    }

    private func close() {
        guard !closed else { return }
        closed = true
        for (_, item) in timers { item.cancel() }
        timers = [:]
        Tones.play(nil)
        sampler.stop()
        if let p = preview { preview = nil; Self.stop(p) }
        handedPreview = nil
        answerAction?.fail()
        answerAction = nil
        lobbyTimer?.invalidate()
        lobbyTimer = nil
        // A group's screen goes: its participant sheet first, then the whole call fades over 0.2 s.
        let fade = state.isGroup
        screen?.prepareToLeave()
        screen = nil
        lobbyScreen = nil
        window.hide(fade: fade ? 0.2 : 0)
        CallCenter.shared.controllerDidClose(self)
    }
}

/// The microphone and the camera (F13). Answers on the main actor, never synchronously.
@MainActor
enum Permission {
    private static func type(_ d: Device) -> AVMediaType { d == .microphone ? .audio : .video }

    /// iPhones always have one; the web's `noMic` rule is kept for any device that does not.
    static var microphonePresent: Bool { AVAudioSession.sharedInstance().isInputAvailable }
    static var cameraPresent: Bool { AVCaptureDevice.default(for: .video) != nil }

    static func status(_ d: Device) -> AVAuthorizationStatus { AVCaptureDevice.authorizationStatus(for: type(d)) }

    /// Granted or not; the system prompt only when never asked. `log` hears `perm:<mic|camera>:<granted|denied>`.
    static func ask(_ d: Device, log: CallLog? = nil, _ done: @escaping @MainActor (Bool) -> Void) {
        let answer: @MainActor (Bool) -> Void = { granted in
            log?.add("perm:\(d == .microphone ? "mic" : "camera"):\(granted ? "granted" : "denied")")
            done(granted)
        }
        switch status(d) {
        case .authorized:
            Task { @MainActor in answer(true) }
        case .notDetermined:
            AVCaptureDevice.requestAccess(for: type(d)) { granted in
                Task { @MainActor in answer(granted) }
            }
        default:
            Task { @MainActor in answer(false) }
        }
    }
}
