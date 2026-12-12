import type { EntityId } from "@theta/api-client";

import type { ApiRequest, ApiResponse } from "../dm/transport";
import { handlePostRequest } from "../post/fixtures";
import type { Block, Group, GroupSummary, UserSummary } from "../post/types";
import type { BannedWord, DmReport, Flag, HiddenPost, Invite, Membership } from "./api";
import { STORE_SHOTS } from "../config";

/**
 * The group admin area in fixture mode (`EXPO_PUBLIC_DM_FIXTURES=1`): the
 * reader (Jakob, id 1) is ADMIN of Fælleshaven (post/fixtures.ts), and
 * its queues have something in each — two applications with answers, flags on
 * a post, a comment and a post held by the word list, a DM report, a banned and
 * a suspended member, invitations, a word list. src/dm/fixtures.ts asks this
 * handler first; the group document itself is post/fixtures.ts's, with this
 * file's counts and moderation mode laid over it, so badges move as queues do.
 */

const eid = <E extends string>(n: number) => n as EntityId<E>;
const av = (seed: string) => {
  const u = STORE_SHOTS ? "" : `https://i.pravatar.cc/128?u=${seed}`; // initials in the store screenshots
  return { small: u, medium: u, large: u };
};
const user = (id: number, name: string, isBot = false): UserSummary => ({ id: eid<"user">(id), name, avatar: av(name), isBot, nameVerified: false });
const ME = user(1, "Jakob Ørum");
const ANNA = user(2, "Anna Holm");
const JONAS = user(3, "Jonas Friis");
const MAJA = user(4, "Maja Lund");
const PETER = user(5, "Peter Vang");
const KAREN = user(6, "Karen Dahl");
const BOT = user(90, "Havebotten", true);
const SOFIE = user(21, "Sofie Krogh");
const MADS = user(22, "Mads Østergaard");
const LINE = user(23, "Line Bech");
const TOBIAS = user(24, "Tobias Winther");
const EMIL = user(25, "Emil Juhl");

const HAVE: GroupSummary = { id: eid<"group">(71), slug: "faelleshaven", name: "Fælleshaven" };
const isHave = (raw: string) => {
  const ref = decodeURIComponent(raw);
  return ref === HAVE.slug || ref === String(HAVE.id);
};

const now = Date.now();
const ago = (min: number) => new Date(now - min * 60_000).toISOString();
const text = (s: string): Block[] => [{ type: "paragraph", content: [{ type: "text", text: s }] }];

// --- memberships ------------------------------------------------------------------
const NO_CAN = {
  approve: false,
  reject: false,
  ban: false,
  suspend: false,
  liftSuspension: false,
  expel: false,
  changeRole: false,
  readApplicationAnswers: false,
};
let membershipSeq = 9100;
function row(u: UserSummary, role: Membership["role"], status: Membership["status"], extra: Partial<Membership> = {}): Membership {
  const self = u.id === ME.id;
  return {
    id: eid<"membership">(membershipSeq++),
    groupId: HAVE.id,
    user: u,
    role,
    status,
    isInherited: false,
    inheritedFrom: null,
    joinedAt: status === "active" ? ago(60 * 24 * 90) : null,
    createdAt: ago(60 * 24 * 90),
    applicationAnswers: null,
    banReason: null,
    bannedUntil: null,
    suspendedUntil: null,
    suspensionReason: null,
    notifyOnFlags: true,
    isFavourite: false,
    viaEvent: null,
    joinedVia: null,
    // As the server: nothing on your own row; the pending queue's three verbs; the rest for active rows.
    can: self
      ? NO_CAN
      : status === "pending"
        ? { ...NO_CAN, approve: true, reject: true, ban: true, readApplicationAnswers: true }
        : status === "active"
          ? activeCan(role, !u.isBot, extra.suspendedUntil ?? null)
          : NO_CAN,
    ...extra,
  };
}
/** As the server (OSO-1105): only a plain member is suspended, and a suspended one is not re-roled. */
function activeCan(role: Membership["role"], person: boolean, suspendedUntil: string | null): Membership["can"] {
  return {
    ...NO_CAN,
    ban: person,
    expel: person,
    suspend: person && role === "member",
    liftSuspension: suspendedUntil != null,
    changeRole: person && suspendedUntil == null,
  };
}
const members: Membership[] = [
  row(SOFIE, "member", "pending", {
    createdAt: ago(45),
    applicationAnswers: { "Hvor bor du?": "Blågårdsgade, lige om hjørnet", "Hvad vil du gerne dyrke?": "Tomater og krydderurter" },
  }),
  row(MADS, "member", "pending", { createdAt: ago(60 * 26), applicationAnswers: { "Hvor bor du?": "Nørrebrogade 40" } }),
  row(ME, "admin", "active"),
  row(ANNA, "moderator", "active"),
  row(JONAS, "member", "active"),
  row(MAJA, "member", "active"),
  row(PETER, "member", "active"),
  row(KAREN, "member", "active", {
    suspendedUntil: new Date(now + 3 * 24 * 60 * 60_000).toISOString(),
    suspensionReason: "Personangreb i kommentarerne",
  }),
  row(BOT, "member", "active"),
  row(LINE, "member", "invited"),
  row(TOBIAS, "member", "banned", { bannedUntil: new Date(now + 10 * 24 * 60 * 60_000).toISOString(), banReason: "Gentagne salgsopslag" }),
  row(EMIL, "member", "banned", { banReason: "Chikane af andre medlemmer" }),
];
const memberOf = (userId: number) => members.find((m) => m.user.id === userId);
function set(m: Membership, patch: Partial<Membership>) {
  Object.assign(m, patch);
  if (m.status !== "active" && m.status !== "pending") m.can = NO_CAN;
  if (m.status === "active") m.can = activeCan(m.role, true, m.suspendedUntil);
}

