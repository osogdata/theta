package dk.theta.calls.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import dk.theta.calls.CallController
import dk.theta.calls.RemotePeer
import dk.theta.calls.core.GridLayout

/**
 * The people past the grid's six (spec §7.3, appendix §3.10): a row of square cells at the bottom
 * (`GridLayout.overflowMetrics`: 96 dp, avatar 48, 10 apart, 16 in, rounded 24 on a compact window), in join
 * order, scrolling sideways; [endRoom] keeps clear of the self-PiP beside it.
 */
@Composable
fun OverflowStrip(peers: List<RemotePeer>, c: CallController, compact: Boolean, endRoom: Dp, modifier: Modifier = Modifier) {
    val m = GridLayout.overflowMetrics(compact)
    LazyRow(
        modifier,
        contentPadding = PaddingValues(start = m.inset.dp, end = m.inset.dp + endRoom),
        horizontalArrangement = Arrangement.spacedBy(m.spacing.dp),
    ) {
        items(peers, key = { it.userId }) { p ->
            GroupTile(
                p, c.name(p.userId), rememberAvatar(c.avatarUrl(p.userId)), c.egl, audioIndicator = false, strings = c.strings,
                modifier = Modifier.size(m.cell.dp).clip(RoundedCornerShape(m.radius.dp)), avatarSize = m.avatar.dp,
            )
        }
    }
}
