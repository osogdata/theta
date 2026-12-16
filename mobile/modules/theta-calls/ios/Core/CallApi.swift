import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

/// The call requests, built but not sent (the glue owns the URLSession).
struct CallApi {
    /// `.../api/v1`, no trailing slash.
    let base: URL
    let token: String
    let userAgent: String

    enum Endpoint {
        case create(conversationId: Int, media: Media, ring: Bool?, idempotencyKey: String)
        case get(callId: Int, ifChanged: String?, deviceId: String?)
        case answer(callId: Int, deviceId: String)
        case decline(callId: Int, deviceId: String)
        case cancel(callId: Int)
        case join(callId: Int)
        case stats(callId: Int, stats: CallStats)
        case conversation(id: Int)

        /// The log's `api:<name>:<status>`.
        var name: String {
            switch self {
            case .create: return "create"
            case .get: return "get"
            case .answer: return "answer"
            case .decline: return "decline"
            case .cancel: return "cancel"
            case .join: return "join"
            case .stats: return "stats"
            case .conversation: return "conversation"
            }
        }
    }

    enum Outcome<T> {
        case ok(T, state: String?)
        case unchanged
        case problem(Problem, status: Int)
        case unauthorized
        case transport
    }

    func request(_ e: Endpoint) -> URLRequest {
        var path: String
        var method = "POST"
        var query: [URLQueryItem] = []
        var body: Data?
        var extra: [String: String] = [:]
        let enc = JSONEncoder()
        enc.outputFormatting = .sortedKeys
        struct Create: Encodable { let media: Media; let ring: Bool? }
        struct Device: Encodable { let deviceId: String }

        switch e {
        case let .create(id, media, ring, key):
            path = "/conversations/\(id)/calls"
            body = try? enc.encode(Create(media: media, ring: ring))
            extra["Idempotency-Key"] = key
        case let .get(id, ifChanged, deviceId):
            path = "/calls/\(id)"; method = "GET"
            if let ifChanged { query.append(.init(name: "ifChanged", value: ifChanged)) }
            if let deviceId { query.append(.init(name: "deviceId", value: deviceId)) }
        case let .answer(id, deviceId):
            path = "/calls/\(id)/answer"; body = try? enc.encode(Device(deviceId: deviceId))
        case let .decline(id, deviceId):
            path = "/calls/\(id)/decline"; body = try? enc.encode(Device(deviceId: deviceId))
        case let .cancel(id): path = "/calls/\(id)/cancel"
        case let .join(id): path = "/calls/\(id)/join"
        case let .stats(id, stats):
            path = "/calls/\(id)/stats"; body = try? enc.encode(stats)
        case let .conversation(id):
            path = "/conversations/\(id)"; method = "GET"
        }

        var c = URLComponents(string: base.absoluteString + path)!
        if !query.isEmpty { c.queryItems = query }
        var r = URLRequest(url: c.url!)
        r.httpMethod = method
        r.httpBody = body
        r.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        r.setValue("application/json", forHTTPHeaderField: "Accept")
        r.setValue("theta-mobile/1", forHTTPHeaderField: "X-Theta-Client")
        r.setValue(userAgent, forHTTPHeaderField: "User-Agent")
        if body != nil { r.setValue("application/json", forHTTPHeaderField: "Content-Type") }
        for (k, v) in extra { r.setValue(v, forHTTPHeaderField: k) }
        return r
    }

    private struct Probe<T: Decodable>: Decodable {
        let data: T?
        let meta: Meta?
    }

    static func decode<T: Decodable>(_ status: Int, _ body: Data) -> Outcome<T> {
        if status == 401 { return .unauthorized }
        if status == 204, let empty = Empty() as? T { return .ok(empty, state: nil) }
        let d = Wire.decoder
        if status >= 400 {
            guard let p = try? d.decode(ProblemEnvelope.self, from: body) else { return .transport }
            return .problem(p.error, status: status)
        }
        guard let probe = try? d.decode(Probe<T>.self, from: body) else { return .transport }
        if probe.meta?.unchanged == true { return .unchanged }
        guard let data = probe.data else { return .transport }
        return .ok(data, state: probe.meta?.state)
    }
}
