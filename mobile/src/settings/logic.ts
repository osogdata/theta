import type { components } from "@theta/api-client";

import type { GroupOverride, NotificationPreferences } from "../group/api";
import type mitidMessages from "../i18n/messages/mitid";

/**
 * The settings screens' pure half — labels, summaries and the group presets'
 * arithmetic — kept free of React so scripts/check-settings.cjs can pin it.
 */

export type { GroupOverride, NotificationPreferences };
export type DataExport = components["schemas"]["DataExport"];

/** The notification document's query key — the group header's bell's too (group/GroupNotifications.tsx). */
export const notificationPrefsKey = ["me", "notificationPreferences"] as const;

// ---------------------------------------------------------------------------
// Account-wide categories (next-app/app/indstillinger/notifikationer/page.tsx):
// the web's matrix rows, in its order. Their labels and help text are
// settingsNotifications' `category(id)` / `categoryHelp(id)`.

export const CATEGORIES = [
  { id: "aktivitet", key: "Activity" },
  { id: "reaktioner", key: "Reactions" },
  { id: "omtaler", key: "Mentions" },
  { id: "beskeder", key: "Messages" },
  { id: "opslag", key: "Posts" },
  { id: "grupper", key: "Groups" },
  { id: "begivenheder", key: "Events" },
  { id: "moderering", key: "Moderation" },
  { id: "invitationer", key: "Invites" },
] as const;

export type Category = (typeof CATEGORIES)[number];
export type Channel = "push" | "email";
export const fieldOf = (c: Category, ch: Channel) => `${ch}${c.key}` as `${Channel}${Category["key"]}`;
/**
 * "I appen", the bell and its badge (OSO-1298): every category but messages,
 * which have their own inbox and never a bell row.
 */
export const inAppFieldOf = (c: Category) =>
  c.key === "Messages" ? null : (`inApp${c.key}` as `inApp${Exclude<Category["key"], "Messages">}`);

/**
 * The words the row summaries are written in — the screens pass
 * settingsNotifications' messages; the Danish default lets
 * scripts/check-settings.cjs run this file on its own.
 */
export type SummaryWords = {
  off: string;
  push: string;
  email: string;
  inApp: string;
  /** "Push, e-mail og i appen": the channels that are on, in that order. */
  and: string;
  hour: (hh: string) => string;
  preset: (p: Summary) => string;
};
const DA: SummaryWords = {
  off: "Fra",
  push: "Push",
  email: "E-mail",
  inApp: "I appen",
  and: "og",
  hour: (hh) => `kl. ${hh}:00`,
  preset: (p) => ({ lydloes: "Lydløs", mig: "Kun når det angår mig", tilpasset: "Tilpasset" })[p],
};

/** A category row's value: which channels are on, "Fra" only when none is. */
export function categorySummary(p: NotificationPreferences, c: Category, w: SummaryWords = DA): string {
  const inApp = inAppFieldOf(c);
  const on = [
    p[fieldOf(c, "push")] && w.push,
    p[fieldOf(c, "email")] && w.email,
    inApp && p[inApp] && w.inApp,
  ].filter((x): x is string => !!x);
  if (on.length === 0) return w.off;
  const words = on.map((x, i) => (i === 0 ? x : x.toLowerCase()));
  return words.length === 1 ? words[0]! : `${words.slice(0, -1).join(", ")} ${w.and} ${words.at(-1)}`;
}

const pad = (h: number) => String(h).padStart(2, "0");
export const HOURS = Array.from({ length: 24 }, (_, h) => h);
export const hourLabel = (h: number, w: SummaryWords = DA) => w.hour(pad(h));

/** "22–07", or "Fra" when stille timer is off. */
export function quietSummary(p: Pick<NotificationPreferences, "quietHoursStart" | "quietHoursEnd">, w: SummaryWords = DA): string {
  return p.quietHoursStart === null || p.quietHoursEnd === null ? w.off : `${pad(p.quietHoursStart)}–${pad(p.quietHoursEnd)}`;
}

