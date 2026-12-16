package dk.theta.calls.ui

import android.graphics.Bitmap
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.AnimationSpec
import androidx.compose.animation.core.VectorConverter
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.spring
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.absoluteOffset
import androidx.compose.foundation.layout.displayCutout
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.systemBars
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.dropShadow
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.shadow.Shadow
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.util.VelocityTracker
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.unit.DpOffset
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import dk.theta.calls.R
import dk.theta.calls.core.CallStrings
import dk.theta.calls.core.Geometry
import dk.theta.calls.core.PipGeometry
import dk.theta.calls.core.PipGeometry.PipState
import io.livekit.android.room.track.VideoTrack
import kotlinx.coroutines.launch
import livekit.org.webrtc.EglBase

/** Corner and size changes (appendix §5). */
private val AnchorSpring = spring<Offset>(dampingRatio = 1f, stiffness = 1500f)
/** A release flung to a corner, with the release velocity (appendix §5). */
private val FlingSpring = spring<Offset>(dampingRatio = 1f, stiffness = 400f)

/** The PiP's move bookkeeping, outside Compose state: what the last placement was for, and a release to settle. */
private class Motion {
    var anchor: Any? = null
    var spec: AnimationSpec<Offset> = AnchorSpring
    var release: Offset? = null
}

/**
 * Your own camera over the 1:1 call (spec §6.5 Android, appendix §3.11): 96×171 in a corner (bottom-end at first),
 * 24 in from the safe area and above the controls sheet, following the sheet frame by frame. A drag moves it 1:1;
 * a release projects its momentum (0.99) and springs to the nearest corner. A tap toggles SMALL and EXPANDED;
 * the maximise button toggles EXPANDED and FOCUSED (centred; the screen behind blurs, OneToOneScreen). With the
 * camera off it shows your own picture blurred under a grey tile with the video-slash icon. [sheetTop] is the sheet's top in px, null unknown.
 */
