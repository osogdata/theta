import { notificationsConfig } from "./config.ts";
import type { PushPayload } from "./payload.ts";

/**
 * Expo push, for the React Native shell in `expo-webview/`.
 *
 * Expo takes a batch and answers a ticket per message, in order. The only
 * ticket we act on is `DeviceNotRegistered` — the app was uninstalled or the
 * token rotated — which prunes the row. Everything else is logged and left
 * alone: a transient Expo error must not cost a member their notifications.
 */

export interface ExpoTicketOutcome {
  expoToken: string;
  ok: boolean;
  /** The device is gone: delete the subscription. */
  unregistered: boolean;
  message?: string | undefined;
}

interface ExpoTicket {
  status?: string;
  message?: string;
  details?: { error?: string };
}

/**
 * `badge` is deliberately a real unread count rather than the literal `1` the
 * plugin sent. iOS shows that number on the app icon, and a permanent "1" is
 * both wrong and useless — the caller has already counted the unread rows for
 * the web-push path, so it costs nothing here.
 */
export async function sendExpoPush(
  tokens: string[],
  payload: PushPayload,
  options: { badge?: number } = {},
): Promise<ExpoTicketOutcome[]> {
  if (tokens.length === 0) return [];

  const messages = tokens.map((token) => ({
    to: token,
    title: payload.title,
    body: payload.body,
    sound: "default",
    badge: options.badge ?? 1,
    data: payload.data,
    // The iOS stack (a conversation's, or all activity's) and the wake-up for
    // the app's notification extension, which draws the face (OSO-950/951,
    // OSO-1027). mutableContent only travels with a `comm` block.
    ...(payload.threadId ? { threadId: payload.threadId } : {}),
    ...(payload.mutableContent ? { mutableContent: true } : {}),
    // NOT the app's "messages" channel, even for a DM: a build that has not
    // created it drops a push sent to it.
    channelId: "default",
    // Expo's default is NORMAL on Android, which the OS holds back while the
    // phone is idle (Doze): a test push never showed on an Android 9 phone,
    // the same one with "high" did at once. On iOS it is APNs priority 10.
    priority: "high",
  }));
  return postToExpo(tokens, messages);
}

/**
 * ONLY THE APP ICON'S NUMBER, no title, body or sound (OSO-1442): iOS sets the
 * badge and shows nothing. iPhone tokens only, by the caller: Android has no
 * such push, and a message without a title draws there as an empty one.
 */
export async function sendExpoBadge(tokens: string[], badge: number): Promise<ExpoTicketOutcome[]> {
  if (tokens.length === 0) return [];
  return postToExpo(tokens, tokens.map((token) => ({ to: token, badge })));
}

/** What an Android phone may take out of its shade (OSO-1443, `badge-sync.ts`). */
export interface TraySync {
  v: 1;
  /** Server epoch ms when the state below was read: a notification drawn after it is newer news. */
  asOf: number;
  /** Read notifications, matched by the `notification_id` a push carries. */
  readNotificationIds: number[];
  /** `null`: too many to list, leave every conversation's notifications. */
  unreadConversationIds: number[] | null;
}

/**
 * A DATA-ONLY MESSAGE, no title or body (OSO-1443): the app's own FCM service
 * (modules/theta-notify, ThetaMessagingService) takes it before Expo and draws
 * nothing. Only to tokens whose build said `tray-sync`: an older one hands
 * every message to Expo to draw. NORMAL priority: it shows nothing, and FCM demotes an app whose
 * high-priority messages show nothing, which would delay the real pushes.
 */
export async function sendExpoTraySync(tokens: string[], traySync: TraySync): Promise<ExpoTicketOutcome[]> {
  if (tokens.length === 0) return [];
  return postToExpo(tokens, tokens.map((token) => ({ to: token, data: { traySync }, priority: "normal" })));
}

/**
 * A HIGH-PRIORITY DATA-ONLY MESSAGE (OSO-1655): a call's ring or its cancel.
 * Android tokens whose build said `calls` only, by the caller: the app's FCM
 * service hands it to the native call UI, which draws the ring itself. High,
 * unlike the tray sync, because a ring must wake a dozing phone, and it does
 * show something. `ttlSeconds` is Expo's `ttl`: without it FCM keeps a message
 * for an offline phone for weeks, and a ring is stale after a minute.
 */
export async function sendExpoData(
  tokens: string[],
  data: Record<string, unknown>,
  options: { ttlSeconds: number },
): Promise<ExpoTicketOutcome[]> {
  if (tokens.length === 0) return [];
  return postToExpo(
    tokens,
    tokens.map((token) => ({ to: token, data, priority: "high", _contentAvailable: true, ttl: options.ttlSeconds })),
  );
}

async function postToExpo(tokens: string[], messages: Record<string, unknown>[]): Promise<ExpoTicketOutcome[]> {
  try {
    const response = await fetch(notificationsConfig().THETA_EXPO_PUSH_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(messages),
      // A hung send holds one of the push pool's slots, and a shutdown
      // waits for it (jobPool.ts); undici alone would give it five minutes.
      signal: AbortSignal.timeout(10_000),
    });

    if (!response.ok) {
      return tokens.map((expoToken) => ({
        expoToken,
        ok: false,
        unregistered: false,
        message: `expo answered ${response.status}`,
      }));
    }

    const parsed = (await response.json()) as { data?: ExpoTicket[] };
    const tickets = Array.isArray(parsed.data) ? parsed.data : [];

    return tokens.map((expoToken, index) => {
      const ticket = tickets[index];
      if (!ticket || ticket.status !== "error") {
        return { expoToken, ok: true, unregistered: false };
      }
      return {
        expoToken,
        ok: false,
        unregistered: ticket.details?.error === "DeviceNotRegistered",
        message: ticket.message,
      };
    });
  } catch (err) {
    return tokens.map((expoToken) => ({
      expoToken,
      ok: false,
      unregistered: false,
      message: err instanceof Error ? err.message : String(err),
    }));
  }
}
