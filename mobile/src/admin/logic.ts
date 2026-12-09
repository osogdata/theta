import type { Attachment, Block, Group, UserSummary } from "../post/types";
import type { DmReport, Flag, FlagStatus, HiddenPost, Membership } from "./api";
import { mayBroadcast, mayOpenSubGroupsAdmin } from "../group/subgroups";
import { hasBody, stripCopyImages } from "../../../next-app/lib/reportedBody";

/*
 * The admin area's decisions, pure (no React Native) so
 * scripts/check-admin.cjs can pin them against the web's.
 */

export type AdminRowKey = "anmodninger" | "moderering" | "spam" | "medlemmer" | "invitationer" | "indstillinger" | "faner" | "regler" | "undergrupper" | "statistik" | "massepost" | "bot";

export type Sanction = "suspender" | "bortvis" | "udeluk";

/*
 * THE DANISH THE FUNCTIONS BELOW DEFAULT TO, so scripts/check-admin.cjs can run
 * this file on its own. The messages modules (i18n/messages/admin*.ts) spread
 * these as their Danish, and the screens pass the reader's language in.
 */
export const ADMIN_DA = {
  navRow: (key: AdminRowKey): string =>
    ({
      anmodninger: "Anmodninger",
      moderering: "Indhold til gennemgang",
      spam: "Spam-anmeldelser",
      medlemmer: "Medlemmer og roller",
      invitationer: "Invitationer",
      indstillinger: "Gruppeindstillinger",
      faner: "Faner",
      regler: "Grupperegler",
      undergrupper: "Undergrupper",
      statistik: "Statistik",
      massepost: "Massepost",
      bot: "Bot",
    })[key],
  justNow: "lige nu",
  ago: (n: number, unit: "minute" | "hour" | "day" | "week"): string => {
    const [one, many] = { minute: ["minut", "minutter"], hour: ["time", "timer"], day: ["dag", "dage"], week: ["uge", "uger"] }[unit];
    return `for ${n} ${n === 1 ? one : many} siden`;
  },
  joinCount: (n: number): string =>
    n === 0 ? "Ingen er kommet ind via linket endnu." : n === 1 ? "1 person er kommet ind via linket." : `${n} personer er kommet ind via linket.`,
};
type AdminText = typeof ADMIN_DA;

/** The roles' Danish names; src/group/MembersTab.tsx reads them too. */
export const ROLE_LABELS: Record<Membership["role"], string> = { admin: "Admin", moderator: "Moderator", member: "Medlem" };

export const MEMBERS_DA = {
  bot: "Bot",
  statusInvited: "Inviteret",
  statusPending: "Afventer godkendelse",
  statusExpelled: "Bortvist",
  statusSuspended: "Suspenderet",
  statusBanned: "Udelukket",
  role: (role: Membership["role"]): string => ROLE_LABELS[role],
  /** The web's MemberActionDialog, word for word. */
  sanction: (action: Sanction, who: string): { title: string; text: string; confirm: string } =>
    ({
      suspender: {
        title: "Suspender midlertidigt",
        text: `${who} kan ikke skrive, kommentere eller reagere i gruppen i et antal dage, men er stadig medlem og kan læse med. Suspensionen ophører automatisk.`,
        confirm: "Suspender",
      },
      bortvis: { title: "Bortvis medlem", text: `${who} fjernes fra gruppen, men kan anmode om at blive optaget igen.`, confirm: "Bortvis" },
      udeluk: { title: "Udeluk permanent", text: `${who} udelukkes permanent fra gruppen og kan ikke genoptages.`, confirm: "Udeluk" },
    })[action],
};
type MembersText = typeof MEMBERS_DA;

export const FLAGS_DA = {
  automatic: "Automatisk",
  reportedByDeletedUser: "Anmeldt af en slettet bruger",
  reportedBy: (name: string) => `Anmeldt af ${name}`,
  unknown: "Ukendt",
  copyDeleted: (isComment: boolean) => `Forfatteren har slettet ${isComment ? "kommentaren" : "opslaget"}. Du ser en kopi, der blev gemt, da det blev anmeldt.`,
  copyEdited: (isComment: boolean) =>
    `Forfatteren har redigeret ${isComment ? "kommentaren" : "opslaget"} efter anmeldelsen. Du ser teksten, som den var, da det blev anmeldt.`,
  copyUnavailable: "Det anmeldte kan ikke længere vises. Du ser en kopi, der blev gemt, da det blev anmeldt.",
  copyTextOnly: "Kopien er kun teksten — billeder og filer er ikke med.",
  reportedContent: "Anmeldt indhold",
  post: "Opslag",
  comment: "Kommentar",
  deletedComment: "Slettet kommentar",
  deletedPost: "Slettet opslag",
};
type FlagsText = typeof FLAGS_DA;

