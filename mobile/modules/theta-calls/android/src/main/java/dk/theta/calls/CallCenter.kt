package dk.theta.calls

import android.Manifest
import android.app.Activity
import android.content.Context
import android.content.pm.PackageManager
import android.os.Handler
import android.os.Looper
import android.util.Log
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.core.app.NotificationManagerCompat
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.ProcessLifecycleOwner
import dk.theta.calls.core.CallApi
import dk.theta.calls.core.CallConstants
import dk.theta.calls.core.CallLog
import dk.theta.calls.core.CallMachine
import dk.theta.calls.core.CallPush
import dk.theta.calls.core.CallStrings
import dk.theta.calls.core.Device
import dk.theta.calls.core.Directory
import dk.theta.calls.core.Endpoint
import dk.theta.calls.core.Event
import dk.theta.calls.core.Call
import dk.theta.calls.core.Media
import dk.theta.calls.core.Outcome
import dk.theta.calls.core.Recovery
import dk.theta.calls.core.Request
import dk.theta.calls.core.RingDecision
import dk.theta.calls.core.RingPayload
import dk.theta.calls.core.callStateMap
import dk.theta.calls.ui.CallActivity
import java.lang.ref.WeakReference
import java.util.UUID

/**
 * F13: the permission sheet the call screen shows. [owner] is the call it is about (it goes with that call);
 * null for a call that could not start or was declined for it, whose sheet outlives it. [retry] is
 * "Prøv igen", absent when there is nothing to try again.
 */
class PermissionRequest(val device: Device, val strings: CallStrings, val owner: CallController?, val retry: (() -> Unit)?)

/** Why `startCall`/`joinCall` said no; JS reads the `code` (`callRefusal` in src/experiments/calls/bridge.ts). */
class CallRefusal(val code: String) : Exception(code)

/**
 * The hub, process-wide and main-thread only: ring and cancel pushes (from theta-notify through
 * CallPushReceiver, in every app state, before React loads), the notification actions, the one live
 * `CallController`, the call screen, and what JS reads and hears of the call (thread-safe).
 */
object CallCenter {
    private const val TAG = "ThetaCalls"
    private val main = Handler(Looper.getMainLooper())

    var controller: CallController? = null
        private set
    private var screen: WeakReference<Activity>? = null
    private var observing = false

