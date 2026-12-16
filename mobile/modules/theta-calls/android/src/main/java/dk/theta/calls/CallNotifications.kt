package dk.theta.calls

import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.media.AudioAttributes
import android.media.RingtoneManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.Person
import androidx.core.graphics.drawable.IconCompat
import dk.theta.calls.core.CallConstants
import dk.theta.calls.core.CallStrings
import dk.theta.calls.core.Health
import dk.theta.calls.core.Media
import dk.theta.calls.core.Phase
import dk.theta.calls.core.RingPayload
import dk.theta.calls.ui.CallActivity

/**
 * The call channels (A1, A12), the ring, the ongoing call (CallService's own) and the `cantHearYou` notice.
 * Ids are fixed, the tag is `call-<callId>`; the ongoing call's has none (`startForeground` takes no tag).
 */
object CallNotifications {
    const val RING_ID = 4201
    const val ONGOING_ID = 4202
    const val NOTICE_ID = 4203
    /** A1: the ring is this channel's own sound, looped by FLAG_INSISTENT. Its sound cannot change after creation: a new sound is a new id. */
    const val CHANNEL_CALLS = "calls"
    const val CHANNEL_STATUS = "call_status"
    private const val TAG = "ThetaCalls"
    private const val SHOW_CALL_REQUEST = 4210

    fun tag(callId: Long) = "call-$callId"

    /**
     * Every PendingIntent is this call's own: its id in the Intent's data and in the request code. A ring
     * still showing from a killed process never declines, answers or opens a newer call.
     */
    private fun callUri(callId: Long): Uri = Uri.parse("theta-call:$callId")

    private fun requestCode(action: String, callId: Long) = 31 * callId.hashCode() + action.hashCode()

    /** The `calls` channel is not switched off (none yet counts as on: the ring makes it). */
    fun callsChannelEnabled(ctx: Context): Boolean {
        if (Build.VERSION.SDK_INT < 26) return true
        val ch = NotificationManagerCompat.from(ctx).getNotificationChannel(CHANNEL_CALLS) ?: return true
        return ch.importance != NotificationManager.IMPORTANCE_NONE
    }

    /** F13 (A11): what keeps a ring from showing, for `Health.problem`. No `calls` channel yet counts as fine: the first ring makes it. */
    fun health(ctx: Context): String? {
        val nm = NotificationManagerCompat.from(ctx)
        val high = Build.VERSION.SDK_INT < 26 ||
            (nm.getNotificationChannel(CHANNEL_CALLS)?.importance ?: NotificationManager.IMPORTANCE_HIGH) >= NotificationManager.IMPORTANCE_HIGH
        val fsi = Build.VERSION.SDK_INT < 34 || ctx.getSystemService(NotificationManager::class.java).canUseFullScreenIntent()
        return Health.problem(Build.VERSION.SDK_INT, nm.areNotificationsEnabled(), high, fsi)
    }