export type AdminPageKey =
  | "anmodninger"
  | "statistik"
  | "moderering"
  | "spam"
  | "invitationer"
  | "massepost"
  | "medlemmer"
  | "indstillinger"
  | "bot"
  | "undergrupper"
  | "faner"
  | "gruppechat";

/** Pages that are the web's only: the app draws the web page for them (AdminWebPage). */
export const WEB_ONLY_PAGES: ReadonlySet<AdminPageKey> = new Set<AdminPageKey>(["statistik", "massepost", "bot"]);

export type AdminSectionKey = "medlemmer" | "indhold" | "gruppen" | "vaerktoejer";

export type AdminSection = { key: AdminSectionKey; items: { key: AdminPageKey; badge?: number }[] };

/**
 * THE ADMIN OVERVIEW (OSO-1167): the group's admin pages in the web's four
 * sections and order (GroupAdminSidebar), the list `/grupper/<slug>/admin`
 * opens on. Each page only for whom the web shows it (`requires`), as
 * `group.can` says; Massepost only for a top-level group with sub-groups
 * (D14), Bot only for a group in that experiment, and Undergrupper where a
 * sub-group may be made (depth below 3, D2) or there are some. A section with nothing in it for this viewer is
 * left out: a moderator sees Medlemmer and Indhold. Grupperegler is inside
 * Gruppeindstillinger, as on the web; the web's Messenger import is not in
 * the app.
 */
export function adminSections(
  group: Pick<Group, "can" | "pendingCounts" | "subGroupCount" | "depth">,
  botAvailable: boolean,
): AdminSection[] {
  const mod = group.can.moderate;
  const admin = group.can.administer;
  const counts = group.pendingCounts;
  const sections: [AdminSectionKey, ({ key: AdminPageKey; badge?: number } | false)[]][] = [
    ["medlemmer", [mod && { key: "anmodninger", badge: counts?.requests ?? 0 }, mod && { key: "medlemmer" }, admin && { key: "invitationer" }]],
    [
      "indhold",
      [
        mod && { key: "moderering", badge: counts?.flags ?? 0 },
        mod && { key: "spam", badge: counts?.spamReports ?? 0 },
        mayBroadcast(group) && { key: "massepost" },
      ],
    ],
    ["gruppen", [admin && { key: "indstillinger" }, admin && { key: "faner" }, admin && { key: "gruppechat" }, mayOpenSubGroupsAdmin(group) && { key: "undergrupper" }]],
    ["vaerktoejer", [admin && { key: "statistik" }, admin && botAvailable && { key: "bot" }]],
  ];
  return sections
    .map(([key, items]) => ({ key, items: items.filter((x): x is { key: AdminPageKey; badge?: number } => !!x) }))
    .filter((s) => s.items.length > 0);
}

/** Administrer's badge in the group header (spec §3 #53): everything waiting, in one number. */
export const pendingTotal = (group: Pick<Group, "pendingCounts">) =>
  (group.pendingCounts?.requests ?? 0) + (group.pendingCounts?.flags ?? 0) + (group.pendingCounts?.spamReports ?? 0);

/**
 * `timeAgo`'s buckets ("5m", "3t") as VoiceOver should say them: "for 5
 * minutter siden". The visible text keeps the web's short form.
 */
export function spokenAgo(iso: string, now = Date.now(), t: AdminText = ADMIN_DA): string {
  const s = (now - new Date(iso).getTime()) / 1000;
  if (s < 60) return t.justNow;
  if (s < 3600) return t.ago(Math.floor(s / 60), "minute");
  if (s < 86400) return t.ago(Math.floor(s / 3600), "hour");
  if (s < 604800) return t.ago(Math.floor(s / 86400), "day");
  return t.ago(Math.floor(s / 604800), "week");
}

// --- Medlemmer og roller -------------------------------------------------------

/** The web's three sections, in its order; each is titled by messages/adminMembers.ts `section`. */
export const MEMBER_SECTIONS = ["active", "waiting", "removed"] as const;
export type MemberSection = (typeof MEMBER_SECTIONS)[number];

export function memberSection(m: Pick<Membership, "status">): MemberSection {
  if (m.status === "invited" || m.status === "pending") return "waiting";
  if (m.status === "banned" || m.status === "expelled") return "removed";
  return "active";
}

/** The chip the web shows beside a row: its status, or (active) its role — or that they are suspended (OSO-1105). */
export function memberLabel(
  m: Pick<Membership, "status" | "role" | "bannedUntil" | "user"> & { suspendedUntil?: string | null },
  t: MembersText = MEMBERS_DA,
): string {
  if (m.user.isBot) return t.bot;
  switch (m.status) {
    case "invited":
      return t.statusInvited;
    case "pending":
      return t.statusPending;
    case "expelled":
      return t.statusExpelled;
    case "banned":
      return m.bannedUntil ? t.statusSuspended : t.statusBanned;
    default:
      return m.suspendedUntil ? t.statusSuspended : t.role(m.role);
  }
}

