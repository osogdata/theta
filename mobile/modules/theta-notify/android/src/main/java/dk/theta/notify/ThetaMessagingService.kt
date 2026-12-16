package dk.theta.notify

import android.content.Intent
import android.util.Log
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.ProcessLifecycleOwner
import com.google.firebase.messaging.RemoteMessage
import expo.modules.notifications.service.ExpoFirebaseMessagingService
import org.json.JSONObject

/**
 * Every push this phone gets (OSO-951). Expo sends Android pushes as FCM data
 * messages and expo-notifications draws them; this subclass draws ONE kind
 * itself — a direct message whose data carries a `comm` block of a DM kind
 * (backend OSO-950) — as a conversation: MessagingStyle, the sender's face, a
 * conversation shortcut (DmNotifier). Everything else, and every failure, goes
 * to Expo exactly as before: a DM must never be lost because a face failed.
 * A face or a cover on any other push is added to Expo's own notification
 * (ActivityPictures, OSO-1028).
 *
 * A data-only `traySync` push (OSO-1443, TraySync) is handled here in every
 * state and never reaches Expo.
 *
 * A call's ring and its cancel (`call_ring`, `call_cancel`: OSO-1658, A6) go
 * to theta-calls' CallPushReceiver as an explicit broadcast, in every state,
 * first of all. theta-notify does not depend on theta-calls: the receiver is
 * named by string, and a build without it drops the broadcast.
 *
 * In the FOREGROUND it is Expo's too: the app's notification handler
 * (src/push.ts) shows nothing while the app is open, and a DM drawn here
 * would go around it.
 */
class ThetaMessagingService : ExpoFirebaseMessagingService() {
  override fun onMessageReceived(remoteMessage: RemoteMessage) {
    callPush(remoteMessage.data)?.let { body ->
      try {
        sendBroadcast(
          Intent(CALL_PUSH_ACTION)
            .setClassName(packageName, CALL_PUSH_RECEIVER)
            .putExtra("body", body)
            // The ring is time-critical: the foreground broadcast queue.
            .addFlags(Intent.FLAG_RECEIVER_FOREGROUND),
        )
      } catch (e: Exception) {
        Log.w(TAG, "Could not hand the call push over", e)
      }
      return
    }
    // A read made elsewhere (OSO-1443): nothing to show, so never Expo's.
    TraySync.from(remoteMessage.data)?.let { sync ->
      try {
        sync.apply(this)
      } catch (e: Exception) {
        Log.w(TAG, "Could not clear the read notifications", e)
      }
      return
    }
    val comm = Comm.from(remoteMessage.data)
    if (comm == null || isAppInForeground()) {
      super.onMessageReceived(remoteMessage)
      return
    }
    try {
      DmNotifier(this).show(comm)
    } catch (e: Exception) {
      Log.w(TAG, "Could not draw the message notification; Expo draws it instead", e)
      super.onMessageReceived(remoteMessage)
    }
  }

  // The same test expo-notifications makes (ExpoHandlingDelegate.isAppInForeground).
  private fun isAppInForeground() =
    ProcessLifecycleOwner.get().lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)

  /** The data's `body` when its `type` is a call's (backend call-ring.ts), else null. */
  private fun callPush(data: Map<String, String>): String? {
    val body = data["body"] ?: return null
    val type = try {
      JSONObject(body).optString("type")
    } catch (e: Exception) {
      return null
    }
    return if (type == "call_ring" || type == "call_cancel") body else null
  }

  private companion object {
    const val TAG = "ThetaMessagingService"
    const val CALL_PUSH_ACTION = "dk.theta.calls.PUSH"
    const val CALL_PUSH_RECEIVER = "dk.theta.calls.CallPushReceiver"
  }
}
