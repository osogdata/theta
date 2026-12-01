import type { EntityId } from "@theta/api-client";

import type { Me } from "../auth/AuthProvider";
import type { ApiRequest, ApiResponse } from "../dm/transport";
import type { Group } from "../groups/api";
import { handlePostRequest } from "../post/fixtures";
import type { MyInviteLink, UserProfile } from "./api";
import { STORE_SHOTS } from "../config";
import { isHeldNotDone, isOpenToUnverified } from "../verification/openWrites";

/**
 * Profiles and the group lists in fixture mode (`EXPO_PUBLIC_DM_FIXTURES=1`):
 * `GET /users/{id}` as a whole profile, `PATCH /me`, the blocks, and `GET
 * /groups` for Mine grupper and the directory. src/dm/fixtures.ts hands every
 * request it does not know here first.
 *
 * The four groups of src/post/fixtures.ts are read through its own handler, so
 * a star or a join there shows here; three more exist only in these lists —
 * Haveudvalget (secret, Jakob is a member), Bogklubben (Jakob is invited:
 * the invitation under Mine grupper, OSO-1511) and Løbefællesskabet.
 *
 * Jakob (id 1) is the signed-in user (`FIXTURE_ME`): unverified, so the MitID
 * card shows. Anna (2) is verified and shares two groups with him.
 */

const eid = <E extends string>(n: number) => n as EntityId<E>;
const av = (seed: string) => {
  const u = STORE_SHOTS ? "" : `https://i.pravatar.cc/256?u=${seed}`; // initials in the store screenshots
  return { small: u, medium: u, large: u };
};

/**
 * VERIFICATION IS REQUIRED (OSO-1577), in fixture mode: off unless
 * `localStorage.theta_fixture_verification` says `announced` (a date three
 * weeks out: the feed's notice names it and has no close) or `enforced` (the
 * date has passed: Jakob is read-only, every gated press opens the sheet, a
 * join is kept, and a write nobody intercepted is refused by `fixtureGate`).
 * Never in the store screenshots. `FIXTURE_ME` is a constant, so verifying
 * with the fixture MitID marks the profile but leaves the account read-only
 * until a reload without the flag.
 */
function fixtureVerification(): NonNullable<Me["verification"]> {
  let mode: string | null = null;
  try {
    mode = STORE_SHOTS ? null : (globalThis.localStorage?.getItem("theta_fixture_verification") ?? null);
  } catch {
    // No storage (a native fixture build): off.
  }
  const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
  if (mode === "enforced") return { isVerified: false, method: null, requiredFrom: day(-1), enforced: true };
  if (mode === "announced") return { isVerified: false, method: null, requiredFrom: day(21), enforced: false };
  return { isVerified: false, method: null, requiredFrom: null, enforced: false };
}

const problem = (status: number, code: string, message: string): ApiResponse => ({ status, body: { error: { code, message } } });

/** What the fixture server keeps for Jakob until he is verified. */
const held: { group: { id: EntityId<"group">; slug: string; name: string }; createdAt: string }[] = [];
let meetingRequest: { id: EntityId<"verificationRequest">; reason: string; createdAt: string } | null = null;

/**
 * The server's write gate, for the fixture account in `enforced` mode: asked
 * before any handler (src/dm/fixtures.ts), from the server's own list
 * (src/verification/openWrites.ts). A join is remembered and answered
 * `403 joinHeld`, a launch-page group `403 groupCreationHeld`; what the list
 * opens goes through to its handler; any other write is
 * `403 identityVerificationRequired`.
 */
export function fixtureGate({ method, path }: ApiRequest): ApiResponse | null {
  const v = FIXTURE_ME.verification;
  if (!v?.enforced || v.isVerified) return null;
  // "Fortryd" on a kept join is leaving (`DELETE …/membership`, 204): the kept row goes, no membership is touched.
  const leave = method === "DELETE" ? path.match(/^\/groups\/([^/]+)\/membership$/) : null;
  const kept = leave ? held.findIndex((h) => h.group.slug === decodeURIComponent(leave[1])) : -1;
  if (kept >= 0) {
    held.splice(kept, 1);
    return { status: 204, body: null };
  }
  if (isHeldNotDone(method, path)) {
    const join = path.match(/^\/groups\/([^/]+)\/membership$/);
    if (!join) return problem(403, path.startsWith("/group-creation-requests") ? "groupCreationHeld" : "joinHeld", HELD_MESSAGE);
    const g = (handlePostRequest({ method: "GET", path: `/groups/${join[1]}` })?.body as { data?: Group } | undefined)?.data;
    if (g && !held.some((h) => h.group.id === g.id)) held.push({ group: { id: g.id, slug: g.slug, name: g.name }, createdAt: new Date().toISOString() });
    return problem(403, "joinHeld", HELD_MESSAGE);
  }
  if (isOpenToUnverified(method, path)) return null;
  return problem(403, "identityVerificationRequired", "Du skal være verificeret for at gøre dette. Åbn Indstillinger og vælg Verificering.");
}
const HELD_MESSAGE = "Det sker, så snart du er verificeret.";

