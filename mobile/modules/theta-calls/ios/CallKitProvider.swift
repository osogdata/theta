import AVFoundation
import CallKit

/// CallKit: the provider (§6.3) and the call controller for our own requests. Every delegate method runs on the main queue (`setDelegate(_:queue: .main)`) and goes on to
/// `CallCenter`, which routes it by UUID to the current call only.
final class CallKitProvider: NSObject, CXProviderDelegate {
    let provider: CXProvider
    private let calls = CXCallController()

    override init() {
        let config = CXProviderConfiguration()
        config.supportsVideo = true
        config.maximumCallsPerCallGroup = 1
        config.supportedHandleTypes = [.generic]
        config.includesCallsInRecents = false // R3
        if let url = CallResources.url("CallKitIcon", "png") {
            config.iconTemplateImageData = try? Data(contentsOf: url)
        }
        provider = CXProvider(configuration: config)
        super.init()
        provider.setDelegate(self, queue: .main)
    }

    static func update(handle: String, name: String?, video: Bool) -> CXCallUpdate {
        let u = CXCallUpdate()
        u.remoteHandle = CXHandle(type: .generic, value: handle)
        u.localizedCallerName = name
        u.hasVideo = video
        u.supportsHolding = false
        u.supportsGrouping = false
        u.supportsUngrouping = false
        u.supportsDTMF = false
        return u
    }

    static func reason(_ end: CallKitEnd) -> CXCallEndedReason {
        switch end {
        case .remoteEnded: return .remoteEnded
        case .unanswered: return .unanswered
        case .answeredElsewhere: return .answeredElsewhere
        case .declinedElsewhere: return .declinedElsewhere
        case .failed: return .failed
        }
    }

    // MARK: - Telling CallKit

    /// `completion(nil)` once CallKit shows it.
    func reportIncoming(_ uuid: UUID, update: CXCallUpdate, completion: @escaping (Error?) -> Void) {
        provider.reportNewIncomingCall(with: uuid, update: update) { error in
            DispatchQueue.main.async { completion(error) }
        }
    }

    /// A remote or server-side end. A local end fulfils the person's `CXEndCallAction` instead.
    func reportEnded(_ uuid: UUID, _ end: CallKitEnd) {
        provider.reportCall(with: uuid, endedAt: nil, reason: Self.reason(end))
    }

    func reportUpdate(_ uuid: UUID, _ update: CXCallUpdate) {
        provider.reportCall(with: uuid, updated: update)
    }

    func reportOutgoingConnecting(_ uuid: UUID) {
        provider.reportOutgoingCall(with: uuid, startedConnectingAt: nil)
    }

    func reportOutgoingConnected(_ uuid: UUID) {
        provider.reportOutgoingCall(with: uuid, connectedAt: nil)
    }

    /// Asks CallKit for an action on one of our calls (start, end, mute); `failed` hears of a refusal.
    func request(_ action: CXCallAction, failed: @escaping () -> Void) {
        calls.request(CXTransaction(action: action)) { error in
            guard let error else { return }
            NSLog("[ThetaCalls] CallKit refused \(type(of: action)): \(error)")
            DispatchQueue.main.async { failed() }
        }
    }

    // MARK: - CXProviderDelegate (main queue)

    func providerDidReset(_ provider: CXProvider) {
        MainActor.assumeIsolated { CallCenter.shared.callKitReset() }
    }

    func provider(_ provider: CXProvider, perform action: CXAnswerCallAction) {
        MainActor.assumeIsolated { CallCenter.shared.perform(answer: action) }
    }

    func provider(_ provider: CXProvider, perform action: CXEndCallAction) {
        MainActor.assumeIsolated { CallCenter.shared.perform(end: action) }
    }

    func provider(_ provider: CXProvider, perform action: CXStartCallAction) {
        MainActor.assumeIsolated { CallCenter.shared.perform(start: action) }
    }

    func provider(_ provider: CXProvider, perform action: CXSetMutedCallAction) {
        MainActor.assumeIsolated { CallCenter.shared.perform(mute: action) }
    }

    func provider(_ provider: CXProvider, didActivate audioSession: AVAudioSession) {
        MainActor.assumeIsolated { CallCenter.shared.audioDidActivate() }
    }

    func provider(_ provider: CXProvider, didDeactivate audioSession: AVAudioSession) {
        MainActor.assumeIsolated { CallCenter.shared.audioDidDeactivate() }
    }
}