// --- flags -----------------------------------------------------------------------
const RULE = { id: eid<"groupRule">(901), position: 2, title: "Ingen salg" };
const flagCan = { dismiss: true, hidePost: true, deletePost: true };
const NONE = { counts: [], mine: null };
function flaggedPost(id: number, author: UserSummary, body: string, isHidden: boolean) {
  return {
    state: "post",
    container: { type: "group" },
    post: {
      id: eid<"post">(id),
      group: HAVE,
      author,
      authorAffiliation: null,
      isAnonymous: false,
      title: null,
      bodyHtml: `<p>${body}</p>`,
      bodyFormat: 1,
      bodyBlocks: text(body),
      excerpt: body,
      isHidden,
      attachments: [],
      reactions: NONE,
      createdAt: ago(60 * 32),
    },
  } as unknown as Flag["content"];
}
const flags: Flag[] = [
  {
    id: eid<"flag">(601),
    group: HAVE,
    status: "pending",
    reason: "Det er reklame for hans egen forretning",
    reportedBy: ANNA,
    isAutomatic: false,
    reviewedBy: null,
    reviewNote: null,
    reviewedAt: null,
    createdAt: ago(50),
    // The hidden post in post/fixtures.ts (the 16th created: 3015), so "Vis i kontekst" lands.
    content: flaggedPost(3015, PETER, "Sælger billige cykler, skriv privat", false),
    reportedCopy: null,
    rule: null,
    reportedRule: RULE,
    can: flagCan,
  },
  {
    id: eid<"flag">(602),
    group: HAVE,
    status: "pending",
    reason: null,
    reportedBy: null,
    isAutomatic: true,
    reviewedBy: null,
    reviewNote: null,
    reviewedAt: null,
    createdAt: ago(20),
    // Held by the word list: hidden until a moderator keeps it.
    content: flaggedPost(3990, KAREN, "Hvem vil købe min gamle plæneklipper? Billigt!", true),
    reportedCopy: null,
    rule: null,
    reportedRule: null,
    can: flagCan,
  },
  {
    id: eid<"flag">(603),
    group: HAVE,
    status: "pending",
    reason: "Uhøflig tone",
    reportedBy: MAJA,
    isAutomatic: false,
    reviewedBy: null,
    reviewNote: null,
    reviewedAt: null,
    createdAt: ago(60 * 3),
    content: {
      state: "comment",
      container: { type: "group" },
      comment: {
        id: eid<"post">(5001),
        parentId: null,
        author: JONAS,
        authorAffiliation: null,
        isAnonymous: false,
        anonymousAuthorRef: null,
        bodyHtml: "<p>Det er da det dummeste forslag, jeg længe har hørt.</p>",
        bodyFormat: 1,
        bodyBlocks: text("Det er da det dummeste forslag, jeg længe har hørt."),
        rootPostId: eid<"post">(3000),
        group: HAVE,
        isHidden: false,
      },
    } as unknown as Flag["content"],
    reportedCopy: { because: "edited", title: null, bodyHtml: "<p>Det er da det <strong>dummeste</strong> forslag, jeg længe har hørt. Tag dig sammen.</p>" },
    rule: null,
    reportedRule: null,
    can: flagCan,
  },
  {
    id: eid<"flag">(604),
    group: HAVE,
    status: "dismissed",
    reason: "Spam?",
    reportedBy: PETER,
    isAutomatic: false,
    reviewedBy: ANNA,
    reviewNote: "Det er et helt almindeligt opslag",
    reviewedAt: ago(60 * 24),
    createdAt: ago(60 * 26),
    content: flaggedPost(3002, KAREN, "Artiklen om de nye cykelstier langs haven", false),
    reportedCopy: null,
    rule: null,
    reportedRule: null,
    can: { dismiss: false, hidePost: false, deletePost: false },
  },
];
function verdict(id: number, status: Flag["status"], note: string | null, ruleId: number | null): ApiResponse {
  const f = flags.find((x) => x.id === id);
  if (!f) return notFound();
  if (f.status !== "pending") return { status: 409, body: { error: { code: "conflict", message: "Anmeldelsen er allerede behandlet." } } };
  Object.assign(f, { status, reviewNote: note, reviewedBy: ME, reviewedAt: new Date().toISOString(), rule: ruleId ? RULE : null, can: { dismiss: false, hidePost: false, deletePost: false } });
  return ok(f);
}

