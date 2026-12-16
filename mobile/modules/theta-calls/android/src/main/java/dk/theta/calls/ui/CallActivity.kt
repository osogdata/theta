package dk.theta.calls.ui

import android.Manifest
import android.app.PictureInPictureParams
import android.content.Intent
import android.content.res.Configuration
import android.content.pm.PackageManager
import android.graphics.Color as AndroidColor
import android.media.AudioManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.util.Rational
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.SystemBarStyle
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.PointerEventType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.core.content.ContextCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.lifecycle.Lifecycle
import dk.theta.calls.CallActionReceiver
import dk.theta.calls.CallCenter
import dk.theta.calls.CallController
import dk.theta.calls.CallNotifications
import dk.theta.calls.CallResources
import dk.theta.calls.DebugLine
import dk.theta.calls.SessionStore
import dk.theta.calls.core.CallStrings
import dk.theta.calls.core.Device
import dk.theta.calls.core.Event
import dk.theta.calls.core.Phase
import dk.theta.calls.core.PhoneState
import dk.theta.calls.core.PipAspect

/**
 * The call screen: its own task, over the lock screen (manifest, A8), always dark, edge to edge. The ring
 * (IncomingScreen), the 1:1 call (OneToOneScreen) and, over either, the permission sheet (F13), which outlives
 * a call that could not start. A live call shrinks to the system picture-in-picture (A10, PipScreen) on back,
 * Home and auto-enter; our camera goes off when the screen stops outside it (Signal §3.12). An answer (the
 * notification's Besvar, the full-screen screen's or the in-app one) starts CallService before anything else
 * (A2). An intent for a call that is no longer here (it ended meanwhile, or the process was started again)
 * closes it; a ring whose process died gets Task 5's recovery.
 */
class CallActivity : ComponentActivity() {
    private var controller: CallController? = null
    /** The answer waiting for the permission prompt: with video, its spike path, and whether the camera was asked. */
    private var pendingAnswer: PendingAnswer? = null
    private var asking: Device? = null
    /** A ring this process does not hold (it died after the ring; spike §2): its id, until Besvar rebuilds it. */
    private var lostCallId: Long? = null
    /** That ring was a group's (its answer intent says): answered from the notification, the group rule applies. */
    private var lostIsGroup = false
    private var recovering by mutableStateOf(false)
    /** In the system picture-in-picture window: PipScreen draws. */
    private var inPip by mutableStateOf(false)
    /** The PiP window's shape as last set (A10): 9:16, then the video's on 31+. */
    private var pipAspect = PipAspect.initial(portrait = true)

    private class PendingAnswer(val video: Boolean, val path: String, val askedCamera: Boolean)

