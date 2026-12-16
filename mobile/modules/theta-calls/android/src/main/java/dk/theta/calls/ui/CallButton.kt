package dk.theta.calls.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.ripple
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp

/**
 * A round call button (appendix §3.4): press is a bounded ripple of radius size/2 clipped to the circle, no
 * scale. [badge] draws over it (the audio button's dropdown triangle).
 */
@Composable
fun CallButton(
    icon: Int,
    description: String,
    size: Dp,
    iconSize: Dp,
    container: Color,
    tint: Color,
    modifier: Modifier = Modifier,
    state: String? = null,
    badge: (@Composable () -> Unit)? = null,
    onClick: () -> Unit,
) {
    Box(
        modifier
            .size(size)
            .clip(CircleShape)
            .background(container)
            .clickable(
                interactionSource = remember { MutableInteractionSource() },
                indication = ripple(bounded = true, radius = size / 2),
                role = Role.Button,
                onClick = onClick,
            )
            .semantics {
                contentDescription = description
                if (state != null) stateDescription = state
            },
        contentAlignment = Alignment.Center,
    ) {
        Icon(painterResource(icon), contentDescription = null, tint = tint, modifier = Modifier.size(iconSize))
        badge?.invoke()
    }
}

/** The ring's buttons (appendix §2.7): a 78 dp box, the label 6 dp below. */
@Composable
fun LabeledCallButton(label: String, modifier: Modifier = Modifier, button: @Composable () -> Unit) {
    Column(modifier, horizontalAlignment = Alignment.CenterHorizontally) {
        Box(Modifier.size(78.dp), contentAlignment = Alignment.Center) { button() }
        Spacer(Modifier.height(6.dp))
        // The button already says it: TalkBack reads it once.
        Text(label, style = MaterialTheme.typography.bodyMedium.onVideo(), textAlign = TextAlign.Center, modifier = Modifier.clearAndSetSemantics {})
    }
}
