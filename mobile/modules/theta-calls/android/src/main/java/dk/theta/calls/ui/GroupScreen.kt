@file:OptIn(ExperimentalMaterial3Api::class, androidx.compose.foundation.layout.ExperimentalLayoutApi::class)

package dk.theta.calls.ui

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.MutableTransitionState
import androidx.compose.animation.core.tween
import androidx.compose.animation.EnterTransition
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.statusBarsIgnoringVisibility
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.foundation.pager.VerticalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SheetValue
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.boundsInWindow
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import dk.theta.calls.CallController
import dk.theta.calls.DebugLine
import dk.theta.calls.R
import dk.theta.calls.RemotePeer
import dk.theta.calls.core.AudioRoute
import dk.theta.calls.core.AutoHide
import dk.theta.calls.core.CallConstants
import dk.theta.calls.core.CallLayout
import dk.theta.calls.core.Event
import dk.theta.calls.core.Geometry
import dk.theta.calls.core.GridLayout
import dk.theta.calls.core.Phase
import dk.theta.calls.core.PipGeometry
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** Every grid change (appendix §4.11): position, size, alpha, scale and radius, 350 ms on Material's standard curve. */
private fun <T> gridSpec() = tween<T>(CallConstants.GRID_ANIM_MS, easing = Standard)

/**
 * A group call from dialling (or answering) to its end (spec §7.2–7.4, appendix §3, §4): the header with ⓘ;
 * a vertical pager whose page 0 is the grid of the six latest speakers (`GridLayout`) and, with more than one
 * remote, page 1 the latest speaker, with a one-time hint; the overflow strip; the join and leave banners;
 * your own picture in the self-PiP (MINI on the speaker page or with many remotes; full screen alone). The
 * controls sheet opens to "Deltagere" (ⓘ or a drag), its cross-fade linear in the drag.
 */
