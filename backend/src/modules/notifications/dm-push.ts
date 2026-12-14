import { avatarObject } from "../../http/serialize.ts";
import { t } from "../../lib/i18n.ts";
import notificationMessages from "../../messages/notifications.ts";
import { appUrl } from "../mail/templates.ts";
import { displayName, localDisplayName, localStoredName } from "../users/display-name.ts";
import type { NotificationData, PushPayload } from "./payload.ts";

/**
 * A DIRECT MESSAGE ARRIVES LIKE A MESSAGE — OSO-950.
 *
 * Type 1016's push used to be a sentence about the message ("Mette Hansen
 * sendte dig en besked") over its excerpt. It is now what a messenger shows:
 * the conversation as the title, the message as the body, and a `comm` block
 * the app's notification extensions (OSO-951) turn into a face. The contract
 * is in the OSO-950/951 brief; `v` is what lets a later shape go out without
 * an old app misreading it, and an app that cannot read `comm` shows the plain
 * title and body, which say the same thing.
 *
 * THE PUSH ONLY. `renderNotification` keeps its sentence: the DM email's
 * subject is that sentence, and the mail path builds through
 * `buildPushPayload` too — so this overrides its result in `runPushJob` and
 * nowhere else.
 *
 * Pure, like `payload.ts`: the job reads the facts, this arranges them, and
 * `test/dm-push.test.ts` covers every arm without a database.
 */

export interface PushComm {
  v: 1;
  /** `activity` is any other type with a person behind it (OSO-1027, `activity-push.ts`); only to a device that draws it (`drawsActivity`). */
  kind: "message" | "reaction" | "added" | "activity";
  conversationId: number;
  isGroup: boolean;
  /** The conversation, titled exactly as the recipient's inbox titles it. */
  title: string;
  /** The line WITHOUT a sender prefix; for a reaction or an add, the whole sentence. */
  text: string;
  sentAt: string;
  sender: { id: number; name: string; avatar: string };
  conversationAvatar: string;
}

/** The serialized `Conversation`, as far as its title needs it — the recipient's view. */
export interface TitleConversation {
  name: string | null;
  participants: { user: { name: string | null }; isSelf: boolean }[];
  formerParticipants?: { user: { name: string | null }; isSelf: boolean }[];
}

/** What the push job reads for a 1016 that the notification row does not carry. */
export interface DmPushFacts {
  /** `avatar` is the serialized per-viewer face (OSO-949); a group's is the two-face composite. */
  conversation: TitleConversation & { id: number; isGroup: boolean; avatar: { large: string } };
  sender: { id: number; name: string | null; avatarUploadId: number | null };
  sentAt: Date;
}

/**
 * A name in a push is clipped: APNs and FCM refuse a payload over 4 KB, the
 * title travels twice (alert and `comm`), and `users.name` has no length cap.
 * Nobody reads past this on a lock screen anyway.
 */
export const NAME_LIMIT = 64;

/**
 * The stack a conversation's pushes share: `aps.thread-id`, and the key the
 * iOS extension files a `comm` under (`Comm.thread`) and the app's
 * dismiss-on-open and logout look for (modules/theta-notify). One spelling,
 * here, for all three sides of it.
 */
export function dmThread(conversationId: number): string {
  return `dm-${conversationId}`;
}
const TITLE_LIMIT = 100;

/** By code point: a cut through an emoji's surrogate pair would ship half of it. */
export function clip(text: string, limit: number): string {
  const chars = Array.from(text);
  return chars.length <= limit ? text : `${chars.slice(0, limit - 1).join("").trimEnd()}…`;
}

/** The app's `firstName` (`mobile/src/dm/format.ts`), "Ukendt" arm and all. */
export function firstName(name: string | null): string {
  return (name ?? t(notificationMessages).dmPushUnknown).split(" ")[0]!;
}

/**
 * Who the conversation is WITH: the others still here, or — once every one of
 * them has left — the others who were. The app's `titleUsers`, the web's
 * `titleParticipants`.
 */
export function titleUsers(c: TitleConversation): { name: string | null }[] {
  const here = c.participants.filter((p) => !p.isSelf).map((p) => p.user);
  if (here.length > 0) return here;
  return (c.formerParticipants ?? []).filter((p) => !p.isSelf).map((p) => p.user);
}