// --- hidden posts (the Skjult tab) ---------------------------------------------------
// Post 3015 is post/fixtures.ts's hidden post, so its "Vis igen" there agrees; the
// comment is this file's own, hidden before who hid it was recorded.
const hiddenPosts: HiddenPost[] = [
  {
    id: eid<"post">(3015),
    group: HAVE,
    hiddenAt: ago(40),
    reason: "Regel 2: Ingen salg",
    hiddenBy: ANNA,
    content: flaggedPost(3015, PETER, "Sælger billige cykler, skriv privat", true),
    can: { unhide: true },
  },
  {
    id: eid<"post">(5002),
    group: HAVE,
    hiddenAt: ago(60 * 24 * 3),
    reason: null,
    hiddenBy: null,
    content: {
      state: "comment",
      container: { type: "group" },
      comment: {
        id: eid<"post">(5002),
        parentId: null,
        author: JONAS,
        authorAffiliation: null,
        isAnonymous: false,
        anonymousAuthorRef: null,
        bodyHtml: "<p>Køb billige cykellygter her!!</p>",
        bodyFormat: 1,
        bodyBlocks: text("Køb billige cykellygter her!!"),
        rootPostId: eid<"post">(3000),
        group: HAVE,
        isHidden: true,
      },
    } as unknown as HiddenPost["content"],
    can: { unhide: true },
  },
];

// --- DM reports -------------------------------------------------------------------
const reports: DmReport[] = [
  {
    id: eid<"dmReport">(701),
    status: "pending",
    createdAt: ago(90),
    reason: "Skriver til alle i gruppen om at købe hans kurser",
    reportedUser: PETER,
    reportedBy: MAJA,
    messages: [
      { createdAt: ago(130), text: "Hej! Vil du lære at tjene penge hjemmefra? 💸", pictureDescriptions: [] },
      { createdAt: ago(128), text: "Kurset koster kun 499 kr. Skriv til mig!", pictureDescriptions: ["En bunke pengesedler på et bord"] },
    ],
    messageCount: 2,
    handledBy: null,
    handledAt: null,
    note: null,
    can: { resolve: true },
  },
  {
    id: eid<"dmReport">(702),
    status: "handled",
    createdAt: ago(60 * 24 * 4),
    reason: null,
    reportedUser: TOBIAS,
    reportedBy: ANNA,
    messages: [{ createdAt: ago(60 * 24 * 4 + 10), text: "Billige solbriller her → link", pictureDescriptions: [] }],
    messageCount: 1,
    handledBy: ANNA,
    handledAt: ago(60 * 24 * 3),
    note: "Suspenderet i 14 dage",
    can: { resolve: false },
  },
];

