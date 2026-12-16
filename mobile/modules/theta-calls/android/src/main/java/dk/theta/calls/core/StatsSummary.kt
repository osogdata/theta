// Ported from ios/Core/StatsSummary.swift at 6dac27d9e
package dk.theta.calls.core

import kotlin.math.ceil
import kotlin.math.roundToLong

/**
 * The call's quality, summed up for `POST /calls/{id}/stats` when we leave (spec §10), as the web's
 * `StatsSampler.summary()`: nearest-rank percentiles, loss from the last sample (the counters are
 * cumulative), the last candidate named. `platform` is "android".
 */
class StatsSummary(val samples: List<Sample>) {
    /** One 5 s reading. `candidate` is the local candidate's type when it is `relay`, else its protocol. */
    data class Sample(
        val rttMs: Double?,
        val jitterMs: Double?,
        val lostIn: Long,
        val recvIn: Long,
        val lostOut: Long,
        val sentOut: Long,
        val candidate: String?,
    )

    fun stats(appVersion: String?): CallStats {
        val last = samples.lastOrNull()
        val candidate = samples.lastOrNull { it.candidate != null }?.candidate?.let { c ->
            when (c) {
                "relay" -> "relay-tls"
                "tcp" -> "tcp"
                else -> "udp"
            }
        }
        return CallStats(
            rttMsP50 = ms(percentile(samples.mapNotNull { it.rttMs }, 0.5)),
            rttMsP95 = ms(percentile(samples.mapNotNull { it.rttMs }, 0.95)),
            jitterMsP95 = ms(percentile(samples.mapNotNull { it.jitterMs }, 0.95)),
            lossInPct = last?.let { pct(it.lostIn, it.lostIn + it.recvIn) },
            // The remote received sent − lost: lost / (lost + received) is lost / sent.
            lossOutPct = last?.let { pct(it.lostOut, it.sentOut) },
            candidate = candidate,
            appVersion = appVersion,
        )
    }

    companion object {
        /** Nearest rank: the smallest value with at least [p] of the values at or under it. */
        fun percentile(xs: List<Double>, p: Double): Double? {
            if (xs.isEmpty()) return null
            val sorted = xs.sorted()
            return sorted[maxOf(0, ceil(p * sorted.size).toInt() - 1)]
        }

        /** Whole ms (half away from zero, as Swift's `rounded()`); the route takes 0…60 000. */
        private fun ms(v: Double?): Double? = v?.let { minOf(60_000.0, roundHalfAway(it)) }

        /** One decimal, at most 100; null with nothing counted. */
        private fun pct(lost: Long, total: Long): Double? {
            if (total <= 0) return null
            return minOf(100.0, roundHalfAway(lost.toDouble() / total * 1000) / 10)
        }

        private fun roundHalfAway(x: Double): Double = if (x < 0) -(-x).roundToLong().toDouble() else x.roundToLong().toDouble()
    }
}
