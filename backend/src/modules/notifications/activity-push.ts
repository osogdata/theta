import { localStoredName } from "../users/display-name.ts";
import { absoluteAvatar, clip, dmThread, firstName, groupSenderId, NAME_LIMIT, type PushComm } from "./dm-push.ts";
import { notificationTitle, type NotificationLike, type PushPayload } from "./payload.ts";
import { storedGroup } from "./render.ts";
import { NOTIFICATION_TYPES, notificationTypeName, PREFERENCE_GROUP } from "./types.ts";

/**
 * THE PERSON WHO DID IT, ON THE LEFT — OSO-1027.
 *
 * A reaction, a comment, a mention, a new post, an invitation: every push
 * about something a person did shows that person's face on an iPhone, the
 * way a direct message has since OSO-950/951. Decided 2026-10-13, reactions
 * included.
 *
 * NO NEW APP CODE. The iOS notification extension (OSO-951,
 * `mobile/targets/notification-service`) turns any push carrying a `comm`
 * block into a communication notification and never asks whether it is
 * really a DM. So this sends the DM's own contract, drawn as a 1:1:
 *
 *   - `conversationId` 0. The extension makes it the thread `dm-0`, so all
 *     activity shares ONE stack, as today's plain pushes do, and can never
 *     land in a real conversation's stack or be cleared by opening one.
 *   - `isGroup` false: iOS then titles it with the person's name, so `text`
 *     is the sentence WITHOUT the name, and the push's second line under it.
 *
 * IPHONES, AND ANDROID BUILDS THAT SAY SO. An Android build before OSO-1028
 * reads every `comm` as a direct message — its "Beskeder" channel, the
 * Conversations section, a tap that opens `theta://beskeder/<id>` — so
 * `runPushJob` strips it (and the cover) from every token that did not
 * register `ACTIVITY_PUSH_CAPABILITY` (`withoutActivity`).
 *
 * Pure, like `dm-push.ts`: the job hands in the actor the row already
 * carries, and `test/activity-push.test.ts` covers every arm.
 */

/** The actor as `findNotificationForJob` returns it: `null` once the post is anonymous. */
export interface ActivityActor {
  id: number;
  name: string | null;
  avatarUploadId: number | null;
}

/** Never a conversation's id (those are random 15-digit numbers, OSO-883). */
export const ACTIVITY_CONVERSATION_ID = 0;

/**
 * EVERY non-DM push's stack, faced or not (`buildJobPushPayload` sets it on
 * all of them): the extension files a face under `dm-<conversationId>`, so the
 * plain ones — no actor, moderation, a face that missed its 3 s — join it
 * there rather than splitting activity across two stacks. On an older build
 * it is simply the one stack all activity had anyway; Android ignores it.
 */
export const ACTIVITY_THREAD = dmThread(ACTIVITY_CONVERSATION_ID);

/**
 * Who reported a post, or whose post was held, is not a face for a lock
 * screen; a direct message has its own face and its own stack (`dm-push.ts`).
 */
function carriesNoFace(notificationType: number): boolean {
  const name = notificationTypeName(notificationType);
  return name == null || name === "directMessage" || PREFERENCE_GROUP[name] === "moderation";
}

/**
 * THE GROUP ON TOP, THE PERSON IN THE LINE — OSO-1177.
 *
 * What happened in a group reads as a group chat does: its name as the
 * heading, then "Mette reagerede med 😂 på dit opslag" (Niels, 2026-10-24). For
 * the face that takes a trick, because iOS heads a communication notification
 * with its sender's name, and a GROUP one with the sender's name AND the
 * group's, two bold lines: the heading he did not want. So the push stays a
 * 1:1 whose "person" is the group (`groupSenderId`, never the actor's handle)
 * wearing the actor's face. No app change: the extension draws whatever
 * `sender` says.
 *
 * Only the types about a post in a group. An event push has its own second
 * line (`eventPushLine`), and an invitation or a join request is a sentence
 * about the group, not something said in it.
 */
