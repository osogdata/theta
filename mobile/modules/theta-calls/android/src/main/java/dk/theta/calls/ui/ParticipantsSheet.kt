package dk.theta.calls.ui

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dk.theta.calls.R
import dk.theta.calls.core.CallStrings

/** One person in "Deltagere": a 15-digit user id, the name, the picture and whether their mic is off. */
data class ParticipantRow(val id: Long, val name: String, val avatarUrl: String?, val muted: Boolean)

/**
 * "Deltagere" (spec §7.4, appendix §4.8): the controls sheet's Expanded state, opened by ⓘ or a drag. The
 * title and "Færdig", the section "I opkaldet (%d)" ([section]; none in the lobby, where it lists the group),
 * then a row each: a 40 dp picture, 24 dp, the name, and the mic-slash when muted; 48 dp to spare at the end.
 */
@Composable
fun ParticipantsList(rows: List<ParticipantRow>, section: String?, strings: CallStrings, onDone: () -> Unit, modifier: Modifier = Modifier) {
    Column(modifier) {
        Row(Modifier.fillMaxWidth().padding(start = 24.dp, end = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(
                strings("participants"), style = MaterialTheme.typography.titleLarge, color = Color.White,
                modifier = Modifier.weight(1f).semantics { heading() },
            )
            TextButton(onClick = onDone) { Text(strings("done"), color = Color.White) }
        }
        if (section != null) {
            Text(
                section, style = MaterialTheme.typography.titleSmall, color = Color.White.copy(alpha = 0.7f),
                modifier = Modifier.padding(start = 24.dp, end = 24.dp, top = 16.dp, bottom = 8.dp).semantics { heading() },
            )
        }
        LazyColumn(Modifier.weight(1f)) {
            items(rows, key = { it.id }) { r ->
                Row(Modifier.fillMaxWidth().padding(horizontal = 24.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                    Avatar(rememberAvatar(r.avatarUrl), r.name, 40.dp)
                    Spacer(Modifier.width(24.dp))
                    Text(
                        r.name, style = MaterialTheme.typography.bodyLarge, color = Color.White, maxLines = 1, overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f),
                    )
                    if (r.muted) {
                        Icon(
                            painterResource(R.drawable.ic_call_mic_off), contentDescription = strings("micOff"),
                            tint = Color.White.copy(alpha = 0.7f), modifier = Modifier.padding(start = 8.dp).size(20.dp),
                        )
                    }
                }
            }
            item { Spacer(Modifier.height(48.dp)) }
        }
    }
}