@Composable
fun GroupScreen(c: CallController, actions: CallActions) {
    val s = c.state
    val strings = c.strings
    val over = s.phase == Phase.ENDING || s.phase == Phase.ENDED
    var picker by remember { mutableStateOf(false) }
    // A group's "video on" is anyone's camera in the room (its peers), not the 1:1's single remote track.
    val anyVideo = c.peers.any { it.video != null }
    val runs = AutoHide.runs(anyVideo, s.phase, controlsForced = picker)
    val mayHide by rememberUpdatedState(runs || over)
    val sheet = rememberControlsSheetState(hidden = over) { v -> v != SheetValue.Hidden || mayHide }
    val scope = rememberCoroutineScope()
    var poke by remember { mutableIntStateOf(0) }
    var topBarAt by remember { mutableStateOf<String?>(null) }
    val open = sheet.currentValue == SheetValue.Expanded || sheet.targetValue == SheetValue.Expanded
    // An open list keeps the call out of the system PiP (CallActivity); back closes it first.
    LaunchedEffect(open) { c.infoOpen = open }
    DisposableEffect(Unit) { onDispose { c.infoOpen = false } }
    BackHandler(open) { scope.launch { sheet.partialExpand() } }

    // Auto-hide, as 1:1: AUTO_HIDE after the controls settle (never while the list is open), restarted by a poke.
    LaunchedEffect(runs, sheet.currentValue, poke) {
        if (!runs || sheet.currentValue != SheetValue.PartiallyExpanded) return@LaunchedEffect
        delay((CallConstants.AUTO_HIDE * 1000).toLong())
        sheet.hide()
    }
    LaunchedEffect(over, runs) {
        if (over) sheet.hide() else if (!runs && sheet.currentValue == SheetValue.Hidden) sheet.partialExpand()
    }
    LaunchedEffect(anyVideo) {
        if (anyVideo && !over && sheet.currentValue == SheetValue.Hidden) sheet.partialExpand()
    }
    val owner = LocalLifecycleOwner.current
    DisposableEffect(owner) {
        val o = LifecycleEventObserver { _, e ->
            if (e == Lifecycle.Event.ON_START) scope.launch { if (!over && sheet.currentValue == SheetValue.Hidden) sheet.partialExpand() }
        }
        owner.lifecycle.addObserver(o)
        onDispose { owner.lifecycle.removeObserver(o) }
    }

    val hidden = sheet.targetValue == SheetValue.Hidden
    val compact = LocalConfiguration.current.screenWidthDp < 600
    val immersive = AutoHide.immersive(c.peers.size, anyVideo, compact, hidden && !over)
    LaunchedEffect(immersive) { actions.immersive(immersive) }

    val size = CallLayout.buttonSize(LocalConfiguration.current.smallestScreenWidthDp).dp
    val controls = CallLayout.controls(AudioRoute.buttonVisible(s.cameraOn, c.audio.known), lobby = false, ringToggle = false)
    val status = c.groupRinging() ?: statusText(c)
    val peers = c.peers
    val paging = peers.size > 1
    val pager = rememberPagerState { if (paging) 2 else 1 }
    val pip = GridLayout.selfPipState(peers.size, speakerPage = paging && pager.currentPage == 1, compact = compact)
    val tiles = GridLayout.pickTiles(peers.map { it.remote })
    val byId = peers.associateBy { it.userId }
    val overflow = tiles.overflow.mapNotNull { byId[it.userId] }
    val strip = GridLayout.overflowMetrics(compact)
    val egl = c.egl

    // The swipe hint: once ever, 3 s, connected with more than one remote.
    var hint by remember { mutableStateOf(false) }
    val hintWanted = s.phase == Phase.ACTIVE && paging
    LaunchedEffect(hintWanted) {
        if (!hintWanted || !c.takeSwipeHint()) return@LaunchedEffect
        hint = true
        delay((CallConstants.SWIPE_HINT * 1000).toLong())
        hint = false
    }

    val me = c.me
    val rows = buildList {
        me?.let { add(ParticipantRow(it.user.id, c.name(it.user.id), c.avatarUrl(it.user.id), muted = !s.micOn)) }
        for (id in s.remotes) add(ParticipantRow(id, c.name(id), c.avatarUrl(id), muted = byId[id]?.audioOn == false))
    }

    ControlsSheet(
        sheet,
        row = {
            for (control in controls) {
                when (control) {
                    CallLayout.Control.AUDIO -> AudioButton(c.audio, strings, size, onCycle = { c.cycleOutput(); poke++ }, onPicker = { picker = true })
                    CallLayout.Control.VIDEO -> Toggle(
                        on = s.cameraOn, onIcon = R.drawable.ic_call_video, offIcon = R.drawable.ic_call_video_off,
                        label = strings("camera"), state = if (s.cameraOn) strings("stateOn") else strings("stateOff"), size = size,
                    ) { if (!over) actions.toggleCamera(); poke++ }
                    CallLayout.Control.MIC -> Toggle(
                        on = s.micOn, onIcon = R.drawable.ic_call_mic, offIcon = R.drawable.ic_call_mic_off,
                        label = strings("microphone"), state = if (s.micOn) strings("stateOn") else strings("stateOff"), size = size,
                    ) { if (!over) c.micTapped(); poke++ }
                    CallLayout.Control.HANG_UP -> CallButton(
                        R.drawable.ic_call_hang_up, strings("hangUp"), size, 24.dp, CallColors.HangUp, Color.White,
                    ) { c.handle(Event.HangUpTapped) }
                    CallLayout.Control.RING -> Unit
                }
            }
        },
        info = { m ->
            ParticipantsList(rows, strings("inCallCount", rows.size), strings, onDone = { scope.launch { sheet.partialExpand() } }, modifier = m)
        },
    ) { bottom ->
        // A tap on the video toggles the controls. Only on the video itself (the background, the pages): the header,
        // the sheet, the self-PiP and the strip are not inside it, so a tap on their buttons can never reach it.
        val tapRuns by rememberUpdatedState(runs)
        val tapOver by rememberUpdatedState(over)
        val toggles = Modifier.pointerInput(sheet) {
            detectTapGestures {
                scope.launch {
                    // Where it is heading, not where it is: a tap during the hide animation brings them back.
                    if (sheet.targetValue == SheetValue.Hidden) {
                        if (!tapOver) sheet.partialExpand()
                    } else if (tapRuns && sheet.targetValue == SheetValue.PartiallyExpanded) {
                        sheet.hide()
                    }
                }
            }
        }
        Box(Modifier.fillMaxSize()) {
            if (pip == null) {
                // Nobody else here yet: our camera full screen, or the group's picture.
                val local = c.localVideo?.takeIf { s.cameraOn }
                Box(Modifier.fillMaxSize().then(toggles)) {
                    if (local != null && egl != null) LocalPreview(local, egl, c.localFront) { w, h -> c.localFrame = w to h }
                    else BlurredAvatar(c.avatar, 25.dp, dim = 0.4f)
                }
            } else {
                val stripRoom = if (overflow.isNotEmpty()) (strip.cell + PipGeometry.MARGIN).dp else 0.dp
                VerticalPager(
                    pager,
                    Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.statusBarsIgnoringVisibility).padding(top = 64.dp, bottom = bottom + stripRoom),
                    userScrollEnabled = paging,
                ) { page ->
                    if (page == 0) {
                        Grid(tiles.grid.mapNotNull { byId[it.userId] }, c, indicator = paging, Modifier.fillMaxSize().then(toggles))
                    } else {
                        // The tile inside the tapping box, not over it as a sibling: on top, its video took the tap.
                        Box(Modifier.fillMaxSize().then(toggles)) {
                            c.speaker?.let { sp ->
                                key(sp.userId) {
                                    GroupTile(
                                        sp, c.name(sp.userId), rememberAvatar(c.avatarUrl(sp.userId)), egl, audioIndicator = true, strings = strings,
                                        modifier = Modifier.fillMaxSize().padding(16.dp).clip(RoundedCornerShape(32.dp)),
                                        level = { c.level(sp.userId) },
                                    )
                                }
                            }
                        }
                    }
                }
                AnimatedVisibility(
                    overflow.isNotEmpty(), Modifier.align(Alignment.BottomStart).padding(bottom = bottom + PipGeometry.MARGIN.dp),
                    enter = fadeIn(), exit = fadeOut(),
                ) {
                    // Clear of the MINI self-PiP in its bottom corner (its 24 dp margin, its size, a gap).
                    val pipWidth = PipGeometry.size(PipGeometry.PipState.MINI, compact).width
                    val endRoom = (PipGeometry.MARGIN + pipWidth + strip.spacing - strip.inset).dp
                    OverflowStrip(overflow, c, compact, endRoom, Modifier.fillMaxWidth())
                }
            }
            AnimatedVisibility(
                !hidden || over || open,
                if (DebugLine.enabled) Modifier.onGloballyPositioned { topBarAt = it.boundsInWindow().let { r -> "${r.top.toInt()}..${r.bottom.toInt()}" } } else Modifier,
                enter = fadeIn(), exit = fadeOut(),
            ) {
                TopBar(c.peerName, status, strings("minimise"), actions::back) {
                    InfoButton(strings("participants")) { scope.launch { if (open) sheet.partialExpand() else sheet.expand() } }
                }
            }
            JoinLeaveBanner(c, Modifier.fillMaxWidth().statusBarsPadding())
            AnimatedVisibility(
                hint, Modifier.align(Alignment.TopCenter).statusBarsPadding().padding(top = 72.dp),
                enter = slideInVertically { -it } + fadeIn(), exit = slideOutVertically { -it } + fadeOut(),
            ) {
                Text(
                    strings("swipeHintAndroid"), style = MaterialTheme.typography.bodyMedium, color = Color.White,
                    modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite }
                        .background(MaterialTheme.colorScheme.secondaryContainer, CircleShape).padding(horizontal = 16.dp, vertical = 10.dp),
                )
            }
            TogglePill(c.pill, c::clearPill, Modifier.fillMaxWidth().statusBarsPadding().padding(top = 72.dp))
            // Debug builds: the spike's line, the sheet's state and where things are (Build C's dead header and controls).
            // Gated here, state reads included: the sheet's offset would recompose the screen every frame of a drag.
            if (DebugLine.enabled) {
                Column(Modifier.align(Alignment.CenterStart).padding(bottom = bottom)) {
                    val view = LocalView.current
                    val at = IntArray(2).also { view.getLocationInWindow(it) }
                    val sheetTop = runCatching { sheet.requireOffset().toInt() }.getOrNull()
                    Debug(
                        c,
                        "sheet ${sheet.currentValue}->${sheet.targetValue} open=$open ${s.phase} closed=${c.closed} video=$anyVideo\n" +
                            "view ${at[0]},${at[1]} ${view.width}x${view.height} root ${view.rootView.width}x${view.rootView.height} " +
                            "bar=${topBarAt ?: "-"} sheetTop=$sheetTop ins=${WindowInsets.statusBars.getTop(LocalDensity.current)}/" +
                            "${WindowInsets.navigationBars.getBottom(LocalDensity.current)}",
                    )
                }
            }
            // Under an open list it would ride up with the sheet: it waits below.
            if (pip != null && !over && !open) {
                LocalPip(
                    video = c.localVideo, egl = egl, mirror = c.localFront, cameraOn = s.cameraOn, micOn = s.micOn, avatar = c.selfAvatar,
                    pipState = pip, onPipState = {}, corner = c.selfPipCorner, onCorner = { c.selfPipCorner = it },
                    sheetTop = { runCatching { sheet.requireOffset() }.getOrNull() },
                    strings = strings, onTap = { poke++ }, onFlip = c::flipCamera, onFrameSize = { w, h -> c.localFrame = w to h },
                )
            }
        }
    }
    if (picker) {
        AudioPickerSheet(c.audio, strings, onPick = c::selectOutput, onDismiss = { picker = false; poke++ })
    }
}