export function digestSummary(p: Pick<NotificationPreferences, "dailyDigest" | "digestHour">, w: SummaryWords = DA): string {
  return p.dailyDigest ? hourLabel(p.digestHour, w) : w.off;
}

// ---------------------------------------------------------------------------
// A group's override: four switches and the daily e-mail — a copy of the pure
// half of the web's next-app/components/GroupNotificationSettings.tsx, which
// lives in a component file with DOM styling helpers the app cannot bundle.
// Keep the two in step: the server stores the override, both clients read it.
// "Lydløs" and "Kun når det angår mig" are readings of the switches
// (`summaryOf`); the old `muted` column is read, never written (`fromMuted`).

export type Draft = Pick<GroupOverride, "muted" | "postsOverride" | "commentsOverride" | "eventsOverride" | "digestOverride" | "aboutMeOverride" | "pushOverride" | "emailOverride">;
export type Defaults = { posts: boolean; comments: boolean; events: boolean; digest: boolean };
export type Resolved = Defaults & { aboutMe: boolean };
export type Summary = "lydloes" | "mig" | "tilpasset";

export const INHERIT: Draft = { muted: false, postsOverride: null, commentsOverride: null, eventsOverride: null, digestOverride: null, aboutMeOverride: null, pushOverride: null, emailOverride: null };

export type SwitchField = "postsOverride" | "commentsOverride" | "eventsOverride" | "aboutMeOverride" | "digestOverride";

/** The four "Hvornår vil du have Theta-notifikationer?" switches; the e-mail is its own question. */
export const SWITCHES: { field: SwitchField; key: "posts" | "comments" | "events" | "aboutMe" }[] = [
  { field: "postsOverride", key: "posts" },
  { field: "commentsOverride", key: "comments" },
  { field: "eventsOverride", key: "events" },
  { field: "aboutMeOverride", key: "aboutMe" },
];

/** The web modal's "Kanaler": a third answer, not a boolean (OSO-391). */
export const CHANNEL_CHOICES: { value: boolean | null }[] = [
  { value: null },
  { value: true },
  { value: false },
];

export function accountDefaults(p: NotificationPreferences | undefined): Defaults {
  const posts = p ? p.pushPosts || p.emailPosts || p.inAppPosts : false;
  // Off while it loads: the digest is opt-in (drizzle/0191).
  return { posts, comments: posts, events: false, digest: p ? p.dailyDigest : false };
}

export function draftFrom(o: GroupOverride | undefined): Draft {
  if (!o) return INHERIT;
  const { muted, postsOverride, commentsOverride, eventsOverride, digestOverride, aboutMeOverride, pushOverride, emailOverride } = o;
  return { muted, postsOverride, commentsOverride, eventsOverride, digestOverride, aboutMeOverride, pushOverride, emailOverride };
}

/** A muted row in the switches' terms: everything off and out of the e-mail, the channels kept. */
function fromMuted(d: Draft): Draft {
  return d.muted ? { ...d, muted: false, postsOverride: false, commentsOverride: false, eventsOverride: false, digestOverride: false, aboutMeOverride: false } : d;
}

export function resolve(draft: Draft, def: Defaults): Resolved {
  const d = fromMuted(draft);
  return {
    posts: d.postsOverride ?? def.posts,
    comments: d.commentsOverride ?? def.comments,
    events: d.eventsOverride ?? def.events,
    digest: d.digestOverride ?? def.digest,
    aboutMe: d.aboutMeOverride !== false,
  };
}

/** One switch's write. "Når det angår mig" only ever says no: on is `null` (drizzle/0094). */
export function withSwitch(d: Draft, field: SwitchField, on: boolean): Draft {
  return { ...fromMuted(d), [field]: field === "aboutMeOverride" ? (on ? null : false) : on };
}

export function summaryOf(d: Draft, def: Defaults): Summary {
  const r = resolve(d, def);
  if (r.posts || r.comments || r.events) return "tilpasset";
  return r.aboutMe ? "mig" : "lydloes";
}

/**
 * A row that says nothing is not a row (the web's `saysNothing`): every field
 * on inherit stores what applies with no row at all. The web refuses to save
 * one; saving on every change, the app clears the row instead.
 */
