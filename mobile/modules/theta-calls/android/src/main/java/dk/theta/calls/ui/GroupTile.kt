package dk.theta.calls.ui

import android.graphics.Bitmap
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import dk.theta.calls.AvatarLoader
import dk.theta.calls.R
import dk.theta.calls.RemotePeer
import dk.theta.calls.core.CallConstants
import dk.theta.calls.core.CallStrings
import dk.theta.calls.core.GridLayout
import dk.theta.calls.core.Speaking
import kotlinx.coroutines.delay
import livekit.org.webrtc.EglBase

/** A picture by its URL (AvatarLoader's cache), null until it comes; not urgent, so a slow network gets 10 s. */
@Composable
fun rememberAvatar(url: String?): Bitmap? {
    val b by produceState<Bitmap?>(null, url) { AvatarLoader.load(url, 10_000L) { value = it } }
    return b
}

/**
 * One person in the group grid (spec §7.3, appendix §3.9): their video, or their picture ([avatarSize], 112 dp
 * in the grid) over a blurred copy of it. Someone none of whose media has arrived shows a spinner, and after
 * `NO_MEDIA_TIMEOUT` says so. [audioIndicator]: the 28 dp mic or level bars, bottom-start (more than 1 remote),
 * the bars polling [level].
 */
@Composable
fun GroupTile(
    peer: RemotePeer,
    name: String,
    avatar: Bitmap?,
    egl: EglBase.Context?,
    audioIndicator: Boolean,
    strings: CallStrings,
    modifier: Modifier = Modifier,
    avatarSize: Dp = GridLayout.AVATAR_SIZE.dp,
    level: () -> Float = { 0f },
) {
    val video = peer.video
    val waiting = !peer.hasMedia && video == null
    var timedOut by remember(peer.userId) { mutableStateOf(false) }
    LaunchedEffect(peer.userId, waiting) {
        timedOut = false
        if (!waiting) return@LaunchedEffect
        delay((CallConstants.NO_MEDIA_TIMEOUT * 1000).toLong())
        timedOut = true
    }
    val label = if (peer.audioOn) name else "$name, ${strings("micOff")}"
    Box(modifier.background(CallColors.Sheet)) {
        BlurredAvatar(avatar, 15.dp, dim = 0.4f)
        when {
            video != null && egl != null -> VideoView(video, egl, Modifier.fillMaxSize())
            waiting && timedOut -> Text(
                strings("noMedia", name), style = MaterialTheme.typography.bodyMedium.onVideo(), textAlign = TextAlign.Center,
                modifier = Modifier.align(Alignment.Center).padding(16.dp),
            )
            waiting -> CircularProgressIndicator(Modifier.align(Alignment.Center), color = Color.White)
            else -> Box(Modifier.align(Alignment.Center)) { Avatar(avatar, name, avatarSize) }
        }
        if (audioIndicator) AudioIndicator(peer.audioOn, level, Modifier.align(Alignment.BottomStart).padding(12.dp))
        // TalkBack's name for the tile: a leaf of its own, so the video's interop view is never inside cleared semantics.
        Box(Modifier.matchParentSize().clearAndSetSemantics { contentDescription = label })
    }
}

/**
 * Appendix §3.9, §4.7: a 28 dp circle at 70 % surface; the mic-slash when muted, else three 3 dp bars 3 dp
 * apart whose heights follow the level, polled every 200 ms and animated over 200 ms FastOutSlowIn.
 */
@Composable
private fun AudioIndicator(audioOn: Boolean, level: () -> Float, modifier: Modifier) {
    val current by rememberUpdatedState(level)
    var bucket by remember { mutableIntStateOf(0) }
    LaunchedEffect(Unit) {
        while (true) {
            bucket = Speaking.bucketOf(current())
            delay(Speaking.POLL_MS)
        }
    }
    Box(modifier.size(28.dp).background(CallColors.Surface70, CircleShape).padding(6.dp), contentAlignment = Alignment.Center) {
        if (!audioOn) {
            Icon(painterResource(R.drawable.ic_call_mic_off), contentDescription = null, tint = Color.White, modifier = Modifier.size(16.dp))
        } else {
            val target = Speaking.barHeights(bucket)
            val spec = tween<Float>(200, easing = FastOutSlowInEasing)
            val a by animateFloatAsState(target[0], spec, label = "barStart")
            val b by animateFloatAsState(target[1], spec, label = "barCentre")
            val c by animateFloatAsState(target[2], spec, label = "barEnd")
            Canvas(Modifier.fillMaxSize()) {
                val bar = 3.dp.toPx()
                val left = (size.width - bar * 5) / 2 + bar / 2
                listOf(a, b, c).forEachIndexed { i, f ->
                    val x = left + i * bar * 2
                    // Round caps add half a bar at each end.
                    val half = ((size.height * f - bar) / 2).coerceAtLeast(0f)
                    drawLine(Color.White, Offset(x, center.y - half), Offset(x, center.y + half), strokeWidth = bar, cap = StrokeCap.Round)
                }
            }
        }
    }
}
