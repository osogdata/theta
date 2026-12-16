package dk.theta.calls.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.statusBarsIgnoringVisibility
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dk.theta.calls.R

/** The connected call's header (appendix §3.6): 240 dp, black 70 % to clear; back, the name, the status or timer, and a group's ⓘ ([action]). */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun TopBar(
    title: String,
    status: String,
    backLabel: String,
    onBack: () -> Unit,
    modifier: Modifier = Modifier,
    action: (@Composable () -> Unit)? = null,
) {
    Box(
        modifier
            .fillMaxWidth()
            .height(240.dp)
            .background(Brush.verticalGradient(listOf(Color.Black.copy(alpha = 0.7f), Color.Transparent))),
    ) {
        // The status bar's height even while it is hidden: the header stays put as the bars come and go (immersive).
        Row(Modifier.windowInsetsPadding(WindowInsets.statusBarsIgnoringVisibility).height(64.dp).fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            BackArrow(backLabel, onBack)
            Column(Modifier.weight(1f).padding(end = 16.dp)) {
                Text(title, style = MaterialTheme.typography.titleMedium.onVideo(), maxLines = 1, overflow = TextOverflow.Ellipsis)
                if (status.isNotEmpty()) Text(status, style = MaterialTheme.typography.bodyMedium.onVideo(), maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
            action?.let { Box(Modifier.padding(end = 4.dp)) { it() } }
        }
    }
}

/** The header's ⓘ (appendix §3.2): the participants. */
@Composable
fun InfoButton(label: String, onClick: () -> Unit) {
    IconButton(onClick = onClick) {
        Icon(painterResource(R.drawable.ic_call_info), contentDescription = label, tint = Color.White)
    }
}

@Composable
fun BackArrow(label: String, onBack: () -> Unit) {
    IconButton(onClick = onBack, modifier = Modifier.padding(start = 4.dp)) {
        Icon(painterResource(R.drawable.ic_call_back), contentDescription = label, tint = Color.White)
    }
}
