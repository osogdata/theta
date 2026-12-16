import {
  notificationHref,
  notificationExcerpt,
  renderNotification,
  storedGroup,
} from "./render.ts";
import type { PushMedia } from "./activity-push.ts";
import { dmThread, type PushComm } from "./dm-push.ts";
import { holdScopeOf } from "./push-hold.ts";
import { EVENT_TYPE_IDS, NOTIFICATION_TYPES } from "./types.ts";

/**
 * ONE NOTIFICATION -> ONE SENTENCE AND ONE LINK
 *
 * Everything a delivered notification says is decided here, once, and reused by
 * every transport: the web-push body, the Expo message, the single-notification
 * email and each row of a bundled one. That is how it worked in the plugin too
 * (`Theta::EmailSender` called `NotificationHandler.build_push_payload`), and
 * it is the reason the email and the push never disagree about what happened.
 * One deliberate exception: an event push's second line, `eventPushLine`.
 *
 * These are PURE functions over a notification row. No database, no clock, no
 * config beyond the frontend origin — so `test/notification-policy.test.ts`
 * covers every type without a fixture.
 *
 * THE DANISH STRINGS ARE COPIED VERBATIM from
 * `discourse-plugin/lib/theta/notifications/delivery.rb#build_push_payload`,
 * and they are deliberately near-identical to `formatNotifText` in
 * `next-app/lib/hooks/useNotifications.ts`: the same event must read the same
 * whether it arrives as a push, an email or a row in the bell.
 */

/** The subset of a notification these functions need. */
export interface NotificationLike {
  id: number;
  notificationType: number;
  /** The top-level post. Serialized to the frontend as `topic_id`. */
  rootPostId: number | null;
  /** The specific post. Serialized to the frontend as `post_number`. */
  postId: number | null;
  /**
   * The notification row's own group. The links are built from it, not from
   * `data`: most producers never wrote `data.group_id`, and the `group_slug`
   * that used to stand in for it is gone with the slugs (OSO-883).
   */
  groupId: number | null;
  data: NotificationData;
  /**
   * The other people a summary push names besides this row's actor (OSO-1271,
   * `runPushSummaryJob`). Absent for a push about one row, which names one.
   */
  otherActorCount?: number;
  otherActorNames?: string[];
  /** False: not in the bell, so a device must show the push even in the foreground (OSO-1298). */
  inBell?: boolean;
}

/**
 * The type-specific payload. Every key here has a reader in
 * `next-app/lib/hooks/useNotifications.ts` (the `Notification["data"]`
 * interface) — this is that interface, in TypeScript, on the server side.
 */
export interface NotificationData {
  display_name?: string;
  topic_title?: string;
  excerpt?: string;
  reaction?: string;
  group?: string;
  group_id?: number;
  /** Written until OSO-883 (the group address is its id now); old rows still carry it. */
  group_slug?: string;
  is_reply_to_comment?: boolean;
  user_id?: number;
  event_title?: string;
  event_id?: number;
  changed_fields?: string[];
  reason?: string;
  review_note?: string;
  /** Theta's words to whoever reported (drizzle/0219). */
  reply?: string;
  conversation_id?: number;
  participant_count?: number;
  is_group?: boolean;
  /** Added to an existing conversation rather than sent a new message. */
  added?: boolean;
  /** The DM accept gate is still closed: no excerpt may be revealed. */
  gated?: boolean;
  reported_display_name?: string;
  report_id?: number;
  /**
   * The invitation's own token, for `inviteReceived` only. It is what lets the
   * href address `/invitationer/{token}` — the one page that works for a
   * SECRET group too. See the arm in `render.ts#notificationHref`.
   */
  invite_token?: string;
  /**
   * A post or comment with no text: its attachments by kind (`{ image: 3 }`),
   * which `notificationExcerpt` turns into "Delte 3 billeder" (OSO-1203).
   */
  attachments?: Record<string, number>;
  [key: string]: unknown;
}

export interface PushPayload {
  title: string;
  body: string;
  icon: string;
  badge: string;
  /** Collapses repeats at the OS level. */
  tag: string;
  /**
   * iOS stacks pushes by this (`aps.thread-id`): a direct message's per
   * conversation, every other push's in one shared stack (`ACTIVITY_THREAD`,
   * OSO-1027). Set by the push job, not here — the email reads this too.
   */
  threadId?: string;
  /** Lets the app's notification extension draw the face or the cover: with `data.comm` or `data.media`. */
  mutableContent?: boolean;
  data: {
    url: string;
    notification_id: number;
    /** Only when false: the bell will not list it, so show the push even to a member looking at Theta (OSO-1298). */
    in_bell?: false;
    comm?: PushComm;
    media?: PushMedia;
  };
}

