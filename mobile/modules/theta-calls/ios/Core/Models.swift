import Foundation

/// The wire shapes of the call routes (backend/src/experiments/calls/schemas.ts).
/// Field names are the API's.

enum Wire {
    private static let fractional: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f
    }()
    private static let plain = ISO8601DateFormatter()

    /// ISO-8601, with or without fractional seconds.
    static func parseDate(_ s: String) -> Date? { fractional.date(from: s) ?? plain.date(from: s) }

    static var decoder: JSONDecoder {
        let d = JSONDecoder()
        d.dateDecodingStrategy = .custom { dec in
            let s = try dec.singleValueContainer().decode(String.self)
            guard let date = parseDate(s) else {
                throw DecodingError.dataCorrupted(.init(codingPath: dec.codingPath, debugDescription: "bad date \(s)"))
            }
            return date
        }
        return d
    }
}

enum Media: String, Codable, Equatable { case audio, video }

struct Participant: Codable, Equatable {
    let userId: Int
    let state: String
}

struct Viewer: Codable, Equatable {
    let state: String
    let answeredHere: Bool
}

struct Call: Codable, Equatable {
    enum Kind: String, Codable, Equatable { case direct, group }
    enum RingMode: String, Codable, Equatable { case ring, notify }
    enum State: String, Codable, Equatable { case ringing, active, ended }
    enum EndReason: String, Codable, Equatable { case completed, missed, declined, busy, cancelled, failed, unanswered }

    let id: Int
    let conversationId: Int
    let kind: Kind
    let media: Media
    let ringMode: RingMode
    let state: State
    let endReason: EndReason?
    let createdBy: Int?
    let createdAt: Date
    let answeredAt: Date?
    let endedAt: Date?
    let expiresAt: Date
    let participants: [Participant]
    let you: Viewer
    let autoMuteAt: Int
}

extension Call {
    /// As synthesized, except that an end reason this build does not know is nil: a server with a new
    /// reason must not turn every poll into a failed one.
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(Int.self, forKey: .id)
        conversationId = try c.decode(Int.self, forKey: .conversationId)
        kind = try c.decode(Kind.self, forKey: .kind)
        media = try c.decode(Media.self, forKey: .media)
        ringMode = try c.decode(RingMode.self, forKey: .ringMode)
        state = try c.decode(State.self, forKey: .state)
        endReason = (try? c.decodeIfPresent(String.self, forKey: .endReason)).flatMap { $0.flatMap(EndReason.init(rawValue:)) }
        createdBy = try c.decodeIfPresent(Int.self, forKey: .createdBy)
        createdAt = try c.decode(Date.self, forKey: .createdAt)
        answeredAt = try c.decodeIfPresent(Date.self, forKey: .answeredAt)
        endedAt = try c.decodeIfPresent(Date.self, forKey: .endedAt)
        expiresAt = try c.decode(Date.self, forKey: .expiresAt)
        participants = try c.decode([Participant].self, forKey: .participants)
        you = try c.decode(Viewer.self, forKey: .you)
        autoMuteAt = try c.decode(Int.self, forKey: .autoMuteAt)
    }
}

struct Connection: Codable, Equatable {
    let url: String
    let token: String
}

struct CallJoin: Codable, Equatable {
    let call: Call
    let connection: Connection?
}

struct Meta: Codable, Equatable {
    let state: String?
    let unchanged: Bool?
}

struct Envelope<T: Decodable>: Decodable {
    let data: T
    let meta: Meta
}

/// What the server says went wrong: `{error: {code, callId?}}`.
struct Problem: Codable, Equatable {
    let code: String
    let callId: Int?
}

struct ProblemEnvelope: Decodable {
    let error: Problem
}

/// A 204 body.
struct Empty: Decodable, Equatable {}

/// What a client reports when it leaves a call (`CallStatsSchema`). Every key is sent, null when unknown,
/// except `log`, which is left out when there is none.
struct CallStats: Encodable, Equatable {
    var rttMsP50: Double?
    var rttMsP95: Double?
    var jitterMsP95: Double?
    var lossInPct: Double?
    var lossOutPct: Double?
    var candidate: String?
    var platform = "ios"
    var appVersion: String?
    /// `EndCause`'s raw value.
    var endCause: String?
    var log: [CallLog.Entry]?

    init(rttMsP50: Double?, rttMsP95: Double?, jitterMsP95: Double?, lossInPct: Double?, lossOutPct: Double?, candidate: String?, appVersion: String?) {
        self.rttMsP50 = rttMsP50; self.rttMsP95 = rttMsP95; self.jitterMsP95 = jitterMsP95
        self.lossInPct = lossInPct; self.lossOutPct = lossOutPct; self.candidate = candidate; self.appVersion = appVersion
    }

    enum CodingKeys: String, CodingKey { case rttMsP50, rttMsP95, jitterMsP95, lossInPct, lossOutPct, candidate, platform, appVersion, endCause, log }

    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(rttMsP50, forKey: .rttMsP50)
        try c.encode(rttMsP95, forKey: .rttMsP95)
        try c.encode(jitterMsP95, forKey: .jitterMsP95)
        try c.encode(lossInPct, forKey: .lossInPct)
        try c.encode(lossOutPct, forKey: .lossOutPct)
        try c.encode(candidate, forKey: .candidate)
        try c.encode(platform, forKey: .platform)
        try c.encode(appVersion, forKey: .appVersion)
        try c.encode(endCause, forKey: .endCause)
        try c.encodeIfPresent(log, forKey: .log)
    }
}