// --- invitations, the open link, the word list ---------------------------------------
let inviteSeq = 400;
const invites: Invite[] = [
  { id: eid<"invite">(inviteSeq++), groupId: HAVE.id, email: null, user: LINE, invitedBy: ME, createdAt: ago(60 * 24 * 2), lastSentAt: ago(60 * 24 * 2) },
  { id: eid<"invite">(inviteSeq++), groupId: HAVE.id, email: "birgitte.holm@example.dk", user: null, invitedBy: ME, createdAt: ago(60 * 24 * 5), lastSentAt: ago(60 * 24 * 5) },
];
let link: { id: number; groupId: number; createdBy: UserSummary; createdAt: string; joinCount: number } | null = null;
let wordSeq = 800;
const words: BannedWord[] = ["billigt", "gratis penge", "kursus"].map((word) => ({ id: eid<"bannedWord">(wordSeq++), word, createdAt: ago(60 * 24 * 30), can: { delete: true } }));

let moderationMode: Group["moderationMode"] = "flag_mode";

// --- the handler ----------------------------------------------------------------------
const ok = (data: unknown, extra: object = {}): ApiResponse => ({ status: 200, body: { data, meta: {}, ...extra } });
const notFound = (): ApiResponse => ({ status: 404, body: { title: "Ikke fundet" } });
const page = (rows: unknown[]) => ok(rows, { page: { nextCursor: null, hasMore: false } });

