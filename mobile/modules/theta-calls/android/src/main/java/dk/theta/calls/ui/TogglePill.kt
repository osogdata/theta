package dk.theta.calls.ui

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.togetherWith
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import dk.theta.calls.Pill
import dk.theta.calls.core.CallConstants
import kotlinx.coroutines.delay

/**
 * "Mikrofon fra", "Højttaler til" and the like (appendix §5): top-anchored; in fade + scale from 0.92 over
 * 220 ms after 90 ms, out a 90 ms fade, no size transform; gone after [hold] (`TOGGLE_PILL`; the lobby's toast 8 s).
 */
@Composable
fun TogglePill(pill: Pill?, expired: (Pill) -> Unit, modifier: Modifier = Modifier, hold: Double = CallConstants.TOGGLE_PILL) {
    LaunchedEffect(pill) {
        val p = pill ?: return@LaunchedEffect
        delay((hold * 1000).toLong())
        expired(p)
    }
    AnimatedContent(
        targetState = pill,
        modifier = modifier,
        contentAlignment = Alignment.TopCenter,
        transitionSpec = {
            val enter = tween<Float>(CallConstants.PILL_ENTER_MS, delayMillis = CallConstants.PILL_ENTER_DELAY_MS)
            (fadeIn(enter) + scaleIn(enter, initialScale = CallConstants.PILL_ENTER_SCALE))
                .togetherWith(fadeOut(tween(CallConstants.PILL_EXIT_MS)))
                .using(null)
        },
        label = "pill",
    ) { p ->
        if (p != null) {
            Box(
                Modifier
                    .semantics { liveRegion = LiveRegionMode.Polite }
                    .background(CallColors.Pill, CircleShape)
                    .padding(horizontal = 16.dp, vertical = 10.dp),
            ) {
                Text(p.text, style = MaterialTheme.typography.bodyMedium, color = Color.Black)
            }
        }
    }
}
