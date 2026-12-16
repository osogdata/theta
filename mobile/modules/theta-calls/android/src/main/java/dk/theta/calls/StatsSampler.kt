package dk.theta.calls

import android.os.Handler
import android.os.Looper
import android.util.Log
import dk.theta.calls.core.CallConstants
import dk.theta.calls.core.StatsSummary
import io.livekit.android.room.Room
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import livekit.org.webrtc.RTCStats
import livekit.org.webrtc.RTCStatsReport

/**
 * Reads the call's WebRTC stats every `STATS_INTERVAL` while the room is up (spec §10, the web's and iOS's
 * `StatsSampler`): the subscriber's and the publisher's peer connection. `summary` is what `Api(Stats)` posts
 * when we leave (A22). Main thread only; the stats are fetched on a thread of their own (LiveKit blocks on them).
 */
class StatsSampler {
    private val main = Handler(Looper.getMainLooper())
    private var room: Room? = null
    private val samples = mutableListOf<StatsSummary.Sample>()
    /**
     * Bumped by start and stop: a reading of an earlier room is dropped, and a queued one never touches it (the
     * executor reads it, Fable #7). Callers stop the sampler before the room is released.
     */
    @Volatile private var generation = 0
    private val tick = object : Runnable {
        override fun run() {
            sample()
            main.postDelayed(this, INTERVAL_MS)
        }
    }

    val summary: StatsSummary get() = StatsSummary(samples.toList())

    /** A new room starts a new summary (iOS A-m4: no samples carry over between calls). */
    fun start(room: Room) {
        stop()
        samples.clear()
        this.room = room
        main.postDelayed(tick, INTERVAL_MS)
    }

    /** Keeps the samples: the summary is sent after the leave. */
    fun stop() {
        main.removeCallbacks(tick)
        room = null
        generation++
    }

    private fun sample() {
        val r = room ?: return
        val gen = generation
        executor.execute {
            // Stopped since (its room may be released): not touched.
            if (gen != generation) return@execute
            val reports = arrayOfNulls<RTCStatsReport>(2)
            val latch = CountDownLatch(2)
            try {
                r.getSubscriberRTCStats { reports[0] = it; latch.countDown() }
                r.getPublisherRTCStats { reports[1] = it; latch.countDown() }
                latch.await(2, TimeUnit.SECONDS)
            } catch (e: Exception) {
                Log.w(TAG, "stats: ${e.javaClass.simpleName}")
                return@execute
            }
            val s = reading(reports[0], reports[1]) ?: return@execute
            main.post { if (gen == generation) samples += s }
        }
    }

    private companion object {
        const val TAG = "ThetaCalls"
        val INTERVAL_MS = (CallConstants.STATS_INTERVAL * 1000).toLong()
        val executor = Executors.newSingleThreadExecutor { r -> Thread(r, "theta-calls-stats").apply { isDaemon = true } }

        /** One sample from both connections, as iOS: each stat counted once; the pair the transport selected, else a nominated one. */
        fun reading(subscriber: RTCStatsReport?, publisher: RTCStatsReport?): StatsSummary.Sample? {
            val sub = subscriber?.statsMap?.values.orEmpty()
            val pub = publisher?.statsMap?.values.orEmpty()
            val inbound = sub.filter { it.type == "inbound-rtp" }
            val outbound = pub.filter { it.type == "outbound-rtp" }
            val remoteInbound = pub.filter { it.type == "remote-inbound-rtp" }
            if (inbound.isEmpty() && outbound.isEmpty()) return null
            // The publisher's pair carries our media out; the subscriber's when we publish nothing.
            val (pair, all) = selectedPair(publisher) ?: selectedPair(subscriber) ?: (null to emptyMap())
            val local = pair?.members?.get("localCandidateId")?.let { all[it.toString()] }
            val candidate = local?.let { if (it.members["candidateType"] == "relay") "relay" else it.members["protocol"]?.toString() }
            return StatsSummary.Sample(
                rttMs = num(pair?.members?.get("currentRoundTripTime"))?.let { it * 1000 },
                jitterMs = remoteInbound.mapNotNull { num(it.members["jitter"]) }.maxOrNull()?.let { it * 1000 },
                lostIn = inbound.sumOf { long(it.members["packetsLost"]) },
                recvIn = inbound.sumOf { long(it.members["packetsReceived"]) },
                lostOut = remoteInbound.sumOf { long(it.members["packetsLost"]) },
                sentOut = outbound.sumOf { long(it.members["packetsSent"]) },
                candidate = candidate,
            )
        }

        private fun selectedPair(report: RTCStatsReport?): Pair<RTCStats, Map<String, RTCStats>>? {
            val all = report?.statsMap ?: return null
            val id = all.values.firstOrNull { it.type == "transport" }?.members?.get("selectedCandidatePairId")?.toString()
            val pair = id?.let { all[it] } ?: all.values.firstOrNull { it.type == "candidate-pair" && it.members["nominated"] == true }
            return pair?.let { it to all }
        }

        private fun num(v: Any?): Double? = (v as? Number)?.toDouble()

        private fun long(v: Any?): Long = (v as? Number)?.toLong() ?: 0L
    }
}