const GROUP_HEADED: ReadonlySet<number> = new Set([
  NOTIFICATION_TYPES.reaction,
  NOTIFICATION_TYPES.groupMention,
  NOTIFICATION_TYPES.reply,
  NOTIFICATION_TYPES.coComment,
  NOTIFICATION_TYPES.postCreated,
  NOTIFICATION_TYPES.groupComment,
]);

/**
 * The group a push is headed by, or `null`: not a group type, or a row that
 * stored no name or no id. Without an id there is no `groupSenderId`, and the
 * actor's handle is never named after a group: such a push stays the person's.
 */
function headingGroup(notification: NotificationLike): { id: number; name: string } | null {
  if (!GROUP_HEADED.has(notification.notificationType)) return null;
  const group = storedGroup(notification.data, notification.groupId);
  const name = group?.name.trim();
  return group && group.id > 0 && name ? { id: group.id, name } : null;
}

/** `base` with a face on the left: the `comm` an iPhone's extension draws, and Android's ActivityPictures. */
function faced(base: PushPayload, sentAt: Date, title: string, text: string, sender: PushComm["sender"]): PushPayload {
  return {
    ...base,
    // The web push's icon: the same face (sw.js passes `icon` through).
    icon: sender.avatar,
    mutableContent: true,
    data: {
      ...base.data,
      comm: {
        v: 1,
        kind: "activity",
        conversationId: ACTIVITY_CONVERSATION_ID,
        isGroup: false,
        title,
        text,
        sentAt: sentAt.toISOString(),
        sender,
        conversationAvatar: sender.avatar,
      },
    },
  };
}

/** The first character upper-cased, by code point: an emoji's surrogate pair stays whole. */
function capitalise(text: string): string {
  const [first = "", ...rest] = Array.from(text);
  return first.toLocaleUpperCase() + rest.join("");
}

/**
 * `base` (`buildPushPayload`'s, in the reader's locale) with the actor's face
 * — or `base` untouched when there is nobody to show: no actor, an anonymous
 * post, a moderation type, or a sentence that does not start with the name.
 * Nor for several people (the summary push, OSO-1271): "Ada, Bo og 3 andre …"
 * names them by first name in one sentence, so cutting one name off its front
 * leaves ", Bo og …" under "Ada". That push goes plain, with its cover.
 * Call it under the recipient's `withLocale`, as `localStoredName` reads it.
 */
export function activityPushPayload(
  base: PushPayload,
  notification: NotificationLike & { createdAt: Date },
  actor: ActivityActor | null,
): PushPayload {
  if (!actor || carriesNoFace(notification.notificationType) || (notification.otherActorCount ?? 0) > 0) return base;
  const group = headingGroup(notification);
  // Under the group's name the sentence need not say it again: "Mette skrev
  // et nyt opslag", not "… i Haveudvalget". Re-rendered without the group, so
  // each language drops it its own way.
  let sentence = base.title;
  if (group) {
    const { group: _group, group_id: _groupId, ...data } = notification.data;
    sentence = notificationTitle({ ...notification, groupId: null, data });
  }

  // The label the sentence was rendered with (`render.ts`: no live actor name
  // on the push path, so the stored one, in the reader's language) — untrimmed,
  // as `render.ts` takes it, or `startsWith` misses a padded label.
  const stored = notification.data.display_name;
  if (typeof stored !== "string" || stored.trim() === "") return base;
  const name = localStoredName(stored);
  if (!sentence.startsWith(name)) return base;

  // The app's `actorRuns` cut (mobile/src/notifications/rows.ts): to the end
  // of the word, because Greenlandic puts its case on the name ("Anna Holm-ip").
  const end = name.length + (/^[^\s,.:;!?]*/.exec(sentence.slice(name.length))?.[0].length ?? 0);
  const rest = sentence.slice(end).trim();
  if (rest === "") return base;

  const avatar = absoluteAvatar(actor);
  if (group) {
    // The first name, as a group chat's line says it. Not when a case ending
    // went onto the full name (Greenlandic: that ending fits that spelling
    // only), nor for a nameless account's "Bruger 42", which has none.
    const who = end === name.length && actor.name ? firstName(name.trim()) : sentence.slice(0, end).trim();
    // The body's fallback is the group's name, which the heading now says.
    const second = base.body.trim() !== group.name ? base.body : "";
    const heading = clip(group.name, NAME_LIMIT);
    const body = second ? `${who} ${rest}\n${second}` : `${who} ${rest}`;
    // The plain push too: Android and the web draw these, not the face.
    const sender = { id: groupSenderId(group.id), name: heading, avatar };
    return faced({ ...base, title: heading, body }, notification.createdAt, heading, body, sender);
  }

  const line = capitalise(rest);
  const sender = clip(name.trim(), NAME_LIMIT);
  const text = base.body ? `${line}\n${base.body}` : line;
  return faced(base, notification.createdAt, sender, text, { id: actor.id, name: sender, avatar });
}

