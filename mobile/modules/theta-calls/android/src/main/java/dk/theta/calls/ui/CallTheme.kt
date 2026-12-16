package dk.theta.calls.ui

import android.graphics.Bitmap
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.BlurredEdgeTreatment
import androidx.compose.ui.draw.blur
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shadow
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp

/**
 * The call screen's look: always dark on black (appendix §3). The hang-up red and the answer green are
 * Signal's values (appendix §3.4) until the Figma pass names Theta's tokens (spec §6).
 */
object CallColors {
    val HangUp = Color(0xFFF07168)
    val Answer = Color(0xFF34C759)
    /** A toggle that is on (mic, camera) and the sheet behind it. */
    val ToggleOn = Color(0xFF3A3A3E)
    /** A toggle that is off, or the speaker in use: light, so it stands out. */
    val ToggleOff = Color(0xFFE6E6EA)
    val Sheet = Color(0xFF1E1E21)
    val Pill = Color(0xFFE6E6EA)
    /** 70 % of the call's surface, behind small controls over video (appendix §3.9, §3.11). */
    val Surface70 = Color(0xB31E1E21)
}

private val scheme = darkColorScheme(
    background = Color.Black,
    surface = Color(0xFF1E1E21),
    surfaceContainerLow = CallColors.Sheet,
    secondaryContainer = CallColors.ToggleOn,
    onSecondaryContainer = Color.White,
)

@Composable
fun CallTheme(content: @Composable () -> Unit) = MaterialTheme(colorScheme = scheme, content = content)

/** White text with the screen's shadow: black 25 %, blur 4 (appendix §2.7, §3.6). */
@Composable
fun TextStyle.onVideo(): TextStyle {
    val blur = with(LocalDensity.current) { 4.dp.toPx() }
    return copy(color = Color.White, shadow = Shadow(Color.Black.copy(alpha = 0.25f), blurRadius = blur))
}

/** The picture full screen and blurred ([radius] dp; API 31+, below that unblurred), under a black [dim]. */
@Composable
fun BlurredAvatar(avatar: Bitmap?, radius: Dp, dim: Float) {
    Box(Modifier.fillMaxSize().background(Color.Black)) {
        if (avatar != null) {
            Image(
                avatar.asImageBitmap(), contentDescription = null, contentScale = ContentScale.Crop,
                modifier = Modifier.fillMaxSize().blur(radius, BlurredEdgeTreatment.Rectangle),
            )
        }
        Box(Modifier.fillMaxSize().background(Color.Black.copy(alpha = dim)))
    }
}

/** The round picture, or the name's first letter on grey. */
@Composable
fun Avatar(avatar: Bitmap?, name: String, size: Dp) {
    val m = Modifier.size(size).clip(CircleShape)
    if (avatar != null) {
        Image(avatar.asImageBitmap(), contentDescription = null, contentScale = ContentScale.Crop, modifier = m)
    } else {
        Box(m.background(Color(0xFF5E5E63)), contentAlignment = Alignment.Center) {
            val letter = name.trim().firstOrNull()?.uppercase() ?: ""
            val style = if (size >= 96.dp) MaterialTheme.typography.displaySmall else MaterialTheme.typography.headlineMedium
            Text(letter, style = style, color = Color.White)
        }
    }
}