    /**
     * Fable #3: a screen recreated while the answer's permission prompt is up (rotation, the system reclaiming it) gets
     * the prompt's result, so it keeps the answer waiting for it; and it keeps the answer intent's rewrite, since the
     * system hands a recreated Activity its intent as first delivered and an ACTION_ANSWER must not answer twice.
     */
    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        intent?.action?.let { outState.putString(STATE_ACTION, it) }
        pendingAnswer?.let { a ->
            outState.putBoolean(STATE_ANSWER_VIDEO, a.video)
            outState.putString(STATE_ANSWER_PATH, a.path)
            outState.putBoolean(STATE_ANSWER_CAMERA, a.askedCamera)
        }
    }

    private fun restore(saved: Bundle?) {
        if (saved == null) return
        saved.getString(STATE_ACTION)?.let { intent?.action = it }
        saved.getString(STATE_ANSWER_PATH)?.let { path ->
            pendingAnswer = PendingAnswer(saved.getBoolean(STATE_ANSWER_VIDEO), path, saved.getBoolean(STATE_ANSWER_CAMERA))
        }
    }

    private val answerPermissions = registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { r ->
        val a = pendingAnswer ?: return@registerForActivityResult
        pendingAnswer = null
        if (r[Manifest.permission.RECORD_AUDIO] != true && !granted(Manifest.permission.RECORD_AUDIO)) {
            // A16: no mic, no answer; the sheet says why (and keeps this screen until it is closed).
            val c = controller
            if (c != null) return@registerForActivityResult c.micDeniedOnAnswer()
            lostCallId?.let { CallCenter.micDeniedWithoutCall(this, it) } ?: finishAndRemoveTask()
            return@registerForActivityResult
        }
        // Answered without the camera it was asked for: the call goes on without video, the sheet says why (also
        // for a ring rebuilt after the process died, once its controller exists).
        proceed(a.video, a.path, cameraDenied = a.askedCamera && !granted(Manifest.permission.CAMERA))
    }

    private val effectPermissions = registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { _ ->
        val d = asking ?: return@registerForActivityResult
        asking = null
        // Only for the call that asked: a ring may have closed a dial left at its prompt (D6) meanwhile.
        val by = askedBy
        askedBy = null
        by?.takeIf { it === controller }?.permissionResult(d, granted(permission(d)))
    }
    /** The controller whose permission [effectPermissions] asked for. */
    private var askedBy: CallController? = null

    private val cameraPermission = registerForActivityResult(ActivityResultContracts.RequestPermission()) { ok ->
        controller?.cameraTapped(ok)
    }

    /** F9: the lobby's background is the camera, asked for as it opens. */
    private val lobbyCamera = registerForActivityResult(ActivityResultContracts.RequestPermission()) { ok ->
        asking = null
        controller?.lobbyCamera(ok)
    }
    /** The lobby asked once per call screen; a denial is not asked again. */
    private var lobbyCameraAsked = false

    private val actions = object : CallActions {
        override fun back() = this@CallActivity.back()

        override fun answer(withVideo: Boolean, path: String) = answerTapped(withVideo, path)

        override fun toggleCamera() = this@CallActivity.toggleCamera()

        override fun immersive(on: Boolean) {
            val w = WindowCompat.getInsetsController(window, window.decorView)
            if (on) {
                w.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
                w.hide(WindowInsetsCompat.Type.systemBars())
            } else {
                w.show(WindowInsetsCompat.Type.systemBars())
            }
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge(SystemBarStyle.dark(AndroidColor.TRANSPARENT), SystemBarStyle.dark(AndroidColor.TRANSPARENT))
        super.onCreate(savedInstanceState)
        // Light icons on black, whatever the app's theme says.
        WindowCompat.getInsetsController(window, window.decorView).isAppearanceLightStatusBars = false
        // The volume keys set the call's volume (appendix §6.6).
        volumeControlStream = AudioManager.STREAM_VOICE_CALL
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() = back()
        })
        CallCenter.attach(this)
        restore(savedInstanceState)
        show(intent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        show(intent)
    }

    override fun onStart() {
        super.onStart()
        controller?.screenVisible(true)
    }

    override fun onStop() {
        super.onStop()
        val c = controller
        // A10, Signal §3.12: stopped (Home, the lock, the PiP window locked or closed; entering PiP only pauses),
        // our camera goes off, except beside another app in multi-window.
        if (c != null && !isInMultiWindowMode) c.cameraOffForStop()
        c?.screenVisible(false)
        // D6: a dial at its permission check (nothing sent) whose screen went behind with no prompt up for it: this
        // screen is out of Recents and nothing would bring it back to ask, so it closes. With the prompt up it
        // stays, and turns nothing away (`blocksRing`); its conversation's call button shows it again.
        if (c != null && !c.closed && c.state.phase == Phase.PREFLIGHT && asking == null && !isChangingConfigurations) {
            c.handle(Event.HangUpTapped)
        }
    }

    override fun onUserLeaveHint() {
        super.onUserLeaveHint()
        // Our own permission prompt or Settings leave a hint too (26-30): that is not Home.
        if (openingOwn) {
            openingOwn = false
            return
        }
        // Home: into the PiP window. From 31 auto-enter does it, with the system's own animation.
        if (Build.VERSION.SDK_INT < 31) enterPip()
    }

    /** Set while this screen opens its own permission prompt or Settings (onUserLeaveHint is not Home then). */
    private var openingOwn = false

    private fun own(open: () -> Unit) {
        openingOwn = true
        open()
    }

    override fun onPictureInPictureModeChanged(isInPictureInPictureMode: Boolean, newConfig: Configuration) {
        super.onPictureInPictureModeChanged(isInPictureInPictureMode, newConfig)
        inPip = isInPictureInPictureMode
        // No pill in the window, and none waiting for the screen's return (appendix §3.12).
        val c = controller ?: return
        c.pipChanged(isInPictureInPictureMode)
        if (isInPictureInPictureMode) c.pill?.let(c::clearPill)
    }

    override fun onResume() {
        super.onResume()
        openingOwn = false
        askLobbyCamera()
        askPendingPermission()
        // A2: the service was refused; in front, it may start now.
        controller?.retryService()
    }

    override fun onDestroy() {
        // A sheet that outlived its call goes with the screen that showed it; an idle lobby (swiped from Recents), or a
        // dial still at its permission check (D6), with it: nothing else would ever close it.
        if (isFinishing) {
            CallCenter.dropOwnerlessSheet()
            controller?.takeIf { !it.closed && it.machine.unsent }?.handle(Event.HangUpTapped)
        }
        CallCenter.detach(this)
        super.onDestroy()
    }

    /**
     * Back and the back arrow: a live call into the PiP window (A10); a ring rings on and anything else goes on
     * behind (its notification leads back). A group's lobby is left (appendix §4.2), joining or not.
     */
    private fun back() {
        val c = controller
        if (c != null && !c.closed && c.machine.showsLobby) return c.handle(Event.HangUpTapped)
        if (!enterPip()) moveTaskToBack(true)
    }

    /** JS `minimise()` (the app navigated): a call on its way or live, with this screen in front, shrinks (A10). */
    fun minimiseForNavigation() {
        enterPip()
    }

    private val pipSupported: Boolean
        get() = Build.VERSION.SDK_INT >= 26 && packageManager.hasSystemFeature(PackageManager.FEATURE_PICTURE_IN_PICTURE)

    /** A10: a call on its way or live, never a ring, a group lobby, or with a sheet open (permission, participants). */
    private val canEnterPip: Boolean
        get() {
            val c = controller?.takeIf { !it.closed } ?: return false
            return pipSupported && mayShrink(c)
        }

    private fun mayShrink(c: CallController) =
        c.state.phase.minimisesOnNavigation && !c.machine.showsLobby && CallCenter.sheet == null && !c.infoOpen

    private fun pipParams(): PictureInPictureParams? {
        if (Build.VERSION.SDK_INT < 26) return null
        val b = PictureInPictureParams.Builder().setAspectRatio(Rational(pipAspect.first, pipAspect.second))
        if (Build.VERSION.SDK_INT >= 31) b.setAutoEnterEnabled(canEnterPip)
        return b.build()
    }

    /** true when the window is (now) in PiP. */
    private fun enterPip(): Boolean {
        if (isInPictureInPictureMode) return true
        if (!canEnterPip || Build.VERSION.SDK_INT < 26) return false
        return try {
            enterPictureInPictureMode(pipParams()!!)
        } catch (e: Exception) {
            // IllegalStateException, or IllegalArgumentException for a ratio the system will not take (Fable #2).
            false
        }
    }

    /**
     * The PiP parameters follow the call (A10): auto-enter only while it may shrink, and on 31+ the shape of the
     * other person's video (else ours), clamped, changed only by more than 10 %.
     */
    @Composable
    private fun PipParams(c: CallController) {
        val allowed = mayShrink(c)
        val frame = if (Build.VERSION.SDK_INT >= 31) c.remoteFrame ?: c.localFrame else null
        LaunchedEffect(allowed, frame) {
            if (!pipSupported) return@LaunchedEffect
            frame?.let { (w, h) -> PipAspect.of(w, h) }?.takeIf { PipAspect.changed(pipAspect, it) }?.let { pipAspect = it }
            try {
                setPictureInPictureParams(pipParams()!!)
            } catch (e: Exception) {
                // A ratio the system will not take (IllegalArgumentException), or no PiP now: the last one stays (Fable #2).
            }
        }
    }

    private fun show(i: Intent) {
        // The singleTask screen is reused: a new call starts without the last one's window flags.
        @Suppress("DEPRECATION")
        window.clearFlags(WindowManager.LayoutParams.FLAG_IGNORE_CHEEK_PRESSES or WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        val id = i.getLongExtra(EXTRA_CALL_ID, -1L)
        val c = CallCenter.controller?.takeIf { !it.closed && (id == -1L || it.state.callId == id) }
        val ring = i.action == ACTION_ANSWER || i.action == ACTION_SHOW_INCOMING
        if (c == null && (id == -1L || !ring || CallCenter.controller?.closed == false)) {
            finishAndRemoveTask()
            return
        }
        if (controller !== c) lobbyCameraAsked = false
        controller = c
        if (c != null) {
            if (lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)) c.screenVisible(true)
            setCall(c)
            if (lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)) askLobbyCamera()
        } else {
            // Spike §2, killed app: the ring outlived its process. Besvar asks the server (CallCenter.recoverAnswer).
            lostCallId = id
            lostIsGroup = i.getBooleanExtra(EXTRA_GROUP, false)
            val video = i.getBooleanExtra(EXTRA_VIDEO, false)
            val strings = CallResources.strings(this, SessionStore.session(this)?.locale ?: "da")
            setContent {
                Root {
                    LostRingScreen(strings, video, recovering, back = ::back, decline = {
                        CallCenter.decline(applicationContext, id, CallActionReceiver.CAP_MS) { }
                        finishAndRemoveTask()
                    }, answer = { v -> answerTapped(v, "fsi") })
                }
            }
        }
        if (i.action == ACTION_ANSWER) {
            // Once: a recreated Activity must not answer again.
            i.setAction(ACTION_SHOW_INCOMING)
            answerTapped(i.getBooleanExtra(EXTRA_VIDEO, false), "notif-action")
        }
    }

    private fun setCall(c: CallController) {
        setContent {
            Root {
                WindowFlags(c)
                LobbyLock(c)
                PipParams(c)
                if (inPip) PipScreen(c) else CallScreen(c, actions)
            }
        }
    }

    /** The theme, black behind everything, and the permission sheet over it all. */
    @Composable
    private fun Root(content: @Composable () -> Unit) {
        CallTheme {
            Box(Modifier.fillMaxSize().background(Color.Black).then(if (DebugLine.enabled) DebugTouches else Modifier)) {
                content()
                // Never in the PiP window (it cannot be entered with one open; one coming up meanwhile waits).
                CallCenter.sheet?.takeIf { !inPip }?.let { r ->
                    PermissionSheet(r, openSettings = ::openSettings, close = { retry -> CallCenter.sheetClosed(retry) })
                }
            }
        }
    }

    /** Debug builds: every finger that comes down anywhere in the call screen, seen first (and never consumed). */
    private val DebugTouches = Modifier.pointerInput(Unit) {
        awaitPointerEventScope {
            while (true) {
                val e = awaitPointerEvent(PointerEventPass.Initial)
                if (e.type == PointerEventType.Press) {
                    val p = e.changes.first().position
                    CallCenter.debugTouch = "down ${p.x.toInt()},${p.y.toInt()} pointers=${e.changes.size}"
                }
            }
        }
    }

    /** A8: a lobby is no call yet: it does not show over the lock screen or wake it, as a ring and a call do. */
    @Composable
    private fun LobbyLock(c: CallController) {
        val lobby = c.state.let { c.machine.showsLobby }
        LaunchedEffect(lobby) {
            if (Build.VERSION.SDK_INT >= 27) {
                setShowWhenLocked(!lobby)
                setTurnScreenOn(!lobby)
            }
        }
    }

    /** The lobby's camera, once, as it opens: its preview is the background (CallController.lobbyCamera). */
    private fun askLobbyCamera() {
        val c = controller ?: return
        if (lobbyCameraAsked || asking != null || c.state.phase != Phase.LOBBY || !c.state.cameraOn) return
        lobbyCameraAsked = true
        if (granted(Manifest.permission.CAMERA)) return c.lobbyCamera(true)
        asking = Device.CAMERA
        own { lobbyCamera.launch(Manifest.permission.CAMERA) }
    }

    /** Appendix §3.14: video keeps the screen on; once connected, a cheek on the glass presses nothing. */
    @Composable
    private fun WindowFlags(c: CallController) {
        val keepOn = c.lock == PhoneState.Lock.IN_VIDEO
        LaunchedEffect(keepOn) {
            if (keepOn) window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON) else window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        }
        val connected = c.state.connectedAt != null
        LaunchedEffect(connected) {
            @Suppress("DEPRECATION")
            if (connected) {
                window.addFlags(WindowManager.LayoutParams.FLAG_IGNORE_CHEEK_PRESSES)
            } else {
                window.clearFlags(WindowManager.LayoutParams.FLAG_IGNORE_CHEEK_PRESSES)
            }
        }
    }

    /** "Åbn Indstillinger": the app's own settings page, where Tilladelser is. */
    private fun openSettings() {
        try {
            own { startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", packageName, null))) }
        } catch (_: Exception) {
        }
    }

    /** The video button, and the camera sheet's "Prøv igen": turning on asks for the camera first. */
    fun toggleCamera() {
        val c = controller ?: return
        if (c.state.cameraOn) return c.cameraTapped(true)
        if (!packageManager.hasSystemFeature(PackageManager.FEATURE_CAMERA_ANY)) return
        if (granted(Manifest.permission.CAMERA)) c.cameraTapped(true) else own { cameraPermission.launch(Manifest.permission.CAMERA) }
    }

    private fun answerTapped(withVideo: Boolean, path: String) {
        val c = controller
        if (pendingAnswer != null || recovering) return
        if (c == null) {
            // The ring stops at the tap, whatever the server says next.
            CallNotifications.cancelRing(this, lostCallId ?: return)
        } else if (c.state.phase != Phase.INCOMING) {
            return
        }
        // A group ring answered from the notification (spec §7.2): the camera only if it is already allowed, so no
        // prompt but the mic's comes before the call. A ring whose process died too (its intent says it is a group's).
        val group = c?.state?.isGroup ?: lostIsGroup
        @Suppress("NAME_SHADOWING")
        val withVideo = if (group && path == "notif-action") withVideo && granted(Manifest.permission.CAMERA) else withVideo
        if (!packageManager.hasSystemFeature(PackageManager.FEATURE_MICROPHONE)) {
            // No mic at all: listen-only, as iOS (A16).
            c?.handle(Event.MicrophoneMissing)
            return proceed(withVideo, path)
        }
        val missing = buildList {
            if (!granted(Manifest.permission.RECORD_AUDIO)) add(Manifest.permission.RECORD_AUDIO)
            if (Build.VERSION.SDK_INT >= 31 && !granted(Manifest.permission.BLUETOOTH_CONNECT)) add(Manifest.permission.BLUETOOTH_CONNECT)
            if (withVideo && !granted(Manifest.permission.CAMERA) && packageManager.hasSystemFeature(PackageManager.FEATURE_CAMERA_ANY)) {
                add(Manifest.permission.CAMERA)
            }
        }
        // Asked when the mic is missing, or the camera for a video answer; Bluetooth only rides along with them (A9).
        val askCamera = Manifest.permission.CAMERA in missing
        if (!granted(Manifest.permission.RECORD_AUDIO) || askCamera) {
            pendingAnswer = PendingAnswer(withVideo, path, askCamera)
            own { answerPermissions.launch(missing.toTypedArray()) }
            return
        }
        proceed(withVideo, path)
    }

    /** Granted: CallService now, synchronously, in the tap (A2); for a lost ring, then the server is asked. */
    private fun proceed(withVideo: Boolean, path: String, cameraDenied: Boolean = false) {
        if (gone) return
        val c = controller
        if (c != null) {
            c.answer(withVideo && granted(Manifest.permission.CAMERA), path)
            if (cameraDenied) c.cameraDeniedOnAnswer()
            return
        }
        val id = lostCallId ?: return
        recovering = true
        CallCenter.recoverAnswer(this, id, withVideo, path) { answered ->
            recovering = false
            // The server answered after this screen went (closed, or the system destroyed it): nothing to draw on.
            if (gone) return@recoverAnswer
            val rebuilt = CallCenter.controller?.takeIf { answered && !it.closed && it.state.callId == id }
            if (rebuilt == null) return@recoverAnswer finishAndRemoveTask()
            lostCallId = null
            controller = rebuilt
            if (lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)) rebuilt.screenVisible(true)
            setCall(rebuilt)
            if (cameraDenied) rebuilt.cameraDeniedOnAnswer()
        }
    }

    /** A `RequestPermission` the machine made while this screen was not resumed (or now, when it is). */
    fun askPendingPermission() {
        if (asking != null) return
        val c = controller ?: return
        val d = c.takePendingPermission() ?: return
        asking = d
        askedBy = c
        val list = if (d == Device.MICROPHONE && Build.VERSION.SDK_INT >= 31) {
            arrayOf(Manifest.permission.RECORD_AUDIO, Manifest.permission.BLUETOOTH_CONNECT)
        } else {
            arrayOf(permission(d))
        }
        own { effectPermissions.launch(list) }
    }

    /** Finishing or destroyed: a late callback draws and finishes nothing. */
    private val gone: Boolean get() = isFinishing || isDestroyed

    private fun permission(d: Device) = if (d == Device.MICROPHONE) Manifest.permission.RECORD_AUDIO else Manifest.permission.CAMERA

    private fun granted(p: String) = ContextCompat.checkSelfPermission(this, p) == PackageManager.PERMISSION_GRANTED

    companion object {
        const val ACTION_SHOW_INCOMING = "dk.theta.calls.SHOW_INCOMING"
        const val ACTION_SHOW_CALL = "dk.theta.calls.SHOW_CALL"
        const val ACTION_ANSWER = "dk.theta.calls.ANSWER"
        const val EXTRA_CALL_ID = "callId"
        const val EXTRA_VIDEO = "video"
        const val EXTRA_GROUP = "group"
        private const val STATE_ACTION = "action"
        private const val STATE_ANSWER_VIDEO = "answerVideo"
        private const val STATE_ANSWER_PATH = "answerPath"
        private const val STATE_ANSWER_CAMERA = "answerCamera"
    }
}

/** A ring whose process died (spike §2): no name until the server is asked; Afvis and Besvar as any ring. */
@Composable
private fun LostRingScreen(
    strings: CallStrings,
    video: Boolean,
    recovering: Boolean,
    back: () -> Unit,
    decline: () -> Unit,
    answer: (withVideo: Boolean) -> Unit,
) {
    val status = if (recovering) strings("connecting") else if (video) strings("videoCallIncoming") else strings("voiceCallIncoming")
    IncomingScreen(
        IncomingModel(name = "", avatar = null, video = video, status = status, buttons = !recovering),
        strings,
        onBack = back,
        onDecline = decline,
        onAnswer = answer,
    )
}