export function handleAdminRequest(req: ApiRequest): ApiResponse | null {
  const { method, path, query } = req;
  const b = (req.body ?? {}) as Record<string, unknown>;
  let m: RegExpMatchArray | null;

  // The group document with this file's queues counted in.
  if ((m = path.match(/^\/groups\/([^/]+)$/)) && isHave(m[1])) {
    if (method === "PATCH" && Object.keys(b).join() === "moderationMode") moderationMode = b.moderationMode as Group["moderationMode"];
    else if (method === "PATCH") return null;
    const res = handlePostRequest({ ...req, method: "GET" });
    const g = (res?.body as { data?: Group } | undefined)?.data;
    if (!g) return res;
    const counts = {
      requests: members.filter((x) => x.status === "pending").length,
      flags: flags.filter((x) => x.status === "pending").length,
      spamReports: reports.filter((x) => x.status === "pending").length,
    };
    return ok({ ...g, moderationMode, pendingCounts: g.pendingCounts ? counts : null });
  }
  // Another group's admin reads: not this file's (post/fixtures.ts 404s them).
  const other = path.match(/^\/groups\/([^/]+)\//);
  if (other && !isHave(other[1])) return null;

  if (method === "GET" && /^\/groups\/[^/]+\/members$/.test(path) && query?.status && query.status !== "active") {
    const q = String(query.q ?? "").toLocaleLowerCase("da");
    return page(members.filter((x) => (query.status === "all" || x.status === query.status) && (x.user.name ?? "").toLocaleLowerCase("da").includes(q)));
  }
  if ((m = path.match(/^\/groups\/[^/]+\/members\/(\d+)(\/(approve|reject|ban|expel|suspension))?$/))) {
    const target = memberOf(+m[1]);
    if (!target) return notFound();
    if (m[3] === "suspension" && method === "DELETE") {
      set(target, { suspendedUntil: null, suspensionReason: null });
      return ok(null);
    }
    if (method === "PATCH") set(target, { role: b.role as Membership["role"] });
    if (m[3] === "approve") set(target, { status: "active", joinedAt: new Date().toISOString() });
    if (m[3] === "reject" || m[3] === "expel") set(target, { status: "expelled", banReason: (b.reason as string | null) ?? null });
    if (m[3] === "ban") {
      const days = b.untilDays as number | null;
      // OSO-1105: with days it is a suspension, and the member stays active.
      if (days) set(target, { suspendedUntil: new Date(now + days * 24 * 60 * 60_000).toISOString(), suspensionReason: b.reason as string });
      else set(target, { status: "banned", banReason: b.reason as string, bannedUntil: null });
    }
    return ok(target);
  }
  if (method === "GET" && /^\/groups\/[^/]+\/flags$/.test(path)) return page(flags.filter((f) => query?.status === "all" || f.status === (query?.status ?? "pending")));
  if (method === "POST" && (m = path.match(/^\/flags\/(\d+)\/(dismiss|hide-post|delete-post)$/))) {
    const status = m[2] === "dismiss" ? "dismissed" : m[2] === "hide-post" ? "post_hidden" : "post_deleted";
    return verdict(+m[1], status, (b.note as string | null) ?? null, (b.ruleId as number | null) ?? null);
  }
  if (method === "GET" && /^\/groups\/[^/]+\/hidden-posts$/.test(path)) return page(hiddenPosts);
  // "Vis igen" (the Skjult tab's or the ⋮ menu's) takes the row off the list;
  // post/fixtures.ts answers for its own posts, this file for its comment.
  if (method === "POST" && (m = path.match(/^\/posts\/(\d+)\/unhide$/))) {
    const i = hiddenPosts.findIndex((x) => x.id === +m![1]);
    if (i >= 0) {
      const [gone] = hiddenPosts.splice(i, 1);
      if (gone.content?.state === "comment") return ok({ ...gone.content.comment, isHidden: false, can: { hide: true, unhide: false } });
    }
    return null;
  }
  if (/^\/groups\/[^/]+\/banned-words$/.test(path)) {
    if (method === "GET") return page(words);
    const word = String(b.word ?? "").trim();
    if (words.some((w) => w.word === word)) return { status: 409, body: { error: { code: "conflict", message: "Ordet står allerede på listen." } } };
    const created = { id: eid<"bannedWord">(wordSeq++), word, createdAt: new Date().toISOString(), can: { delete: true } };
    words.push(created);
    words.sort((x, y) => x.word.localeCompare(y.word, "da"));
    return { status: 201, body: { data: created, meta: {} } };
  }
  if (method === "DELETE" && (m = path.match(/^\/groups\/[^/]+\/banned-words\/(\d+)$/))) {
    words.splice(words.findIndex((w) => w.id === +m![1]), 1);
    return { status: 204, body: null };
  }
  if (method === "GET" && /^\/groups\/[^/]+\/dm-reports$/.test(path)) return page(reports.filter((r) => query?.status === "all" || r.status === (query?.status ?? "pending")));
  if (method === "PATCH" && (m = path.match(/^\/groups\/[^/]+\/dm-reports\/(\d+)$/))) {
    const r = reports.find((x) => x.id === +m![1]);
    if (!r) return notFound();
    Object.assign(r, { status: b.status, note: b.note ?? null, handledBy: ME, handledAt: new Date().toISOString(), can: { resolve: false } });
    return ok(r);
  }
  if (/^\/groups\/[^/]+\/invites$/.test(path)) {
    if (method === "GET") return page(invites);
    const to = b.userId ? [ANNA, JONAS, MAJA, PETER, KAREN, LINE].find((u) => u.id === b.userId) ?? null : null;
    if (to && members.some((x) => x.user.id === to.id && x.status === "active")) {
      return { status: 409, body: { error: { code: "conflict", message: `${to.name} er allerede medlem af gruppen.` } } };
    }
    const created: Invite = { id: eid<"invite">(inviteSeq++), groupId: HAVE.id, email: to ? null : String(b.email), user: to, invitedBy: ME, createdAt: new Date().toISOString(), lastSentAt: new Date().toISOString() };
    invites.unshift(created);
    return { status: 201, body: { data: created, meta: {} } };
  }
  if ((m = path.match(/^\/invites\/(\d+)(\/(link|resend))?$/))) {
    const i = invites.findIndex((x) => x.id === +m![1]);
    if (i < 0) return notFound();
    if (m[3] === "link") return ok({ url: `https://app.theta.dk/invitationer/fixture-${m[1]}` });
    if (m[3] === "resend") return ok(invites[i]);
    invites.splice(i, 1);
    return { status: 204, body: null };
  }
  // The open link (the header's Invitér uses it too): this file owns it, so Slet works.
  if (/^\/groups\/[^/]+\/invite-link$/.test(path)) {
    if (method === "POST") link ??= { id: 1, groupId: HAVE.id, createdBy: ME, createdAt: new Date().toISOString(), joinCount: 3 };
    return ok(link);
  }
  if (method === "DELETE" && path === "/invite-links/1") {
    link = null;
    return { status: 204, body: null };
  }
  return null;
}
