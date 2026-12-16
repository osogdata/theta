@file:OptIn(ExperimentalMaterial3Api::class)

package dk.theta.calls.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dk.theta.calls.CallController
import dk.theta.calls.R
import dk.theta.calls.core.AudioRoute
import dk.theta.calls.core.CallConstants
import dk.theta.calls.core.CallLayout
import dk.theta.calls.core.GridLayout

/**
 * The group lobby (F9, spec §7.1, appendix §4.2): your camera preview under a 40 % black scrim (camera off: the
 * video-slash and "Dit kamera er slukket" over your blurred picture); a transparent top bar with back (which
 * leaves) and ⓘ (the group's people); the group's 96 dp picture, its name and who will be rung, notified or is
 * in the call; the 48 dp flip at the bottom of the preview; the controls `[lyd?] [video] [mikrofon] [ring?]`
 * and under them the big button: "Start opkald", "Deltag" or "Opkaldet er fuldt" (still tappable: its 8 s
 * toast), a spinner while joining. A lost connection comes back here with its notice.
 */
@Composable
fun LobbyScreen(c: CallController, actions: CallActions) {
    val s = c.state
    val strings = c.strings
    val l = c.lobby
    val egl = c.egl
    val local = c.localVideo?.takeIf { s.cameraOn }
    var members by remember { mutableStateOf(false) }
    var picker by remember { mutableStateOf(false) }
    val size = CallLayout.buttonSize(LocalConfiguration.current.smallestScreenWidthDp).dp
    // No room yet, so no outputs to pick between: only once the room's audio handler reports them.
    val audioVisible = c.audio.current != null && AudioRoute.buttonVisible(s.cameraOn, c.audio.known)
    val controls = CallLayout.controls(audioVisible, lobby = true, ringToggle = l.bell != GridLayout.Bell.HIDDEN)

    Box(Modifier.fillMaxSize()) {
        if (local != null && egl != null) {
            LocalPreview(local, egl, c.localFront) { w, h -> c.localFrame = w to h }
        } else {
            BlurredAvatar(c.selfAvatar ?: c.avatar, 15.dp, dim = 0f)
        }
        Box(Modifier.fillMaxSize().background(Color.Black.copy(alpha = 0.4f)))
        if (!s.cameraOn) {
            Column(Modifier.align(Alignment.Center), horizontalAlignment = Alignment.CenterHorizontally) {
                Icon(painterResource(R.drawable.ic_call_video_off), contentDescription = null, tint = Color.White, modifier = Modifier.size(28.dp))
                Spacer(Modifier.height(8.dp))
                Text(strings("cameraIsOff"), style = MaterialTheme.typography.bodyMedium.onVideo())
            }
        }
        Column(Modifier.fillMaxSize().statusBarsPadding().navigationBarsPadding(), horizontalAlignment = Alignment.CenterHorizontally) {
            Row(Modifier.fillMaxWidth().height(64.dp), verticalAlignment = Alignment.CenterVertically) {
                BackArrow(strings("close"), actions::back)
                Spacer(Modifier.weight(1f))
                Box(Modifier.padding(end = 16.dp)) { InfoButton(strings("participants")) { members = true } }
            }
            if (l.connectionLost) {
                Text(
                    strings("connectionLost"), style = MaterialTheme.typography.bodyMedium, color = Color.White, textAlign = TextAlign.Center,
                    modifier = Modifier.padding(horizontal = 16.dp).fillMaxWidth()
                        .background(CallColors.HangUp.copy(alpha = 0.85f), RoundedCornerShape(12.dp)).padding(12.dp),
                )
            }
            Box(Modifier.padding(top = 8.dp)) { Avatar(c.avatar, c.peerName, 96.dp) }
            Text(
                c.peerName, style = MaterialTheme.typography.headlineMedium.onVideo(), textAlign = TextAlign.Center,
                maxLines = 2, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(top = 16.dp, start = 24.dp, end = 24.dp),
            )
            if (l.status.isNotEmpty()) {
                Text(
                    l.status, style = MaterialTheme.typography.bodyMedium.onVideo(), textAlign = TextAlign.Center,
                    modifier = Modifier.padding(top = 8.dp, start = 16.dp, end = 16.dp),
                )
            }
            Spacer(Modifier.weight(1f))
            if (local != null) {
                Box(Modifier.fillMaxWidth().padding(end = 16.dp, bottom = 16.dp), contentAlignment = Alignment.CenterEnd) {
                    CallButton(R.drawable.ic_call_flip, strings("flipCamera"), 48.dp, 24.dp, CallColors.Surface70, Color.White, onClick = c::flipCamera)
                }
            }
            Row(
                Modifier.fillMaxWidth().padding(horizontal = 16.dp),
                horizontalArrangement = SpaceBetweenUpTo(20.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                for (control in controls) {
                    when (control) {
                        CallLayout.Control.AUDIO -> AudioButton(c.audio, strings, size, onCycle = c::cycleOutput, onPicker = { picker = true })
                        CallLayout.Control.VIDEO -> Toggle(
                            on = s.cameraOn, onIcon = R.drawable.ic_call_video, offIcon = R.drawable.ic_call_video_off,
                            label = strings("camera"), state = if (s.cameraOn) strings("stateOn") else strings("stateOff"), size = size,
                        ) { if (!l.joining) actions.toggleCamera() }
                        CallLayout.Control.MIC -> Toggle(
                            on = s.micOn, onIcon = R.drawable.ic_call_mic, offIcon = R.drawable.ic_call_mic_off,
                            label = strings("microphone"), state = if (s.micOn) strings("stateOn") else strings("stateOff"), size = size,
                        ) { c.micTapped() }
                        // Light while it rings everyone; drawn disabled above eight members (a tap says why).
                        CallLayout.Control.RING -> {
                            val ringing = l.bell == GridLayout.Bell.ON
                            CallButton(
                                if (ringing) R.drawable.ic_call_bell else R.drawable.ic_call_bell_off,
                                strings(if (ringing) "ringOn" else "ringOff"), size, 28.dp,
                                container = if (ringing) CallColors.ToggleOff else CallColors.ToggleOn,
                                tint = if (ringing) Color.Black else Color.White,
                                modifier = Modifier.alpha(if (l.bell == GridLayout.Bell.DISABLED) 0.5f else 1f),
                                onClick = c::bellTapped,
                            )
                        }
                        CallLayout.Control.HANG_UP -> Unit
                    }
                }
            }
            StartButton(c, l)
            Spacer(Modifier.height(16.dp))
        }
        TogglePill(c.pill, c::clearPill, Modifier.fillMaxWidth().statusBarsPadding().padding(top = 72.dp))
        TogglePill(
            c.toast, c::clearToast, Modifier.fillMaxWidth().statusBarsPadding().padding(top = 8.dp, start = 16.dp, end = 16.dp),
            hold = CallConstants.CALL_FULL_TOAST,
        )
    }
    if (members) MembersSheet(c, onDismiss = { members = false })
    if (picker) AudioPickerSheet(c.audio, strings, onPick = c::selectOutput, onDismiss = { picker = false })
}

/** 56 dp, padded 48/18, green as on the web and iOS; grey while full (still tappable); a spinner while joining. */
@Composable
private fun StartButton(c: CallController, l: CallController.LobbyModel) {
    val strings = c.strings
    val label = when (l.button) {
        GridLayout.StartButton.START -> strings("startCall")
        GridLayout.StartButton.JOIN -> strings("join")
        GridLayout.StartButton.FULL -> strings("callFull")
    }
    val full = l.button == GridLayout.StartButton.FULL && !l.joining
    Button(
        onClick = c::lobbyStartTapped,
        colors = ButtonDefaults.buttonColors(containerColor = if (full) Color.White.copy(alpha = 0.25f) else CallColors.Answer, contentColor = Color.White),
        contentPadding = PaddingValues(horizontal = 48.dp, vertical = 18.dp),
        modifier = Modifier.padding(top = 30.dp).height(56.dp).widthIn(min = 168.dp)
            .semantics { if (l.joining) contentDescription = strings("connecting") },
    ) {
        if (l.joining) {
            CircularProgressIndicator(Modifier.size(20.dp).fillMaxHeight(), color = Color.White, strokeWidth = 2.dp)
        } else {
            Text(label, style = MaterialTheme.typography.titleMedium)
        }
    }
}

/** The lobby's ⓘ: the group's people (who will be rung or notified), in a sheet of its own. */
@Composable
private fun MembersSheet(c: CallController, onDismiss: () -> Unit) {
    val state = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    val rows = c.directory?.participants.orEmpty().map { seat ->
        ParticipantRow(seat.user.id, c.name(seat.user.id), c.avatarUrl(seat.user.id), muted = false)
    }
    ModalBottomSheet(onDismissRequest = onDismiss, sheetState = state, containerColor = CallColors.Sheet) {
        ParticipantsList(rows, section = null, strings = c.strings, onDone = onDismiss, modifier = Modifier.fillMaxWidth().listHeight())
    }
}

/** At least 66 % of the screen, as the call's own list (appendix §3.2). */
@Composable
private fun Modifier.listHeight(): Modifier {
    val h = LocalConfiguration.current.screenHeightDp
    return this.then(Modifier.height((h * 0.66f).dp))
}
