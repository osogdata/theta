import type {
  Conversation,
  ConversationParticipant,
  UserSummary,
} from "@/lib/api/messages";
import type { Locale } from "@/lib/i18n/core";
import m from "@/lib/i18n/messages/dms";

/**
 * THE ROSTER NOW INCLUDES YOU. Legacy `participants` deliberately excluded the
 * current user; the v1 roster is the whole seat list with `isSelf` on the
 * viewer's own row (a conversation is a room, and the room contains you). So
 * every screen that reads "who am I talking to" filters first — forgetting to
 * would put the viewer's own name in the title of every conversation.
 */
export function otherParticipants(
  participants: ConversationParticipant[],
): UserSummary[] {
  return participants.filter((p) => !p.isSelf).map((p) => p.user);
}

/**
 * WHO A REQUEST IS FROM (OSO-1630): `addedBy`, whoever brought the viewer in.
 * A seat the build before it made has none, so a 1:1 names its one other
 * person, who is who sent it. In a group with none there is nobody to name:
 * never the creator in place of an adder, who may be gone.
 */
export function requestSender(
  conversation: Pick<Conversation, "addedBy" | "isGroup" | "participants">,
): UserSummary | null {
  if (conversation.addedBy) return conversation.addedBy;
  const others = otherParticipants(conversation.participants);
  return !conversation.isGroup && others.length === 1 ? others[0]! : null;
}

/**
 * WHO A CONVERSATION IS WITH, for its title and its face: the others still
 * here, or — when every one of them has left — the others who were. A 1:1
 * whose other half walked out is still a conversation WITH that person, and
 * titling it "Ingen deltagere" read as lost data. When the one who left has
 * since deleted their account there is no name to show: `deleted`, and the
 * conversation is with "Slettet bruger", who has left.
 */
export function titleParticipants(
  conversation: Pick<Conversation, "participants"> &
    Partial<Pick<Conversation, "formerParticipants" | "deletedParticipantCount">>,
): { users: UserSummary[]; allLeft: boolean; deleted: boolean } {
  const here = otherParticipants(conversation.participants);
  if (here.length > 0) return { users: here, allLeft: false, deleted: false };
  const gone = otherParticipants(conversation.formerParticipants ?? []);
  const deleted = gone.length === 0 && (conversation.deletedParticipantCount ?? 0) > 0;
  return { users: gone, allLeft: gone.length > 0 || deleted, deleted };
}

/**
 * YOU, AS A NOTE-TO-SELF CONVERSATION IS CALLED — "Anna Andersen (dig)" — and
 * as the picker offers it. The viewer's own row is the conversation's only
 * seat (`Conversation.isSelfConversation`).
 */
export function yourselfLabel(user: UserSummary | null | undefined, locale: Locale): string {
  return m[locale].yourself(personName(user, locale));
}

/**
 * A person's label, in `locale`. `name` is server-rendered; there is no
 * username to fall back to (O-21). The locale is REQUIRED, so a forgotten
 * one fails `tsc` rather than showing "Ukendt" on an English page.
 */
export function personName(user: UserSummary | null | undefined, locale: Locale): string {
  return user?.name?.trim() || m[locale].unknownPerson;
}

/** Curried for `.map(…)`, which would hand a second parameter the index. */
export function personNameIn(locale: Locale): (user: UserSummary | null | undefined) => string {
  return (user) => personName(user, locale);
}

/**
 * The human label for a conversation's PARTICIPANTS. This is the fallback
 * `conversationTitle` falls back TO, and it is what a thread is called until
 * somebody names it.
 */
export function participantNames(
  users: UserSummary[],
  opts: { firstNameOnly?: boolean; locale: Locale },
): string {
  const { locale } = opts;
  if (users.length === 0) return m[locale].noParticipants;
  return users
    .map((user) =>
      opts.firstNameOnly ? firstName(personName(user, locale)) : personName(user, locale),
    )
    .join(", ");
}

/** How many others have had a seat: those here, those who left, and the deleted among them. */
function everOthers(
  conversation: Pick<Conversation, "participants"> &
    Partial<Pick<Conversation, "formerParticipants" | "deletedParticipantCount">>,
): number {
  return (
    otherParticipants(conversation.participants).length +
    otherParticipants(conversation.formerParticipants ?? []).length +
    (conversation.deletedParticipantCount ?? 0)
  );
}

/**
 * WHAT TO CALL A CONVERSATION, everywhere one is labelled.
 *
 * A group thread may be given a NAME by any of its participants (OSO-442), and
 * when it has one that name is the title. When it does not — the normal case,
 * and every 1:1 — the participants are the title, exactly as they always were.
 * An unnamed group conversation is "Ny gruppesamtale" until two others have been in it.
 *
 * THE NAME IS THE ONLY TITLE ON THIS SURFACE THAT MAY BE RENDERED, and the
 * distinction is worth stating because the repo's standing rule is the
 * opposite: a Discourse post or topic title is a UUID and must never reach the
 * screen. `Conversation.name` is not one of those. It is `null` unless a human
 * typed it, and the server stores no placeholder in its place — so this
 * function cannot put a UUID on a header, whatever the row holds.
 *
 * The server also guarantees a name is never blank (it trims, and stores an
 * empty result as `null`); the `.trim()` here is belt-and-braces so an
 * optimistic client-side value cannot render an empty header either.
 */
export function conversationTitle(
  conversation: Pick<Conversation, "name" | "participants"> &
    Partial<
      Pick<Conversation, "formerParticipants" | "deletedParticipantCount" | "isSelfConversation" | "isGroup">
    >,
  opts: { firstNameOnly?: boolean; locale: Locale },
): string {
  const named = conversation.name?.trim();
  if (named) return named;
  if (conversation.isSelfConversation) {
    const me = conversation.participants.find((p) => p.isSelf)?.user;
    return opts.firstNameOnly
      ? m[opts.locale].yourself(firstName(personName(me, opts.locale)))
      : yourselfLabel(me, opts.locale);
  }
  const title = titleParticipants(conversation);
  if (title.deleted) return m[opts.locale].deletedPerson;
  // A group conversation started for its link (OSO-1713) until it has had TWO
  // others, here or gone (Niels, 2026-12-06): with nobody, "Ingen deltagere"
  // would read as one everybody had left, and with one, the group started
  // beside a 1:1 with Bo would be called "Bo" like the 1:1 itself.
  if (conversation.isGroup && everOthers(conversation) < 2) return m[opts.locale].newGroupChat;
  return participantNames(title.users, opts);
}

/** First whitespace-separated token of a display name, for compact headers. */
export function firstName(displayName: string): string {
  return displayName.trim().split(/\s+/)[0] || displayName;
}

/** Ny besked's `?til-ids=7,9` (OSO-1563): the ids in order, each once; anything that is not an id is dropped. */
export function parseRecipientIds(raw: string | null): number[] {
  if (!raw) return [];
  return [...new Set(raw.split(",").filter((s) => /^\d+$/.test(s)).map(Number))];
}

/** Ny besked with these people picked to start with (`NewConversation`'s `?til-ids=`). */
export function newConversationWith(userIds: number[]): string {
  return `/beskeder/ny?til-ids=${userIds.join(",")}`;
}