/**
 * THE INBOX TITLE, server-side: `mobile/src/dm/format.ts#conversationTitle`,
 * line for line — its name, or the one other person's full name, or up to
 * three first names and "+N". Kept in step with the app's by hand; the tests
 * carry the same cases. Strings in the current locale (`withLocale`).
 */
export function conversationTitle(c: TitleConversation): string {
  if (c.name) return c.name;
  const others = titleUsers(c);
  if (others.length === 0) return t(notificationMessages).dmPushOnlyYou;
  if (others.length === 1) return others[0]!.name ?? t(notificationMessages).dmPushUnknown;
  const names = others.slice(0, 3).map((u) => firstName(u.name));
  return others.length > 3 ? `${names.join(", ")} +${others.length - 3}` : names.join(", ");
}

/**
 * THE CONVERSATION'S FACE: the same per-viewer `avatar` the inbox row shows
 * (OSO-949) — the other person for a 1:1, the server's two-face composite for
 * a group — absolute, because an extension on the phone has no origin to
 * resolve against.
 */
function conversationAvatar(conversation: DmPushFacts["conversation"]): string {
  return appUrl(conversation.avatar.large);
}

/** The 256 rendition, absolute: an extension on the phone has no origin to resolve against. */
export function absoluteAvatar(sender: DmPushFacts["sender"]): string {
  const name = displayName(sender);
  return appUrl(avatarObject({ name, avatarUploadId: sender.avatarUploadId }).large);
}

/**
 * A FACE THAT IS NOT A PERSON — OSO-1177. A push headed by a group or a group
 * chat alone is a 1:1 "from" that group or chat (an iPhone heads a
 * communication notification with its sender), and iOS remembers who it was
 * shown: the extension donates the sender's handle, `user-<id>`, to Siri
 * Suggestions. So the sender is never the actor's id under another name.
 * Negative, because no user id is; in two ranges, because a group and a chat
 * may share an id (each table draws its own, 10^14 to 10^15: drizzle/0076's
 * `random_public_id`). Both stay within Int64 and a safe JS integer, which is
 * what the extension's `Comm.id` and JSON need.
 */
export const groupSenderId = (groupId: number): number => -groupId;
export const chatSenderId = (conversationId: number): number => -(10 ** 15 + conversationId);

/**
 * A GROUP CHAT'S REACTION, AS AN IPHONE GETS IT — OSO-1177. iOS heads a group
 * message with the sender's name over the chat's; Niels wanted the chat alone
 * on top and "Mette: 😂 → …" under it. So an iPhone gets a
 * 1:1 "from" the chat (`chatSenderId`) wearing the reactor's face, in the
 * chat's own stack. iPhones only (the push job): Android's messenger drawing
 * keeps the group conversation, on the Beskeder channel, where the chat's
 * title is already the heading and the reactor is named per line.
 */
export function forIphone(payload: PushPayload): PushPayload {
  const comm = payload.data.comm;
  if (comm?.kind !== "reaction" || !comm.isGroup) return payload;
  return {
    ...payload,
    data: {
      ...payload.data,
      comm: {
        ...comm,
        isGroup: false,
        text: payload.body,
        sender: { ...comm.sender, id: chatSenderId(comm.conversationId), name: clip(comm.title, NAME_LIMIT) },
      },
    },
  };
}

/**
 * SOMEONE LEFT THE CONVERSATION OR CAME BACK (2026-10-21), OR STARTED A CALL
 * OR MISSED ONE'S CALL (OSO-1655): the sentence its notification says, "Thea
 * forlod jeres samtale", "📞 Mistet taleopkald" — `null` for any other DM
 * notification. Push and email say it in place of a message's words, which
 * such a notification does not have.
 */
