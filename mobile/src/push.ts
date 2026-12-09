import * as Sentry from "@sentry/react-native";
import Constants from "expo-constants";
import * as Device from "expo-device";
import * as Notifications from "expo-notifications";
import { Platform } from "react-native";

import ThetaCalls from "../modules/theta-calls";
import ThetaNotify from "../modules/theta-notify";
import { FIXTURES, THETA_ORIGIN, THETA_URL } from "./config";

/**
 * Push, native half (OSO-751). The backend half already exists: it stores
 * Expo tokens (`POST /api/v1/me/push-subscriptions`, `kind: "expo"`) and the
 * notification worker sends to them next to web push, with the real unread
 * count as `badge` and the target page as `data.url`.
 *
 * Registration is native: after login the app registers this device's token
 * with its own bearer session (`AuthProvider`), and logout unregisters it
 * before revoking the session. A tap opens `data.url` through the route table
 * (`Shell.tsx`): a conversation in Beskeder, anything else on the
 * Notifikationer tab's stack.
 */

// THE PHONE DECIDES WHETHER A PUSH IS SEEN (OSO-842). The server sends every
// push, whether or not the member is using Theta somewhere (an open laptop
// used to silence the phone). This handler only runs for a push that arrives
// while the app is in the FOREGROUND — and there the bell already shows it —
// so it shows nothing and only takes the badge, the server's unread number.
// Unless the bell will NOT list it ("I appen" off, push on: `in_bell: false`,
// OSO-1298): then the banner is the only place it shows.
// In the background or closed, the OS shows the push as usual.
Notifications.setNotificationHandler({
  handleNotification: async (notification) => {
    const show = notification.request.content.data?.in_bell === false;
    return {
      shouldShowBanner: show,
      shouldShowList: show,
      shouldPlaySound: false,
      shouldSetBadge: true,
    };
  },
});

// The backend sends `channelId: "default"` (backend/src/modules/notifications/expo.ts).
// "messages" is where the app's own messaging service draws a message with a
// face (OSO-951, modules/theta-notify) — the server never names it, because a
// build from before it would drop a push to a channel it does not have. Its
// own channel lets a member keep messages and silence the rest in Android's
// settings. The service creates it too, should a push beat this line.
if (Platform.OS === "android") {
  Notifications.setNotificationChannelAsync("default", {
    name: "Notifikationer",
    importance: Notifications.AndroidImportance.HIGH,
  }).catch(() => {});
  Notifications.setNotificationChannelAsync("messages", {
    name: "Beskeder",
    importance: Notifications.AndroidImportance.HIGH,
  }).catch(() => {});
}

/**
 * The device's Expo push token, asking for permission whenever the OS still
 * lets us. `null` when there is nothing to register: a simulator, a refusal,
 * or Expo Go on Android, which has no remote push since SDK 53.
 *
 * ASK ON `canAskAgain`, NOT ON "undetermined" (OSO-825). On Android 13+
 * expo-notifications reports "denied" for a phone that has never been asked,
 * because notifications are off until POST_NOTIFICATIONS is granted — so no
 * Android phone ever saw the prompt or registered. iOS says "undetermined"
 * with canAskAgain until the member answers, and never lets us ask again.
 */
export async function getPushToken({ quiet = false } = {}): Promise<string | null> {
  if (!Device.isDevice) return null;
  let step: PushStep = "permission";
  try {
    const before = await Notifications.getPermissionsAsync();
    let { status } = before;
    // `quiet`: only comparing the token of a registration made already
    // (OSO-839) — never a prompt, and nothing to report when there is none.
    if (status !== "granted" && before.canAskAgain && !quiet) {
      ({ status } = await Notifications.requestPermissionsAsync());
    }
    // A refusal is the member's own answer, not a fault: not reported
    // (THETA-MOBILE-3/-4 were hundreds a night; OSO-1728 asks better).
    if (status !== "granted") return null;

    step = "token";
    const projectId = Constants.expoConfig?.extra?.eas?.projectId as string | undefined;
    const { data } = await Notifications.getExpoPushTokenAsync({ projectId });
    return data;
  } catch (err) {
    if (!quiet) pushProblem(step, err instanceof Error ? err.message : String(err), {}, err);
    return null;
  }
}