/** The signed-in user of fixture mode (app/_layout.tsx): the Profil root is his profile. */
export const FIXTURE_ME: Me = {
  id: 1,
  name: "Jakob Ørum",
  email: "niels@theta.test",
  avatar: av("jakob"),
  badges: { unreadNotificationCount: 0, unreadConversationCount: 0 },
  can: { administerSite: false, invite: true },
  // The Nyheder tab, to see its cards; not in the store screenshots (an invite-only experiment).
  enabledExperiments: STORE_SHOTS ? [] : ["news"],
  verification: fixtureVerification(),
};

const ok = (data: unknown, extra: object = {}): ApiResponse => ({ status: 200, body: { data, meta: {}, ...extra } });

// --- groups -----------------------------------------------------------------------
const SHARED = ["faelleshaven", "cykelvaerkstedet", "groenne-gaardlaug", "lastcykellauget"];
const postGroup = (slug: string) => (handlePostRequest({ method: "GET", path: `/groups/${slug}` })!.body as { data: Group }).data;

function extra(id: number, slug: string, name: string, o: Partial<Group>): Group {
  const base = postGroup("groenne-gaardlaug");
  return {
    ...base,
    id: eid<"group">(id),
    slug,
    name,
    parentGroup: null,
    ancestors: [],
    depth: 1,
    audience: null,
    subGroupCount: 0,
    unreadCount: 0,
    isFavourite: false,
    viewerMembership: null,
    pendingCounts: null,
    ...o,
  };
}
const MEMBER = {
  status: "active" as const,
  role: "member" as const,
  isFavourite: false,
  showWelcome: false,
  suspendedUntil: null,
  suspensionReason: null,
};
const EXTRAS: Group[] = [
  extra(74, "haveudvalget", "Haveudvalget", {
    description: "Udvalget bag Fælleshaven: budget, frø og vagtplan.",
    privacyLevel: "secret_group",
    memberCount: 9,
    coverImageUrl: null,
    baseLocation: "postnummer:2200",
    viewerMembership: MEMBER,
    can: { ...postGroup("cykelvaerkstedet").can },
    createdAt: new Date(Date.now() - 86_400_000 * 30).toISOString(),
  }),
  extra(75, "bogklubben-vesterbro", "Bogklubben Vesterbro", {
    description: "Vi læser én bog om måneden &amp; mødes på biblioteket. Både krimi &amp; klassikere.",
    memberCount: 312,
    coverImageUrl: null,
    baseLocation: "kommune:0101",
    viewerMembership: { ...MEMBER, status: "invited" },
    createdAt: new Date(Date.now() - 86_400_000 * 900).toISOString(),
  }),
  extra(76, "loebefaellesskabet-amager", "Løbefællesskabet Amager", {
    description: "Fælles løbeture langs stranden tirsdag og torsdag kl. 17.30 – alle tempoer er velkomne.",
    memberCount: 87,
    coverImageUrl: "https://picsum.photos/seed/cover-loeb/1200/400",
    baseLocation: "postnummer:2300",
    createdAt: new Date(Date.now() - 86_400_000 * 5).toISOString(),
  }),
];

function allGroups(): Group[] {
  return [...SHARED.map(postGroup), ...EXTRAS];
}

/** Your own order (`PUT /me/group-order`), once you have given one. */
let personalOrder: number[] | null = null;

function listGroups(query: ApiRequest["query"] = {}): ApiResponse {
  let rows = allGroups();
  const active = (g: Group) => g.viewerMembership?.status === "active";
  if (query.member === "me") rows = rows.filter(active);
  else if (query.member === "invited") rows = rows.filter((g) => g.viewerMembership?.status === "invited");
  // A secret group is listed only to its members.
  else rows = rows.filter((g) => g.privacyLevel !== "secret_group" || active(g));
  const q = String(query.q ?? "").toLocaleLowerCase("da");
  if (q) rows = rows.filter((g) => g.name.toLocaleLowerCase("da").includes(q));
  if (query.location) rows = rows.filter((g) => g.baseLocation === query.location);
  if (query.sort === "largest") rows.sort((a, b) => b.memberCount - a.memberCount);
  else if (query.sort === "newest") rows.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  else rows.sort((a, b) => Number(b.isFavourite) - Number(a.isFavourite) || b.unreadCount - a.unreadCount);
  if (query.sort === "personal" && personalOrder) {
    const at = new Map(personalOrder.map((id, i) => [id, i]));
    rows.sort((a, b) => (at.get(a.id) ?? Infinity) - (at.get(b.id) ?? Infinity));
  }
  return ok(rows, { page: { hasMore: false, nextCursor: null } });
}

