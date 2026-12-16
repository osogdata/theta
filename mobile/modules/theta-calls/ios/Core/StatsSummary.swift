import Foundation

/// The call's quality, summed up for `POST /calls/{id}/stats` when we leave (spec §10), as the web's
/// `StatsSampler.summary()`: nearest-rank percentiles, loss from the last sample (the counters are
/// cumulative), the last candidate named.
struct StatsSummary {
    /// One 5 s reading. `candidate` is the local candidate's type when it is `relay`, else its protocol.
    struct Sample: Equatable {
        var rttMs: Double?
        var jitterMs: Double?
        var lostIn: Int
        var recvIn: Int
        var lostOut: Int
        var sentOut: Int
        var candidate: String?
    }

    let samples: [Sample]

    init(samples: [Sample]) { self.samples = samples }

    func stats(appVersion: String?) -> CallStats {
        let last = samples.last
        let candidate = samples.last(where: { $0.candidate != nil })?.candidate.map { c in
            c == "relay" ? "relay-tls" : c == "tcp" ? "tcp" : "udp"
        }
        return CallStats(
            rttMsP50: Self.ms(Self.percentile(samples.compactMap(\.rttMs), 0.5)),
            rttMsP95: Self.ms(Self.percentile(samples.compactMap(\.rttMs), 0.95)),
            jitterMsP95: Self.ms(Self.percentile(samples.compactMap(\.jitterMs), 0.95)),
            lossInPct: last.flatMap { Self.pct($0.lostIn, $0.lostIn + $0.recvIn) },
            // The remote received sent − lost: lost / (lost + received) is lost / sent.
            lossOutPct: last.flatMap { Self.pct($0.lostOut, $0.sentOut) },
            candidate: candidate,
            appVersion: appVersion)
    }

    /// Nearest rank: the smallest value with at least `p` of the values at or under it.
    static func percentile(_ xs: [Double], _ p: Double) -> Double? {
        guard !xs.isEmpty else { return nil }
        let sorted = xs.sorted()
        return sorted[max(0, Int((p * Double(sorted.count)).rounded(.up)) - 1)]
    }

    /// Whole ms; the route takes 0…60 000.
    private static func ms(_ v: Double?) -> Double? { v.map { min(60_000, $0.rounded()) } }

    /// One decimal, at most 100; nil with nothing counted.
    private static func pct(_ lost: Int, _ total: Int) -> Double? {
        guard total > 0 else { return nil }
        return min(100, (Double(lost) / Double(total) * 1000).rounded() / 10)
    }
}