export function saysNothing(d: Draft): boolean {
  return !d.muted && d.postsOverride === null && d.commentsOverride === null && d.eventsOverride === null && d.digestOverride === null && d.aboutMeOverride === null && d.pushOverride === null && d.emailOverride === null;
}

/** An override's row value: its summary, as the web's list shows it. */
export function presetLabel(o: GroupOverride, p: NotificationPreferences | undefined, w: SummaryWords = DA): string {
  return w.preset(summaryOf(draftFrom(o), accountDefaults(p)));
}

// ---------------------------------------------------------------------------
// Konto

/**
 * The web's PasswordModal rule: ten, as the wire floors it. `proof` is the
 * current password, or for an account with none the mailed code (OSO-1081).
 */
export function passwordReady(proof: string, next: string, confirm: string): boolean {
  return proof.length > 0 && next.length >= 10 && next === confirm;
}

// ---------------------------------------------------------------------------
// Privatliv — "Download dine data" (next-app/components/DataExportRow.tsx).
// The NEWEST export says what is happening now; the newest READY one that has
// not expired is what can be downloaded — a running or failed one must not
// hide it.

export function exportState(list: DataExport[] | undefined, now: Date) {
  const latest = list?.[0];
  const ready = list?.find((e) => e.status === "ready" && e.expiresAt && new Date(e.expiresAt) > now) ?? null;
  return { latest, pending: latest?.status === "pending", failed: latest?.status === "failed", ready };
}

/** " (4,8 MB)" — the same words in both languages; `intlTag` is INTL_TAG[locale] (the Danish default keeps check-settings.cjs standalone). */
export function exportSize(bytes: number | null, intlTag = "da-DK"): string { // i18n-ignore
  if (bytes == null) return "";
  const mb = bytes / 1024 / 1024;
  return mb < 1 ? " (under 1 MB)" : ` (${mb.toLocaleString(intlTag, { maximumFractionDigits: mb < 10 ? 1 : 0 })} MB)`;
}

/**
 * MitID in the app's auth session (OSO-846, src/settings/mitid.ts): which
 * sentence (src/i18n/messages/mitid.ts) each refusal gets — the web's
 * VERIFY_MESSAGES (next-app/app/verificer/page.tsx), and the app's own.
 */
export type MitidMessage = keyof (typeof mitidMessages)["da"];
const MITID_MESSAGES: Record<string, MitidMessage> = {
  cprAlreadyBound: "cprAlreadyBound",
  validationFailed: "notConfirmed",
  badRequest: "notConfirmed",
  unauthenticated: "signInFirst",
  rateLimited: "rateLimited",
  offline: "offline",
  // The code exchange never got an answer even after the retry: shown like
  // offline, but reported — the phone was online in every case seen so far.
  complete_offline: "offline",
  browser_locked: "windowFailed",
  flowExpired: "flowExpired",
  stateMismatch: "flowExpired",
  // MitID's own client did not load; trying again almost always works (OSO-1265).
  server_error: "mitidUnavailable",
  temporarily_unavailable: "mitidUnavailable",
};

/** The member's own circumstances, not a fault of ours: shown, never reported. */
const MITID_THEIRS = new Set(["cprAlreadyBound", "unauthenticated", "rateLimited", "offline", "browser_locked", "flowExpired"]);

/**
 * What to tell the member, and whether we want to hear about it. Null: they
 * stopped it themselves (Afbryd inside MitID) — as silent as closing the sheet.
 */
export function mitidFailure(reason: string): { message: MitidMessage; report: boolean } | null {
  if (reason === "user_aborted") return null;
  return {
    message: Object.hasOwn(MITID_MESSAGES, reason) ? MITID_MESSAGES[reason] : "unexpected",
    report: !MITID_THEIRS.has(reason),
  };
}

/**
 * The URL the auth session came back with — `theta://verificer?code=…&state=…`,
 * or `?error=…&error_description=…` (the web hand-off copies Idura's query).
 * Parsed by hand: React Native's URLSearchParams has no `get` on every version.
 * Idura's own reason (`user_aborted`) may be in either field; an abort on prod
 * has also come back as `User cancelled` (THETA-APP-S, 2026-10-06).
 */