// --- personal invitation links (OSO-975) -----------------------------------------
let inviteSeq = 900;
function newInviteLink(label: string | null, groupIds: number[], signupCount: number, daysAgo: number, notifySignups = true): MyInviteLink {
  const groups = allGroups().filter((g) => groupIds.includes(g.id)).map((g) => ({ id: g.id, slug: g.slug, name: g.name }));
  return { id: eid<"personalInviteLink">(inviteSeq++), label, groups, signupCount, notifySignups, createdAt: new Date(Date.now() - 86_400_000 * daysAgo).toISOString() };
}
// One named, recommending a Skjult group too; one with a single group; one with none.
const inviteLinks: MyInviteLink[] = [
  newInviteLink("Naboerne i opgangen", [71, 74], 3, 2),
  newInviteLink(null, [72], 1, 9),
  newInviteLink(null, [], 0, 30),
];

// --- profiles ---------------------------------------------------------------------
const ROLES: Record<number, [string, "member" | "moderator" | "admin"][]> = {
  1: [["faelleshaven", "admin"], ["cykelvaerkstedet", "member"], ["haveudvalget", "member"]],
  2: [["faelleshaven", "admin"], ["cykelvaerkstedet", "moderator"]],
  3: [["faelleshaven", "member"]],
  4: [["faelleshaven", "member"], ["groenne-gaardlaug", "member"]],
  5: [["cykelvaerkstedet", "member"]],
  6: [["faelleshaven", "moderator"]],
};
type Person = { first: string; last: string; bio: string | null; place: string | null; verified: boolean; cover: boolean };
const PEOPLE: Record<number, Person> = {
  1: { first: "Jakob", last: "Ørum", bio: "Kompost-nørd og formand for Haveudvalget.", place: "postnummer:2200", verified: false, cover: true },
  2: { first: "Anna", last: "Holm", bio: "Jeg passer tomaterne i bed 4. Spørg mig om frø!", place: "kommune:0101", verified: true, cover: true },
  3: { first: "Jonas", last: "Friis", bio: null, place: null, verified: false, cover: false },
  4: { first: "Maja", last: "Lund", bio: "Cykler, bier og brød.", place: "postnummer:2300", verified: true, cover: false },
  5: { first: "Peter", last: "Vang", bio: null, place: "kommune:0751", verified: false, cover: false },
  6: { first: "Karen", last: "Dahl", bio: "Moderator i Fælleshaven.", place: null, verified: false, cover: false },
};
const blocked = new Set<number>();
/** The links on a profile (OSO-1290): a titled one, a site the app has a mark for, a bare one. */
const LINKS: Record<number, { url: string; label: string | null }[]> = {
  1: [{ url: "https://haveudvalget.dk/", label: "Haveudvalgets side" }],
  4: [
    { url: "https://maja-lund.dk/brod/", label: null },
    { url: "https://www.linkedin.com/in/maja-lund", label: "Mit CV" },
    { url: "https://github.com/majalund", label: null },
  ],
};

function profile(id: number): UserProfile | null {
  const p = PEOPLE[id];
  if (!p) return null;
  const own = id === FIXTURE_ME.id;
  const byBlock = blocked.has(id);
  const groups = allGroups();
  const shared = ROLES[id].map(([slug, role]) => {
    const g = groups.find((x) => x.slug === slug)!;
    return { id: g.id, slug, name: g.name, role, coverImageUrl: g.coverImageUrl };
  });
  return {
    id: eid<"user">(id),
    name: [p.first, p.last].filter(Boolean).join(" ") || `Bruger ${id}`,
    firstName: p.first || null,
    lastName: p.last || null,
    avatar: av(p.first.toLowerCase() || String(id)),
    // Anna's is a plant photo (Picsum id 106, flowers against the sky): her profile is in the store screenshots.
    coverUrl: p.cover ? (id === 2 ? "https://picsum.photos/id/106/1600/500" : `https://picsum.photos/seed/profil-${id}/1600/500`) : null,
    bioText: p.bio,
    baseLocation: p.place,
    links: LINKS[id] ?? [],
    createdAt: new Date(Date.now() - 86_400_000 * 400).toISOString(),
    mitIdVerifiedAt: p.verified ? new Date(Date.now() - 86_400_000 * 60).toISOString() : null,
    thetaVerifiedAt: null,
    postCount: 12,
    commentCount: 40,
    groups: shared,
    hasMoreGroups: false,
    groupCount: shared.length,
    membershipInGroup: null,
    affiliation: null,
    can: { edit: own, message: !own && !byBlock, block: !own && !byBlock, unblock: byBlock },
    isBot: false,
  };
}

