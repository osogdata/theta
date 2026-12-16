package dk.theta.calls

import android.Manifest
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.app.KeyguardManager
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.util.Log
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.core.content.ContextCompat
import dk.theta.calls.core.ApiCall
import dk.theta.calls.core.AudioRoute
import dk.theta.calls.core.Banner
import dk.theta.calls.core.BannerQueue
import dk.theta.calls.core.Call
import dk.theta.calls.core.CallApi
import dk.theta.calls.core.CallConstants
import dk.theta.calls.core.CallJoin
import dk.theta.calls.core.CallLog
import dk.theta.calls.core.CallMachine
import dk.theta.calls.core.CallState
import dk.theta.calls.core.CallStats
import dk.theta.calls.core.CallTimer
import dk.theta.calls.core.Device
import dk.theta.calls.core.Directory
import dk.theta.calls.core.Effect
import dk.theta.calls.core.EndCause
import dk.theta.calls.core.Endpoint
import dk.theta.calls.core.Event
import dk.theta.calls.core.GridLayout
import dk.theta.calls.core.Media
import dk.theta.calls.core.MicGate
import dk.theta.calls.core.OsReport
import dk.theta.calls.core.Outcome
import dk.theta.calls.core.Phase
import dk.theta.calls.core.PhoneState
import dk.theta.calls.core.PipGeometry
import dk.theta.calls.core.PipGeometry.PipState
import dk.theta.calls.core.RingPayload
import dk.theta.calls.core.Role
import dk.theta.calls.core.endpoint
import dk.theta.calls.core.event
import dk.theta.calls.core.polled
import dk.theta.calls.core.ringTimeoutMs
import dk.theta.calls.ui.CallActivity
import io.livekit.android.LiveKit
import io.livekit.android.room.Room
import io.livekit.android.room.track.CameraPosition
import io.livekit.android.room.track.LocalVideoTrack
import io.livekit.android.room.track.VideoTrack
import livekit.org.webrtc.EglBase
import java.util.UUID

/**
 * Runs one `CallMachine` (main thread only): feeds it events, performs its effects, owns its timers, its
 * LiveKit room, its CallService (by a fresh token per dial or answer, A2/RF3) and, while it rings, the ring
 * notification, the screen wake-up and the power-button receiver.
 */