export function mitidReturn(url: string): { code: string; state: string } | { reason: string; detail?: string; state?: string } {
  const p: Record<string, string> = {};
  for (const pair of (url.split("#")[0].split("?")[1] ?? "").split("&")) {
    const i = pair.indexOf("=");
    if (i < 1) continue;
    try {
      p[decodeURIComponent(pair.slice(0, i))] = decodeURIComponent(pair.slice(i + 1).replace(/\+/g, " "));
    } catch {
      // A malformed escape: that field is missing.
    }
  }
  if (p.code && p.state) return { code: p.code, state: p.state };
  const aborted = p.error_description === "user_aborted" || p.error_description === "User cancelled" || p.error === "user_aborted";
  const reason = aborted ? "user_aborted" : p.error || "noCode";
  return { reason, detail: p.error_description, state: p.state };
}

/**
 * The flow a return link must answer (src/settings/mitid.ts): its state, whose it is, when it began —
 * and the member's EARLIER attempts still inside the server's 15 minutes. The server keeps no record
 * of a state, so an earlier attempt's link is as good as the latest's. On Android a member who came
 * back to Theta by hand after approving in the MitID app saw nothing, tapped again, and the first
 * attempt's link then arrived during the second: refused as `stateMismatch`, though it would have
 * verified them (THETA-MOBILE-12, 2026-12-06).
 */
export type MitidFlowRecord = { state: string; userId: number; startedAt: number; earlier?: { state: string; startedAt: number }[] };

const MITID_FLOW_MS = 15 * 60_000;
const flowLive = (startedAt: number, nowMs: number) => nowMs - startedAt >= 0 && nowMs - startedAt < MITID_FLOW_MS;

/**
 * Whether a return link answers THIS member's flow, begun under 15 minutes ago
 * by this phone's clock (the server's limit): null if it does, else why not —
 * a live flow with another state (a hand-off bug), or no live flow at all.
 * A live earlier attempt of the same member answers too.
 */
export function mitidRefusal(rec: MitidFlowRecord | null, state: string | undefined, userId: number | undefined, nowMs: number): "stateMismatch" | "flowExpired" | null {
  if (!rec || rec.userId !== userId || !flowLive(rec.startedAt, nowMs)) return "flowExpired";
  if (rec.state === state) return null;
  return rec.earlier?.some((e) => e.state === state && flowLive(e.startedAt, nowMs)) ? null : "stateMismatch";
}

/** When the server made a state (`app.<seconds, base36>.<random>`), in ms; null for any other shape. */
const stateMadeAt = (state: string | undefined) => {
  const m = state?.match(/^app\.([0-9a-z]+)\./);
  return m ? parseInt(m[1]!, 36) * 1000 : null;
};

/**
 * ANDROID: A LINK FROM AN OLDER ATTEMPT'S TAB (THETA-MOBILE-12, 2026-12-08).
 * Before the tab ran in Theta's own task (mitid.ts `TAB_IN_THETAS_TASK`), and
 * still for a tab an older app left behind: while the first attempt's tab is
 * open, a new tap on MitID only brings that tab back (expo-web-browser's proxy
 * has a task of its own): the new attempt's
 * page never loads, and what the member does there answers the OLD state, often
 * outside `earlier` (five taps on, or once that attempt was answered). What the
 * session does with such a link (the link itself closes that tab: expo-web-browser's
 * `onNewIntent` finishes the proxy's task):
 * - "asIs": Idura's error, as the flow's own (a cancel is the member's choice);
 * - "exchange": a code not used yet, within the server's 15 minutes: it decides;
 * - "again": a code past them: MitID once more, in a new tab (a code already used is `mitidSpent`'s, before this);
 * - null: no older attempt of this flow (a newer state, another shape): refused as before.
 */
