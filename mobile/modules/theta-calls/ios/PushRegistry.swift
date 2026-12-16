import PushKit

/// PushKit: this phone's VoIP token, and the ring pushes. Made after the CallKit provider (CallCenter.bootstrap);
/// its delegate runs on the main queue.
final class PushRegistry: NSObject, PKPushRegistryDelegate {
    private let registry = PKPushRegistry(queue: .main)

    override init() {
        super.init()
        registry.delegate = self
        registry.desiredPushTypes = [.voIP]
    }

    func pushRegistry(_ registry: PKPushRegistry, didUpdate pushCredentials: PKPushCredentials, for type: PKPushType) {
        guard type == .voIP else { return }
        let token = pushCredentials.token.map { String(format: "%02x", $0) }.joined()
        MainActor.assumeIsolated { CallCenter.shared.voipTokenChanged(token) }
    }

    func pushRegistry(_ registry: PKPushRegistry, didInvalidatePushTokenFor type: PKPushType) {
        guard type == .voIP else { return }
        MainActor.assumeIsolated { CallCenter.shared.voipTokenChanged(nil) }
    }

    func pushRegistry(_ registry: PKPushRegistry, didReceiveIncomingPushWith payload: PKPushPayload, for type: PKPushType, completion: @escaping () -> Void) {
        guard type == .voIP else { return completion() }
        let dict = payload.dictionaryPayload
        MainActor.assumeIsolated { CallCenter.shared.handleVoipPush(dict, completion: completion) }
    }
}
