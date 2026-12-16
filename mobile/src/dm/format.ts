import { translate, type Locale } from "../i18n/core";
import common from "../i18n/messages/common";
import calls from "../i18n/messages/calls";
import dm from "../i18n/messages/dm";
import time from "../i18n/messages/time";
import { callPreview } from "../experiments/calls/callItemText";
import type { Conversation, Message, UserSummary } from "./types";

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

function daysAgo(d: Date, now = new Date()): number {
  return Math.round((startOfDay(now) - startOfDay(d)) / 86_400_000);
}

/** The separator row inside a thread: "I dag 14.02", "Mandag 09.13", "3. sep. 11.40". */
export function separatorLabel(iso: string, locale: Locale, now = new Date()): string {
  const t = translate(time, locale);
  const d = new Date(iso);
  const n = daysAgo(d, now);
  const clock = t.clock(d);
  if (n === 0) return t.today(clock);
  if (n === 1) return t.yesterday(clock);
  if (n < 7) return t.weekday(d, clock);
  return `${t.date(d, d.getFullYear() !== now.getFullYear())} ${clock}`;
}

export const shortTime = (iso: string, locale: Locale) => translate(time, locale).clock(new Date(iso));

/** "14.05" today, "19. okt. 14.05" on an earlier day: a police case's "Opdateret", as the web has it. */
export function updatedTime(iso: string, locale: Locale, now = new Date()): string {
  const t = translate(time, locale);
  const d = new Date(iso);
  const clock = t.clock(d);
  return daysAgo(d, now) === 0 ? clock : `${t.date(d, d.getFullYear() !== now.getFullYear())} ${clock}`;
}

/**
 * A conversation's mute IN FORCE (OSO-1640): a timed one is over once its end
 * has passed. The server reads it so too, but an inbox polled with `ifChanged`
 * is not sent again when a mute runs out, so the row decides for itself.
 */
export const isMuted = (c: Pick<Conversation, "muted" | "mutedUntil">, now = Date.now()): boolean =>
  c.muted && !(c.mutedUntil && Date.parse(c.mutedUntil) <= now);

/** "14.30" today, "tirsdag 14.30" on another day: when a timed mute ends. */
export function muteEnd(iso: string, locale: Locale, now = new Date()): string {
  const t = translate(time, locale);
  const d = new Date(iso);
  return daysAgo(d, now) === 0 ? t.clock(d) : t.dayAndClock(d, t.clock(d));
}

/** The menu's way back from a mute: "Slå lyd til", with "(slået fra til 14.30)" when it ends by itself. */
export function unmuteLabel(c: Pick<Conversation, "mutedUntil">, locale: Locale, now = new Date()): string {
  return c.mutedUntil ? translate(dm, locale).unmuteUntil(muteEnd(c.mutedUntil, locale, now)) : translate(common, locale).unmute;
}

/**
 * A post's age as the web writes it (components/TimeAgo.tsx): "nu", "5m", "3t",
 * "2d", "1u" — and past two weeks the date, "3. sep." (OSO-857).
 */
