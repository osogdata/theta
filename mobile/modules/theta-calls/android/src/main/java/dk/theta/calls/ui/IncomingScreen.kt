package dk.theta.calls.ui

import android.graphics.Bitmap
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dk.theta.calls.CallNotifications
import dk.theta.calls.R
import dk.theta.calls.core.CallStrings

/** What the ring shows; [buttons] false while a Besvar is on its way (a ring rebuilt after the process died). */
class IncomingModel(
    val name: String,
    val avatar: Bitmap?,
    val video: Boolean,
    val status: String,
    val buttons: Boolean = true,
)

/**
 * The ring in front (spec §6.2 Android, appendix §2.7): the caller's picture blurred 25 dp under black 40 %
 * (20 % with video; over the local camera when [vanity] draws it, unlocked only); the app mark and
 * "Theta-opkald"; an 80 dp avatar, the name, the status; Afvis and Besvar 78 dp, and for video "Besvar uden
 * video" on its own row. Tap only, no animation.
 */
@Composable
fun IncomingScreen(
    m: IncomingModel,
    strings: CallStrings,
    onBack: () -> Unit,
    onDecline: () -> Unit,
    onAnswer: (withVideo: Boolean) -> Unit,
    vanity: (@Composable () -> Unit)? = null,
) {
    Box(Modifier.fillMaxSize()) {
        if (vanity != null) {
            vanity()
            Box(Modifier.fillMaxSize().background(Color.Black.copy(alpha = 0.2f)))
        } else {
            BlurredAvatar(m.avatar, 25.dp, dim = if (m.video) 0.2f else 0.4f)
        }
        Column(Modifier.fillMaxSize().statusBarsPadding().navigationBarsPadding()) {
            Row(Modifier.height(64.dp), verticalAlignment = Alignment.CenterVertically) {
                BackArrow(strings("minimise"), onBack)
            }
            Column(
                Modifier.fillMaxWidth().weight(1f).padding(top = 22.dp, bottom = 30.dp, start = 24.dp, end = 24.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                AppMark(if (m.video) strings("appCallVideo") else strings("appCallAudio"))
                Spacer(Modifier.height(24.dp))
                Avatar(m.avatar, m.name, 80.dp)
                Text(
                    m.name, style = MaterialTheme.typography.headlineMedium.onVideo(), textAlign = TextAlign.Center,
                    maxLines = 2, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(top = 16.dp),
                )
                if (m.status.isNotEmpty()) {
                    Text(m.status, style = MaterialTheme.typography.bodyMedium.onVideo(), textAlign = TextAlign.Center, modifier = Modifier.padding(top = 8.dp))
                }
            }
            if (m.buttons) Buttons(m.video, strings, onDecline, onAnswer)
        }
    }
}

@Composable
private fun AppMark(text: String) {
    val ctx = LocalContext.current
    Row(verticalAlignment = Alignment.CenterVertically) {
        Icon(painterResource(CallNotifications.smallIcon(ctx)), contentDescription = null, tint = Color.White, modifier = Modifier.size(20.dp))
        Spacer(Modifier.width(8.dp))
        Text(text, style = MaterialTheme.typography.bodyLarge.onVideo())
    }
}

/** Portrait (appendix §2.7): 64 dp in from the sides, 24 dp from the bottom, 16 dp between the rows. */
@Composable
private fun Buttons(video: Boolean, strings: CallStrings, onDecline: () -> Unit, onAnswer: (Boolean) -> Unit) {
    Column(Modifier.fillMaxWidth().padding(start = 64.dp, end = 64.dp, bottom = 24.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        if (video) {
            LabeledCallButton(strings("answerWithoutVideo")) {
                CallButton(
                    R.drawable.ic_call_video_off, strings("answerWithoutVideo"), size = 56.dp, iconSize = 24.dp,
                    container = Color.White, tint = Color.Black, onClick = { onAnswer(false) },
                )
            }
            Spacer(Modifier.height(16.dp))
        }
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.Top) {
            LabeledCallButton(strings("decline")) {
                CallButton(
                    R.drawable.ic_call_hang_up, strings("decline"), size = 78.dp, iconSize = 32.dp,
                    container = CallColors.HangUp, tint = Color.White, onClick = onDecline,
                )
            }
            Spacer(Modifier.weight(1f))
            LabeledCallButton(strings("answer")) {
                CallButton(
                    if (video) R.drawable.ic_call_video else R.drawable.ic_call_phone, strings("answer"), size = 78.dp, iconSize = 32.dp,
                    container = CallColors.Answer, tint = Color.White, onClick = { onAnswer(video) },
                )
            }
        }
    }
}