    /** The system screen that fixes a `health` problem (A11); the app's own notification page if that one is missing. */
    fun openSettings(ctx: Context, what: String) {
        val pkg = Uri.parse("package:${ctx.packageName}")
        val intent = when {
            what == "fullScreenIntent" && Build.VERSION.SDK_INT >= 34 -> Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT, pkg)
            what == "channel" && Build.VERSION.SDK_INT >= 26 ->
                Intent(Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, ctx.packageName).putExtra(Settings.EXTRA_CHANNEL_ID, CHANNEL_CALLS)
            else -> Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, ctx.packageName)
        }.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        try {
            ctx.startActivity(intent)
        } catch (e: ActivityNotFoundException) {
            Log.w(TAG, "settings: ${e.javaClass.simpleName}")
            // The app's notification page, else nothing: a phone without it must not crash the JS call.
            runCatching {
                ctx.startActivity(Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, ctx.packageName).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            }.onFailure { Log.w(TAG, "settings fallback: ${it.javaClass.simpleName}") }
        }
    }

    /** A12: both channels, (re)made on every non-null `setSession` and before every ring, so their names follow the locale. */
    fun ensureChannels(ctx: Context, strings: CallStrings) {
        if (Build.VERSION.SDK_INT < 26) return
        val calls = NotificationChannel(CHANNEL_CALLS, strings("channelCalls"), NotificationManager.IMPORTANCE_HIGH).apply {
            setSound(
                RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE),
                AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                    .build(),
            )
            enableVibration(true)
            vibrationPattern = CallConstants.RING_VIBRATION
            setShowBadge(false)
            lockscreenVisibility = Notification.VISIBILITY_PUBLIC
        }
        val status = NotificationChannel(CHANNEL_STATUS, strings("channelCallStatus"), NotificationManager.IMPORTANCE_LOW).apply {
            setShowBadge(false)
        }
        NotificationManagerCompat.from(ctx).createNotificationChannels(listOf(calls, status))
    }

    /** The app's own notification icon (expo-notifications' `notification_icon`), else the module's. */
    @SuppressLint("DiscouragedApi")
    fun smallIcon(ctx: Context): Int =
        ctx.resources.getIdentifier("notification_icon", "drawable", ctx.packageName).takeIf { it != 0 }
            ?: R.drawable.ic_call_notification

    /** [group]: the ring is a group's; a ring this process no longer holds answers by its rules too (spec §7.2). */
    fun activityIntent(ctx: Context, action: String, callId: Long, video: Boolean = false, group: Boolean = false): Intent =
        Intent(ctx, CallActivity::class.java)
            .setAction(action)
            .setData(callUri(callId))
            .putExtra(CallActivity.EXTRA_CALL_ID, callId)
            .putExtra(CallActivity.EXTRA_VIDEO, video)
            .putExtra(CallActivity.EXTRA_GROUP, group)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)

    private fun activityPI(ctx: Context, action: String, callId: Long, video: Boolean = false, group: Boolean = false): PendingIntent =
        PendingIntent.getActivity(
            ctx, requestCode(action, callId), activityIntent(ctx, action, callId, video, group),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )

    /**
     * The call screen for whatever call is live (the ongoing notification, the notice, an outgoing call, "Tilbage"):
     * to the front, also out of the PiP window (A10).
     */
    fun showCallIntent(ctx: Context): Intent =
        Intent(ctx, CallActivity::class.java).setAction(CallActivity.ACTION_SHOW_CALL)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_REORDER_TO_FRONT)

    private fun showCallPI(ctx: Context): PendingIntent =
        PendingIntent.getActivity(ctx, SHOW_CALL_REQUEST, showCallIntent(ctx), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)

    /** Læg på: keyed by the call's service token, as an outgoing call has no id until it is made. */
    private fun hangUpPI(ctx: Context, token: String): PendingIntent =
        PendingIntent.getBroadcast(
            ctx, token.hashCode(),
            Intent(ctx, CallActionReceiver::class.java).setAction(CallActionReceiver.ACTION_HANG_UP)
                .setData(Uri.parse("theta-call-token:$token")).putExtra(CallActionReceiver.EXTRA_TOKEN, token),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )

    /** A8: decline and hang-up are broadcasts, so they work without an unlock. */
    fun actionPI(ctx: Context, action: String, callId: Long): PendingIntent =
        PendingIntent.getBroadcast(
            ctx, requestCode(action, callId),
            Intent(ctx, CallActionReceiver::class.java).setAction(action).setData(callUri(callId))
                .putExtra(CallActivity.EXTRA_CALL_ID, callId),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )

    private fun ringText(p: RingPayload, strings: CallStrings) = strings(
        when {
            p.isGroup -> "notifIncomingGroup"
            p.isVideo -> "notifIncomingVideo"
            else -> "notifIncomingVoice"
        },
    )

    /**
     * The ring: `CATEGORY_CALL`, full-screen intent to the call screen, `CallStyle` with Afvis and Besvar,
     * gone by itself at `expires_at` (A7) and looping the channel's ringtone until then (A1). [silent] is
     * A21's re-post after the power button: the same notification, quiet, not insistent.
     */
    fun ring(ctx: Context, p: RingPayload, avatar: Bitmap?, timeoutMs: Long, strings: CallStrings, silent: Boolean = false): Notification {
        val person = Person.Builder().setName(p.displayName).apply {
            if (avatar != null) setIcon(IconCompat.createWithBitmap(avatar))
        }.build()
        val n = base(ctx, p, timeoutMs, strings, silent)
            .setStyle(
                NotificationCompat.CallStyle.forIncomingCall(person, actionPI(ctx, CallActionReceiver.ACTION_DECLINE, p.callId), answerPI(ctx, p))
                    .setIsVideo(p.isVideo),
            )
            .build()
        if (!silent) n.flags = n.flags or Notification.FLAG_INSISTENT
        return n
    }

    /** Where `CallStyle` is refused: the same ring with plain Afvis and Besvar actions. */
    private fun plainRing(ctx: Context, p: RingPayload, avatar: Bitmap?, timeoutMs: Long, strings: CallStrings, silent: Boolean): Notification {
        val n = base(ctx, p, timeoutMs, strings, silent)
            .setLargeIcon(avatar)
            .addAction(0, strings("decline"), actionPI(ctx, CallActionReceiver.ACTION_DECLINE, p.callId))
            .addAction(0, strings("answer"), answerPI(ctx, p))
            .build()
        if (!silent) n.flags = n.flags or Notification.FLAG_INSISTENT
        return n
    }

    private fun answerPI(ctx: Context, p: RingPayload) = activityPI(ctx, CallActivity.ACTION_ANSWER, p.callId, p.isVideo, p.isGroup)

    private fun base(ctx: Context, p: RingPayload, timeoutMs: Long, strings: CallStrings, silent: Boolean): NotificationCompat.Builder {
        val show = activityPI(ctx, CallActivity.ACTION_SHOW_INCOMING, p.callId)
        return NotificationCompat.Builder(ctx, CHANNEL_CALLS)
            .setSmallIcon(smallIcon(ctx))
            .setContentTitle(p.displayName)
            .setContentText(ringText(p, strings))
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setFullScreenIntent(show, true)
            .setContentIntent(show)
            .setOngoing(true)
            .setAutoCancel(false)
            .setShowWhen(false)
            .setTimeoutAfter(timeoutMs)
            .apply {
                // A21: an update must not alert (nor launch the full-screen intent) again.
                if (silent) setSilent(true).setOnlyAlertOnce(true)
            }
    }

    /** Posts the ring; when `CallStyle` is refused (IllegalArgumentException), a plain one with the two actions. */
    @SuppressLint("MissingPermission")
    fun postRing(ctx: Context, p: RingPayload, avatar: Bitmap?, timeoutMs: Long, strings: CallStrings, silent: Boolean = false): Boolean {
        val nm = NotificationManagerCompat.from(ctx)
        val tag = tag(p.callId)
        return try {
            try {
                nm.notify(tag, RING_ID, ring(ctx, p, avatar, timeoutMs, strings, silent))
            } catch (e: IllegalArgumentException) {
                Log.w(TAG, "CallStyle refused; a plain ring instead", e)
                nm.notify(tag, RING_ID, plainRing(ctx, p, avatar, timeoutMs, strings, silent))
            }
            true
        } catch (e: Exception) {
            // POST_NOTIFICATIONS revoked between the check and the post.
            Log.w(TAG, "could not post the ring", e)
            false
        }
    }

    /**
     * The ongoing call, CallService's foreground notification on `call_status`: `connecting`, `ringing`, then
     * `CallStyle.forOngoingCall` with Læg på and a chronometer from `connectedAt` (none before it is known:
     * a callee before the call is active, a group before its first join). Debug builds put the spike's line
     * in its text. [c] null: a call that is already over (the service only comes up to go again).
     */
    fun ongoing(ctx: Context, c: CallController?): Notification {
        val strings = c?.strings ?: CallResources.strings(ctx, SessionStore.session(ctx)?.locale ?: "da")
        val s = c?.state
        val status = when {
            s == null -> strings("connecting")
            s.phase == Phase.ACTIVE || s.phase == Phase.RECONNECTING -> strings(
                when {
                    s.isGroup -> "notifOngoingGroup"
                    s.media == Media.VIDEO -> "notifOngoingVideo"
                    else -> "notifOngoingVoice"
                },
            )
            else -> strings(s.status?.key ?: "connecting")
        }
        val name = c?.peerName?.takeIf { it.isNotEmpty() }
            ?: strings(if (s?.media == Media.VIDEO || s?.isGroup == true) "appCallVideo" else "appCallAudio")
        val b = NotificationCompat.Builder(ctx, CHANNEL_STATUS)
            .setSmallIcon(smallIcon(ctx))
            .setContentTitle(name)
            .setContentText(c?.debugCompact ?: status)
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setContentIntent(showCallPI(ctx))
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setSilent(true)
        if (c?.debugCompact != null) b.setSubText(status)
        val connectedAt = s?.connectedAt
        if (connectedAt != null) b.setWhen(connectedAt).setShowWhen(true).setUsesChronometer(true) else b.setShowWhen(false)
        val token = c?.serviceToken
        if (c != null && token != null) {
            val person = Person.Builder().setName(name).apply { c.avatar?.let { setIcon(IconCompat.createWithBitmap(it)) } }.build()
            b.setStyle(NotificationCompat.CallStyle.forOngoingCall(person, hangUpPI(ctx, token)).setIsVideo(s?.media == Media.VIDEO))
        }
        return b.build()
    }

    /** The ongoing call again, while CallService has it in the foreground (the same id, so it stays the service's). */
    @SuppressLint("MissingPermission")
    fun updateOngoing(ctx: Context, c: CallController) {
        try {
            NotificationManagerCompat.from(ctx).notify(ONGOING_ID, ongoing(ctx, c))
        } catch (e: Exception) {
            Log.w(TAG, "could not update the ongoing call", e)
        }
    }

    /**
     * A2: CallService was refused: "%@ kan ikke høre dig, før du åbner Theta" on `calls`, high, full-screen
     * and content intent to the call screen (whose resume starts the service again). Debug builds add why.
     */
    @SuppressLint("MissingPermission")
    fun postCantHearYou(ctx: Context, tag: String, name: String, strings: CallStrings, debug: String?) {
        val show = showCallPI(ctx)
        val n = NotificationCompat.Builder(ctx, CHANNEL_CALLS)
            .setSmallIcon(smallIcon(ctx))
            .setContentTitle(strings("cantHearYou", name))
            .apply { if (debug != null) setContentText(debug).setStyle(NotificationCompat.BigTextStyle().bigText(debug)) }
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setContentIntent(show)
            .setFullScreenIntent(show, true)
            .setOnlyAlertOnce(true)
            .setAutoCancel(true)
            .build()
        try {
            NotificationManagerCompat.from(ctx).notify(tag, NOTICE_ID, n)
        } catch (e: Exception) {
            Log.w(TAG, "could not post the notice", e)
        }
    }

    fun cancelNotice(ctx: Context, tag: String) {
        NotificationManagerCompat.from(ctx).cancel(tag, NOTICE_ID)
    }

    /** Only the ring: never the ongoing call's notification (a `call_cancel` also reaches the phone that answered). */
    fun cancelRing(ctx: Context, callId: Long) {
        NotificationManagerCompat.from(ctx).cancel(tag(callId), RING_ID)
    }
}
