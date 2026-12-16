// Ported from ios/Core/GridLayout.swift at 6dac27d9e, with Android's metrics (appendix §3.10, §4.6). iOS's
// avatarSize and its sheet pivot, snap and height are not Android's: a fixed AVATAR_SIZE, and the M3 sheet's own.
package dk.theta.calls.core

import dk.theta.calls.core.Geometry.Rect
import dk.theta.calls.core.PipGeometry.PipState
import kotlin.math.max
import kotlin.math.min

/** The group call's pure rules (spec §7), as the web's gridLayout.ts and Lobby.tsx; sizes in dp. */
object GridLayout {
    /** Times are epoch ms. */
    data class Remote(val userId: Long, val joinedAt: Long, val lastSpokeAt: Long?)

    data class Tiles(val grid: List<Remote>, val overflow: List<Remote>)

    /** Signal's SmallPortrait tile avatar: one size, whatever the tile (spec §7.3). */
    const val AVATAR_SIZE = 112

    /** In join order: who joined first, ties in the order given. */
    private fun byJoin(r: List<Remote>) = r.withIndex().sortedWith(compareBy({ it.value.joinedAt }, { it.index })).map { it.value }

    /**
     * The [max] who spoke last (never: last; ties: who joined first) get tiles, shown in join order;
     * the rest go in the overflow strip, in join order.
     */
    fun pickTiles(r: List<Remote>, max: Int = 6): Tiles {
        val joined = byJoin(r)
        val ranked = joined.withIndex().sortedWith { a, b ->
            val x = a.value.lastSpokeAt
            val y = b.value.lastSpokeAt
            when {
                x != null && y != null && x != y -> y.compareTo(x)
                x != null && y == null -> -1
                x == null && y != null -> 1
                else -> a.index.compareTo(b.index)
            }
        }
        val top = ranked.take(max(0, max)).map { it.value.userId }.toSet()
        return Tiles(joined.filter { it.userId in top }, joined.filter { it.userId !in top })
    }

    /** The speaker page: who spoke last; while nobody has, who joined first. */
    fun speaker(r: List<Remote>): Remote? =
        r.filter { it.lastSpokeAt != null }.maxByOrNull { it.lastSpokeAt!! } ?: byJoin(r).firstOrNull()

    /** "Ringer til …": who the server says is still rung (not who declined or is busy); null before it has said. */
    fun rung(participants: List<Participant>?): List<Long>? =
        participants?.filter { it.state == "ringing" || it.state == "invited" }?.map { it.userId }

    /** Tiles per row, two at most; two are stacked; a lone tile in its row is full width. */
    fun gridShape(n: Int): List<Int> {
        if (n == 2) return listOf(1, 1)
        return (n downTo 1 step 2).map { min(2, it) }
    }

    data class Metrics(val padding: Int, val gap: Int, val radius: Int)

    /** One tile is full bleed; more are padded 16, 12 apart, rounded 32. */
    fun gridMetrics(count: Int): Metrics = if (count <= 1) Metrics(0, 0, 0) else Metrics(16, 12, 32)

    /** Each tile's place in a [width] × [height] area: `gridShape` rows of equal height, partial rows stretched. */
    fun frames(count: Int, width: Double, height: Double): List<Rect> {
        val rows = gridShape(count)
        if (rows.isEmpty()) return emptyList()
        val m = gridMetrics(count)
        val p = m.padding.toDouble()
        val g = m.gap.toDouble()
        val h = max(0.0, (height - 2 * p - g * (rows.size - 1)) / rows.size)
        return rows.withIndex().flatMap { (r, cols) ->
            val w = max(0.0, (width - 2 * p - g * (cols - 1)) / cols)
            (0 until cols).map { c -> Rect(p + c * (w + g), p + r * (h + g), w, h) }
        }
    }

    data class Overflow(val cell: Int, val avatar: Int, val spacing: Int, val inset: Int, val radius: Int)

    /** The strip past the grid's six: square cells, compact or medium window. */
    fun overflowMetrics(compact: Boolean): Overflow =
        if (compact) Overflow(cell = 96, avatar = 48, spacing = 10, inset = 16, radius = 24) else Overflow(116, 56, 12, 24, 24)

    /** Your own picture: full screen with nobody else (null); MINI on the speaker page or with many remotes; else SMALL. */
    fun selfPipState(remotes: Int, speakerPage: Boolean, compact: Boolean): PipState? {
        if (remotes == 0) return null
        if (speakerPage || remotes >= (if (compact) 5 else 9)) return PipState.MINI
        return PipState.SMALL
    }

    /**
     * Only a publication without a track waits: someone who publishes nothing (mic and camera off) has
     * media, and never gets "Kan ikke modtage lyd og video fra …" (the web's group bug).
     */
    fun hasMedia(publications: Int, withTrack: Int): Boolean = publications == 0 || withTrack > 0

    /** A `CallStrings` key and its names. */
    data class Status(val key: String, val names: List<String>)

    /**
     * The lobby's status line: who is in the call (a running one), else the starter's line until the
     * names are known (never an empty list); else who will be rung, or notified when the bell is off or
     * the group is too big.
     */
    fun lobbyStatus(
        ringOn: Boolean,
        members: List<String>,
        memberCount: Int,
        inCall: List<String>,
        running: Boolean = false,
        starter: String? = null,
    ): Status {
        if (inCall.isNotEmpty()) return Status("inCall", inCall)
        if (running) return Status("someoneStarted", listOf(starter ?: ""))
        if (!ringOn || memberCount > CallConstants.GROUP_RING_MAX_MEMBERS) return Status("notified", members)
        return Status("ringingAll", members)
    }

    enum class Bell { HIDDEN, DISABLED, ON, OFF }

    /** Hidden while a call is running (Deltag joins it); drawn disabled above eight members. */
    fun bell(ringOn: Boolean, memberCount: Int, running: Boolean): Bell = when {
        running -> Bell.HIDDEN
        memberCount > CallConstants.GROUP_RING_MAX_MEMBERS -> Bell.DISABLED
        ringOn -> Bell.ON
        else -> Bell.OFF
    }

    /** The create's `ring` field: null for a join, false (notify) above eight members or with the bell off. */
    fun ring(ringOn: Boolean, memberCount: Int, running: Boolean): Boolean? {
        if (running) return null
        return ringOn && memberCount <= CallConstants.GROUP_RING_MAX_MEMBERS
    }

    enum class StartButton { START, JOIN, FULL }

    /** "Start opkald", "Deltag", or "Opkaldet er fuldt" at 16 joined or once the server said `callFull`. */
    fun startButton(running: Boolean, joinedCount: Int, refusedFull: Boolean): StartButton = when {
        refusedFull || (running && joinedCount >= CallConstants.CALL_MAX_PARTICIPANTS) -> StartButton.FULL
        running -> StartButton.JOIN
        else -> StartButton.START
    }
}

/** The participants sheet's drag (appendix §3.2): `p` 0 at the controls' peek, 1 fully open; linear, not timed. */
object SheetMotion {
    fun controlsAlpha(p: Float): Float = 1f - p.coerceIn(0f, 1f)

    fun infoAlpha(p: Float): Float = p.coerceIn(0f, 1f)
}
