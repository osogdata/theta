package dk.theta.calls.core

import kotlin.test.Test
import kotlin.test.assertEquals

private fun sample(
    rtt: Double? = null, jitter: Double? = null, lostIn: Long = 0, recvIn: Long = 0, lostOut: Long = 0,
    sentOut: Long = 0, candidate: String? = null,
) = StatsSummary.Sample(rttMs = rtt, jitterMs = jitter, lostIn = lostIn, recvIn = recvIn, lostOut = lostOut, sentOut = sentOut, candidate = candidate)

class StatsSummaryTest {
    @Test
    fun p50AndP95ByNearestRank() {
        // Out of order on purpose: the percentiles sort.
        val rtts = listOf(100.0, 10.0, 90.0, 20.0, 80.0, 30.0, 70.0, 40.0, 60.0, 50.0)
        val s = StatsSummary(rtts.map { sample(rtt = it, jitter = it) }).stats(appVersion = "1.0.12")
        assertEquals(50.0, s.rttMsP50)
        assertEquals(100.0, s.rttMsP95)
        assertEquals(100.0, s.jitterMsP95)
        assertEquals("1.0.12", s.appVersion)
        assertEquals("android", s.platform)
    }

    @Test
    fun lossIsLostOverLostPlusReceivedFromTheLastSample() {
        // The counters are cumulative: the last sample's totals are the call's.
        val s = StatsSummary(listOf(
            sample(lostIn = 50, recvIn = 50, lostOut = 50, sentOut = 100),
            sample(lostIn = 1, recvIn = 99, lostOut = 3, sentOut = 200),
        )).stats(appVersion = null)
        assertEquals(1.0, s.lossInPct)
        assertEquals(1.5, s.lossOutPct)
    }

    @Test
    fun relayIsRelayTls() {
        assertEquals("relay-tls", StatsSummary(listOf(sample(candidate = "relay"))).stats(null).candidate)
        assertEquals("tcp", StatsSummary(listOf(sample(candidate = "tcp"))).stats(null).candidate)
        assertEquals("udp", StatsSummary(listOf(sample(candidate = "udp"))).stats(null).candidate)
        // The last sample that names one wins.
        assertEquals("relay-tls", StatsSummary(listOf(sample(candidate = "relay"), sample())).stats(null).candidate)
    }

    @Test
    fun noSamplesGivesNulls() {
        val s = StatsSummary(emptyList()).stats(appVersion = null)
        assertEquals(CallStats(null, null, null, null, null, null, null), s)
        assertEquals("android", s.platform)
    }

    @Test
    fun roundsAndCapsLikeTheWeb() {
        val s = StatsSummary(listOf(sample(rtt = 70_000.4), sample(rtt = 12.6))).stats(appVersion = null)
        assertEquals(13.0, s.rttMsP50)
        assertEquals(60_000.0, s.rttMsP95)
    }
}