/** A tile in the grid: still here at its cell, or leaving, frozen at its last one. */
private data class Slot(val peer: RemotePeer, val cell: Geometry.Rect, val here: Boolean, val enters: Boolean)

/**
 * The grid's tiles after [last], by id in first-seen order: everyone here at their cell; a leaver frozen at its last
 * cell until its exit is over. A newcomer enters animated unless the grid had nobody (the first ones); someone
 * still here keeps how they came. Pure: the grid keeps the result as snapshot state.
 */
private fun nextSlots(last: Map<Long, Slot>, peers: List<RemotePeer>, cells: List<Geometry.Rect>): Map<Long, Slot> {
    val out = LinkedHashMap(last)
    val ids = peers.map { it.userId }.toSet()
    peers.forEachIndexed { i, p ->
        val cell = cells.getOrNull(i) ?: return@forEachIndexed
        val was = last[p.userId]
        out[p.userId] = Slot(p, cell, here = true, enters = if (was?.here == true) was.enters else last.isNotEmpty())
    }
    for ((id, sl) in last) if (id !in ids && sl.here) out[id] = sl.copy(here = false)
    return out
}

/**
 * Page 0 (appendix §3.10, §4.11): `GridLayout.frames` (full bleed for one, else 16 in, 12 apart, rounded 32);
 * every move and resize animated, a newcomer scales in from 0.9 with a fade (not the first ones), a leaver
 * scales out to 0.9 with a fade where it was. Tiles keep their renderer while they move (keyed by id).
 */
