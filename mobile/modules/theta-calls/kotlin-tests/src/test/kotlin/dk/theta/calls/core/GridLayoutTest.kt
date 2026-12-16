package dk.theta.calls.core

import dk.theta.calls.core.Geometry.Rect
import dk.theta.calls.core.PipGeometry.PipState
import kotlin.random.Random
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

private const val T0 = 1_800_000_000_000L

/** Remote [id], joined [id] seconds in, last spoke at [spoke] seconds (null: never). Ids are 15-digit public ids. */
private fun r(id: Int, spoke: Double? = null) =
    GridLayout.Remote(BASE + id, T0 + id * 1000L, spoke?.let { T0 + (it * 1000).toLong() })

private const val BASE = 482_915_736_104_800L

private fun ids(rs: List<GridLayout.Remote>) = rs.map { (it.userId - BASE).toInt() }

class GridLayoutTest {
    @Test
    fun shapesForOneToSix() {
        assertEquals(emptyList(), GridLayout.gridShape(0))
        assertEquals(listOf(1), GridLayout.gridShape(1))
        assertEquals(listOf(1, 1), GridLayout.gridShape(2))
        assertEquals(listOf(2, 1), GridLayout.gridShape(3))
        assertEquals(listOf(2, 2), GridLayout.gridShape(4))
        assertEquals(listOf(2, 2, 1), GridLayout.gridShape(5))
        assertEquals(listOf(2, 2, 2), GridLayout.gridShape(6))
    }

    @Test
    fun pickTilesKeepsSixLatestSpeakersInJoinOrder() {
        // Eight people; 2 and 5 never spoke, the others did, 8 most recently.
        val all = listOf(r(1, 10.0), r(2), r(3, 30.0), r(4, 40.0), r(5), r(6, 60.0), r(7, 70.0), r(8, 80.0))
        val t = GridLayout.pickTiles(all.shuffled(Random(7)))
        assertEquals(listOf(1, 3, 4, 6, 7, 8), ids(t.grid), "the six latest speakers, in join order")
        assertEquals(listOf(2, 5), ids(t.overflow), "the rest, in join order")
    }

    @Test
    fun neverSpokeTiesGoByJoinOrder() {
        val t = GridLayout.pickTiles((1..8).map { r(it) })
        assertEquals(listOf(1, 2, 3, 4, 5, 6), ids(t.grid))
        assertEquals(listOf(7, 8), ids(t.overflow))
    }

    @Test
    fun fifteenRemotesGiveSixAndNine() {
        val t = GridLayout.pickTiles((1..15).map { r(it, it.toDouble()) })
        assertEquals(6, t.grid.size)
        assertEquals(9, t.overflow.size)
        assertEquals(listOf(10, 11, 12, 13, 14, 15), ids(t.grid))
    }

    /** The web's group bug: a peer who joined with mic and camera off publishes nothing, and has media. */
    @Test
    fun hasMediaOnlyWaitsForAPublicationWithoutATrack() {
        assertTrue(GridLayout.hasMedia(publications = 0, withTrack = 0), "publishes nothing: nothing to wait for")
        assertFalse(GridLayout.hasMedia(publications = 2, withTrack = 0))
        assertTrue(GridLayout.hasMedia(publications = 2, withTrack = 1))
    }

    @Test
    fun lobbyStatusRingsAllUpToEight() {
        val s = GridLayout.lobbyStatus(ringOn = true, members = listOf("Anna", "Bo"), memberCount = 8, inCall = emptyList())
        assertEquals("ringingAll", s.key)
        assertEquals(listOf("Anna", "Bo"), s.names)
        assertEquals("notified", GridLayout.lobbyStatus(ringOn = false, members = listOf("Anna"), memberCount = 3, inCall = emptyList()).key)
    }

    @Test
    fun lobbyStatusNotifiesAboveEight() {
        val s = GridLayout.lobbyStatus(ringOn = true, members = listOf("Anna", "Bo"), memberCount = 9, inCall = emptyList())
        assertEquals("notified", s.key)
        assertEquals(listOf("Anna", "Bo"), s.names)
    }

    @Test
    fun lobbyStatusInCallWins() {
        val s = GridLayout.lobbyStatus(
            ringOn = true, members = listOf("Anna", "Bo", "Cai"), memberCount = 4, inCall = listOf("Cai"), running = true, starter = "Bo",
        )
        assertEquals("inCall", s.key)
        assertEquals(listOf("Cai"), s.names)
    }

    /** A running call never shows an empty name list: until the names load, the starter's line. */
    @Test
    fun lobbyStatusRunningWithoutNamesIsTheStartersLine() {
        val s = GridLayout.lobbyStatus(ringOn = true, members = listOf("Anna", "Bo"), memberCount = 3, inCall = emptyList(), running = true, starter = "Bo")
        assertEquals("someoneStarted", s.key)
        assertEquals(listOf("Bo"), s.names)
    }

