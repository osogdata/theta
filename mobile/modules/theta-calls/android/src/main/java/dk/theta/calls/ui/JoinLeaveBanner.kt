package dk.theta.calls.ui

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import dk.theta.calls.CallController
import dk.theta.calls.core.Banner

/**
 * "Anna og Bo deltager nu" / "… har forladt opkaldet" (spec §7.4, appendix §4.9): a pill at the top (12 dp in
 * from the sides, 30 from the top, in a slot at least 96 tall), a 32 dp picture when it is about one person.
 * Slides down from above with a fade (the Compose default spring) and back up; the controller holds it
 * `BANNER_HOLD` and a tap dismisses it. No tones (A19); never in the system PiP (PipScreen draws none).
 */
@Composable
fun JoinLeaveBanner(c: CallController, modifier: Modifier = Modifier) {
    AnimatedContent(
        targetState = c.banner,
        modifier = modifier,
        contentAlignment = Alignment.TopCenter,
        transitionSpec = {
            (slideInVertically { -it } + fadeIn()).togetherWith(slideOutVertically { -it } + fadeOut()).using(null)
        },
        label = "banner",
    ) { b ->
        if (b == null) return@AnimatedContent
        val names = c.strings.names(b.people.map(c::name))
        val text = c.strings(if (b.kind == Banner.Kind.JOINED) "joinedBanner" else "leftBanner", names)
        Box(Modifier.fillMaxWidth().padding(start = 12.dp, end = 12.dp, top = 30.dp).heightIn(min = 96.dp), contentAlignment = Alignment.TopCenter) {
            Row(
                Modifier
                    .clip(CircleShape)
                    .background(MaterialTheme.colorScheme.secondaryContainer)
                    .clickable(onClick = c::dismissBanner)
                    .semantics { liveRegion = LiveRegionMode.Polite }
                    .padding(start = if (b.people.size == 1) 8.dp else 16.dp, end = 16.dp, top = 8.dp, bottom = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                if (b.people.size == 1) {
                    val id = b.people[0]
                    Avatar(rememberAvatar(c.avatarUrl(id)), c.name(id), 32.dp)
                    Spacer(Modifier.width(12.dp))
                }
                Text(text, style = MaterialTheme.typography.bodyMedium, color = Color.White)
            }
        }
    }
}