/** "Til 24.10.2026 · Personangreb" — until when, and the note; a suspension's or a ban's (OSO-1105). */
export function memberHint(
  m: Pick<Membership, "bannedUntil" | "banReason"> & {
    suspendedUntil?: string | null;
    suspensionReason?: string | null;
    /** OSO-1495; optional, as a cached row from before it has none. */
    joinedVia?: Membership["joinedVia"];
  },
  until: (iso: string) => string,
  via?: (group: string, by: string | null) => string,
): string | undefined {
  const end = m.suspendedUntil ?? m.bannedUntil;
  const joined = m.joinedVia && via ? via(m.joinedVia.group.name, m.joinedVia.invitedBy?.name ?? null) : "";
  return [end ? until(end) : "", m.suspensionReason ?? m.banReason ?? "", joined].filter(Boolean).join(" · ") || undefined;
}

export const sanctionCopy = (action: Sanction, who: string, t: MembersText = MEMBERS_DA) => t.sanction(action, who);

/** "Antal dage" as typed: a whole number 1–365, else null (the Suspender button stays off). */
export function banDays(raw: string): number | null {
  if (!/^\d+$/.test(raw.trim())) return null;
  const n = Number(raw.trim());
  return n >= 1 && n <= 365 ? n : null;
}

// --- Indhold til gennemgang ----------------------------------------------------

/** The filter's order; each is labelled by messages/adminModeration.ts `flagStatus`. */
export const FLAG_TABS: (FlagStatus | "all")[] = ["pending", "dismissed", "post_hidden", "post_deleted", "all"];

/**
 * One card per reported post or comment, as the web's ModerationQueue `groupFlags`:
 * several reports of one thing are one case, which one verdict closes (the server
 * closes the open siblings). A closed report joins only those closed by the same
 * verdict (same status and moment), so a separate ruling keeps its own card.
 * Newest first, so the first flag leads.
 */
export function groupFlags<F extends Pick<Flag, "id" | "status" | "content" | "reviewedAt">>(flags: F[]): F[][] {
  const cases = new Map<string, F[]>();
  for (const flag of flags) {
    const c = flag.content;
    const id = !c ? null : c.state === "post" ? c.post.id : c.state === "comment" ? c.comment.id : c.removed.id;
    const key =
      id == null ? `flag:${flag.id}` : flag.status === "pending" ? `pending:${id}` : `${flag.status}:${id}:${flag.reviewedAt}`;
    const reports = cases.get(key);
    if (reports) reports.push(flag);
    else cases.set(key, [flag]);
  }
  return [...cases.values()];
}

/** Who raised it — three states, not two (see the web's ModerationQueue `reporterLabel`). */
export function reporterLabel(flag: Pick<Flag, "isAutomatic" | "reportedBy">, t: FlagsText = FLAGS_DA): string {
  if (flag.isAutomatic) return t.automatic;
  if (!flag.reportedBy) return t.reportedByDeletedUser;
  return t.reportedBy(flag.reportedBy.name?.trim() || t.unknown);
}

function copyNote(copy: NonNullable<Flag["reportedCopy"]>, isComment: boolean, t: FlagsText): string {
  const what = copy.because === "deleted" ? t.copyDeleted(isComment) : copy.because === "edited" ? t.copyEdited(isComment) : t.copyUnavailable;
  return `${what} ${t.copyTextOnly}`;
}

export type FlagBody = {
  author: UserSummary | null;
  showAuthor: boolean;
  label: string;
  title: string | null;
  /** Drawn with the post renderer when present… */
  blocks: Block[] | null;
  /** …else this html, as plain text. */
  html: string;
  /** Words or a picture of its own to show; without, the body box is left out (OSO-1204). */
  hasBody: boolean;
  /** A live post's or comment's files: a removed row's are unreadable, and a copy is the text only. */
  attachments: Attachment[];
  isHidden: boolean;
  removed: boolean;
  /**
   * "Vis i kontekst": a web path the shell opens natively. Null for removed
   * content. An event's post (or a comment under it) opens the event's
   * discussion — the native screen that lists those posts; the web's
   * `#opslag-{id}` anchor would be dropped by the route table, and the post
   * alone 404s outside a group (GET /posts/{id} is group-only).
   */
  context: string | null;
  copyNote: string | null;
};

/**
 * What the card shows of the reported content: the web's `describeContent`.
 * A copy REPLACES the body it is a copy of (and it has no blocks — its words
 * are the html the server froze).
 */
