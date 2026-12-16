import CallKit
import UIKit

/// The hub (main actor): CallKit before PushKit at launch, the one live `CallController`, and the
/// routing of CallKit's actions and audio activation to it by UUID. A late action or activation of a
/// call that has ended never reaches a newer one.
@MainActor
final class CallCenter {
    static let shared = CallCenter()

    /// Made first in `bootstrap`, never optional.
    private(set) lazy var callKit = CallKitProvider()
    private var push: PushRegistry?
    private(set) var controller: CallController?
    /// The call whose answer or start action set up the audio session: only its activation counts.
    var audioOwner: UUID?

    private init() {}

    /// From the app delegate's `didFinishLaunching`: the provider first, so a VoIP push that woke the
    /// app can be reported (PushKit's rule).
    func bootstrap() {
        guard push == nil else { return }
        _ = callKit
        push = PushRegistry()
        if SessionStore.session() != nil { AudioSession.prepare() }
        let center = NotificationCenter.default
        _ = center.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main) { _ in
            MainActor.assumeIsolated {
                CallCenter.shared.controller?.appActive(true)
                CallCenter.shared.showPendingSheet()
            }
        }
        _ = center.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { _ in
            MainActor.assumeIsolated { CallCenter.shared.controller?.appActive(false) }
        }
    }

    // MARK: - PushKit

    /// Every VoIP push reports a call to CallKit before `completion`: one that rings, or one ended at once
    /// (Review Focus 1 and 2).
    func handleVoipPush(_ payload: [AnyHashable: Any], completion: @escaping () -> Void) {
        let session = SessionStore.session()
        let uuid = UUID()
        let busy = controller?.blocksRing ?? false
        let decision = RingPayload.decide(payload, now: Date(), hasSession: session != nil, hasActiveCall: busy)
        if case let .ring(p) = decision, let session {
            // An idle group lobby, or a call's end or busy hold, is not a call (R8): it closes now (CallKit
            // hears of a held end before the new call), and the ring goes ahead.
            if let idle = controller, !busy { idle.handle(.hangUpTapped) }
            let avatar = CallController.avatarURL(p.isGroup ? p.group?.avatar : p.caller.avatar, session: session)
            let c = CallController(uuid: uuid, machine: .incoming(p), session: session, peer: Peer(name: p.callKitName, avatar: avatar))
            c.log.add("push:ring")
            controller = c
            if p.isGroup {
                // "%@ ringer til gruppen", and the names and pictures of the grid (R15).
                c.ringCaller = p.caller.name
                c.loadDirectory()
            }
            let update = CallKitProvider.update(handle: p.callKitHandle, name: p.callKitName, video: p.callKitVideo)
            callKit.reportIncoming(uuid, update: update) { [weak self] error in
                MainActor.assumeIsolated {
                    if let error {
                        // Do Not Disturb or a blocked handle: nothing rings here; the server's 60 s ends it.
                        NSLog("[ThetaCalls] incoming call not shown: \(error)")
                        c.discard()
                        if self?.controller === c { self?.controller = nil }
                    } else {
                        c.handle(.incoming(p))
                    }
                    completion()
                }
            }
            return
        }
        // Everything else is reported and ended at once (PushKit's rule). A ring with no session cannot come
        // from `decide`; should it, it ends as failed too.
        let end: CallKitEnd
        if case let .reportAndEnd(e) = decision { end = e } else { end = .failed }
        let update = CallKitProvider.update(handle: Self.appName, name: Self.appName, video: false)
        callKit.reportIncoming(uuid, update: update) { [weak self] error in
            MainActor.assumeIsolated {
                if error == nil { self?.callKit.reportEnded(uuid, end) }
                completion()
            }
        }
    }

    /// What CallKit shows for a push that must not ring.
    private static let appName: String = {
        let info = Bundle.main.infoDictionary
        return info?["CFBundleDisplayName"] as? String ?? info?["CFBundleName"] as? String ?? "Theta"
    }()

    func voipTokenChanged(_ token: String?) {
        guard let token else { return JSBridge.shared.setVoipToken(nil) }
        let profile = Bundle.main.url(forResource: "embedded", withExtension: "mobileprovision").flatMap { try? Data(contentsOf: $0) }
        JSBridge.shared.setVoipToken(["token": token, "env": ApsEnvironment.parse(mobileprovision: profile)])
    }

    // MARK: - CallKit actions, by UUID

    private func current(_ uuid: UUID) -> CallController? {
        controller?.uuid == uuid ? controller : nil
    }

    func perform(answer action: CXAnswerCallAction) {
        guard let c = current(action.callUUID) else { return action.fail() }
        c.answer(action)
    }

    /// `CXEndCallAction` is a hang-up (a decline while it rings), never a separate decline.
    func perform(end action: CXEndCallAction) {
        guard let c = current(action.callUUID) else { return action.fulfill() }
        c.end(action)
    }

    func perform(start action: CXStartCallAction) {
        guard let c = current(action.callUUID) else { return action.fail() }
        AudioSession.configure(videoChat: action.isVideo)
        audioOwner = c.uuid
        action.fulfill()
        c.reportName()
    }

    func perform(mute action: CXSetMutedCallAction) {
        guard let c = current(action.callUUID) else { return action.fulfill() }
        c.mute(action)
    }

    func audioDidActivate() {
        AudioSession.activated()
        guard let c = controller, c.uuid == audioOwner else { return }
        c.audioActivated()
    }

    func audioDidDeactivate() {
        AudioSession.deactivated()
        // A group call that dropped back to its lobby: ambient again, now that CallKit let the session go.
        if controller?.state.phase == .lobby { AudioSession.ambient() }
    }

    func callKitReset() {
        // Every call is gone from CallKit: a hang-up closes ours at once, whatever its phase.
        controller?.log.add("callkit:reset")
        controller?.handle(.hangUpTapped)
    }

    // MARK: - Starting from JS

    /// `startCall`: a 1:1 call through CallKit (`CXStartCallAction`), or a group's lobby (F9). The
    /// conversation of the live call brings that call back (§6.1 step 1); any other while a call is live
    /// is refused.
    func startCall(conversationId: Int, media: Media, isGroup: Bool) throws {
        try openCall(conversationId) { .outgoing(conversationId: conversationId, media: isGroup ? .video : media, isGroup: isGroup) }
    }

    /// JS navigated while the call is full screen: it shrinks to its window.
    func minimiseForNavigation() { controller?.minimiseForNavigation() }

    /// `joinCall`: back to the live call ("Tilbage"), else the group's lobby with "Deltag" for its running
    /// call (the machine's `joinCallId`, so the lobby joins that call and no other).
    func joinCall(callId: Int, conversationId: Int) throws {
        try openCall(conversationId) { .lobby(conversationId: conversationId, activeCallId: callId) }
    }

    private func openCall(_ conversationId: Int, _ machine: () -> CallMachine) throws {
        if let c = controller {
            guard c.state.conversationId == conversationId else { throw CallRefusal.alreadyInCall }
            return c.unminimise()
        }
        guard let session = SessionStore.session() else { throw CallRefusal.signedOut }
        closePermissionSheet()
        Ringback.preload()
        let c = CallController(uuid: UUID(), machine: machine(), session: session, peer: Peer(name: "", avatar: nil))
        controller = c
        c.start()
    }

    // MARK: - The permission sheet (F13)

    private let sheetWindow = CallWindow(level: 3)
    /// Asked for while the app was not in front (a lock-screen answer): shown when it comes to the front.
    private var pendingSheet: (() -> Void)?
    /// The call the sheet is about; nil for a call that could not start, whose sheet outlives it.
    private var sheetOwner: UUID?

    /// Over everything, and over no call at all when the call could not start.
    func showPermissionSheet(_ device: Device, strings: CallStrings, owner: UUID?, retry: @escaping () -> Void) {
        closePermissionSheet()
        sheetOwner = owner
        let present = { [weak self] in
            guard let self else { return }
            let sheet = PermissionSheet(
                device: device, strings: strings,
                onRetry: { [weak self] in self?.closePermissionSheet(); retry() },
                onClose: { [weak self] in self?.closePermissionSheet() })
            self.sheetWindow.show(sheet)
        }
        if UIApplication.shared.applicationState == .active { present() } else { pendingSheet = present }
    }

    func showPendingSheet() {
        guard let p = pendingSheet else { return }
        pendingSheet = nil
        p()
    }

    private func closePermissionSheet() {
        pendingSheet = nil
        sheetOwner = nil
        sheetWindow.hide()
    }

    // MARK: - The controller

    func controllerDidClose(_ c: CallController) {
        guard controller === c else { return }
        controller = nil
        // No sheet stays up for a call that is gone.
        if sheetOwner == c.id { closePermissionSheet() }
        Ringback.release()
        if audioOwner == c.uuid { audioOwner = nil }
        JSBridge.shared.setCurrentCall(nil)
    }

    /// `answeredOutside`: answered on the lock screen or in CallKit's banner; JS opens the thread for it once,
    /// also when it starts after the call (a cold launch).
    func emit(callId: Int, conversationId: Int, state: String, answeredOutside: Bool) {
        let body: [String: Any] = ["callId": callId, "conversationId": conversationId, "state": state, "answeredOutside": answeredOutside]
        JSBridge.shared.setCurrentCall(state == "ended" ? nil : body)
        JSBridge.shared.send("callState", body)
    }

    /// A call that reached `active` ended: kept for `takeEndedCall` (a process that ends before JS starts
    /// still prompts next time), and JS hears of it now if it is up.
    func callEnded(_ c: EndedCall) {
        c.save(UserDefaults.standard)
        JSBridge.shared.send("callEnded", c.body)
    }

    func openConversation(_ id: Int) {
        JSBridge.shared.send("openConversation", ["conversationId": id])
    }
}

