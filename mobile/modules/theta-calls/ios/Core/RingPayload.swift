import Foundation

/// The VoIP push (`CallRingPayload` in backend call-ring.ts), snake_case as sent.
struct RingPayload: Decodable, Equatable {
    struct Person: Decodable, Equatable {
        let id: Int
        let name: String
        let avatar: String?
    }
    struct Group: Decodable, Equatable {
        let name: String?
        let avatar: String?
        let memberCount: Int
        enum CodingKeys: String, CodingKey { case name, avatar, memberCount = "member_count" }
    }

    let type: String
    let callId: Int
    let conversationId: Int
    let media: Media
    let isGroup: Bool
    let caller: Person
    let group: Group?
    let expiresAt: Date

    enum CodingKeys: String, CodingKey {
        case type, media, caller, group
        case callId = "call_id", conversationId = "conversation_id", isGroup = "is_group", expiresAt = "expires_at"
    }
}

/// How CallKit is told a call is over when it was never answered.
enum CallKitEnd: Equatable { case remoteEnded, unanswered, answeredElsewhere, declinedElsewhere, failed }

/// Every VoIP push must report a call (PushKit): ring it, or report it and end it at once.
enum RingDecision: Equatable {
    case ring(RingPayload)
    case reportAndEnd(CallKitEnd)
}

extension RingPayload {
    static func decide(_ dict: [AnyHashable: Any], now: Date, hasSession: Bool, hasActiveCall: Bool) -> RingDecision {
        guard JSONSerialization.isValidJSONObject(dict),
              let data = try? JSONSerialization.data(withJSONObject: dict),
              let p = try? Wire.decoder.decode(RingPayload.self, from: data),
              p.type == "call_ring" else { return .reportAndEnd(.failed) }
        if !hasSession { return .reportAndEnd(.failed) }
        if p.expiresAt <= now { return .reportAndEnd(.unanswered) }
        if hasActiveCall { return .reportAndEnd(.unanswered) } // R8
        return .ring(p)
    }
}