export function flagBody(flag: Pick<Flag, "content" | "reportedCopy">, t: FlagsText = FLAGS_DA): FlagBody | null {
  const { content, reportedCopy: copy } = flag;
  // The copy is the text: its pictures go, as on the web.
  const copyHtml = copy ? stripCopyImages(copy.bodyHtml) : "";
  if (!content) {
    if (!copy) return null;
    return { author: null, showAuthor: false, label: t.reportedContent, title: copy.title, blocks: null, html: copyHtml, hasBody: hasBody(copyHtml), attachments: [], isHidden: false, removed: true, context: null, copyNote: copyNote(copy, false, t) };
  }
  let base: Omit<FlagBody, "copyNote" | "hasBody">;
  if (content.state === "post") {
    const p = content.post;
    base = {
      author: p.author,
      showAuthor: true,
      label: t.post,
      title: p.title,
      blocks: p.bodyBlocks,
      html: p.bodyHtml,
      attachments: p.attachments ?? [],
      isHidden: p.isHidden,
      removed: false,
      context: content.container.type === "event" ? `/begivenheder/${content.container.eventId}/diskussion` : `/grupper/${encodeURIComponent(p.group.slug)}/opslag/${p.id}`,
    };
  } else if (content.state === "comment") {
    const c = content.comment;
    base = {
      author: c.author,
      showAuthor: true,
      label: t.comment,
      title: null,
      blocks: c.bodyBlocks,
      html: c.bodyHtml,
      attachments: c.attachments ?? [],
      isHidden: c.isHidden,
      removed: false,
      context:
        content.container.type === "event"
          ? `/begivenheder/${content.container.eventId}/diskussion`
          : `/grupper/${encodeURIComponent(c.group.slug)}/opslag/${c.rootPostId}#kommentar-${c.id}`,
    };
  } else {
    const r = content.removed;
    base = {
      author: r.author,
      showAuthor: true,
      label: r.isComment ? t.deletedComment : t.deletedPost,
      title: r.title,
      blocks: null,
      html: r.bodyHtml,
      attachments: [],
      isHidden: true,
      removed: true,
      context: null,
    };
  }
  const isComment = content.state === "comment" || (content.state === "removed" && content.removed.isComment);
  return copy
    ? { ...base, title: copy.title, blocks: null, html: copyHtml, hasBody: hasBody(copyHtml), attachments: [], copyNote: copyNote(copy, isComment, t) }
    : { ...base, hasBody: hasBody(base.html), copyNote: null };
}

/*
 * THE SKJULT TAB: not the flags whose verdict was a hide but every post and
 * comment a moderator hid, from its ⋮ menu too (GET /groups/{ref}/hidden-posts).
 * Its row says who hid it and when, in the web's words.
 */
export const HIDDEN_DA = {
  /** Who hid it; the time stands beside it, as on a flag card. */
  hiddenBy: (name: string) => `Skjult af ${name}`,
  /** An old hide, from before Theta noted who did it. */
  hiddenByUnknown: "Skjult",
  noHidden: "Ingen skjulte opslag eller kommentarer",
  hiddenLoadFailed: "De skjulte opslag kunne ikke hentes.",
  showAgain: "Vis igen",
  /** "Vis igen: opslaget fra Ida", the button's accessible name; it starts with the words on the button (WCAG 2.5.3). */
  showAgainOn: (isComment: boolean, name: string) => `Vis igen: ${isComment ? "kommentaren" : "opslaget"} fra ${name}`,
};
type HiddenText = typeof HIDDEN_DA;

/** "Skjult af Mette", or "Skjult" for a hide from before who was recorded (or an erased account). */
export function hiddenLine(row: Pick<HiddenPost, "hiddenBy">, t: HiddenText = HIDDEN_DA): string {
  const name = row.hiddenBy?.name?.trim();
  return name ? t.hiddenBy(name) : t.hiddenByUnknown;
}

/** What a hidden row shows of its post or comment: the flag card's own reading (never a copy: nothing was reported). */
export const hiddenBody = (row: Pick<HiddenPost, "content">, t: FlagsText = FLAGS_DA): FlagBody | null => flagBody({ content: row.content, reportedCopy: null }, t);

// --- Spam-anmeldelser ----------------------------------------------------------

/** The filter's order; each is labelled by messages/adminModeration.ts `spamStatus`. */
export const SPAM_TABS: (DmReport["status"] | "all")[] = ["pending", "handled", "dismissed", "all"];

// --- Invitationer ----------------------------------------------------------------

/** The shape the server accepts on `CreateInviteBody.email` (the web picker's EMAIL_RE). */
export function typedEmail(term: string): string | null {
  const t = term.trim();
  return /^[^@\s]+@[^@\s.]+\.[^@\s]+$/.test(t) ? t.toLowerCase() : null;
}

/** In Danish, as the check runs it (`.map` hands it an index, so no language parameter); the screen reads `joinCount` from its messages. */
export const joinCountLabel = (n: number) => ADMIN_DA.joinCount(n);
