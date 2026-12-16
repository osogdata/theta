import Foundation
// The pod's module is LiveKitClient; SwiftPM's (R5's fallback) is LiveKit.
#if canImport(LiveKitClient)
import LiveKitClient
#else
import LiveKit
#endif

/// Reads the call's WebRTC stats every 5 s while the room is up (spec §10, the web's `StatsSampler`):
/// the local tracks' and the remote tracks' `statistics`, which LiveKit refreshes each second once a
/// track reports them. `summary` is what `.api(.stats)` posts when we leave.
@MainActor
final class StatsSampler {
    private weak var room: Room?
    private var timer: Timer?
    private var samples: [StatsSummary.Sample] = []
    private var reporting = Set<ObjectIdentifier>()

    var summary: StatsSummary { StatsSummary(samples: samples) }

    /// A new room starts a new summary: a group call that dropped to its lobby and joined again reports
    /// only the new connection.
    func start(_ room: Room) {
        stop()
        samples = []
        reporting = []
        self.room = room
        timer = Timer.scheduledTimer(withTimeInterval: 5, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated { self?.sample() }
        }
    }

    /// Keeps the samples: the summary is sent after the leave.
    func stop() {
        timer?.invalidate()
        timer = nil
        room = nil
    }

    private func sample() {
        guard let room else { return }
        let tracks = room.localParticipant.trackPublications.values.compactMap(\.track)
            + room.remoteParticipants.values.flatMap { $0.trackPublications.values.compactMap(\.track) }
        for t in tracks where !reporting.contains(ObjectIdentifier(t)) {
            reporting.insert(ObjectIdentifier(t))
            Task { await t.set(reportStatistics: true) }
        }
        if let s = Self.reading(tracks.compactMap(\.statistics)) { samples.append(s) }
    }

    /// One sample from every track's statistics, each stat counted once (by id).
    private static func reading(_ all: [TrackStatistics]) -> StatsSummary.Sample? {
        var inbound: [String: InboundRtpStreamStatistics] = [:]
        var outbound: [String: OutboundRtpStreamStatistics] = [:]
        var remoteInbound: [String: RemoteInboundRtpStreamStatistics] = [:]
        var pairs: [String: IceCandidatePairStatistics] = [:]
        var locals: [String: LocalIceCandidateStatistics] = [:]
        var transport: TransportStatistics?
        for s in all {
            for x in s.inboundRtpStream { inbound[x.id] = x }
            for x in s.outboundRtpStream { outbound[x.id] = x }
            for x in s.remoteInboundRtpStream { remoteInbound[x.id] = x }
            for x in s.iceCandidatePair { pairs[x.id] = x }
            if let l = s.localIceCandidate { locals[l.id] = l }
            if let t = s.transportStats { transport = t }
        }
        guard !(inbound.isEmpty && outbound.isEmpty && pairs.isEmpty) else { return nil }
        let pair = transport?.selectedCandidatePairId.flatMap { pairs[$0] } ?? pairs.values.first { $0.nominated == true }
        let local = pair?.localCandidateId.flatMap { locals[$0] } ?? locals.values.first
        let candidate = local.flatMap { $0.candidateType == .relay ? "relay" : $0.`protocol` }
        let int = { (v: Int64?) in Int(truncatingIfNeeded: v ?? 0) }
        let uint = { (v: UInt64?) in Int(truncatingIfNeeded: v ?? 0) }
        return StatsSummary.Sample(
            rttMs: pair?.currentRoundTripTime.map { $0 * 1000 },
            jitterMs: remoteInbound.values.compactMap(\.jitter).max().map { $0 * 1000 },
            lostIn: inbound.values.reduce(0) { $0 + int($1.packetsLost) },
            recvIn: inbound.values.reduce(0) { $0 + uint($1.packetsReceived) },
            lostOut: remoteInbound.values.reduce(0) { $0 + int($1.packetsLost) },
            sentOut: outbound.values.reduce(0) { $0 + uint($1.packetsSent) },
            candidate: candidate)
    }
}