@Composable
fun LocalPip(
    video: VideoTrack?,
    egl: EglBase.Context?,
    mirror: Boolean,
    cameraOn: Boolean,
    micOn: Boolean,
    avatar: Bitmap?,
    pipState: PipState,
    onPipState: (PipState) -> Unit,
    corner: PipGeometry.Corner,
    onCorner: (PipGeometry.Corner) -> Unit,
    sheetTop: () -> Float?,
    strings: CallStrings,
    onTap: () -> Unit,
    onFlip: () -> Unit,
    onFrameSize: (Int, Int) -> Unit,
) {
    BoxWithConstraints(Modifier.fillMaxSize()) {
        val density = LocalDensity.current
        val dir = LocalLayoutDirection.current
        val compact = maxWidth < 600.dp
        val safe = WindowInsets.systemBars.union(WindowInsets.displayCutout)
        val insets = with(density) {
            Geometry.Insets(
                top = safe.getTop(this).toDp().value.toDouble(), left = safe.getLeft(this, dir).toDp().value.toDouble(),
                bottom = safe.getBottom(this).toDp().value.toDouble(), right = safe.getRight(this, dir).toDp().value.toDouble(),
            )
        }
        val screen = Geometry.Rect(0.0, 0.0, maxWidth.value.toDouble(), maxHeight.value.toDouble())
        val top = sheetTop()?.let { with(density) { it.toDp().value.toDouble() } } ?: screen.height
        // Whether the sheet's sides leave room is asked with the corner size (FOCUSED is sized from the bounds).
        val bounds = PipGeometry.bounds(screen, insets, top, PipGeometry.size(if (pipState == PipState.FOCUSED) PipState.EXPANDED else pipState, compact))
        val size = PipGeometry.size(pipState, compact, Geometry.Size(bounds.width, bounds.height))
        val origin = if (pipState == PipState.FOCUSED) PipGeometry.centred(bounds, size) else PipGeometry.cornerOrigin(corner, bounds, size)
        val target = Offset(origin.x.toFloat(), origin.y.toFloat())

        // dp, top-left
        val offset = remember { Animatable(target, Offset.VectorConverter) }
        val motion = remember { Motion() }
        val scope = rememberCoroutineScope()
        var moving by remember { mutableStateOf(false) }
        var dragging by remember { mutableStateOf(false) }
        var settle by remember { mutableIntStateOf(0) }

        fun animate(to: Offset, spec: AnimationSpec<Offset>, velocity: Offset) {
            moving = true
            motion.spec = spec
            scope.launch {
                offset.animateTo(to, spec, velocity)
                // (Cancelled by a newer move: that one clears it.)
                moving = false
            }
        }

        // A release settles with its velocity; a new corner or size springs there; while a spring runs it is
        // retargeted; otherwise the bounds moved (the sheet, the bars) and it follows them at once.
        LaunchedEffect(target, settle) {
            if (dragging) return@LaunchedEffect
            val anchor = corner to pipState
            val first = motion.anchor == null
            val anchored = anchor != motion.anchor
            motion.anchor = anchor
            val release = motion.release
            motion.release = null
            when {
                release != null -> animate(target, FlingSpring, release)
                first -> offset.snapTo(target)
                anchored -> animate(target, AnchorSpring, offset.velocity)
                moving -> animate(target, motion.spec, offset.velocity)
                else -> offset.snapTo(target)
            }
        }

        val width by animateDpAsState(size.width.dp, spring(dampingRatio = 1f, stiffness = 1500f), label = "pipWidth")
        val height by animateDpAsState(size.height.dp, spring(dampingRatio = 1f, stiffness = 1500f), label = "pipHeight")
        val radius by animateDpAsState(PipGeometry.radius(pipState).dp, label = "pipRadius")
        val shape = RoundedCornerShape(radius)
        val place by rememberUpdatedState(bounds to size)
        val dragEnabled = !moving && pipState != PipState.FOCUSED

        Box(
            Modifier
                .absoluteOffset { IntOffset(offset.value.x.dp.roundToPx(), offset.value.y.dp.roundToPx()) }
                .size(width, height)
                .dropShadow(shape, Shadow(radius = 32.dp, color = Color.Black.copy(alpha = 0.12f), offset = DpOffset(0.dp, 4.dp)))
                .dropShadow(shape, Shadow(radius = 12.dp, color = Color.Black.copy(alpha = 0.32f), offset = DpOffset(0.dp, 4.dp)))
                .clip(shape)
                .background(Color.Black)
                .pointerInput(dragEnabled) {
                    if (!dragEnabled) return@pointerInput
                    val tracker = VelocityTracker()
                    var travelled = Offset.Zero
                    fun release(v: Offset) {
                        dragging = false
                        val (b, s) = place
                        val projected = PipGeometry.project(
                            Geometry.Point(offset.value.x.toDouble(), offset.value.y.toDouble()),
                            Geometry.Point(v.x.toDouble(), v.y.toDouble()),
                        )
                        onCorner(PipGeometry.nearestCorner(projected, b, s))
                        motion.release = v
                        settle++
                    }
                    detectDragGestures(
                        onDragStart = {
                            dragging = true
                            tracker.resetTracking()
                            travelled = Offset.Zero
                        },
                        onDragEnd = {
                            val v = tracker.calculateVelocity()
                            release(Offset(v.x / density.density, v.y / density.density))
                        },
                        onDragCancel = { release(Offset.Zero) },
                    ) { change, delta ->
                        change.consume()
                        travelled += delta
                        tracker.addPosition(change.uptimeMillis, travelled)
                        val step = Offset(delta.x / density.density, delta.y / density.density)
                        scope.launch { offset.snapTo(offset.value + step) }
                    }
                }
                .clickable(interactionSource = remember { MutableInteractionSource() }, indication = null) {
                    when (pipState) {
                        PipState.SMALL -> onPipState(PipState.EXPANDED)
                        PipState.EXPANDED -> onPipState(PipState.SMALL)
                        else -> Unit
                    }
                    onTap()
                },
        ) {
            if (cameraOn && video != null && egl != null) {
                VideoView(video, egl, Modifier.fillMaxSize(), mirror = mirror, onFrameSize = onFrameSize)
            } else {
                BlurredAvatar(avatar, 15.dp, dim = 0f)
                Box(Modifier.fillMaxSize().background(Color(0x995E5E5E), RoundedCornerShape(24.dp)), contentAlignment = Alignment.Center) {
                    Icon(painterResource(R.drawable.ic_call_video_off), contentDescription = strings("cameraOff"), tint = Color.White, modifier = Modifier.size(24.dp))
                }
            }
            val big = pipState == PipState.EXPANDED || pipState == PipState.FOCUSED
            AnimatedVisibility(big, Modifier.align(Alignment.TopEnd).padding(8.dp)) {
                val focused = pipState == PipState.FOCUSED
                CallButton(
                    if (focused) R.drawable.ic_call_shrink else R.drawable.ic_call_expand,
                    if (focused) strings("shrinkVideo") else strings("expandVideo"),
                    size = 48.dp, iconSize = 24.dp, container = CallColors.Surface70, tint = Color.White,
                ) { onPipState(if (focused) PipState.EXPANDED else PipState.FOCUSED) }
            }
            if (!micOn) {
                Box(
                    Modifier.align(Alignment.BottomStart).padding(if (pipState == PipState.FOCUSED) 12.dp else 10.dp).size(28.dp).background(CallColors.Surface70, CircleShape),
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(painterResource(R.drawable.ic_call_mic_off), contentDescription = strings("micOff"), tint = Color.White, modifier = Modifier.size(16.dp))
                }
            }
            if (cameraOn) FlipButton(big, pipState == PipState.FOCUSED, strings("flipCamera"), onFlip, Modifier.align(Alignment.BottomEnd))
        }
    }
}


/**
 * The flip button inside the PiP (appendix §3.11): 28 and a hint while small, 48 and clickable when expanded or
 * focused; its size, margin and colour follow by the Compose default spring.
 */
@Composable
private fun FlipButton(enabled: Boolean, focused: Boolean, label: String, onFlip: () -> Unit, modifier: Modifier) {
    val size by animateDpAsState(if (enabled) 48.dp else 28.dp, label = "flipSize")
    val margin by animateDpAsState(if (focused) 12.dp else 10.dp, label = "flipMargin")
    val inset by animateDpAsState(if (enabled) 12.dp else 6.dp, label = "flipInset")
    val color by animateColorAsState(if (enabled) MaterialTheme.colorScheme.secondaryContainer else CallColors.Surface70, label = "flipColor")
    val click = if (enabled) Modifier.clickable(onClickLabel = label, onClick = onFlip) else Modifier
    Box(modifier.padding(margin).size(size).clip(CircleShape).background(color).then(click), contentAlignment = Alignment.Center) {
        Icon(
            painterResource(R.drawable.ic_call_flip), contentDescription = if (enabled) label else null, tint = Color.White,
            modifier = Modifier.size(size - inset * 2),
        )
    }
}
