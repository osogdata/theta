package dk.theta.calls

import android.content.Context
import android.os.Build
import android.os.Process
import dk.theta.calls.core.Capabilities
import dk.theta.calls.core.Media
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * The JS surface (index.ts), as on iOS (A3). Functions run on the JS thread (startCall and joinCall on the
 * main one, where CallCenter lives): the session goes to
 * SessionStore, and what JS reads of the call comes from CallCenter's locked copy.
 */
class ThetaCallsModule : Module() {
    override fun definition() = ModuleDefinition {
        Name("ThetaCalls")

        Events("callState", "voipToken", "openConversation", "callEnded")

        OnCreate {
            CallCenter.setEmitter(this@ThetaCallsModule) { name, body -> sendEvent(name, body) }
        }

        OnDestroy {
            CallCenter.clearEmitter(this@ThetaCallsModule)
        }

        // A4: `{token, apiBase, locale, haptics}` while `calls` is on, null otherwise and at sign-out. A12: the
        // channels again, so their names follow the account's locale.
        Function("setSession") { s: Map<String, Any?>? ->
            val ctx = appContext.reactContext?.applicationContext
            if (ctx != null) {
                val session = SessionStore.Session.from(s)
                SessionStore.save(ctx, session)
                if (session != null) CallNotifications.ensureChannels(ctx, CallResources.strings(ctx, session.locale))
            }
        }

        // A 1:1 call, or a group's lobby (F9); the live call's own conversation brings it back, another one
        // rejects with `alreadyInCall`.
        AsyncFunction("startCall") { opts: Map<String, Any?> ->
            val id = id(opts["conversationId"])
            val media = if (opts["media"] == "video") Media.VIDEO else Media.AUDIO
            val group = opts["isGroup"] == true
            refusals { CallCenter.startOutgoing(context(), id, media, group) }
        }.runOnQueue(Queues.MAIN)

        // "Tilbage" to the live call, else the group's lobby with "Deltag" for `callId`.
        AsyncFunction("joinCall") { opts: Map<String, Any?> ->
            refusals { CallCenter.joinCall(context(), id(opts["conversationId"]), id(opts["callId"])) }
        }.runOnQueue(Queues.MAIN)

        // The app navigated: a call on its way or live, with its screen in front, shrinks to the system PiP (A10).
        AsyncFunction("minimise") { -> CallCenter.minimise() }.runOnQueue(Queues.MAIN)

        // A15: ["calls"] from API 26. Sent with the push registration, so the server rings this build from now on.
        Function("callCapabilities") { Capabilities.forSdk(Build.VERSION.SDK_INT) }

        Function("currentCall") { CallCenter.currentCall() }

        // The last call that reached ACTIVE, if it ended less than 30 minutes ago; once (the feedback prompt).
        Function("takeEndedCall") { appContext.reactContext?.applicationContext?.let { CallCenter.takeEndedCall(it) } }

        // No PushKit on Android (A3): the ring comes through FCM, so there is no VoIP token.
        Function("currentVoipToken") { null as Map<String, Any?>? }

        // F13 (A11): what keeps a ring from showing, and the system screen that fixes it.
        Function("callHealth") { appContext.reactContext?.applicationContext?.let { CallNotifications.health(it) } }

        Function("openCallSettings") { what: String ->
            appContext.reactContext?.applicationContext?.let { CallNotifications.openSettings(it, what) }
        }

        Constant("debugTools") { BuildConfig.DEBUG }

        // Spike T3 (debug APKs): the process dies, and FCM still reaches it, unlike Force stop.
        Function("debugKill") {
            if (BuildConfig.DEBUG) Process.killProcess(Process.myPid())
        }
    }

    private fun context(): Context =
        appContext.reactContext?.applicationContext ?: throw CodedException("noContext", "ThetaCalls: no context", null)

    /** Ids come from JS as doubles: exact for the 15-digit public ids. */
    private fun id(v: Any?): Long = (v as? Number)?.toLong() ?: throw CodedException("badArgument", "ThetaCalls: no id", null)

    /** A `CallRefusal` reaches JS as a rejection with its `code`. */
    private fun refusals(work: () -> Unit) {
        try {
            work()
        } catch (r: CallRefusal) {
            throw CodedException(r.code, "ThetaCalls: ${r.code}", null)
        }
    }
}