export function mitidOlderLink(rec: MitidFlowRecord, back: ReturnType<typeof mitidReturn>, nowMs: number): "asIs" | "exchange" | "again" | null {
  const linkAt = stateMadeAt(back.state);
  const flowAt = stateMadeAt(rec.state);
  if (linkAt === null || flowAt === null || linkAt > flowAt) return null;
  if ("reason" in back) return "asIs";
  // Its age now: how much older than the flow's state (the server's clock), plus the flow's age (the phone's).
  return flowAt - linkAt + (nowMs - rec.startedAt) >= MITID_FLOW_MS ? "again" : "exchange";
}

/**
 * A CODE GOES TO THE SERVER ONCE (THETA-MOBILE-1K, THETA-APP-24, 2026-12-21).
 * `taken` is the states whose code was sent (mitid.ts keeps it on disk too: an
 * older tab can answer a new process's session with a link whose code the
 * old process sent, and that process's memory is gone). Sent again, Idura
 * refuses the used code and the server says 422, though the first call
 * verified the member. So a link whose state is spent is never exchanged,
 * from any path: the session's is an older tab's (`mitidOlderLink`), MitID
 * once more; any other is dropped, with nothing said (a Linking link in a new
 * process found no record and was dropped before too: it is written null on
 * taking).
 */
export function mitidSpent(back: ReturnType<typeof mitidReturn>, taken: readonly string[]): boolean {
  return "code" in back && taken.includes(back.state);
}

/**
 * WHAT A RETURN LINK WAS, BESIDE THE FLOW IT CAME TO (THETA-MOBILE-12,
 * 2026-12-08): a refusal's report and every link's breadcrumb, so the next
 * refusal says where its link came from. `linkVsFlowS` is by the server's
 * clock on both sides: below 0 an older attempt's link, above 0 a newer one
 * (the record lost or overwritten); `linkAgeS` is by the phone's clock. No code, no state, nothing about the member.
 */
export function mitidLinkDetail(rec: MitidFlowRecord | null, url: string, userId: number | undefined, nowMs: number) {
  const back = mitidReturn(url);
  const state = back.state;
  const linkAt = stateMadeAt(state);
  const flowAt = stateMadeAt(rec?.state);
  const earlier = rec?.earlier ?? [];
  return {
    link: "code" in back ? "code" : `error:${back.reason}`,
    linkPath: url.split(/[?#]/)[0],
    linkHasState: state !== undefined,
    linkHasCode: /[?&]code=[^&#]/.test(url),
    linkAgeS: linkAt === null ? null : Math.round((nowMs - linkAt) / 1000),
    linkVsFlowS: linkAt === null || flowAt === null ? null : Math.round((linkAt - flowAt) / 1000),
    flow: !rec ? "none" : rec.userId !== userId ? "otherUser" : flowLive(rec.startedAt, nowMs) ? "live" : "expired",
    flowAgeS: rec ? Math.round((nowMs - rec.startedAt) / 1000) : null,
    earlier: earlier.length,
    linkIsEarlier: earlier.some((e) => e.state === state),
  };
}

/**
 * The attempts a new flow keeps answering: the one it replaces, unless that one is another
 * member's, past 15 minutes or already made its outcome, and that one's own earlier ones still live.
 * At most five — a member does not tap more often than that in a quarter of an hour.
 */
export function mitidEarlier(prev: (MitidFlowRecord & { outcome?: unknown }) | null, userId: number, nowMs: number): { state: string; startedAt: number }[] {
  if (!prev || prev.userId !== userId || prev.outcome) return [];
  return [{ state: prev.state, startedAt: prev.startedAt }, ...(prev.earlier ?? [])].filter((e) => flowLive(e.startedAt, nowMs)).slice(0, 5);
}

/**
 * ANDROID: THETA IS BACK IN FRONT, AND NO LINK CAME. The member closed the
 * tab or came back by the app's icon, which clears the tab (mitid.ts
 * `TAB_IN_THETAS_TASK`), often after approving in the MitID app. Worth telling them only
 * while THIS flow is live and unanswered (src/settings/mitid.ts `promptStillOpen`).
 */
export function mitidStillOpen(rec: (MitidFlowRecord & { outcome?: unknown }) | null, state: string, nowMs: number): boolean {
  return !!rec && rec.state === state && !rec.outcome && flowLive(rec.startedAt, nowMs);
}
