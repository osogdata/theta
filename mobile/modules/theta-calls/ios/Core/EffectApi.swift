import Foundation

// The half of the glue that needs no iOS: which request an `.api` effect is, which `Event` its
// answer feeds back, and what CallKit shows for a ring.

extension CallMachine {
    /// The request for `api`; nil for `.stats` (built from the sampler, Task 5) and for a call with no id yet.
    func endpoint(for api: ApiCall, deviceId: String, ifChanged: String?, idempotencyKey: String) -> CallApi.Endpoint? {
        if case let .create(ring) = api {
            return .create(conversationId: state.conversationId, media: state.media, ring: ring, idempotencyKey: idempotencyKey)
        }
        if case .join = api, let id = joinCallId ?? state.callId { return .join(callId: id) }
        guard let id = state.callId else { return nil }
        switch api {
        case .answer: return .answer(callId: id, deviceId: deviceId)
        case .decline: return .decline(callId: id, deviceId: deviceId)
        case .cancel: return .cancel(callId: id)
        case .get: return .get(callId: id, ifChanged: ifChanged, deviceId: deviceId)
        case .create, .join, .stats: return nil
        }
    }
}

extension ApiCall {
    /// What a create, join or answer feeds back.
    func event(_ o: CallApi.Outcome<CallJoin>) -> Event {
        switch o {
        case let .ok(join, _): return self == .answer ? .answered(join) : .created(join)
        case let .problem(p, _): return .apiFailed(self, p)
        case .unchanged, .unauthorized, .transport: return .apiFailed(self, nil)
        }
    }

    /// What a poll feeds back: anything but a call polls again.
    static func polled(_ o: CallApi.Outcome<Call>) -> Event {
        if case let .ok(call, _) = o { return .polled(call) }
        return .apiFailed(.get, nil)
    }
}

extension RingPayload {
    /// CallKit's handle: the caller's user id, or `group-<conversationId>`.
    var callKitHandle: String { isGroup ? "group-\(conversationId)" : String(caller.id) }
    /// The caller, or the group's name when it has one (R12: always a name).
    var callKitName: String {
        if isGroup, let name = group?.name, !name.isEmpty { return name }
        return caller.name
    }
    /// A group call is a video call.
    var callKitVideo: Bool { isGroup || media == .video }
}