class CallController(
    private val ctx: Context,
    val machine: CallMachine,
    val session: SessionStore.Session,
    name: String,
) {
    private val main = Handler(Looper.getMainLooper())
    private val api = CallApi(session.apiBase.trimEnd('/'), session.token, HttpClient.userAgent(ctx))
    private val deviceId = SessionStore.deviceId(ctx)
    val strings = CallResources.strings(ctx, session.locale)
    private val timers = mutableMapOf<CallTimer, Runnable>()
    /** The poll's `meta.state`, sent back as `ifChanged`. */
    private var pollState: String? = null
    /** Answered from the notification or over the lock screen: JS opens its thread. */
    var answeredOutside = false
    /** The ring screen was opened by us with the app in front (in-app answer, spike path `inapp`). */
    var openedInApp = false
    /** The token of this call's CallService start; a "service started" with another token is not ours. */
    var serviceToken: String? = null
        private set
    /** CallService is in the foreground for this call: its notification may be updated. */
    private var serviceUp = false
    private var room: LiveKitRoom? = null
    /** A2: the mic waits while the service is refused. `published` is ours: a Publish effect ran. */
    val micGate = MicGate()
    private var published = false
    private var noticeTag: String? = null
    /** A `RequestPermission` waiting for the call screen to be resumed. */
    private var pendingPermission: Device? = null
    private val locks = Locks(ctx)
    private val sampler = StatsSampler()

    // Telemetry: the log, the stats and the failure report (codes only, never names, tokens or addresses)

    /** Entries ever added: a flush sends again only when the log has grown. */
    private var logged = 0
    /** This call's log; each entry is a Sentry breadcrumb too. */
    val log = CallLog(System::currentTimeMillis).also {
        it.listener = { e ->
            logged++
            SentryBoot.breadcrumb(e)
        }
    }
    private var loggedPhase: Phase? = null
    private var loggedMic: Boolean? = null
    private var loggedCamera: Boolean? = null
    private var loggedApp: Boolean? = null
    private var loggedAudio: AudioRoute.Output? = null
    /** We hung up or declined: the stats say `hungUp`, whatever the OS heard. */
    private var hungUp = false
    /** The stats' `endCause`, from the OS end the machine reported. */
    private var endCause: String? = null
    /** Why the call failed, for its one Sentry event; sent with the stats. */
    private var failure: String? = null
    /** The call id and log size the stats last went out with. */
    private var flushed: Pair<Long, Int>? = null
    /** The call reached ACTIVE: its end is a `callEnded` (the feedback prompt). */
    private var reachedActive = false
    /** The call's timer start as of the last event (`connectedAt`), kept past the lobby clearing it. */
    private var liveSince: Long? = null

    // The camera before it is published: a Room made early only to capture with, which Connect then joins.
    private var previewRoom: Room? = null
    /** LiveKit's default camera track, ours until the first PublishCamera hands it to the room. */
    private var ownCamera: LocalVideoTrack? = null
    private var previewing = false
    private var cameraHandedOver = false
    /** The call screen is started (in front, or in the system PiP): a camera may run. */
    private var screenShown = false

    // The spike's debug line (debug builds)
    private var answerInfo: DebugLine.Answer? = null
    private var fgs: String? = null
    var debugLines: String? by mutableStateOf(null)
        private set
    /** The ongoing notification's text in debug builds. */
    var debugCompact: String? = null
        private set
    private val debugTick = object : Runnable {
        override fun run() {
            refreshDebug()
            if (!closed) main.postDelayed(this, 2_000)
        }
    }
    private var ongoingKey: List<Any?>? = null
    var closed = false
        private set
    /** The server's `call_cancel` came for this ring (also before it was posted). */
    var cancelled = false
        private set

    /** What the screen draws; Compose recomposes on every change. */
    var state: CallState by mutableStateOf(machine.state)
        private set
    var peerName: String by mutableStateOf(name)
        private set
    var avatar: Bitmap? by mutableStateOf(null)
        private set
    /** Who rings (a group ring names the caller: "%@ ringer til gruppen"). */
    var callerName: String? = null
        private set
    /** The other person's camera, null while it is off (the picture, auto-hide, the locks). */
    var remoteVideo: VideoTrack? by mutableStateOf(null)
        private set
    val remoteVideoOn: Boolean get() = remoteVideo != null
    /** Our camera as the screen shows it: the preview before it is published, the room's after (same track). */
    var localVideo: LocalVideoTrack? by mutableStateOf(null)
        private set
    /** Our camera faces us: its picture is mirrored. */
    var localFront: Boolean by mutableStateOf(true)
        private set
    /** The GL context of the room that made the tracks, which the renderers share. */
    var egl: EglBase.Context? by mutableStateOf(null)
        private set
    /** The frame sizes the renderers last drew (rotated): the system PiP's shape follows them (A10). */
    var remoteFrame: Pair<Int, Int>? by mutableStateOf(null)
    var localFrame: Pair<Int, Int>? by mutableStateOf(null)
    /** The self-PiP's size and corner, kept here so they outlive a trip through the system PiP window. */
    var selfPip: PipState by mutableStateOf(PipState.SMALL)
    var selfPipCorner: PipGeometry.Corner by mutableStateOf(PipGeometry.DEFAULT_CORNER)
    /** Your own picture (the session's), blurred behind the camera-off self-PiP. */
    var selfAvatar: Bitmap? by mutableStateOf(null)
        private set
    /** The outputs and the one in use, once the room's audio handler has started (A9). */
    var audio: AudioOutputs by mutableStateOf(AudioOutputs(emptyList(), null))
        private set
    /** The toggle pill: a new one replaces the shown one (the screen clears it after `TOGGLE_PILL`). */
    var pill: Pill? by mutableStateOf(null)
        private set
    /** The lock the call holds now, null when none; the screen keeps itself on for `IN_VIDEO`. */
    var lock: PhoneState.Lock? by mutableStateOf(null)
        private set

    // A group (spec §7)

    /** The conversation (R15): names, avatars, the member count and its running call. */
    var directory: Directory? by mutableStateOf(null)
        private set
    /** The call as the server last told it (create, join, answer, poll): who is rung. */
    private var lastCall: Call? by mutableStateOf(null)
    /** The lobby's running call (`GET /calls/:id`): who is in it, who started it. */
    private var lobbyCall: Call? by mutableStateOf(null)
    /** The lobby's bell (spec §7.1): on by default; the machine gets it as the create's `ring`. */
    var ringOn: Boolean by mutableStateOf(true)
        private set
    /** The server said `callFull`: the big button reads "Opkaldet er fuldt" until the lobby closes. */
    private var refusedFull: Boolean by mutableStateOf(false)
    /** Everyone in the room (LiveKit), for the grid, the strip and the speaker page. */
    var peers: List<RemotePeer> by mutableStateOf(emptyList())
        private set
    /** The join or leave banner showing now (A19: `BANNER_HOLD`). */
    var banner: Banner? by mutableStateOf(null)
        private set
    /** The lobby's toast ("Der kan højst være 16 …"), held `CALL_FULL_TOAST`. */
    var toast: Pill? by mutableStateOf(null)
        private set
    /** The participants list is open: the call does not shrink to the system PiP under it. */
    var infoOpen: Boolean by mutableStateOf(false)
    private var banners = BannerQueue()
    /** The machine was in the lobby after the last event: coming back to it (a lost connection) clears the banners. */
    private var inLobby = machine.state.phase == Phase.LOBBY
    private var knownRemotes: List<Long> = emptyList()
    private var avatarPath: String? = null
    private val bannerTimeout = Runnable { dismissBanner() }
    /** The lobby reads the conversation again every 5 s: a call started or ended, people joined or left. */
    private val lobbyPoll = object : Runnable {
        override fun run() {
            if (closed || state.phase != Phase.LOBBY) return
            loadDirectory()
            main.postDelayed(this, LOBBY_POLL_MS)
        }
    }
    private var lobbyPolling = false

    // The ring, while it rings
    private var ringing: RingPayload? = null
    private var wakeLock: PowerManager.WakeLock? = null
    private var powerButton: BroadcastReceiver? = null

    init {
        // A process that dies from here until close is reported at the next start (ExitReasons).
        ExitReasons.callStarted(ctx)
        // A push wakes the app in the background: a remote end there closes at once, without a hold.
        handle(Event.AppActive(CallCenter.appResumed))
        if (DebugLine.enabled) main.postDelayed(debugTick, 2_000)
        // Not urgent (only the camera-off tile shows it): a slow network gets 10 s.
        session.avatar?.let { p -> AvatarLoader.load(Directory.avatarUrl(p, session.apiBase), 10_000L) { b -> if (!closed) selfAvatar = b } }
    }

    fun handle(e: Event) {
        if (closed) return
        val micWas = machine.state.micOn
        logEvent(e)
        val fx = machine.handle(e, System.currentTimeMillis())
        for (f in fx) perform(f)
        state = machine.state
        logState()
        state.connectedAt?.let { liveSince = it }
        // Auto-mute (spec §5.1): a group of eight or more took the mic as you joined; the pill says so.
        if (state.isGroup && micWas && !state.micOn && (e is Event.Created || e is Event.Answered)) showPill(strings("micOff"))
        updateOngoing()
        updateLocks()
        syncPreview()
        val lobbyNow = state.phase == Phase.LOBBY
        if (lobbyNow && !inLobby) backInLobby()
        inLobby = lobbyNow
        peopleChanged()
        syncLobbyPoll()
    }

    /** What the person and the system did, before the machine hears it. */
    private fun logEvent(e: Event) {
        when (e) {
            Event.HangUpTapped, Event.DeclineTapped -> {
                val p = machine.state.phase
                // A hang-up during the end hold closes it; the end was not ours.
                if (p != Phase.ENDING && p != Phase.ENDED) hungUp = true
            }
            is Event.PermissionResult -> logPermission(if (e.device == Device.MICROPHONE) "mic" else "camera", e.granted)
            // A lost room (or a connect that failed) while the call was on its way or live: its Sentry event.
            is Event.Disconnected -> if (!e.byUser && failure == null && machine.state.phase.let {
                    it == Phase.CONNECTING || it == Phase.RINGING || it == Phase.ACTIVE || it == Phase.RECONNECTING
                }) failure = "room_disconnected"
            is Event.AppActive -> if (loggedApp != e.active) {
                loggedApp = e.active
                log.add(if (e.active) "app:foreground" else "app:background")
            }
            else -> Unit
        }
    }

    /** The phase, the mic and the camera, on a change. */
    private fun logState() {
        val s = machine.state
        if (s.phase != loggedPhase) {
            loggedPhase = s.phase
            log.add("phase:${s.phase.name.lowercase()}")
        }
        if (s.micOn != loggedMic) {
            loggedMic = s.micOn
            log.add(if (s.micOn) "mic:on" else "mic:off")
        }
        if (s.cameraOn != loggedCamera) {
            loggedCamera = s.cameraOn
            log.add(if (s.cameraOn) "cam:on" else "cam:off")
        }
    }

    private fun logPermission(what: String, granted: Boolean) = log.add("perm:$what:${if (granted) "granted" else "denied"}")

    /** Whether a ring can show (notifications, the full-screen intent from API 34). */
    private fun logRingPermissions() {
        logPermission("notifications", androidx.core.app.NotificationManagerCompat.from(ctx).areNotificationsEnabled())
        val fsi = Build.VERSION.SDK_INT < 34 || ctx.getSystemService(android.app.NotificationManager::class.java)?.canUseFullScreenIntent() != false
        logPermission("fsi", fsi)
    }

    /** The picture-in-picture window opened or closed (CallActivity). */
    fun pipChanged(inPip: Boolean) = log.add(if (inPip) "pip:enter" else "pip:exit")

    /**
     * The stats (with the log and the end cause) and, for a failed call, its one Sentry event. At the OS end, before
     * the service goes (it waits for the request, A22), when the log grew since the last ones (the server keeps the
     * last); at the close and back in a group's lobby only for a call that sent none yet (a refused ring, a lobby's
     * failed start). Every call with an id sends them, also one that never reached ACTIVE (Review Focus 2).
     */
    private fun flush(again: Boolean) {
        logState()
        val id = machine.state.callId
        if (id != null && (if (again) flushed != id to logged else flushed?.first != id)) {
            flushed = id to logged
            val summary = sampler.summary.stats(HttpClient.appVersion(ctx))
            val stats = summary.copy(endCause = endCause, log = log.entries)
            CallCenter.finalRequest(api.request(Endpoint.Stats(id, stats)), "stats", log)
        }
        failure?.let { SentryBoot.callFailed(it, id, log) }
        failure = null
        endCause = null
        hungUp = false
    }

    /** A call that reached ACTIVE ended: kept for the feedback prompt and told to JS (`callEnded`). */
    private fun callEnded() {
        if (!reachedActive) return
        reachedActive = false
        val id = machine.state.callId ?: return
        val now = System.currentTimeMillis()
        val seconds = liveSince?.let { maxOf(0L, (now - it) / 1000) } ?: 0L
        liveSince = null
        CallCenter.callEnded(ctx, id, machine.state.media.wire, seconds, now)
    }

    /** Back in the lobby (a lost connection, a failed start): no banner of the call that was. */
    private fun backInLobby() {
        flush(again = false)
        main.removeCallbacks(bannerTimeout)
        banner = null
        banners = BannerQueue()
    }

    /** Fed on the next main-loop turn: an effect's answer never re-enters the machine mid-effect. */
    private fun later(e: Event) {
        main.post { handle(e) }
    }

    // Answer and the service

    /**
     * The answer tap, with the mic granted (A2, A16): CallService first, synchronously, then the machine's
     * answer (POST /answer, then LiveKit). [path] is the spike's: inapp, fsi or notif-action. A call no longer
     * ringing ignores it (Signal §2.7).
     */
    fun answer(withVideo: Boolean, path: String) {
        if (closed || state.phase != Phase.INCOMING) return
        answerInfo = DebugLine.Answer(path, DebugLine.locked(ctx))
        answeredOutside = path != "inapp"
        logPermission("mic", CallService.granted(ctx, Manifest.permission.RECORD_AUDIO))
        if (withVideo) logPermission("camera", true)
        startService(withVideo)
        handle(Event.AnswerTapped(withVideo))
        // Answered: the ring stops now, not once the server has said yes.
        stopRinging()
    }

    /**
     * Spike §2, killed app: a Besvar tap rebuilt this ring after the process died; its service started in the
     * tap with [token]. The answer goes on as any other; the names come with the conversation.
     */
    fun answerRecovered(token: String, withVideo: Boolean, path: String, locked: Boolean, hasMic: Boolean) {
        answerInfo = DebugLine.Answer(path, locked)
        answeredOutside = path != "inapp"
        serviceToken = token
        if (!hasMic) handle(Event.MicrophoneMissing)
        handle(Event.AnswerTapped(withVideo))
        if (!closed) loadDirectory()
    }

    private fun startService(video: Boolean) {
        val t = UUID.randomUUID().toString()
        serviceToken = t
        CallService.start(ctx, t, video, mic = machine.state.micAvailable)
    }

    /**
     * CallService is up for this call ([micAllowed]), or was refused (A2): the call goes on, the mic waits,
     * and the notice says so until the call screen starts the service again.
     */
    fun serviceStarted(micAllowed: Boolean, result: String, foreground: Boolean = true) {
        if (closed) return
        fgs = result
        if (micAllowed) log.add("fgs:start", CallService.types()) else log.add("fgs:refused", result)
        // No service at all (no mic, no camera): no notification of its own to update.
        serviceUp = micAllowed && foreground
        ongoingKey = null
        if (micAllowed) {
            noticeTag?.let { CallNotifications.cancelNotice(ctx, it) }
            noticeTag = null
            micGate.unblock(state.micOn, published)?.let(::perform)
        } else if (!micGate.blocked && state.micAvailable) {
            // (A phone with no mic is listen-only by the machine's choice: nothing to hold back, no notice.)
            // Published already (spike T8): the track is released; the retry publishes a fresh one.
            if (micGate.block(state.micOn, published)) room?.releaseMicrophone()
            val tag = CallNotifications.tag(state.callId ?: 0L)
            noticeTag = tag
            CallNotifications.postCantHearYou(ctx, tag, peerName, strings, if (DebugLine.enabled) "fgs=$result" else null)
        }
        if (!state.audioActive) handle(Event.AudioActivated) else updateOngoing()
        refreshDebug()
    }

    /** The call screen (or the app) is in front: a refused service may start now (A2), with the camera as it is
     *  (its `camera` type only with CAMERA granted, CallService.types). */
    fun retryService() {
        if (closed || !micGate.blocked || serviceUp) return
        val t = serviceToken ?: return
        CallService.start(ctx, t, video = state.cameraOn, mic = state.micAvailable)
    }

    /** Spike T8 (debug builds): CallService goes now and starts again in 5 s, from the background if Home was pressed. */
    fun debugRestartService() {
        val t = serviceToken ?: return
        serviceUp = false
        CallService.debugRestart(ctx, t, video = false, mic = state.micAvailable)
        refreshDebug()
    }

    // The call screen

    /** The screen is resumed: a permission the machine asked for while it was not is asked for now. */
    fun takePendingPermission(): Device? = pendingPermission.also { pendingPermission = null }

    /** The answer of a `RequestPermission` the screen asked the system for. */
    fun permissionResult(d: Device, granted: Boolean) = handle(Event.PermissionResult(d, granted))

    /** A16: a mic denied on answer declines; the sheet says why, and outlives the call (nothing to try again). */
    fun micDeniedOnAnswer() {
        logPermission("mic", false)
        // First: a decline that closes at once then finds the sheet, and leaves the screen up for it.
        CallCenter.showPermissionSheet(PermissionRequest(Device.MICROPHONE, strings, owner = null, retry = null))
        handle(Event.DeclineTapped)
    }

    // The controls

    fun micTapped() {
        if (!state.micAvailable) return
        handle(Event.MicTapped)
        showPill(strings(if (state.micOn) "micOn" else "micOff"))
    }

    /**
     * The video button. Off is always allowed; on needs the camera permission, which the screen asked for
     * ([granted]): a denial shows the sheet, whose "Prøv igen" is the video button again.
     */
    fun cameraTapped(granted: Boolean) {
        if (state.cameraOn) return handle(Event.CameraTapped)
        if (!granted) {
            logPermission("camera", false)
            return CallCenter.showPermissionSheet(cameraSheet())
        }
        handle(Event.CameraTapped)
        // The service adds the camera now, while the screen that was tapped is visible (spike §4); refused, the
        // call goes on and the camera works as long as the screen is in front.
        serviceCamera()
        // A9: the camera on while on the earpiece moves the call to the speaker.
        room?.let { CallAudio.cameraOn(it.room, audio) }
    }

    /**
     * Signal §3.12: the call screen stopped (not into the system PiP, not beside another app): our camera goes off.
     * Not the lobby's choice while nothing is joined yet (the lobby, its Start at the permission check): its preview
     * already stops with the screen (previewWanted), and Start after Home must join with the camera as it was.
     */
    fun cameraOffForStop() {
        if (!state.cameraOn || state.phase == Phase.INCOMING) return
        if (machine.showsLobby && state.phase != Phase.CONNECTING) return
        // The service keeps its `camera` type: a startForeground from here (stopped, in the background) may be refused.
        handle(Event.CameraTapped)
    }

    /**
     * The service gains its `camera` type (A2, Play's FGS-type policy) only from the visible screen, and keeps it until
     * the call ends: dropping it would be a second startForeground, possibly from the background (Fable #6).
     */
    private fun serviceCamera() {
        val t = serviceToken ?: return
        if (serviceUp && !CallService.addCamera(ctx, t, state.micAvailable)) Log.i(TAG, "camera service type not added")
    }

    /** The flip button in the self-PiP: the other camera, preview or published alike. */
    fun flipCamera() {
        val t = localVideo ?: return
        val next = if (localFront) CameraPosition.BACK else CameraPosition.FRONT
        try {
            t.switchCamera(position = next)
            localFront = next == CameraPosition.FRONT
        } catch (e: Exception) {
            Log.w(TAG, "flip: ${e.javaClass.simpleName}")
        }
    }

    /** The call screen started or stopped: the preview follows it. */
    fun screenVisible(on: Boolean) {
        screenShown = on
        syncPreview()
        syncLobbyPoll()
    }

    // The preview (appendix §2.7, §3.10)

    /**
     * Our camera before the room has it: with the camera on, the screen in front, and the permission granted;
     * behind a ring only when the phone is unlocked (the vanity view).
     */
    private val previewWanted: Boolean
        get() {
            val s = state
            if (closed || cameraHandedOver || !screenShown || !s.cameraOn || s.phase == Phase.ENDING || s.phase == Phase.ENDED) return false
            if (s.phase == Phase.INCOMING && ctx.getSystemService(KeyguardManager::class.java)?.isKeyguardLocked != false) return false
            return ctx.packageManager.hasSystemFeature(PackageManager.FEATURE_CAMERA_ANY) && CallService.granted(ctx, Manifest.permission.CAMERA)
        }

    private fun syncPreview() {
        if (cameraHandedOver || previewWanted == previewing) return
        if (!previewing) {
            val r = room?.room ?: previewRoom ?: try {
                LiveKit.create(ctx.applicationContext).also { adopt(it); previewRoom = it }
            } catch (e: Exception) {
                // No room, no preview; a call that is connecting fails as a lost connection (Fable #1).
                log.add("connect:fail", e.javaClass.simpleName)
                later(Event.Disconnected(byUser = false))
                return
            }
            try {
                // LiveKit's default camera track: setCameraEnabled(true) publishes this one, not a second capture.
                val t = ownCamera ?: r.localParticipant.getOrCreateDefaultVideoTrack().also { ownCamera = it }
                t.start()
                t.startCapture()
                previewing = true
                localVideo = t
                localFront = t.options.position != CameraPosition.BACK
            } catch (e: Exception) {
                Log.w(TAG, "preview: ${e.javaClass.simpleName}")
            }
        } else {
            previewing = false
            localVideo = null
            try {
                ownCamera?.stopCapture()
            } catch (e: Exception) {
                Log.w(TAG, "preview stop: ${e.javaClass.simpleName}")
            }
        }
    }

    /** The room that made the preview goes: a track it never published is ours to stop (its cleanup would not). */
    private fun releaseCamera() {
        val t = ownCamera
        ownCamera = null
        previewing = false
        cameraHandedOver = false
        localVideo = null
        localFrame = null
        if (t == null) return
        try {
            t.stopCapture()
            t.stop()
            t.dispose()
        } catch (e: Exception) {
            Log.w(TAG, "camera release: ${e.javaClass.simpleName}")
        }
    }

    private fun adopt(r: Room) {
        egl = r.lkObjects.eglBase.eglBaseContext
    }

    /** Answered with video and the camera denied (A16): the call goes on without it, and the sheet says why. */
    fun cameraDeniedOnAnswer() {
        logPermission("camera", false)
        CallCenter.showPermissionSheet(cameraSheet())
    }

    /**
     * "Prøv igen" is the video button of the screen that is live when it is tapped, never a screen held from
     * now: the sheet is process-wide and the screen may be recreated meanwhile.
     */
    private fun cameraSheet() =
        PermissionRequest(Device.CAMERA, strings, owner = this, retry = { CallCenter.resumedScreen()?.toggleCamera() })

    /** A tap on the audio button without the picker: the next output, and the pill says where the sound went. */
    fun cycleOutput() {
        val current = audio.current ?: return
        val next = AudioRoute.next(current, audio.outputs)
        if (next == current) return
        selectOutput(audio.devices.firstOrNull { it.output == next } ?: return)
        showPill(strings(if (next == AudioRoute.Output.SPEAKER) "speakerOn" else "speakerOff"))
    }

    /** The person's own pick ("Lydudgang" or the cycle): sticky (A9). */
    fun selectOutput(d: OutputDevice) {
        val r = room ?: return
        CallAudio.select(r.room, d)
        // Shown at once; the handler's own report follows.
        audio = audio.copy(current = d.output)
        updateLocks()
    }

    private var pills = 0

    private fun showPill(text: String) {
        pill = Pill(text, ++pills)
    }

    fun clearPill(p: Pill) {
        if (pill == p) pill = null
    }

    /** The conversation's name and picture for an outgoing call (R15). */
    fun loadDirectory() {
        val request = api.request(Endpoint.Conversation(state.conversationId))
        HttpClient.send(request, { Directory.from(it) }) { o ->
            if (closed || o !is Outcome.Ok) return@send
            val d = o.value
            directory = d
            val other = d.participants.firstOrNull { !it.isSelf }
            peerName = d.title(strings) { it.user.name ?: "" }
            if (state.phase == Phase.LOBBY) {
                val running = d.activeCall?.takeIf { it.kind == Call.Kind.GROUP }?.id
                // Another call than the one that was full (or none): Start may try again.
                if (running != machine.joinCallId) refusedFull = false
                handle(Event.LobbyCall(running))
                loadLobbyCall()
            }
            val path = if (d.isGroup) d.avatar.large else other?.user?.avatar?.large
            // The lobby reads it every 5 s: the picture again only when it changed (or did not come).
            if (path != avatarPath || avatar == null) {
                avatarPath = path
                path?.takeIf { it.isNotEmpty() }?.let { p ->
                    AvatarLoader.load(Directory.avatarUrl(p, session.apiBase), CallConstants.AVATAR_FETCH_CAP_MS) { b ->
                        if (!closed && b != null) {
                            avatar = b
                            ongoingKey = null
                            updateOngoing()
                        }
                    }
                }
            }
            updateOngoing()
        }
    }

    /** The ongoing notification follows the call while CallService has it (only on a change). */
    private fun updateOngoing() {
        if (!serviceUp || closed) return
        val s = state
        val key = listOf(s.phase, s.status, s.connectedAt, peerName, debugCompact)
        if (key == ongoingKey) return
        ongoingKey = key
        CallNotifications.updateOngoing(ctx, this)
    }

    private fun refreshDebug() {
        if (!DebugLine.enabled || closed) return
        val f = DebugLine.fields(ctx, answerInfo, fgs, room?.localLevel)
        debugLines = f.lines
        debugCompact = f.compact
        updateOngoing()
    }

    /**
     * Appendix §10: while the call is ours (its audio active, not ringing here, not over) it holds the lock
     * `PhoneState` picks from the video and the output in use (before the room reports one, the default).
     */
    private fun updateLocks() {
        val s = state
        val live = !closed && s.audioActive && (
            s.phase == Phase.CONNECTING || s.phase == Phase.RINGING || s.phase == Phase.ACCEPTING ||
                s.phase == Phase.ACTIVE || s.phase == Phase.RECONNECTING
            )
        val video = s.cameraOn || remoteVideoOn
        val output = audio.current ?: AudioRoute.default(s.media == Media.VIDEO, audio.known, group = s.isGroup)
        val l = if (live) PhoneState.of(video, output) else null
        locks.apply(l)
        lock = l
    }

    private fun releaseLocks() {
        releaseWakeLock()
        locks.apply(null)
        lock = null
    }

    // A group (spec §7)

    /** F9: the lobby opens, camera on (off for good on a phone without one); it reads its conversation once its
     *  screen shows, then every 5 s while it does (syncLobbyPoll). */
    fun openLobby() {
        if (!ctx.packageManager.hasSystemFeature(PackageManager.FEATURE_CAMERA_ANY)) handle(Event.CameraTapped)
    }

    /** Only while the lobby is on screen: Home or a stopped screen stops it, and a resumed one reads at once. */
    private fun syncLobbyPoll() {
        val wanted = !closed && state.phase == Phase.LOBBY && screenShown
        if (wanted == lobbyPolling) return
        lobbyPolling = wanted
        if (wanted) main.post(lobbyPoll) else main.removeCallbacks(lobbyPoll)
    }

    /** The lobby asked for the camera as it opened (its background is the preview): denied, it goes off and the sheet says why. */
    fun lobbyCamera(granted: Boolean) {
        if (closed || state.phase != Phase.LOBBY) return
        logPermission("camera", granted)
        if (granted) return syncPreview()
        if (state.cameraOn) handle(Event.CameraTapped)
        CallCenter.showPermissionSheet(cameraSheet())
    }

    /** Who is in the lobby's running call (`GET /calls/:id`): "Anna og Bo er i opkaldet". */
    private fun loadLobbyCall() {
        val id = machine.joinCallId ?: run { lobbyCall = null; return }
        HttpClient.send(api.request(Endpoint.Get(id, null, deviceId)), { Call.from(it) }) { o ->
            if (closed || machine.joinCallId != id) return@send
            if (o is Outcome.Ok) lobbyCall = o.value.takeIf { it.state != Call.State.ENDED }
        }
    }

    /** A seat's name; someone the conversation does not know is "Ukendt", never an empty name. */
    fun name(userId: Long): String {
        val n = directory?.participants?.firstOrNull { it.user.id == userId }?.user?.name.orEmpty()
        return n.ifEmpty { strings("unknown") }
    }

    fun avatarUrl(userId: Long): String? =
        directory?.participants?.firstOrNull { it.user.id == userId }?.user?.avatar?.large?.takeIf { it.isNotEmpty() }
            ?.let { Directory.avatarUrl(it, session.apiBase) }

    /** Your own seat: the participants list's first row. */
    val me: Directory.Seat? get() = directory?.participants?.firstOrNull { it.isSelf }

    /** Everyone else in the group, by name. */
    val others: List<String> get() = directory?.participants.orEmpty().filter { !it.isSelf }.map { name(it.user.id) }

    /** Someone's audio level now, 0–1: read by the tiles, never through Compose state (it changes all the time). */
    fun level(userId: Long): Float = room?.level(userId) ?: 0f

    /** Who spoke last (never: who joined first): the speaker page and the system PiP. */
    val speaker: RemotePeer? get() = GridLayout.speaker(peers.map { it.remote })?.let { r -> peers.firstOrNull { it.userId == r.userId } }

    /** What the lobby shows, from the machine (its running call) and the server. */
    class LobbyModel(
        val status: String,
        val bell: GridLayout.Bell,
        val button: GridLayout.StartButton,
        val joining: Boolean,
        val connectionLost: Boolean,
    )

    val lobby: LobbyModel
        get() {
            val s = state
            val running = machine.joinCallId != null
            val joined = lobbyCall?.participants.orEmpty().filter { it.state == "joined" }.map { it.userId }
            val memberCount = directory?.participantCount ?: 0
            val starter = (lobbyCall?.createdBy ?: directory?.activeCall?.startedBy)?.let(::name)
            val st = GridLayout.lobbyStatus(ringOn, others, memberCount, joined.map(::name), running, starter ?: strings("unknown"))
            return LobbyModel(
                // Before the conversation is read there is no one to name.
                status = if (directory == null) "" else strings(st.key, strings.names(st.names)),
                bell = GridLayout.bell(ringOn, memberCount, running),
                button = GridLayout.startButton(running, joined.size, refusedFull),
                joining = s.phase != Phase.LOBBY,
                connectionLost = s.phase == Phase.LOBBY && s.callId != null,
            )
        }

    /** The status under a group's name: "%@ ringer til gruppen" is the ring's; "Ringer til …" while nobody has come. */
    fun groupRinging(): String? {
        val s = state
        if (s.phase != Phase.RINGING || s.remotes.isNotEmpty()) return null
        // The group until the server has said who it rings; then only who is still rung, never who declined.
        val rung = GridLayout.rung(lastCall?.participants)?.map(::name) ?: others
        return if (rung.isEmpty()) "" else strings("ringingGroup", strings.names(rung))
    }

    /** The big button: start or join; a full call says so for 8 s instead. */
    fun lobbyStartTapped() {
        if (state.phase != Phase.LOBBY) return
        if (lobby.button == GridLayout.StartButton.FULL) return showToast(strings("callFullToast", CallConstants.CALL_MAX_PARTICIPANTS))
        handle(Event.StartTapped(GridLayout.ring(ringOn, directory?.participantCount ?: 0, machine.joinCallId != null)))
    }

    /** The bell: ring everyone or notify them; above eight members it only says why not. */
    fun bellTapped() {
        when (lobby.bell) {
            GridLayout.Bell.HIDDEN -> Unit
            GridLayout.Bell.DISABLED -> showPill(strings("groupTooBig"))
            GridLayout.Bell.ON, GridLayout.Bell.OFF -> {
                ringOn = !ringOn
                showPill(strings(if (ringOn) "ringOn" else "ringOff"))
            }
        }
    }

    private fun showToast(text: String) {
        toast = Pill(text, ++pills)
    }

    fun clearToast(p: Pill) {
        if (toast == p) toast = null
    }

    /** The machine's remotes changed: a group's join and leave banners, only once you are in (BannerQueue). */
    private fun peopleChanged() {
        val now = state.remotes
        if (now == knownRemotes) return
        val before = knownRemotes.toSet()
        knownRemotes = now
        if (!state.isGroup || closed) return
        val joined = now.filter { it !in before }
        val left = (before - now.toSet()).sorted()
        val youJoined = state.phase == Phase.RINGING || state.phase == Phase.ACTIVE || state.phase == Phase.RECONNECTING
        banners.add(joined, left, youJoined)
        // Someone the conversation did not know yet (they joined it since it was read): their name.
        val d = directory
        if (d != null && joined.any { id -> d.participants.none { it.user.id == id } }) loadDirectory()
        if (banner == null) main.post { nextBanner() }
    }

    private fun nextBanner() {
        if (closed || banner != null) return
        banner = banners.next() ?: return
        main.postDelayed(bannerTimeout, (CallConstants.BANNER_HOLD * 1000).toLong())
    }

    /** Held `BANNER_HOLD`, or tapped away: the next one comes once this one has slid out. */
    fun dismissBanner() {
        if (banner == null) return
        main.removeCallbacks(bannerTimeout)
        banner = null
        main.postDelayed({ nextBanner() }, BANNER_GAP_MS)
    }

    /** Appendix §4.7: the "Stryg for at se den, der taler" hint shows once, ever. */
    fun takeSwipeHint(): Boolean {
        val prefs = ctx.getSharedPreferences(SessionStore.PREFS, Context.MODE_PRIVATE)
        if (prefs.getBoolean(SWIPE_HINT_SEEN, false)) return false
        prefs.edit().putBoolean(SWIPE_HINT_SEEN, true).apply()
        return true
    }

    // The ring

    /** D5 (A7): the cancel push; before the ring is posted it stops the post (CallCenter). Its poll asks without `ifChanged`. */
    fun ringCancelled() {
        log.add("push:cancel")
        cancelled = true
        pollState = null
        handle(Event.RingCancelled)
    }

    /**
     * Posts the ring (its avatar already fetched, A20) and starts the machine's ring. A ring the system
     * refuses leaves nothing that could answer it (RF2).
     */
    fun ring(p: RingPayload, picture: Bitmap?) {
        avatar = picture
        callerName = p.caller.name
        // A group's names and pictures for the grid (R15).
        if (p.isGroup) loadDirectory()
        val timeout = maxOf(1L, ringTimeoutMs(p.expiresAt, System.currentTimeMillis()))
        logRingPermissions()
        if (!CallNotifications.postRing(ctx, p, picture, timeout, strings)) return discard()
        ringing = p
        wake(timeout)
        listenForPowerButton(picture)
        handle(Event.Incoming(p))
        // In front, the system shows a heads-up instead of the full-screen intent: the screen opens itself.
        if (CallCenter.appResumed) {
            openedInApp = true
            try {
                ctx.startActivity(CallNotifications.activityIntent(ctx, CallActivity.ACTION_SHOW_INCOMING, p.callId))
            } catch (e: Exception) {
                Log.w(TAG, "could not open the call screen", e)
            }
        }
    }

    /**
     * The machine's timers run on uptime, which stops while the phone sleeps (and a frozen process runs
     * none): a ring past its `expires_at` ends now, so it neither rings on nor turns the next ring away.
     */
    fun endIfRingExpired() {
        val p = ringing ?: return
        if (System.currentTimeMillis() < p.expiresAt) return
        timers.remove(CallTimer.RING)?.let(main::removeCallbacks)
        handle(Event.TimerFired(CallTimer.RING))
    }

    /** The screen comes on for the ring (the channel's sound rings, A1), for as long as it may ring. */
    @Suppress("DEPRECATION")
    private fun wake(timeoutMs: Long) {
        val pm = ctx.getSystemService(PowerManager::class.java) ?: return
        wakeLock = pm.newWakeLock(PowerManager.SCREEN_BRIGHT_WAKE_LOCK or PowerManager.ACQUIRE_CAUSES_WAKEUP, "theta:ring").apply {
            setReferenceCounted(false)
            acquire(timeoutMs)
        }
    }

    /**
     * A21: the power button silences the ring: the same notification again, quiet and not insistent.
     * SCREEN_OFF is a system broadcast that cannot be declared in the manifest; not exported, only the system reaches it.
     */
    private fun listenForPowerButton(picture: Bitmap?) {
        val r = object : BroadcastReceiver() {
            override fun onReceive(c: Context, i: Intent) {
                // Unlocked while the ring screen is in front: the vanity preview may start now.
                if (i.action == Intent.ACTION_USER_PRESENT) return syncPreview()
                val p = ringing ?: return
                releaseWakeLock()
                val left = ringTimeoutMs(p.expiresAt, System.currentTimeMillis())
                if (left > 0) CallNotifications.postRing(ctx, p, picture, left, strings, silent = true)
            }
        }
        try {
            ContextCompat.registerReceiver(ctx, r, IntentFilter(Intent.ACTION_SCREEN_OFF).apply { addAction(Intent.ACTION_USER_PRESENT) }, ContextCompat.RECEIVER_NOT_EXPORTED)
            powerButton = r
        } catch (e: Exception) {
            Log.w(TAG, "no power-button silencing", e)
        }
    }

    private fun releaseWakeLock() {
        wakeLock?.let { if (it.isHeld) it.release() }
        wakeLock = null
    }

    /** The ring is over: its notification (never the ongoing call's), the wake lock and the receiver go. */
    private fun stopRinging() {
        ringing?.let { CallNotifications.cancelRing(ctx, it.callId) }
        ringing = null
        releaseWakeLock()
        powerButton?.let { r ->
            try {
                ctx.unregisterReceiver(r)
            } catch (_: Exception) {
            }
        }
        powerButton = null
    }

    // Effects

    private fun perform(f: Effect) {
        when (f) {
            is Effect.Api -> send(f.call)
            is Effect.Start -> {
                timers.remove(f.timer)?.let(main::removeCallbacks)
                val r = Runnable {
                    timers.remove(f.timer)
                    handle(Event.TimerFired(f.timer))
                }
                timers[f.timer] = r
                main.postDelayed(r, (f.seconds * 1000).toLong())
            }
            is Effect.Cancel -> timers.remove(f.timer)?.let(main::removeCallbacks)
            is Effect.Os -> os(f.report)
            is Effect.Close -> close()
            is Effect.Emit -> machine.state.callId?.let { id ->
                if (f.state == "active") reachedActive = true
                if (f.state == "ended") callEnded()
                CallCenter.emit(id, machine.state.conversationId, f.state, answeredOutside)
                if (f.state == "active" && answeredOutside) CallCenter.openConversation(machine.state.conversationId)
            }
            is Effect.Vibrate -> if (session.haptics) vibrate(f.ms)
            // Never logged: the token.
            is Effect.Connect -> {
                sampler.stop()
                room?.leave()
                room = null
                // The preview's room when there is one: its camera track goes on into the call.
                val lk = try {
                    previewRoom ?: LiveKit.create(ctx.applicationContext)
                } catch (e: Exception) {
                    // Fable #1: the machine hears a lost connection instead of the process crashing.
                    log.add("connect:fail", e.javaClass.simpleName)
                    return later(Event.Disconnected(byUser = false))
                }
                previewRoom = null
                adopt(lk)
                // A9: the default route follows the camera as it is now; a group call is on the speaker anyway (ruling N).
                val r = LiveKitRoom(
                    lk, speakerFirst = machine.state.cameraOn || machine.state.isGroup, sink = { e -> handle(e) }, remoteVideo = ::remoteVideoChanged,
                    localVideo = { t ->
                        if (!closed && room?.room === lk) {
                            localVideo = t
                            if (t != null) localFront = t.options.position != CameraPosition.BACK
                        }
                    },
                    peers = { p -> if (!closed && room?.room === lk) peers = p },
                    log = log::add,
                ) { a ->
                    if (closed) return@LiveKitRoom
                    audio = a
                    if (a.current != null && a.current != loggedAudio) {
                        loggedAudio = a.current
                        log.add("audio:${a.current.name.lowercase()}")
                    }
                    updateLocks()
                }
                room = r
                sampler.start(r.room)
                r.connect(f.url, f.token)
            }
            // A lost group connection too: the dead room and its sampler go, and the lobby's preview comes back
            // (syncPreview, with the camera ours again).
            Effect.Disconnect -> {
                sampler.stop()
                releaseCamera()
                room?.leave()
                room = null
                // Fable #8: the left room's GL context is released with it; a preview room brings its own.
                egl = null
                published = false
                peers = emptyList()
                remoteVideoChanged(null)
            }
            is Effect.PublishMic -> {
                published = true
                (micGate.filter(f) as? Effect.PublishMic)?.let { room?.setMicrophone(it.on) }
            }
            is Effect.PublishCamera -> {
                published = true
                // From now on the room's: LiveKit stops and starts the capture with the camera button.
                cameraHandedOver = true
                ownCamera = null
                previewing = false
                room?.setCamera(f.on)
            }
            is Effect.PlayTone -> Tones.play(ctx, f.tone)
            is Effect.RequestPermission -> requestPermission(f.device)
            is Effect.PermissionSheet -> permissionSheet(f.device)
            is Effect.LobbyFailed -> {
                if (f.code == "callFull") {
                    refusedFull = true
                    showToast(strings("callFullToast", CallConstants.CALL_MAX_PARTICIPANTS))
                } else {
                    showPill(strings("failed"))
                }
                loadDirectory()
            }
        }
    }

    /** Asked for by the call screen once it is resumed; known answers and missing hardware come back at once. */
    private fun requestPermission(d: Device) {
        val pm = ctx.packageManager
        if (d == Device.MICROPHONE && !pm.hasSystemFeature(PackageManager.FEATURE_MICROPHONE)) return later(Event.MicrophoneMissing)
        if (d == Device.CAMERA && !pm.hasSystemFeature(PackageManager.FEATURE_CAMERA_ANY)) return later(Event.CameraMissing)
        val permission = if (d == Device.MICROPHONE) Manifest.permission.RECORD_AUDIO else Manifest.permission.CAMERA
        if (CallService.granted(ctx, permission)) return later(Event.PermissionResult(d, true))
        pendingPermission = d
        CallCenter.resumedScreen()?.askPendingPermission()
    }

    /**
     * F13, as iOS: a call that could not start (it is over) gets a sheet that outlives it, whose "Prøv igen"
     * starts it again; in a call, "Prøv igen" asks for the permission again.
     */
    private fun permissionSheet(d: Device) {
        val s = machine.state
        val request = if (s.phase == Phase.ENDED) {
            val (id, media) = s.conversationId to s.media
            val (group, join) = s.isGroup to machine.joinCallId
            // A group's lobby comes back, for the call it was to join, if any.
            val retry: (() -> Unit)? = if (s.role == Role.CALLER) {
                {
                    try {
                        if (group && join != null) CallCenter.joinCall(ctx, id, join) else CallCenter.startOutgoing(ctx, id, media, group)
                    } catch (e: CallRefusal) {
                        Log.i(TAG, "retry refused: ${e.code}")
                    }
                }
            } else {
                null
            }
            PermissionRequest(d, strings, owner = null, retry = retry)
        } else if (d == Device.CAMERA) {
            // The group lobby, camera off: "Prøv igen" is the video button again.
            cameraSheet()
        } else {
            PermissionRequest(d, strings, owner = this, retry = { requestPermission(d) })
        }
        CallCenter.showPermissionSheet(request)
    }

    private fun remoteVideoChanged(track: VideoTrack?) {
        if (closed && track != null) return
        remoteVideo = track
        if (track == null) remoteFrame = null
        updateLocks()
    }

    private fun os(r: OsReport) {
        when (r) {
            // Synchronously: the call screen is in front (the permission check ran there).
            OsReport.StartOutgoing -> {
                if (answerInfo == null) answerInfo = DebugLine.Answer("out", DebugLine.locked(ctx))
                startService(machine.state.cameraOn && CallService.granted(ctx, Manifest.permission.CAMERA))
            }
            OsReport.OutgoingConnecting, OsReport.AnswerFailed -> Unit
            OsReport.OutgoingConnected, OsReport.AnswerFulfilled -> stopRinging()
            is OsReport.Ended -> {
                val cause = if (hungUp) CallStats.HUNG_UP else r.cause.wire
                endCause = cause
                log.add("end:$cause")
                if (r.cause == EndCause.FAILED && failure == null) failure = "failed"
                flush(again = true)
                stopRinging()
                endService()
            }
        }
    }

    /** The service, its notifications and the locks go; final requests may keep the service up to 5 s (A22). */
    private fun endService() {
        serviceUp = false
        noticeTag?.let { CallNotifications.cancelNotice(ctx, it) }
        noticeTag = null
        CallService.stop(serviceToken, CallConstants.FINAL_REQUESTS_CAP_MS)
        releaseLocks()
    }

    /** Sends an `Api` effect; create, join, answer and poll feed their answer back. Decline and cancel outlive us (A22). */
    private fun send(call: ApiCall) {
        // The machine's stats go out with the log at the call's close or back in the lobby (flush), once per call.
        if (call == ApiCall.Stats) return
        val ep = machine.endpoint(call, deviceId, pollState, UUID.randomUUID().toString()) ?: return
        val request = api.request(ep)
        val tag = apiTag(call)
        when (call) {
            is ApiCall.Create, ApiCall.Join, ApiCall.Answer ->
                HttpClient.send(request, { CallJoin.from(it) }, urgent = call == ApiCall.Answer, tag = tag, log = log) { o ->
                    if (o is Outcome.Ok && !closed) lastCall = o.value.call
                    handle(call.event(o))
                }
            ApiCall.Get -> HttpClient.send(request, { Call.from(it) }, tag = tag, log = log) { o ->
                if (o is Outcome.Ok && !closed) {
                    pollState = o.state
                    lastCall = o.value
                }
                handle(polled(o))
            }
            ApiCall.Decline, ApiCall.Cancel -> CallCenter.finalRequest(request, tag, log)
            ApiCall.Stats -> Unit
        }
    }

    private fun apiTag(call: ApiCall): String = when (call) {
        is ApiCall.Create -> "create"
        ApiCall.Answer -> "answer"
        ApiCall.Decline -> "decline"
        ApiCall.Cancel -> "cancel"
        ApiCall.Join -> "join"
        ApiCall.Stats -> "stats"
        ApiCall.Get -> "get"
    }

    @Suppress("DEPRECATION")
    private fun vibrate(ms: Long) {
        val v = if (Build.VERSION.SDK_INT >= 31) {
            ctx.getSystemService(VibratorManager::class.java)?.defaultVibrator
        } else {
            ctx.getSystemService(Vibrator::class.java)
        } ?: return
        if (Build.VERSION.SDK_INT >= 26) v.vibrate(VibrationEffect.createOneShot(ms, VibrationEffect.DEFAULT_AMPLITUDE)) else v.vibrate(ms)
    }

    private fun close() {
        if (closed) return
        closed = true
        timers.values.forEach(main::removeCallbacks)
        timers.clear()
        main.removeCallbacks(debugTick)
        main.removeCallbacks(lobbyPoll)
        main.removeCallbacks(bannerTimeout)
        sampler.stop()
        Tones.play(ctx, null)
        releaseCamera()
        try {
            previewRoom?.release()
        } catch (e: Exception) {
            Log.w(TAG, "preview room release: ${e.javaClass.simpleName}")
        }
        previewRoom = null
        room?.leave()
        room = null
        egl = null
        remoteVideo = null
        stopRinging()
        // Before the service goes: it waits for the stats like any final request (A22).
        flush(again = false)
        ExitReasons.callEnded(ctx)
        endService()
        CallCenter.finishScreen()
        CallCenter.controllerDidClose(this)
    }

    /** Gone without a word to the machine: a ring the system refused, or an idle lobby a ring replaces. */
    fun discard() = close()

    companion object {
        private const val TAG = "ThetaCalls"
        private const val LOBBY_POLL_MS = 5_000L
        /** A banner's exit (the default spring) settles before the next slides in. */
        private const val BANNER_GAP_MS = 400L
        private const val SWIPE_HINT_SEEN = "swipeHintSeen"
    }
}

/** One toggle pill; [seq] tells two equal texts apart, so a second tap shows (and holds) it again. */
data class Pill(val text: String, val seq: Int)