export function handleProfileRequest({ method, path, query, body }: ApiRequest): ApiResponse | null {
  const b = (body ?? {}) as Record<string, unknown>;
  let m: RegExpMatchArray | null;
  if (method === "GET" && path === "/groups") return listGroups(query);
  // Nærmest (OSO-1346): the app sends no position yet, so the profile area's answer, approximate.
  if (method === "GET" && path === "/groups/near") {
    const [c, a, b] = EXTRAS;
    return ok({ origin: { point: { lat: 55.69, lng: 12.55 }, approximate: true }, near: [{ group: a, distanceM: 2340 }, { group: b, distanceM: 4120 }], inYourArea: [c] });
  }
  if (method === "PUT" && path === "/me/group-order") {
    personalOrder = (b.groupIds as number[]) ?? null;
    return ok(null);
  }
  // Accepter / Afvis on an invitation to one of these (OSO-1511): in, or the row gone (declined).
  if ((method === "PUT" || method === "DELETE") && (m = path.match(/^\/groups\/([^/]+)\/membership$/))) {
    const g = EXTRAS.find((x) => x.slug === decodeURIComponent(m![1]));
    if (g) {
      g.viewerMembership = method === "PUT" ? MEMBER : null;
      g.can = { ...postGroup(method === "PUT" ? "cykelvaerkstedet" : "groenne-gaardlaug").can };
      return method === "PUT" ? ok(null) : { status: 204, body: null };
    }
  }
  if (method === "GET" && (m = path.match(/^\/groups\/([^/]+)$/))) {
    const g = EXTRAS.find((x) => x.slug === decodeURIComponent(m![1]));
    return g ? ok(g) : null;
  }
  if (method === "GET" && (m = path.match(/^\/users\/(\d+)$/))) {
    const p = profile(+m[1]);
    return p ? ok(p) : { status: 404, body: { title: "Ikke fundet" } };
  }
  if (method === "PATCH" && path === "/me") {
    const me = PEOPLE[FIXTURE_ME.id];
    if ("firstName" in b) me.first = (b.firstName as string | null) ?? "";
    if ("lastName" in b) me.last = (b.lastName as string | null) ?? "";
    if ("bioText" in b) me.bio = (b.bioText as string | null) || null;
    if ("baseLocation" in b) me.place = b.baseLocation as string | null;
    // As the server stores them: a bare host gets https://.
    if (Array.isArray(b.links)) {
      LINKS[FIXTURE_ME.id] = (b.links as { url: string; label?: string | null }[]).map((l) => ({
        url: new URL(/^https?:\/\//i.test(l.url) ? l.url : `https://${l.url}`).href,
        label: l.label ?? null,
      }));
    }
    return ok({ ...FIXTURE_ME, name: profile(FIXTURE_ME.id)!.name });
  }
  // The welcome screen (OSO-974), at /velkommen: Anna's link recommends a
  // public group to join, a private one with questions, and one you are in.
  if (method === "GET" && path === "/me/welcome") {
    const rec = (g: Group) => ({ id: g.id, slug: g.slug, name: g.name, privacyLevel: g.privacyLevel, coverImageUrl: g.coverImageUrl });
    return ok({
      inviter: { name: "Anna Holm", avatar: av("anna") },
      groups: ["groenne-gaardlaug", "lastcykellauget", "cykelvaerkstedet"].map((slug) => rec(postGroup(slug))),
    });
  }
  if (method === "POST" && path === "/me/welcome/seen") return { status: 204, body: null };
  // "Inviter til Theta" (OSO-975): Jakob's own links, as the server keeps them.
  // A copy: the query cache must not hold the array a DELETE splices.
  if (method === "GET" && path === "/me/invite-links") return ok([...inviteLinks]);
  if (method === "POST" && path === "/me/invite-links") {
    const ids = (b.groupIds as number[] | undefined) ?? [];
    const mine = allGroups().filter((g) => g.viewerMembership?.status === "active");
    if (ids.some((id) => !mine.some((g) => g.id === id))) {
      return { status: 422, body: { error: { code: "validation_failed", message: "Du kan kun anbefale grupper, du selv er med i." } } };
    }
    const link = newInviteLink(typeof b.label === "string" && b.label.trim() ? b.label.trim() : null, ids, 0, 0, b.notifySignups !== false);
    inviteLinks.unshift(link);
    return { status: 201, body: { data: link, meta: {} } };
  }
  const one = path.match(/^\/me\/invite-links\/(\d+)(\/link)?$/);
  if (one) {
    const at = inviteLinks.findIndex((l) => l.id === +one[1]);
    if (at < 0) return { status: 404, body: { error: { code: "not_found", message: "Ikke fundet" } } };
    if (method === "POST" && one[2]) return ok({ url: `https://app.theta.dk/invitationer/personlig/fixture-${one[1]}` });
    if (method === "PATCH" && !one[2]) {
      inviteLinks[at] = { ...inviteLinks[at], notifySignups: b.notifySignups === true };
      return ok(inviteLinks[at]);
    }
    if (method === "DELETE" && !one[2]) {
      inviteLinks.splice(at, 1);
      return { status: 204, body: null };
    }
  }
  // OSO-1577: how Jakob is verified, his request for the meeting, and what is kept for him.
  if (method === "GET" && path === "/me/verification") {
    const mitid = PEOPLE[FIXTURE_ME.id].verified;
    return ok({
      ...FIXTURE_ME.verification,
      isVerified: mitid,
      method: mitid ? "mitid" : null,
      mitIdVerifiedAt: mitid ? new Date().toISOString() : null,
      thetaVerifiedAt: null,
      request: meetingRequest,
      heldJoins: [...held],
      heldGroupCreations: [],
    });
  }
  if (method === "POST" && path === "/me/verification-request") {
    if (meetingRequest) return problem(409, "conflict", "Du har allerede sendt en anmodning.");
    // As the server: a CPR number never goes in the reason.
    if (/\b\d{6}[- ]?\d{4}\b/.test(String((body as { reason?: unknown } | null)?.reason ?? "")))
      return problem(422, "validationFailed", "Skriv ikke dit CPR-nummer her. Vi ser det først i mødet, og det bliver ikke gemt.");
    meetingRequest = { id: 1 as EntityId<"verificationRequest">, reason: String((body as { reason?: unknown } | null)?.reason ?? ""), createdAt: new Date().toISOString() };
    return { status: 201, body: { data: meetingRequest, meta: {} } };
  }
  if (method === "DELETE" && /^\/me\/held-group-creations\/\d+$/.test(path)) return { status: 204, body: null };
  if (method === "POST" && path === "/me/verification/complete-held") return ok({ joins: [], createdGroups: [] });
  // MitID (OSO-846): src/settings/mitid.ts skips the browser in fixture mode, so any code "verifies".
  if (method === "POST" && path === "/me/identity-verification/app-flow") {
    return ok({ authorizeUrl: "https://theta-test.idura.broker/oauth2/authorize", state: "app.fixture.x" });
  }
  if (method === "POST" && path === "/me/identity-verification/app-flow/complete") {
    PEOPLE[FIXTURE_ME.id].verified = true;
    return ok({ verifiedAt: new Date().toISOString(), completed: { joins: held.splice(0).map((h) => ({ group: h.group, status: "active" })), createdGroups: [] } });
  }
  if (method === "POST" && path === "/me/identity-verification/takeover") {
    PEOPLE[FIXTURE_ME.id].verified = true;
    return ok({ verifiedAt: new Date().toISOString(), completed: { joins: [], createdGroups: [] } });
  }
  if ((m = path.match(/^\/me\/blocks\/(\d+)$/))) {
    if (method === "PUT") blocked.add(+m[1]);
    if (method === "DELETE") blocked.delete(+m[1]);
    return method === "DELETE" ? { status: 204, body: null } : ok({ user: profile(+m[1]), createdAt: new Date().toISOString() });
  }
  // Giv feedback: the server's two answers worth seeing — the receipt, and `bodyEmpty`.
  if (method === "POST" && path === "/feedback") {
    const message = typeof b.message === "string" ? b.message.trim() || null : null;
    const imageUploadIds = (b.imageUploadIds as number[] | undefined) ?? [];
    const voiceUploadId = (b.voiceUploadId as number | undefined) ?? null;
    if (!message && !imageUploadIds.length && !voiceUploadId) return { status: 422, body: { error: { code: "bodyEmpty", message: "bodyEmpty" } } };
    return { status: 201, body: { data: { id: 1, createdAt: new Date().toISOString(), message, imageUploadIds, voiceUploadId }, meta: {} } };
  }
  return null;
}