    @Test
    fun bellAndRingField() {
        assertEquals(GridLayout.Bell.ON, GridLayout.bell(ringOn = true, memberCount = 8, running = false))
        assertEquals(GridLayout.Bell.OFF, GridLayout.bell(ringOn = false, memberCount = 8, running = false))
        assertEquals(GridLayout.Bell.DISABLED, GridLayout.bell(ringOn = true, memberCount = 9, running = false))
        assertEquals(GridLayout.Bell.HIDDEN, GridLayout.bell(ringOn = true, memberCount = 3, running = true))
        assertEquals(true, GridLayout.ring(ringOn = true, memberCount = 8, running = false))
        assertEquals(false, GridLayout.ring(ringOn = false, memberCount = 8, running = false))
        assertEquals(false, GridLayout.ring(ringOn = true, memberCount = 9, running = false), "too big: notify")
        assertNull(GridLayout.ring(ringOn = true, memberCount = 3, running = true), "a join sends no ring")
    }

    @Test
    fun startButtonLabel() {
        assertEquals(GridLayout.StartButton.START, GridLayout.startButton(running = false, joinedCount = 0, refusedFull = false))
        assertEquals(GridLayout.StartButton.JOIN, GridLayout.startButton(running = true, joinedCount = 15, refusedFull = false))
        assertEquals(GridLayout.StartButton.FULL, GridLayout.startButton(running = true, joinedCount = 16, refusedFull = false))
        assertEquals(GridLayout.StartButton.FULL, GridLayout.startButton(running = true, joinedCount = 3, refusedFull = true))
    }

    // Android (spec §7.3, appendix §3.10, §4.6)

    @Test
    fun singleTileIsFullBleed() {
        assertEquals(GridLayout.Metrics(padding = 0, gap = 0, radius = 0), GridLayout.gridMetrics(1))
        assertEquals(listOf(Rect(0.0, 0.0, 400.0, 600.0)), GridLayout.frames(1, 400.0, 600.0))
    }

    @Test
    fun manyTilesArePadded16Gap12Radius32() {
        for (n in 2..6) assertEquals(GridLayout.Metrics(padding = 16, gap = 12, radius = 32), GridLayout.gridMetrics(n))
        // Three: a row of two, then one stretched to the full width.
        assertEquals(
            listOf(Rect(16.0, 16.0, 178.0, 278.0), Rect(206.0, 16.0, 178.0, 278.0), Rect(16.0, 306.0, 368.0, 278.0)),
            GridLayout.frames(3, 400.0, 600.0),
        )
        assertEquals(GridLayout.AVATAR_SIZE, 112)
    }

    @Test
    fun overflowCompactIs96() {
        assertEquals(GridLayout.Overflow(cell = 96, avatar = 48, spacing = 10, inset = 16, radius = 24), GridLayout.overflowMetrics(compact = true))
        assertEquals(GridLayout.Overflow(cell = 116, avatar = 56, spacing = 12, inset = 24, radius = 24), GridLayout.overflowMetrics(compact = false))
    }

    @Test
    fun selfPipMiniAtFiveRemotes() {
        assertEquals(PipState.SMALL, GridLayout.selfPipState(remotes = 4, speakerPage = false, compact = true))
        assertEquals(PipState.MINI, GridLayout.selfPipState(remotes = 5, speakerPage = false, compact = true))
        assertEquals(PipState.SMALL, GridLayout.selfPipState(remotes = 8, speakerPage = false, compact = false))
        assertEquals(PipState.MINI, GridLayout.selfPipState(remotes = 9, speakerPage = false, compact = false))
    }

    @Test
    fun selfPipMiniOnSpeakerPage() {
        assertEquals(PipState.MINI, GridLayout.selfPipState(remotes = 2, speakerPage = true, compact = true))
    }

    @Test
    fun noRemotesIsFullScreenPreview() {
        assertNull(GridLayout.selfPipState(remotes = 0, speakerPage = false, compact = true))
        assertEquals(PipState.SMALL, GridLayout.selfPipState(remotes = 1, speakerPage = false, compact = true))
    }

    /** "Ringer til …" names only who is still rung; before the server has said (null), the group. */
    @Test
    fun ringingNamesOnlyWhoIsStillRung() {
        val ps = listOf(Participant(1, "joined"), Participant(2, "ringing"), Participant(3, "invited"), Participant(4, "declined"), Participant(5, "busy"))
        assertEquals(listOf(2L, 3L), GridLayout.rung(ps))
        assertEquals(emptyList(), GridLayout.rung(listOf(Participant(1, "joined"), Participant(4, "declined"))), "all declined: nobody, never them")
        assertNull(GridLayout.rung(null))
    }

    /** The speaker page: who spoke last; nobody spoke yet, who joined first. */
    @Test
    fun speakerIsWhoSpokeLast() {
        assertEquals(BASE + 3, GridLayout.speaker(listOf(r(1, 10.0), r(2), r(3, 30.0)))?.userId)
        assertEquals(BASE + 1, GridLayout.speaker(listOf(r(2), r(1)))?.userId)
        assertNull(GridLayout.speaker(emptyList()))
    }
}