/// Why `startCall`/`joinCall` said no: the rejection's `code` in JS.
enum CallRefusal: String, Error {
    /// Another conversation has the live call.
    case alreadyInCall
    /// No stored session (signed out, or `calls` off).
    case signedOut
}

/// What the JS side reads and hears. The module's functions run on the JS thread and the calls on the
/// main thread, so this is locked.
final class JSBridge: @unchecked Sendable {
    static let shared = JSBridge()
    private let lock = NSLock()
    private var call: [String: Any]?
    private var voip: [String: Any]?
    private var emitter: ((String, [String: Any]) -> Void)?
    private weak var owner: AnyObject?

    var currentCall: [String: Any]? { lock.lock(); defer { lock.unlock() }; return call }
    var voipToken: [String: Any]? { lock.lock(); defer { lock.unlock() }; return voip }

    /// The module that sends events; a module going away clears only its own.
    func setEmitter(_ owner: AnyObject, _ e: @escaping (String, [String: Any]) -> Void) {
        lock.lock(); self.owner = owner; emitter = e; lock.unlock()
    }

    func clearEmitter(_ owner: AnyObject) {
        lock.lock()
        if self.owner === owner { self.owner = nil; emitter = nil }
        lock.unlock()
    }
    func setCurrentCall(_ c: [String: Any]?) { lock.lock(); call = c; lock.unlock() }

