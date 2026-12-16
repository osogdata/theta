@file:OptIn(ExperimentalMaterial3Api::class)

package dk.theta.calls.ui

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Button
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import dk.theta.calls.PermissionRequest
import dk.theta.calls.core.Device
import kotlinx.coroutines.launch

/**
 * F13 (spec §6.1): Theta may not use the microphone or the camera. Says so, gives the steps in the app's
 * settings, and offers "Åbn Indstillinger", "Prøv igen" (when there is something to try again) and "Luk".
 * Shown by the call screen, over a call that could not start too (it outlives it, CallCenter).
 */
@Composable
fun PermissionSheet(r: PermissionRequest, openSettings: () -> Unit, close: (retry: Boolean) -> Unit) {
    val strings = r.strings
    val mic = r.device == Device.MICROPHONE
    val state = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    val scope = rememberCoroutineScope()
    val dismiss = { retry: Boolean -> scope.launch { state.hide() }.invokeOnCompletion { close(retry) } }
    val steps = buildList {
        add(strings("stepOpenSettings"))
        add(strings("stepPermissions"))
        add(if (mic) strings("stepMicOn") else strings("stepCameraOn"))
        if (r.retry != null) add(strings("stepRetry"))
    }
    ModalBottomSheet(onDismissRequest = { close(false) }, sheetState = state) {
        Column(Modifier.fillMaxWidth().padding(horizontal = 24.dp).padding(bottom = 24.dp)) {
            Text(
                if (mic) strings("micDeniedTitle") else strings("cameraDeniedTitle"),
                style = MaterialTheme.typography.titleLarge,
                modifier = Modifier.semantics { heading() },
            )
            Spacer(Modifier.height(8.dp))
            Text(strings("deniedBodyAndroid"), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            Spacer(Modifier.height(16.dp))
            steps.forEachIndexed { i, s ->
                Text("${i + 1}. $s", style = MaterialTheme.typography.bodyMedium, modifier = Modifier.padding(vertical = 2.dp))
            }
            Spacer(Modifier.height(24.dp))
            Button(onClick = openSettings, modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp)) { Text(strings("openSettings")) }
            if (r.retry != null) {
                Spacer(Modifier.height(8.dp))
                OutlinedButton(onClick = { dismiss(true) }, modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp)) { Text(strings("retry")) }
            }
            Spacer(Modifier.height(8.dp))
            TextButton(onClick = { dismiss(false) }, modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp)) { Text(strings("close")) }
        }
    }
}
