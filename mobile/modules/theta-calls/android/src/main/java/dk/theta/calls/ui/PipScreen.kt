package dk.theta.calls.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.unit.dp
import dk.theta.calls.CallController
import dk.theta.calls.R

/**
 * The call in the system picture-in-picture window (A10, appendix §3.12): the other person (a group's latest speaker) full window (their
 * picture and a 64 dp avatar while their camera is off), or our camera while no one else is here; our own
 * 48×86 thumbnail bottom-end over theirs. Nothing else: no bars, pills, banners or picker.
 */
@Composable
fun PipScreen(c: CallController) {
    val s = c.state
    val egl = c.egl
    val local = c.localVideo?.takeIf { s.cameraOn }
    Box(Modifier.fillMaxSize().background(Color.Black)) {
        if (s.remotes.isNotEmpty()) {
            // A group's window shows who spoke last.
            val remote = if (s.isGroup) c.speaker?.video else c.remoteVideo
            RemoteVideo(remote, egl, onFrameSize = { w, h -> c.remoteFrame = w to h }) { PipAvatar(c) }
            Box(
                Modifier.align(Alignment.BottomEnd).padding(10.dp).size(48.dp, 86.dp).clip(RoundedCornerShape(8.dp))
                    .background(Color.Black.copy(alpha = 0.7f)),
                contentAlignment = Alignment.Center,
            ) {
                if (local != null && egl != null) {
                    VideoView(local, egl, Modifier.fillMaxSize(), mirror = c.localFront)
                } else {
                    Icon(painterResource(R.drawable.ic_call_video_off), contentDescription = null, tint = Color.White, modifier = Modifier.size(16.dp))
                }
            }
        } else if (local != null && egl != null) {
            VideoView(local, egl, Modifier.fillMaxSize(), mirror = c.localFront, onFrameSize = { w, h -> c.localFrame = w to h })
        } else {
            PipAvatar(c)
        }
    }
}

@Composable
private fun PipAvatar(c: CallController) {
    Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
        BlurredAvatar(c.avatar, 15.dp, dim = 0.4f)
        Avatar(c.avatar, c.peerName, 64.dp)
    }
}