    func setVoipToken(_ v: [String: Any]?) {
        lock.lock(); voip = v; lock.unlock()
        if let v { send("voipToken", v) }
    }

    /// Only while JS is up; `currentCall`/`currentVoipToken` cover a cold start.
    func send(_ name: String, _ body: [String: Any]) {
        lock.lock(); let e = emitter; lock.unlock()
        e?(name, body)
    }
}

/// The `ThetaCallsResources` bundle: sounds, the CallKit icon and the native strings (R4).
enum CallResources {
    private final class Token {}

    static let bundle: Bundle = {
        for b in [Bundle.main, Bundle(for: Token.self)] {
            if let url = b.url(forResource: "ThetaCallsResources", withExtension: "bundle"), let r = Bundle(url: url) { return r }
        }
        return Bundle.main
    }()

    static func url(_ name: String, _ ext: String, subdirectory: String? = nil) -> URL? {
        bundle.url(forResource: name, withExtension: ext)
            ?? subdirectory.flatMap { bundle.url(forResource: name, withExtension: ext, subdirectory: $0) }
    }

    private static let json: Data = url("CallStrings", "json").flatMap { try? Data(contentsOf: $0) } ?? Data("{}".utf8)

    static func strings(locale: String) -> CallStrings { CallStrings(json: json, locale: locale) }
}