export function membershipLine(data: NotificationData, name: string): string | null {
  const d = data as Record<string, unknown>;
  const m = t(notificationMessages);
  const group = d.is_group === true;
  if (d.membership === "left") return m.dmLeft(name, group);
  if (d.membership === "rejoined") return m.dmRejoined(name, group);
  // A group call in notify mode (OSO-1655, `call-ring.ts#notifyCallStarted`).
  if (typeof d.call_started === "string") return m.callStarted(name);
  // A missed 1:1 call (`notifyMissedCall`): the caller is the title, so no name.
  if (typeof d.missed_call === "string") return m.callMissed(d.missed_call === "video");
  return null;
}

/**
 * The 1016 push. `base` is `buildPushPayload`'s, which stays the answer when
 * there are no facts (the conversation or the sender is gone): a plain push
 * still beats none.
 *
 * GATED — the accept gate is closed — gets NO `comm`, no face and no text:
 * the stranger's name and "Vil gerne skrive med dig". A face would put a
 * stranger into the phone's contact suggestions.
 */
export function dmPushPayload(
  base: PushPayload,
  data: NotificationData,
  facts: DmPushFacts | null,
): PushPayload {
  const threadId =
    typeof data.conversation_id === "number" ? { threadId: dmThread(data.conversation_id) } : {};

  if (data.gated === true) {
    // The stored label is Danish ("Bruger 42", "Anonym"); the reader gets theirs, as render.ts does.
    const name = data.display_name?.trim() ? localStoredName(data.display_name.trim()) : null;
    const m = t(notificationMessages);
    // Added by a stranger is gated too (OSO-950 review): the plain sentence, never a face.
    const body = data.added === true && name ? m.dmPushAdded(firstName(name)) : m.dmPushRequest;
    return name
      ? { ...base, ...threadId, title: clip(name, NAME_LIMIT), body }
      : { ...base, ...threadId };
  }
  if (!facts) return { ...base, ...threadId };

  const m = t(notificationMessages);
  const { conversation } = facts;
  // The reader's language for a nameless sender ("User 42"), as render.ts does for the same actor.
  const senderName = clip(localDisplayName(facts.sender), NAME_LIMIT);
  const first = firstName(senderName);
  const quote = typeof data.excerpt === "string" && data.excerpt !== "" ? data.excerpt : null;

  const kind: PushComm["kind"] =
    data.added === true ? "added" : typeof data.reaction === "string" ? "reaction" : "message";
  const emoji = String(data.reaction);
  // Under a face the sender is already drawn, so the "added" line drops the name;
  // the plain banner (`body`) keeps it. A reaction reads like a message:
  // "❤️ → Vi ses på lørdag", the same in every language; a sentence only
  // when there is no quote to point at.
  const text =
    kind === "added"
      ? m.dmPushAddedYou
      : kind === "reaction"
        ? quote
          ? `${emoji} → ${quote}`
          : m.dmPushReaction(emoji)
        : (quote ?? m.dmPushNoText);

  const title = clip(conversationTitle(conversation), TITLE_LIMIT);
  const avatar = absoluteAvatar(facts.sender);
  // The whole sentence, name included, in a 1:1 and a group alike.
  const membership = membershipLine(data, first);

  return {
    ...base,
    title,
    // A group's title is the conversation, so the body has to say who: a plain
    // banner (web push, an old build, a face that failed) has nothing else.
    // A group chat's reaction is the whole sentence (OSO-1177), the line an
    // iPhone shows under the chat's name alone (`forIphone`); a nameless
    // account keeps its "User 42", which has no first name.
    body:
      membership ??
      (kind === "added"
        ? m.dmPushAdded(first)
        : !conversation.isGroup
          ? text
          : kind === "reaction" && !quote
            ? m.dmPushReactionBy(facts.sender.name ? first : senderName, emoji)
            : `${kind === "reaction" && !facts.sender.name ? senderName : first}: ${text}`),
    // The web push's icon: the face, as the app's will be.
    icon: avatar,
    threadId: dmThread(conversation.id),
    mutableContent: true,
    data: {
      ...base.data,
      comm: {
        v: 1,
        kind,
        conversationId: conversation.id,
        isGroup: conversation.isGroup,
        title,
        text: membership ?? text,
        sentAt: facts.sentAt.toISOString(),
        sender: { id: facts.sender.id, name: senderName, avatar },
        conversationAvatar: conversationAvatar(conversation),
      },
    },
  };
}