/**
 * THE GROUP'S OR THE EVENT'S PICTURE — OSO-1028.
 *
 * The phone draws it beside the face: an attachment on the right on an iPhone
 * (the NSE), a BigPictureStyle on Android. `url` is the `cover` rendition,
 * absolute, and signed when the cover is protected (D16) — a push that
 * arrives after the signature's hour just has no picture.
 */
export interface PushMedia {
  v: 1;
  image: { kind: "event" | "group"; url: string };
}

/**
 * Which cover a type shows (the v2 table in the push-faces spec): its group's,
 * or its event's — the job falls back to the group's when the event has none.
 * Moderation, a failed video, a DM report and a direct message show none.
 */
export function coverKind(notificationType: number): PushMedia["image"]["kind"] | null {
  switch (notificationType) {
    case NOTIFICATION_TYPES.postCreated:
    case NOTIFICATION_TYPES.membershipRequest:
    case NOTIFICATION_TYPES.inviteAccepted:
    case NOTIFICATION_TYPES.membershipApproved:
      return "group";
    case NOTIFICATION_TYPES.eventCreated:
    case NOTIFICATION_TYPES.eventRsvp:
    case NOTIFICATION_TYPES.eventReminder:
    case NOTIFICATION_TYPES.eventUpdated:
    case NOTIFICATION_TYPES.eventCancelled:
    case NOTIFICATION_TYPES.eventFull:
    case NOTIFICATION_TYPES.eventEditorAdded:
    case NOTIFICATION_TYPES.eventInvitation:
    case NOTIFICATION_TYPES.eventAttendanceRequested:
    case NOTIFICATION_TYPES.eventAttendanceApproved:
    case NOTIFICATION_TYPES.eventAttendanceDeclined:
    case NOTIFICATION_TYPES.eventPost:
      return "event";
    default:
      return null;
  }
}

/** `payload` with a cover; `mutableContent` so an iPhone wakes its extension for it. */
export function withCover(payload: PushPayload, image: PushMedia["image"] | null): PushPayload {
  if (!image) return payload;
  return { ...payload, mutableContent: true, data: { ...payload.data, media: { v: 1, image } } };
}

/**
 * The word an app build registers its token with (`expo_push_subscriptions.
 * capabilities`) when it draws `comm.kind` "activity" and `media` itself:
 * Android's from OSO-1028 do, every earlier one reads any `comm` as a direct
 * message. An iPhone needs no word: its extension (OSO-951) draws any `comm`
 * and an older one ignores `media`, so every iPhone gets both.
 */
export const ACTIVITY_PUSH_CAPABILITY = "activity-push";

/** Whether a device may be sent the face and the cover. */
export function drawsActivity(target: { platform: string | null; capabilities: string[] }): boolean {
  return target.platform === "ios" || target.capabilities.includes(ACTIVITY_PUSH_CAPABILITY);
}

/**
 * The same push for a device that cannot draw a face or a cover: an older
 * Android build, or a token whose platform was never recorded. A direct
 * message's `comm` is left alone — Android draws that one (OSO-951).
 */
export function withoutActivity(payload: PushPayload): PushPayload {
  const { comm, media, ...data } = payload.data;
  const activity = comm?.kind === "activity";
  if (!activity && !media) return payload;
  const { mutableContent: _mutable, ...rest } = payload;
  return { ...rest, data: comm && !activity ? { ...data, comm } : data };
}