    /** Some Activity of this app is in front (the call screen counts). */
    val appResumed: Boolean
        get() = ProcessLifecycleOwner.get().lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)

    /** The machine hears when the app comes to the front and leaves it (iOS: didBecomeActive, didEnterBackground). */
    private fun observeApp() {
        if (observing) return
        observing = true
        ProcessLifecycleOwner.get().lifecycle.addObserver(object : DefaultLifecycleObserver {
            override fun onResume(owner: LifecycleOwner) {
                controller?.endIfRingExpired()
                controller?.handle(Event.AppActive(true))
                // A2: back in front (any screen of ours), a refused CallService may start now.
                controller?.retryService()
            }

            override fun onStop(owner: LifecycleOwner) {
                controller?.handle(Event.AppActive(false))
            }
        })
    }

    // Pushes

    /**
     * A `call_ring` or `call_cancel` push. [done] ends the receiver's `goAsync`: after the ring is posted (its
     * avatar fetched first, A20) or at once when nothing rings.
     */
    fun onPush(ctx: Context, body: String, done: () -> Unit) {
        observeApp()
        RingPayload.cancelId(body)?.let { id ->
            // Only the ring: the phone that answered gets the cancel too, and its call goes on. Also when this
            // process no longer has the ring (killed and started again for this push): it would ring on.
            CallNotifications.cancelRing(ctx, id)
            controller?.takeIf { it.machine.state.callId == id }?.ringCancelled()
            return done()
        }
        controller?.endIfRingExpired()
        val session = SessionStore.session(ctx)
        val busy = controller?.machine?.blocksRing ?: false
        val d = RingPayload.decide(body, System.currentTimeMillis(), session != null, busy)
        val notifications = NotificationManagerCompat.from(ctx).areNotificationsEnabled()
        val channel = CallNotifications.callsChannelEnabled(ctx)
        if (session == null || !CallPush.shouldPost(notifications, channel, d)) {
            // Ids and kinds only: never names or tokens.
            val why = when (d) {
                is RingDecision.Ignore -> d.why.name
                is RingDecision.Ring -> "call ${d.p.callId}: notifications=$notifications channel=$channel"
            }
            Log.i(TAG, "ring not shown: $why")
            return done()
        }
        val p = (d as RingDecision.Ring).p
        // R8: an idle lobby, a dial at its permission check (D6), or a call's end or busy hold, is not a call: it
        // closes for the ring.
        sheet = null
        controller?.let { idle ->
            idle.handle(Event.HangUpTapped)
            idle.discard()
        }
        val strings = CallResources.strings(ctx, session.locale)
        // A12: the first ring of a cold process makes the channels too.
        CallNotifications.ensureChannels(ctx, strings)
        val c = CallController(ctx.applicationContext, CallMachine.incoming(p), session, p.displayName)
        controller = c
        c.log.add("push:ring")
        val path = if (p.isGroup) p.group?.avatar else p.caller.avatar
        val url = path?.takeIf { it.isNotEmpty() }?.let { Directory.avatarUrl(it, session.apiBase) }
        AvatarLoader.load(url, CallConstants.AVATAR_FETCH_CAP_MS) { avatar ->
            // A cancel push during the fetch: nothing was posted, nothing rings.
            if (c.cancelled) c.discard() else if (controller === c && !c.closed) c.ring(p, avatar)
            done()
        }
    }

    // Notification actions

    /** Afvis on the ring notification. [done] runs once the decline request settles, within [capMs] (A22). */
    fun decline(ctx: Context, callId: Long, capMs: Long, done: () -> Unit) {
        val c = controller?.takeIf { it.machine.state.callId == callId && !it.closed }
        if (c == null) {
            // A ring this process no longer runs (it was killed meanwhile): the notification goes, the server hears.
            CallNotifications.cancelRing(ctx, callId)
            val s = SessionStore.session(ctx) ?: return done()
            val api = CallApi(s.apiBase.trimEnd('/'), s.token, HttpClient.userAgent(ctx))
            finalRequest(api.request(Endpoint.Decline(callId, SessionStore.deviceId(ctx))))
            return afterFinalRequests(capMs, done)
        }
        // From the shade with no screen of ours in front: the ring closes at once, no "Afslutter…" (D3).
        if (!appResumed) c.handle(Event.AppActive(false))
        c.handle(Event.DeclineTapped)
        afterFinalRequests(capMs, done)
    }

    /** A16 for a ring this process does not hold: a mic denied on Besvar declines it, and the sheet says why. */
    fun micDeniedWithoutCall(ctx: Context, callId: Long) {
        decline(ctx.applicationContext, callId, CallActionReceiver.CAP_MS) { }
        val strings = CallResources.strings(ctx, SessionStore.session(ctx)?.locale ?: "da")
        showPermissionSheet(PermissionRequest(Device.MICROPHONE, strings, owner = null, retry = null))
    }

    /** Læg på on the ongoing call's notification, which names its call by the service token. */
    fun hangUp(token: String, capMs: Long, done: () -> Unit) {
        val c = controller?.takeIf { it.serviceToken == token }
        // Debug builds: the call screen's line says whether the action found its call (Build C, no logcat).
        if (DebugLine.enabled) debugAction = "notif hang-up: ${if (c != null) "call ${c.state.phase}" else "no call for its token"}"
        c?.handle(Event.HangUpTapped)
        afterFinalRequests(capMs, done)
    }

    /** Debug builds: the last notification action, as the debug line shows it. */
    var debugAction: String? by mutableStateOf(null)
        private set

    /** Debug builds: where the last finger came down, as Compose saw it (Build C: are the header's taps ours at all?). */
    var debugTouch: String? by mutableStateOf(null)

    // Outgoing (JS `startCall`, `joinCall`)

    /**
     * A 1:1 call: the call screen, then Start (its permission check runs there, CallService starts when it is
     * granted, A2). A group opens its lobby (F9). The live call's own conversation brings it back; another one
     * is refused.
     */
    fun startOutgoing(ctx: Context, conversationId: Long, media: Media, isGroup: Boolean) {
        observeApp()
        if (bringBack(ctx, conversationId)) return
        if (isGroup) return openLobby(ctx, conversationId, null)
        val session = SessionStore.session(ctx) ?: throw CallRefusal("signedOut")
        sheet = null
        CallNotifications.ensureChannels(ctx, CallResources.strings(ctx, session.locale))
        val c = CallController(ctx.applicationContext, CallMachine.outgoing(conversationId, media, false), session, "")
        controller = c
        c.loadDirectory()
        showScreen(ctx)
        c.handle(Event.StartTapped(null))
    }

    /**
     * "Tilbage" to the live call (out of the PiP window too), else the group's lobby with "Deltag" for its
     * running call (the machine's `joinCallId`: the lobby joins that call and no other).
     */
    fun joinCall(ctx: Context, conversationId: Long, callId: Long) {
        observeApp()
        if (bringBack(ctx, conversationId)) return
        openLobby(ctx, conversationId, callId)
    }

    /** F9: the lobby, camera on, ringing nobody until Start; the conversation names it (R15). */
    private fun openLobby(ctx: Context, conversationId: Long, callId: Long?) {
        val session = SessionStore.session(ctx) ?: throw CallRefusal("signedOut")
        sheet = null
        CallNotifications.ensureChannels(ctx, CallResources.strings(ctx, session.locale))
        val c = CallController(ctx.applicationContext, CallMachine.lobby(conversationId, callId), session, "")
        controller = c
        c.openLobby()
        showScreen(ctx)
    }

    /**
     * true: the live call is this conversation's and its screen is in front again. Another conversation's idle lobby,
     * dial at its permission check (D6) or end hold is no call (R8, as for a ring): it closes and the new one goes
     * ahead. Any other call refuses.
     */
    private fun bringBack(ctx: Context, conversationId: Long): Boolean {
        val c = controller?.takeIf { !it.closed } ?: return false
        if (c.state.conversationId != conversationId) {
            if (c.machine.blocksRing) throw CallRefusal("alreadyInCall")
            c.handle(Event.HangUpTapped)
            c.discard()
            return false
        }
        showScreen(ctx)
        return true
    }

    private fun showScreen(ctx: Context) {
        try {
            ctx.startActivity(CallNotifications.showCallIntent(ctx))
        } catch (e: Exception) {
            Log.w(TAG, "could not open the call screen", e)
        }
    }

    // CallService

    /** The service came up ([micAllowed]) or was refused, for the call [token] names; any other call's is ignored (RF3). */
    fun serviceStarted(token: String, micAllowed: Boolean, fgs: String, foreground: Boolean = true) {
        val c = controller?.takeIf { it.serviceToken == token && !it.closed }
        if (c != null) return c.serviceStarted(micAllowed, fgs, foreground)
        // Up before the server answered a recovering tap: handed to the controller it rebuilds.
        if (recovering == token) recoveredStart = { r -> r.serviceStarted(micAllowed, fgs, foreground) }
    }

    /** [token] is the live call's service token, or a recovering Besvar tap's. */
    fun ownsService(token: String): Boolean =
        recovering == token || controller?.let { it.serviceToken == token && !it.closed } == true

    // A Besvar tap after the process died (spike §2, "Killed app")

    /** The recovering tap's service token, while the server is asked. */
    private var recovering: String? = null
    private var recoveredStart: ((CallController) -> Unit)? = null

    /**
     * Besvar (the notification's, or the screen's) for a ring this process does not hold: it died after the ring
     * and the insistent notification outlived it. The ring stops now and CallService starts now, from the tap;
     * then `GET /calls/:id` with the stored session decides (`Recovery`): a call still ringing for us is rebuilt
     * as a ring would make it and answered; anything else gives up (the service goes). [done] says which.
     */
    fun recoverAnswer(ctx: Context, callId: Long, withVideo: Boolean, path: String, done: (Boolean) -> Unit) {
        observeApp()
        val app = ctx.applicationContext
        dropOwnerlessSheet()
        CallNotifications.cancelRing(app, callId)
        if (controller?.closed == false) return done(false) // another call is live here: this one cannot be answered
        val locked = DebugLine.locked(app)
        val hasMic = app.packageManager.hasSystemFeature(PackageManager.FEATURE_MICROPHONE)
        val video = withVideo && CallService.granted(app, Manifest.permission.CAMERA)
        val token = UUID.randomUUID().toString()
        recovering = token
        recoveredStart = null
        CallService.start(app, token, video, mic = hasMic)
        val giveUp = { why: String ->
            Log.i(TAG, "answer of call $callId given up: $why")
            if (recovering == token) {
                recovering = null
                recoveredStart = null
            }
            CallService.stop(token, 0)
            done(false)
        }
        val session = SessionStore.session(app)
        if (session == null) return giveUp(Recovery.Why.NO_SESSION.name)
        val api = CallApi(session.apiBase.trimEnd('/'), session.token, HttpClient.userAgent(app))
        val request = api.request(Endpoint.Get(callId, null, SessionStore.deviceId(app)))
        HttpClient.send(request, { Call.from(it) }, urgent = true) { o ->
            if (recovering != token) return@send done(false)
            val call = (o as? Outcome.Ok)?.value
            when (val d = Recovery.decide(call, callId, System.currentTimeMillis(), hasSession = true)) {
                is Recovery.GiveUp -> giveUp(d.why.name)
                is Recovery.Answer -> {
                    if (controller?.closed == false) return@send giveUp("busy")
                    val strings = CallResources.strings(app, session.locale)
                    CallNotifications.ensureChannels(app, strings)
                    val c = CallController(app, CallMachine.incoming(d.p), session, d.p.displayName)
                    controller = c
                    val early = recoveredStart
                    recovering = null
                    recoveredStart = null
                    c.answerRecovered(token, video, path, locked, hasMic)
                    early?.invoke(c)
                    done(!c.closed)
                }
            }
        }
    }

    // Final requests (A22): decline and cancel outlive the screen and the controller.

    private var inFlight = 0
    private val waiters = mutableListOf<() -> Unit>()

    /** [tag] and [log]: the outcome goes into that call's log (`api:<tag>:<status>`). */
    fun finalRequest(request: Request, tag: String? = null, log: CallLog? = null) {
        inFlight++
        HttpClient.send(request, { }, urgent = true, tag = tag, log = log) {
            inFlight--
            if (inFlight == 0) {
                val w = waiters.toList()
                waiters.clear()
                w.forEach { it() }
            }
        }
    }

    /** [done] once no decline or cancel is on its way, or after [capMs], whichever is first; once. */
    fun afterFinalRequests(capMs: Long, done: () -> Unit) {
        if (inFlight == 0) return done()
        var ran = false
        val once = { if (!ran) { ran = true; done() } }
        waiters += once
        main.postDelayed({ waiters.remove(once); once() }, capMs)
    }

    // The screen

    fun attach(a: Activity) {
        screen = WeakReference(a)
    }

    fun detach(a: Activity) {
        if (screen?.get() === a) screen = null
    }

    /** JS `minimise()`: only a resumed call screen shrinks (A10); otherwise there is nothing in front to shrink. */
    fun minimise() {
        resumedScreen()?.minimiseForNavigation()
    }

    /** The call screen, if it is resumed (it asks for permissions). */
    fun resumedScreen(): CallActivity? =
        (screen?.get() as? CallActivity)?.takeIf { it.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED) }

    /** The call is over: its screen goes, unless it shows a permission sheet that outlives the call. */
    fun finishScreen() {
        if (sheet != null) return
        screen?.get()?.finishAndRemoveTask()
        screen = null
    }

    // The permission sheet (F13)

    /** What the call screen shows over itself; Compose reads it. */
    var sheet: PermissionRequest? by mutableStateOf(null)
        private set

    fun showPermissionSheet(r: PermissionRequest) {
        sheet = r
    }

    /** A sheet that outlived its call, left behind by a screen that went (or a new answer): it goes. */
    fun dropOwnerlessSheet() {
        if (sheet?.owner == null) sheet = null
    }

    /** Luk, or "Prøv igen" (which runs after the sheet went). No live call left: the screen goes with it. */
    fun sheetClosed(retry: Boolean) {
        val r = sheet ?: return
        sheet = null
        if (retry) r.retry?.invoke()
        if (controller?.closed != false) finishScreen()
    }

    // The controller

    fun controllerDidClose(c: CallController) {
        if (controller !== c) return
        controller = null
        setCurrentCall(null)
        // No sheet stays up for a call that is gone, unless it outlives it (owner null); the screen kept for it goes.
        if (sheet?.owner === c) {
            sheet = null
            finishScreen()
        }
    }

    // JS: what it reads (`currentCall`) and hears. Module functions run on the JS thread: locked.

    private val lock = Any()
    private var call: Map<String, Any?>? = null
    private var emitter: ((String, Map<String, Any?>) -> Unit)? = null
    private var owner: Any? = null

    fun currentCall(): Map<String, Any?>? = synchronized(lock) { call }

    private fun setCurrentCall(c: Map<String, Any?>?) = synchronized(lock) { call = c }

    fun setEmitter(owner: Any, e: (String, Map<String, Any?>) -> Unit) = synchronized(lock) {
        this.owner = owner
        emitter = e
    }

    /** A module going away clears only its own. */
    fun clearEmitter(owner: Any) = synchronized(lock) {
        if (this.owner === owner) {
            this.owner = null
            emitter = null
        }
    }

    /** Only while JS is up; `currentCall` covers a cold start. */
    private fun send(name: String, body: Map<String, Any?>) {
        val e = synchronized(lock) { emitter }
        try {
            e?.invoke(name, body)
        } catch (x: Exception) {
            Log.w(TAG, "could not send $name", x)
        }
    }

    /** `answeredOutside`: answered from the notification or the lock screen; JS opens its thread once. */
    fun emit(callId: Long, conversationId: Long, state: String, answeredOutside: Boolean) {
        val body = callStateMap(callId, conversationId, state, answeredOutside)
        setCurrentCall(if (state == "ended") null else body)
        send("callState", body)
    }

    fun openConversation(id: Long) {
        send("openConversation", mapOf("conversationId" to id))
    }

    // The feedback prompt: the last call that reached ACTIVE, kept across a process that ends before JS boots.

    private const val ENDED_CALL = "endedCall"
    private const val ENDED_CALL_WINDOW_MS = 30 * 60 * 1000L

    /** Kept first (JS may not be up), then told: `callEnded`. */
    fun callEnded(ctx: Context, callId: Long, media: String, seconds: Long, endedAt: Long) {
        val body = mapOf("callId" to callId, "media" to media, "seconds" to seconds, "endedAt" to endedAt)
        ctx.getSharedPreferences(SessionStore.PREFS, Context.MODE_PRIVATE).edit()
            .putString(ENDED_CALL, org.json.JSONObject(body).toString()).apply()
        send("callEnded", body)
    }

    /** JS `takeEndedCall()`: the kept call if it ended less than 30 minutes ago, once; null otherwise. */
    fun takeEndedCall(ctx: Context): Map<String, Any?>? = synchronized(lock) {
        val prefs = ctx.getSharedPreferences(SessionStore.PREFS, Context.MODE_PRIVATE)
        val raw = prefs.getString(ENDED_CALL, null) ?: return@synchronized null
        prefs.edit().remove(ENDED_CALL).apply()
        try {
            val o = org.json.JSONObject(raw)
            val endedAt = o.getLong("endedAt")
            if (System.currentTimeMillis() - endedAt !in 0 until ENDED_CALL_WINDOW_MS) return@synchronized null
            mapOf("callId" to o.getLong("callId"), "media" to o.getString("media"), "seconds" to o.getLong("seconds"), "endedAt" to endedAt)
        } catch (_: Exception) {
            null
        }
    }
}

/** The native strings (A5): `assets/CallStrings.json`, read once. */
object CallResources {
    @Volatile private var json: String? = null

    fun strings(ctx: Context, locale: String): CallStrings {
        val j = json ?: try {
            ctx.assets.open("CallStrings.json").bufferedReader(Charsets.UTF_8).use { it.readText() }
        } catch (_: Exception) {
            "{}"
        }.also { json = it }
        return CallStrings(j, locale)
    }
}
