import XCTest
@testable import ThetaCallsCore

private func sample(rtt: Double? = nil, jitter: Double? = nil, lostIn: Int = 0, recvIn: Int = 0, lostOut: Int = 0,
                    sentOut: Int = 0, candidate: String? = nil) -> StatsSummary.Sample {
    StatsSummary.Sample(rttMs: rtt, jitterMs: jitter, lostIn: lostIn, recvIn: recvIn, lostOut: lostOut,
                        sentOut: sentOut, candidate: candidate)
}

final class StatsSummaryTests: XCTestCase {
    func testP50AndP95ByNearestRank() {
        // Out of order on purpose: the percentiles sort.
        let rtts: [Double] = [100, 10, 90, 20, 80, 30, 70, 40, 60, 50]
        let s = StatsSummary(samples: rtts.map { sample(rtt: $0, jitter: $0) }).stats(appVersion: "1.0.12")
        XCTAssertEqual(s.rttMsP50, 50)
        XCTAssertEqual(s.rttMsP95, 100)
        XCTAssertEqual(s.jitterMsP95, 100)
        XCTAssertEqual(s.appVersion, "1.0.12")
        XCTAssertEqual(s.platform, "ios")
    }

    func testLossIsLostOverLostPlusReceivedFromTheLastSample() {
        // The counters are cumulative: the last sample's totals are the call's.
        let s = StatsSummary(samples: [
            sample(lostIn: 50, recvIn: 50, lostOut: 50, sentOut: 100),
            sample(lostIn: 1, recvIn: 99, lostOut: 3, sentOut: 200),
        ]).stats(appVersion: nil)
        XCTAssertEqual(s.lossInPct, 1)
        XCTAssertEqual(s.lossOutPct, 1.5)
    }

    func testRelayIsRelayTls() {
        XCTAssertEqual(StatsSummary(samples: [sample(candidate: "relay")]).stats(appVersion: nil).candidate, "relay-tls")
        XCTAssertEqual(StatsSummary(samples: [sample(candidate: "tcp")]).stats(appVersion: nil).candidate, "tcp")
        XCTAssertEqual(StatsSummary(samples: [sample(candidate: "udp")]).stats(appVersion: nil).candidate, "udp")
        // The last sample that names one wins.
        XCTAssertEqual(StatsSummary(samples: [sample(candidate: "relay"), sample()]).stats(appVersion: nil).candidate, "relay-tls")
    }

    func testNoSamplesGivesNulls() {
        let s = StatsSummary(samples: []).stats(appVersion: nil)
        XCTAssertEqual(s, CallStats(rttMsP50: nil, rttMsP95: nil, jitterMsP95: nil, lossInPct: nil, lossOutPct: nil,
                                    candidate: nil, appVersion: nil))
        XCTAssertEqual(s.platform, "ios")
    }

    func testRoundsAndCapsLikeTheWeb() {
        let s = StatsSummary(samples: [sample(rtt: 70_000.4), sample(rtt: 12.6)]).stats(appVersion: nil)
        XCTAssertEqual(s.rttMsP50, 13)
        XCTAssertEqual(s.rttMsP95, 60_000)
    }
}
