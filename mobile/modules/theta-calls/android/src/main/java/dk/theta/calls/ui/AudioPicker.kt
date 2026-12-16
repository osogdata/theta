@file:OptIn(ExperimentalMaterial3Api::class)

package dk.theta.calls.ui

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.selection.selectable
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import dk.theta.calls.AudioOutputs
import dk.theta.calls.OutputDevice
import dk.theta.calls.R
import dk.theta.calls.core.AudioRoute
import dk.theta.calls.core.AudioRoute.Output
import dk.theta.calls.core.CallStrings
import kotlinx.coroutines.launch

private fun icon(o: Output): Int = when (o) {
    Output.EARPIECE -> R.drawable.ic_call_earpiece
    Output.SPEAKER -> R.drawable.ic_call_speaker
    Output.WIRED -> R.drawable.ic_call_headset
    Output.BLUETOOTH -> R.drawable.ic_call_bluetooth
}

/**
 * The audio button (A9, appendix §6.4). With the picker: the output in use and a 16 dp dropdown triangle;
 * a tap opens "Lydudgang". Otherwise it reads as a speaker switch: the speaker icon, light while the speaker
 * is in use; a tap moves to the next output.
 */
@Composable
fun AudioButton(audio: AudioOutputs, strings: CallStrings, size: Dp, onCycle: () -> Unit, onPicker: () -> Unit) {
    val outputs = audio.known
    val picker = AudioRoute.usesPicker(outputs)
    val current = audio.current
    val lit = !picker && current != null && current != Output.EARPIECE
    CallButton(
        icon = if (picker) icon(current ?: Output.SPEAKER) else R.drawable.ic_call_speaker,
        description = strings("audioOutput"),
        size = size,
        iconSize = 28.dp,
        container = if (lit) CallColors.ToggleOff else CallColors.ToggleOn,
        tint = if (lit) Color.Black else Color.White,
        // Where the sound goes: the output's name with the picker, else whether the speaker is on.
        state = if (picker) current?.let { c -> audio.devices.firstOrNull { it.output == c }?.let { name(it, strings) } }
        else if (lit) strings("speakerOn") else strings("speakerOff"),
        badge = if (picker) {
            {
                Box(Modifier.fillMaxSize().padding(end = 2.dp, bottom = 2.dp), contentAlignment = Alignment.BottomEnd) {
                    Icon(painterResource(R.drawable.ic_call_chevron_down), null, tint = Color.White, modifier = Modifier.size(16.dp))
                }
            }
        } else {
            null
        },
        // Nothing to switch to until the handler has said what there is.
        onClick = { if (audio.devices.isEmpty()) Unit else if (picker) onPicker() else onCycle() },
    )
}

/** "Lydudgang" (appendix §6.4): a radio list, rows 56 dp, 16 dp in from the sides; a pick closes it. */
@Composable
fun AudioPickerSheet(audio: AudioOutputs, strings: CallStrings, onPick: (OutputDevice) -> Unit, onDismiss: () -> Unit) {
    val state = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    val scope = rememberCoroutineScope()
    ModalBottomSheet(onDismissRequest = onDismiss, sheetState = state) {
        Column(Modifier.fillMaxWidth().padding(bottom = 16.dp)) {
            Text(
                strings("audioOutput"),
                style = MaterialTheme.typography.titleLarge,
                modifier = Modifier.padding(horizontal = 16.dp).padding(bottom = 8.dp),
            )
            for (d in audio.devices) {
                val selected = d.output == audio.current
                Row(
                    Modifier
                        .fillMaxWidth()
                        .height(56.dp)
                        .selectable(selected = selected, role = Role.RadioButton) {
                            onPick(d)
                            scope.launch { state.hide() }.invokeOnCompletion { onDismiss() }
                        }
                        .padding(horizontal = 16.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    RadioButton(selected = selected, onClick = null)
                    Spacer(Modifier.width(16.dp))
                    Icon(painterResource(icon(d.output)), contentDescription = null)
                    Spacer(Modifier.width(16.dp))
                    Text(name(d, strings), style = MaterialTheme.typography.bodyLarge)
                }
            }
        }
    }
}

private fun name(d: OutputDevice, strings: CallStrings): String = when (d.output) {
    Output.EARPIECE -> strings("outputEarpiece")
    Output.SPEAKER -> strings("outputSpeaker")
    Output.WIRED -> strings("outputWired")
    Output.BLUETOOTH -> d.name?.takeIf { it.isNotBlank() } ?: strings("outputBluetooth")
}