/**
 * The one sentence — now rendered by `render.ts`, which is the ONE renderer
 * (§1.12).
 *
 * It used to hold its own copy of the Danish, and the bell held a second copy
 * in `next-app/lib/hooks/useNotifications.ts#formatNotifText`; the two
 * disagreed for five types. The strings did not move — every one of them lives
 * in `renderNotification` now, verbatim — but there is one of them, so a push,
 * an email and a bell row about the same event cannot say different things
 * again.
 *
 * THE GROUP IS THE STORED SNAPSHOT, because this path has no viewer and no
 * transaction: it is called from the push job and the email bundler. The bell
 * resolves the group live instead. See `storedGroup`.
 */
export function notificationTitle(notification: NotificationLike): string {
  return renderNotification({
    notificationId: notification.id,
    notificationType: notification.notificationType,
    rootPostId: notification.rootPostId,
    postId: notification.postId,
    data: notification.data,
    group: storedGroup(notification.data, notification.groupId),
    // No identity read on this path: `data.display_name` is the only label
    // there is (the renderer's fallback), and `resolveIdentity` has already
    // replaced it with "Anonym" if the post it names has since been anonymised.
    actorName: null,
    otherActorCount: notification.otherActorCount ?? 0,
    otherActorNames: notification.otherActorNames ?? [],
  }).text;
}

/**
 * Where tapping it goes. Relative — `appUrl()` prefixes the origin for email,
 * and the service worker resolves it against its own.
 *
 * Delegates for the same reason as the sentence above. The arm ORDER, and why
 * a direct message must be matched before the generic root-post fallbacks, is
 * documented on `notificationHref`.
 */
export function notificationUrl(notification: NotificationLike): string {
  return notificationHref({
    notificationId: notification.id,
    notificationType: notification.notificationType,
    rootPostId: notification.rootPostId,
    postId: notification.postId,
    data: notification.data,
    group: storedGroup(notification.data, notification.groupId),
    // A summary of several signups opens the list, as the grouped bell row does.
    ...(notification.otherActorCount ? { otherActorCount: notification.otherActorCount } : {}),
  });
}

/**
 * The push payload the service worker destructures
 * (`next-app/public/sw.js`: `const { title, body, icon, badge, tag, data } =
 * event.data.json()`), and the same object the email renderer reads.
 */
export function buildPushPayload(notification: NotificationLike): PushPayload {
  const d = notification.data;
  const hold = holdScopeOf(notification);
  return {
    title: notificationTitle(notification),
    body: notificationExcerpt(notification.notificationType, d) || d.topic_title || d.group || "",
    icon: "/icon-192.png",
    badge: "/icon-192.png",
    // Root-post-scoped notifications collapse into one OS notification, and
    // so do a chat's messages: the newest replaces the one before it, as a
    // messenger's does (OSO-1057). So do a held signup kind's, so the web's
    // summary push replaces the one before it (OSO-1271). Anything else
    // keeps its own.
    tag: hold
      ? `theta-hold-${hold.notificationType}-${hold.eventId ?? "all"}`
      : notification.rootPostId != null
        ? `theta-${notification.notificationType}-${notification.rootPostId}`
        : notification.notificationType === NOTIFICATION_TYPES.directMessage &&
            typeof d.conversation_id === "number"
          ? `theta-${dmThread(d.conversation_id)}`
          : `theta-notif-${notification.id}`,
    data: {
      url: notificationUrl(notification),
      notification_id: notification.id,
      ...(notification.inBell === false ? { in_bell: false as const } : {}),
    },
  };
}

/**
 * A push about an event: its name, and its group, on the second line
 * (OSO-1003). The sentence names the event too, but a lock screen cuts it
 * short ("Tali Mørch deltager i «Lancering…»"). `null` for any other type.
 * No event producer writes an excerpt, so this replaces only the group.
 *
 * PUSH ONLY — the one thing here a transport does not share. The email reads
 * `buildPushPayload`'s body under a heading that already says the event's
 * name in full, so there it would only repeat it.
 */
export function eventPushLine(notification: NotificationLike): string | null {
  if (!EVENT_TYPE_IDS.has(notification.notificationType)) return null;
  const d = notification.data;
  const event = typeof d.event_title === "string" && d.event_title !== "" ? d.event_title : null;
  if (!event) return null;
  const group = typeof d.group === "string" && d.group !== "" ? d.group : null;
  return group ? `${event} · ${group}` : event;
}

/** Re-exported so callers need one import for "what is this type". */
export { NOTIFICATION_TYPES };
