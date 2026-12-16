package dk.theta.calls.ui

import androidx.compose.animation.Crossfade
import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.wrapContentSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.viewinterop.AndroidView
import io.livekit.android.renderer.TextureViewRenderer
import io.livekit.android.room.track.VideoTrack
import livekit.org.webrtc.EglBase
import livekit.org.webrtc.RendererCommon

/** Material's standard curve (appendix §5): the avatar to video crossfade. */
val Standard = CubicBezierEasing(0.4f, 0f, 0.2f, 1f)

/** The letterbox once the video is ready (appendix §3.9). */
private val Letterbox = Color(0xCC000000)

/**
 * One track drawn by LiveKit's TextureViewRenderer (A14; a TextureView clips to rounded corners). With an exact
 * size the frame is cropped to it (fill); under [Modifier.wrapContentSize] the view measures itself, so
 * [balanced] keeps the frame whole-ish when its orientation differs from the view's (Signal's balanced fallback).
 * A new [track] gets a new renderer, released with it. [onFirstFrame] and [onFrameSize] (rotated) come on the main thread.
 */
@Composable
fun VideoView(
    track: VideoTrack,
    egl: EglBase.Context,
    modifier: Modifier = Modifier,
    mirror: Boolean = false,
    balanced: Boolean = false,
    onFirstFrame: () -> Unit = {},
    onFrameSize: (Int, Int) -> Unit = { _, _ -> },
) {
    val first by rememberUpdatedState(onFirstFrame)
    val sized by rememberUpdatedState(onFrameSize)
    key(track, egl) {
        AndroidView(
            factory = { ctx ->
                TextureViewRenderer(ctx).also { v ->
                    v.init(egl, object : RendererCommon.RendererEvents {
                        override fun onFirstFrameRendered() {
                            v.post { first() }
                        }

                        override fun onFrameResolutionChanged(width: Int, height: Int, rotation: Int) {
                            val turned = rotation % 180 != 0
                            v.post { sized(if (turned) height else width, if (turned) width else height) }
                        }
                    })
                    v.setEnableHardwareScaler(false)
                    track.addRenderer(v)
                }
            },
            update = { v ->
                v.setMirror(mirror)
                v.setScalingType(
                    RendererCommon.ScalingType.SCALE_ASPECT_FILL,
                    if (balanced) RendererCommon.ScalingType.SCALE_ASPECT_BALANCED else RendererCommon.ScalingType.SCALE_ASPECT_FILL,
                )
            },
            onRelease = { v ->
                track.removeRenderer(v)
                v.release()
            },
            modifier = modifier,
        )
    }
}

/**
 * The other person, full screen (spec §6.5 Android, appendix §3.9): [placeholder] (their blurred picture and
 * avatar) until the first frame is drawn, then a 350 ms crossfade to the video, aspect-fill with the balanced
 * fallback, on the letterbox. Their camera going off brings the placeholder back.
 */
@Composable
fun RemoteVideo(
    track: VideoTrack?,
    egl: EglBase.Context?,
    onFrameSize: (Int, Int) -> Unit,
    placeholder: @Composable () -> Unit,
) {
    var ready by remember(track) { mutableStateOf(false) }
    Box(Modifier.fillMaxSize()) {
        if (track != null && egl != null) {
            Box(Modifier.fillMaxSize().background(if (ready) Letterbox else Color.Transparent), contentAlignment = Alignment.Center) {
                VideoView(track, egl, Modifier.wrapContentSize(), balanced = true, onFirstFrame = { ready = true }, onFrameSize = onFrameSize)
            }
        }
        Crossfade(ready && track != null, animationSpec = tween(350, easing = Standard), label = "remoteVideo") { shown ->
            if (shown) Box(Modifier.fillMaxSize()) else placeholder()
        }
    }
}

/** Our own camera full screen, mirrored when it faces us: the preview before the call has someone to show. */
@Composable
fun LocalPreview(track: VideoTrack, egl: EglBase.Context, mirror: Boolean, onFrameSize: (Int, Int) -> Unit) {
    VideoView(track, egl, Modifier.fillMaxSize(), mirror = mirror, onFrameSize = onFrameSize)
}