export function timeAgo(iso: string, locale: Locale, now = Date.now()): string {
  const t = translate(time, locale);
  const d = new Date(iso);
  const s = (now - d.getTime()) / 1000;
  if (Number.isNaN(s)) return ""; // an unreadable date, as the web's formatDate
  if (s < 60) return t.now;
  if (s < 3600) return t.minutes(Math.floor(s / 60));
  if (s < 86400) return t.hours(Math.floor(s / 3600));
  if (s < 604800) return t.days(Math.floor(s / 86400));
  if (s < 2 * 604800) return t.weeks(1);
  return t.date(d, d.getFullYear() !== new Date(now).getFullYear());
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", apos: "'", nbsp: " " };

/**
 * A message body as plain text. `bodyHtml` is preferred because the server has
 * already resolved mentions to names there (`bodyMarkdown` carries `@[id]`
 * tokens); v1 draws text with tappable links, not rich markdown.
 */
export function messageText(m: Pick<Message, "bodyHtml" | "bodyMarkdown">): string {
  if (m.bodyHtml) {
    let html = m.bodyHtml;
    // A list keeps its markers (OSO-1678): "3. december" is markdown's list
    // starting at 3, and without them the 3 was gone. Innermost lists first.
    const LIST = /<(ol|ul)\b([^>]*)>((?:(?!<(?:ol|ul)\b)[\s\S])*?)<\/\1>/i;
    for (let prev = ""; prev !== html; ) {
      prev = html;
      html = html.replace(LIST, (_, tag: string, attrs: string, items: string) => {
        let n = Number(/\bstart="(\d+)"/.exec(attrs)?.[1] ?? 1);
        return items.replace(/<li\b[^>]*>\s*(?:<p>)?/gi, () => (tag.toLowerCase() === "ol" ? `${n++}. ` : "• "));
      });
    }
    return html
      // The renderer writes a source newline after a <br> and a </li>: one line, not two.
      .replace(/<br\s*\/?>\n?/gi, "\n")
      .replace(/<\/li>\n?/gi, "\n")
      .replace(/<\/(p|div|blockquote|h\d)>/gi, "\n")
      .replace(/<img[^>]*alt="([^"]*)"[^>]*>/gi, "$1")
      .replace(/<[^>]+>/g, "")
      .replace(/&(#?\w+);/g, (all, e: string) =>
        ENTITIES[e] ?? (e.startsWith("#") ? String.fromCodePoint(Number(e.slice(1).replace(/^x/, "0x"))) : all),
      )
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }
  return (m.bodyMarkdown ?? "").trim();
}

/**
 * The "Kære <navn>" a group-DM message opens with, when the server found one
 * — `renderMarkdown` wraps it in `<span class="theta-bot-address">`, and
 * `bodyBlocks` drops that span as mere styling — or `null`.
 */
export function botGreeting(bodyHtml: string | null | undefined): string | null {
  const inner = bodyHtml ? /<span\b[^>]*\btheta-bot-address\b[^>]*>([^<]*)<\/span>/.exec(bodyHtml)?.[1] : null;
  return inner ? messageText({ bodyHtml: inner, bodyMarkdown: null }) : null;
}

/**
 * Built at runtime inside a try: a Unicode property escape is a SyntaxError
 * where the engine lacks support, and as a literal that would fail the whole
 * module. Without it, jumbo emoji are simply off.
 */
const EMOJI_RE: RegExp | null = (() => {
  try {
    return new RegExp("\\p{Extended_Pictographic}(\\u200d\\p{Extended_Pictographic}|\\ufe0f|[\\u{1F3FB}-\\u{1F3FF}])*", "gu");
  } catch {
    return null;
  }
})();

/** Only emoji, at most three — drawn large, without a bubble (Messenger/Signal). */
export function isJumboEmoji(text: string): boolean {
  if (!EMOJI_RE || !text || text.length > 24) return false;
  const stripped = text.replace(/\s/g, "");
  const emoji = stripped.match(EMOJI_RE);
  return !!emoji && emoji.length <= 3 && emoji.join("") === stripped;
}

/** A video's length as 0:42 / 12:05 / 1:02:03. */
export function formatDuration(seconds: number | null | undefined): string {
  if (seconds == null || !isFinite(seconds)) return "";
  const s = Math.max(0, Math.round(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

export const firstName = (u: UserSummary | null, locale: Locale) => (u?.name ?? translate(common, locale).unknown).split(" ")[0];

/**
 * The name above a cluster. An imported message from somebody not (yet) on
 * Theta has no author, only the Messenger name it was written under (OSO-1016).
 */
export function authorLabel(m: Pick<Message, "author" | "importedAuthorName">, locale: Locale): string {
  if (!m.author && m.importedAuthorName) return translate(dm, locale).fromMessenger(m.importedAuthorName);
  return firstName(m.author, locale);
}

/**
 * Who a conversation is WITH, for its title and its faces: the others still
 * here, or — once every one of them has left — the others who were. The web's
 * `titleParticipants`; without it a 1:1 whose other half left read "Kun dig".
 */
export function titleUsers(
  c: Pick<Conversation, "participants" | "formerParticipants"> & Partial<Pick<Conversation, "deletedParticipantCount">>,
): { users: UserSummary[]; allLeft: boolean; deleted: boolean } {
  const here = otherUsers(c);
  if (here.length > 0) return { users: here, allLeft: false, deleted: false };
  // `?? []` / `?? 0`: a server older than this build does not send the field.
  const gone = (c.formerParticipants ?? []).filter((p) => !p.isSelf).map((p) => p.user);
  // The one who left has since deleted their account: "Slettet bruger".
  const deleted = gone.length === 0 && (c.deletedParticipantCount ?? 0) > 0;
  return { users: gone, allLeft: gone.length > 0 || deleted, deleted };
}

/** A conversation's title: its name, yourself ("Anna (dig)" — a note to yourself), or the other people. */
export function conversationTitle(c: Conversation, locale: Locale): string {
  if (c.name) return c.name;
  if (c.isSelfConversation) {
    const me = c.participants.find((p) => p.isSelf)?.user;
    return translate(dm, locale).yourselfTitle(me?.name ?? translate(common, locale).unknown);
  }
  // An unnamed group conversation still filling up (OSO-1713): "Ny gruppesamtale" until it has had two
  // others in it, here now or gone since. One other person's name alone would read as a 1:1 with them.
  if (c.isGroup) {
    const former = (c.formerParticipants ?? []).filter((p) => !p.isSelf).length + (c.deletedParticipantCount ?? 0);
    if (otherUsers(c).length + former < 2) return translate(dm, locale).newGroupChat;
  }
  const { users: others, deleted } = titleUsers(c);
  if (deleted) return translate(dm, locale).deletedPerson;
  if (others.length === 0) return translate(dm, locale).onlyYou;
  if (others.length === 1) return others[0].name ?? translate(common, locale).unknown;
  const names = others.slice(0, 3).map((u) => firstName(u, locale));
  return others.length > 3 ? `${names.join(", ")} +${others.length - 3}` : names.join(", ");
}

export function otherUsers(c: Pick<Conversation, "participants">): UserSummary[] {
  return c.participants.filter((p) => !p.isSelf).map((p) => p.user);
}

/**
 * Whom "Start en gruppe" starts a group with: the 1:1's other person, when the
 * server says `can.startGroup` and they are not a bot. Ny besked takes no bot,
 * so with one it would be a 1:1 with whoever was picked: no entry at all.
 */
export function startGroupWith(c: Pick<Conversation, "participants" | "can">): UserSummary | undefined {
  if (!c.can.startGroup) return undefined;
  const others = otherUsers(c);
  return others.length === 1 && !others[0]!.isBot ? others[0] : undefined;
}

/**
 * A system line's sentence — "Niels forlod samtalen". `actionCode` picks it
 * and the author is its SUBJECT; `actionText` is only the rename's new name,
 * never the sentence (it was rendered as one, so a leave read as a blank row).
 * `opts.calls` (the calls experiment is on): a missed call reads "📞 Mistet opkald", or
 * "📞 Ubesvaret opkald" when it is the reader's own (`mine`); else the generic line.
 */
export function systemLine(m: Pick<Message, "actionCode" | "actionText" | "author">, locale: Locale, opts: { calls?: boolean; mine?: boolean } = {}): string {
  const t = translate(dm, locale);
  const name = m.author?.name?.trim() || translate(common, locale).unknown;
  switch (m.actionCode) {
    case "user_left":
      return t.systemLeft(name);
    case "user_rejoined":
      return t.systemRejoined(name);
    case "removed_user":
      return t.systemRemoved(name);
    // OSO-1713: the author removed somebody, whose name is the line's text.
    case "participant_removed":
      return m.actionText ? t.systemRemovedBy(name, m.actionText) : t.systemUpdated(name);
    case "joined_via_link":
      return t.systemJoinedViaLink(name);
    case "invited_user":
      return t.systemAdded(name);
    case "renamed_conversation":
      return m.actionText ? t.systemRenamed(name, m.actionText) : t.systemNameCleared(name);
    case "call_missed":
      if (opts.calls) return callPreview(!!opts.mine, translate(calls, locale));
      return t.systemUpdated(name);
    default:
      return t.systemUpdated(name);
  }
}

// ---------------------------------------------------------------------------
// The thread as rows

export type ClusterPos = "single" | "first" | "middle" | "last";

export type Row =
  | { kind: "time"; key: string; label: string }
  | { kind: "unread"; key: string }
  | { kind: "system"; key: string; text: string }
  /** A call's line (OSO-1657), where the calls experiment is on: `message.call`, with its buttons. */
  | { kind: "call"; key: string; message: Message }
  /** A post or event in its group's chat (OSO-1610): `message.post`, drawn as a card, not a bubble. */
  | { kind: "card"; key: string; message: Message }
  | {
      kind: "message";
      key: string;
      message: Message;
      pos: ClusterPos;
      /** Group chats: the author's name above the first bubble of a cluster. */
      showName: boolean;
      /** Theirs: the author's avatar beside the last bubble of a cluster (1:1 too, OSO-793). */
      showAvatar: boolean;
    };

/** Same person within this many minutes, with nothing between: one cluster. */
const CLUSTER_MS = 3 * 60_000;
/** A pause this long, or a new day, opens a time separator. */
const SEPARATOR_MS = 45 * 60_000;

/**
 * Messages (ascending) → rows (ascending). The list draws them inverted, so
 * the caller reverses. `lastReadId` places the "Nye beskeder" divider before
 * the first unread message that is not the reader's own; a card of the
 * reader's own post is their own too (the server sends every card `isMine: false`).
 * `calls`: a message with a `call` is a call row, not the generic system line.
 */
export function buildRows(messages: Message[], opts: { isGroup: boolean; lastReadId: number | null; locale: Locale; selfId?: number | null; calls?: boolean }): Row[] {
  const rows: Row[] = [];
  let unreadPlaced = opts.lastReadId === null;
  const breaksBefore: boolean[] = [];

  messages.forEach((m, i) => {
    const prev = messages[i - 1];
    const t = new Date(m.createdAt).getTime();
    const newDay = !prev || startOfDay(new Date(prev.createdAt)) !== startOfDay(new Date(m.createdAt));
    const pause = !prev || t - new Date(prev.createdAt).getTime() > SEPARATOR_MS;
    let broke = false;
    if (newDay || pause) {
      rows.push({ kind: "time", key: `t${m.id}`, label: separatorLabel(m.createdAt, opts.locale) });
      broke = true;
    }
    if (!unreadPlaced && opts.lastReadId !== null && m.id > opts.lastReadId && !isOwn(m, opts.selfId)) {
      rows.push({ kind: "unread", key: `u${m.id}` });
      unreadPlaced = true;
      broke = true;
    }
    breaksBefore[i] = broke;
    if (m.kind === "post_card") {
      // Without its post there is nothing to draw (the server sends none such): no grey line about it either.
      if (m.post) rows.push({ kind: "card", key: `m${m.id}`, message: m });
      return;
    }
    if (m.kind !== "regular") {
      if (m.call && opts.calls) {
        rows.push({ kind: "call", key: `c${m.id}`, message: m });
        return;
      }
      rows.push({ kind: "system", key: `s${m.id}`, text: systemLine(m, opts.locale) });
      return;
    }
    rows.push({ kind: "message", key: `m${m.id}`, message: m, pos: "single", showName: false, showAvatar: false });
  });

  // Second pass: cluster positions need both neighbours.
  const joins = (a: Message | undefined, b: Message | undefined, iB: number) =>
    !!a && !!b && a.kind === "regular" && b.kind === "regular" && a.author?.id === b.author?.id &&
    (a.importedAuthorName ?? null) === (b.importedAuthorName ?? null) &&
    !breaksBefore[iB] && new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime() < CLUSTER_MS;

  const byId = new Map(messages.map((m, i) => [m.id, i]));
  for (const row of rows) {
    if (row.kind !== "message") continue;
    const i = byId.get(row.message.id)!;
    const withPrev = joins(messages[i - 1], messages[i], i);
    const withNext = joins(messages[i], messages[i + 1], i + 1);
    row.pos = withPrev ? (withNext ? "middle" : "last") : withNext ? "first" : "single";
    const theirs = !row.message.isMine;
    row.showName = opts.isGroup && theirs && !withPrev;
    row.showAvatar = theirs && !withNext;
  }
  return rows;
}

/**
 * The reader's own message, or the card of the reader's own post (OSO-1610: the
 * server sends every card `isMine: false`, and its post says who wrote it; an
 * anonymous post names its author to that author alone). Never new to them:
 * not under "Nye beskeder", not announced, not counted.
 */
export const isOwn = (m: Pick<Message, "isMine" | "post">, selfId: number | null | undefined): boolean =>
  m.isMine || (!!m.post?.author && m.post.author.id === selfId);

/** The reader's own emojis on a message; on a post's card (OSO-1610) those on the post. */
export const myReactions = (m: Pick<Message, "reactions" | "post">): string[] =>
  (m.post?.reactions.counts ?? m.reactions).filter((r) => r.mine).map((r) => r.emoji);