@Composable
private fun Grid(peers: List<RemotePeer>, c: CallController, indicator: Boolean, modifier: Modifier) {
    BoxWithConstraints(modifier) {
        val cells = GridLayout.frames(peers.size, maxWidth.value.toDouble(), maxHeight.value.toDouble())
        val radius by animateDpAsState(GridLayout.gridMetrics(peers.size).radius.dp, gridSpec(), label = "gridRadius")
        var slots by remember { mutableStateOf<Map<Long, Slot>>(emptyMap()) }
        val next = nextSlots(slots, peers, cells)
        // Kept after the frame is composed (equal maps invalidate nothing).
        SideEffect { slots = next }
        for (sl in next.values) {
            key(sl.peer.userId) {
                val visible = remember { MutableTransitionState(!sl.enters) }
                visible.targetState = sl.here
                val gone = !visible.targetState && !visible.currentState && visible.isIdle
                LaunchedEffect(gone) {
                    if (gone) slots = slots.filterNot { (id, s) -> id == sl.peer.userId && !s.here }
                }
                val x by animateDpAsState(sl.cell.x.dp, gridSpec(), label = "tileX")
                val y by animateDpAsState(sl.cell.y.dp, gridSpec(), label = "tileY")
                val w by animateDpAsState(sl.cell.width.dp, gridSpec(), label = "tileW")
                val h by animateDpAsState(sl.cell.height.dp, gridSpec(), label = "tileH")
                AnimatedVisibility(
                    visible, Modifier.offset(x, y).size(w, h),
                    enter = if (sl.enters) scaleIn(gridSpec(), initialScale = 0.9f) + fadeIn(gridSpec()) else EnterTransition.None,
                    exit = scaleOut(gridSpec(), targetScale = 0.9f) + fadeOut(gridSpec()),
                ) {
                    GroupTile(
                        sl.peer, c.name(sl.peer.userId), rememberAvatar(c.avatarUrl(sl.peer.userId)), c.egl, audioIndicator = indicator,
                        strings = c.strings, modifier = Modifier.fillMaxSize().clip(RoundedCornerShape(radius)),
                        level = { c.level(sl.peer.userId) },
                    )
                }
            }
        }
    }
}
