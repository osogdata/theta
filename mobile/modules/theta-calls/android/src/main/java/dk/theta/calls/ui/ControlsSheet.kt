@file:OptIn(ExperimentalMaterial3Api::class)

package dk.theta.calls.ui

import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.spring
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.navigationBarsIgnoringVisibility
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.windowInsetsBottomHeight
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.BottomSheetScaffold
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.SheetState
import androidx.compose.material3.SheetValue
import androidx.compose.material3.rememberBottomSheetScaffoldState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import dk.theta.calls.core.SheetMotion

/**
 * The sheet's own state (appendix §3.2): starts PartiallyExpanded (Hidden for a screen that opens on a call
 * already over); 56 dp / 125 dp/s; [confirm] guards Hidden and Expanded.
 */
@Composable
fun rememberControlsSheetState(hidden: Boolean, confirm: (SheetValue) -> Boolean): SheetState {
    val density = LocalDensity.current
    return remember(density) {
        SheetState(
            skipPartiallyExpanded = false,
            positionalThreshold = { with(density) { 56.dp.toPx() } },
            velocityThreshold = { with(density) { 125.dp.toPx() } },
            initialValue = if (hidden) SheetValue.Hidden else SheetValue.PartiallyExpanded,
            confirmValueChange = confirm,
            skipHiddenState = false,
        )
    }
}

/**
 * The controls (appendix §3.2, §3.4): an M3 bottom sheet scaffold with its own handle, at most 540 dp wide.
 * Peek is the measured controls (handle 22 + 9 + the row + 16 + the navigation bar), 88 dp until measured.
 * [content] gets the bottom padding it should keep clear, following the sheet by spring(1, 1500). A group gives
 * [info] (the participants): the sheet's Expanded state, at least 66 % of the screen, cross-faded with the
 * controls linearly in the drag (`SheetMotion`); each is composed only while it shows.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun ControlsSheet(
    state: SheetState,
    row: @Composable RowScope.() -> Unit,
    info: (@Composable (Modifier) -> Unit)? = null,
    content: @Composable (bottom: Dp) -> Unit,
) = BoxWithConstraints(Modifier.fillMaxSize()) {
    val density = LocalDensity.current
    val layoutH = constraints.maxHeight
    // The controls' own height (9 + the row + 16), measured while the row is there; the peek adds the handle and the
    // navigation bar as it is now (it comes and goes with the immersive mode, and is 0 on the very first frame).
    var controlsH by remember { mutableIntStateOf(0) }
    // The navigation bar's height even while it is hidden (immersive): the controls do not jump as it comes back.
    val nav = WindowInsets.navigationBarsIgnoringVisibility.getBottom(density)
    val peek = if (controlsH == 0) 88.dp else 22.dp + with(density) { (controlsH + nav).toDp() }
    val peekPx by rememberUpdatedState(with(density) { peek.toPx() })
    var sheetH by remember { mutableIntStateOf(0) }
    val hasInfo = info != null
    // 0 at the peek, 1 open; read where it is drawn, so a drag redraws without recomposing.
    val progress: () -> Float = {
        val from = layoutH - peekPx
        val to = (layoutH - sheetH).coerceAtLeast(0).toFloat()
        val offset = runCatching { state.requireOffset() }.getOrNull()
        if (!hasInfo || offset == null || from - to < 1f) 0f else ((from - offset) / (from - to)).coerceIn(0f, 1f)
    }
    // A sliver past the peek does not count: the list never lies, unseen, over the controls.
    val infoShown by remember(hasInfo, layoutH) { derivedStateOf { hasInfo && progress() > 0.01f } }
    val controlsShown by remember(layoutH) { derivedStateOf { SheetMotion.controlsAlpha(progress()) > 0f } }
    val bottom by animateDpAsState(
        if (state.targetValue == SheetValue.Hidden) 0.dp else peek,
        spring(dampingRatio = 1f, stiffness = 1500f),
        label = "contentBottom",
    )
    BottomSheetScaffold(
        scaffoldState = rememberBottomSheetScaffoldState(bottomSheetState = state),
        sheetPeekHeight = peek,
        sheetMaxWidth = 540.dp,
        sheetContainerColor = CallColors.Sheet,
        sheetContentColor = Color.White,
        sheetDragHandle = null,
        containerColor = Color.Black,
        contentColor = Color.White,
        sheetContent = {
            Column(Modifier.fillMaxWidth().onSizeChanged { sheetH = it.height }) {
                Box(Modifier.fillMaxWidth().height(22.dp), contentAlignment = Alignment.Center) {
                    Box(Modifier.size(32.dp, 4.dp).background(Color.White.copy(alpha = 0.4f), RoundedCornerShape(2.dp)))
                }
                val min = if (hasInfo) (with(density) { (layoutH * 0.66f).toDp() } - 22.dp).coerceAtLeast(0.dp) else 0.dp
                Box(Modifier.fillMaxWidth().heightIn(min = min)) {
                    // Under the controls: while both show, a tap in the controls' row is theirs.
                    if (infoShown) info?.invoke(Modifier.matchParentSize().graphicsLayer { alpha = SheetMotion.infoAlpha(progress()) })
                    Column(
                        Modifier
                            // Measured while the row is there: gone (the list fully open) it keeps the last height.
                            .onSizeChanged { if (controlsShown) controlsH = it.height }
                            .graphicsLayer { alpha = SheetMotion.controlsAlpha(progress()) }
                            .padding(top = 9.dp, bottom = 16.dp),
                        verticalArrangement = Arrangement.spacedBy(30.dp),
                    ) {
                        // Faded out entirely: not there for TalkBack or a tap.
                        if (controlsShown) {
                            Row(
                                Modifier.fillMaxWidth().padding(horizontal = 16.dp),
                                horizontalArrangement = SpaceBetweenUpTo(20.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                content = row,
                            )
                        }
                    }
                }
                Spacer(Modifier.windowInsetsBottomHeight(WindowInsets.navigationBarsIgnoringVisibility))
            }
        },
    ) { content(bottom) }
}

/** Space between the buttons, but never more than [max]: the row stays together in the middle on a wide screen. */
class SpaceBetweenUpTo(private val max: Dp) : Arrangement.Horizontal {
    override val spacing: Dp get() = 0.dp

    override fun Density.arrange(totalSize: Int, sizes: IntArray, layoutDirection: LayoutDirection, outPositions: IntArray) {
        val n = sizes.size
        if (n == 0) return
        val used = sizes.sum()
        val gap = if (n > 1) minOf(max.roundToPx(), (totalSize - used) / (n - 1)).coerceAtLeast(0) else 0
        var x = (totalSize - used - gap * (n - 1)) / 2
        for (i in 0 until n) {
            outPositions[i] = if (layoutDirection == LayoutDirection.Ltr) x else totalSize - x - sizes[i]
            x += sizes[i] + gap
        }
    }
}