export type PushStep = "permission" | "token" | "register";

/**
 * WHY A DEVICE HAS NO PUSH (OSO-825). No Android phone had ever registered,
 * and every failure here used to end in a console.warn nobody could read in a
 * store build. Each step now reports once per sign-in, grouped per step,
 * except a refusal, which is the member's choice (getPushToken). No token, no
 * user: the message is enough.
 */
export function pushProblem(step: PushStep, message: string, extra: Record<string, unknown> = {}, err?: unknown) {
  Sentry.withScope((scope) => {
    scope.setTag("push.step", step);
    scope.setFingerprint(["push", step, Platform.OS]);
    scope.setLevel("warning");
    scope.setExtras({ ...extra, platform: Platform.OS, error: err instanceof Error ? err.stack ?? err.message : err });
    Sentry.captureMessage(`[push] ${step}: ${message}`);
  });
}

/**
 * What this build draws beyond a plain push, registered with its token
 * (OSO-1028): Android's `activity-push` — a face and a cover on a notification
 * that is not a message. The native module says it, so JS can never claim it
 * for a build without the native code; an Android build before it reads any
 * face as a direct message, and the server sends it none.
 */
export function pushCapabilities(): string[] {
  return [...(ThetaNotify?.pushCapabilities ?? []), ...(ThetaCalls?.callCapabilities() ?? [])];
}

/** `data.url` from a tapped notification, as a path on this instance — or null. */
export function tappedPath(response: Notifications.NotificationResponse): string | null {
  return pathOf(response.notification.request.content);
}

function pathOf(content: Notifications.NotificationContent): string | null {
  const url = content.data?.url;
  if (typeof url !== "string") return null;
  try {
    const u = new URL(url, THETA_URL);
    return u.origin === THETA_ORIGIN ? u.pathname + u.search + u.hash : null;
  } catch {
    return null;
  }
}

/**
 * The conversation is open: its notifications leave the shade and
 * Notification Center (OSO-951), as in every messenger. The ones the app drew
 * with a face go natively; one Expo drew — an older server's push, or one
 * whose face failed — is found by its `data.url`.
 */
export function dismissConversationNotifications(conversationId: number): void {
  dismissDmNotifications((path) => path === `/beskeder/${conversationId}`, () => ThetaNotify?.dismissConversation(String(conversationId)));
}

/**
 * Signed out (OSO-951): on a shared phone the next person must not find this
 * account's conversations — their faces in the share sheet or Siri's
 * suggestions, or their notifications.
 */
export function forgetDmNotifications(): void {
  dismissDmNotifications((path) => /^\/beskeder\/\d+$/.test(path), () => ThetaNotify?.clearAll());
}

/**
 * Read in the app (OSO-1325): opened, tapped as a row or marked read, those
 * notifications leave the shade and Notification Center at once. The server's
 * sync push does the same for a read made elsewhere (OSO-1443, Android).
 */
export function dismissReadNotifications(ids: readonly number[]): void {
  if (FIXTURES || ids.length === 0) return;
  const read = new Set(ids.map(Number));
  dismissPresented((content) => read.has(Number(content.data?.notification_id)));
}

function dismissDmNotifications(matches: (path: string) => boolean, native: () => void): void {
  if (FIXTURES) return;
  try {
    native();
  } catch {
    // Tidying only: a notification left in the shade is no reason to fail a screen or a logout.
  }
  dismissPresented((content) => {
    const path = pathOf(content);
    return path !== null && matches(path);
  });
}

function dismissPresented(matches: (content: Notifications.NotificationContent) => boolean): void {
  Notifications.getPresentedNotificationsAsync()
    .then((presented) =>
      Promise.all(
        presented
          .filter((n) => matches(n.request.content))
          .map((n) => Notifications.dismissNotificationAsync(n.request.identifier)),
      ),
    )
    .catch(() => {});
}
