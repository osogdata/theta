import { PEOPLE_PAGE, PEOPLE_PER_DAY } from "../src/modules/users/people-allowance.ts";
import { readFile } from "node:fs/promises";
import type { FastifyInstance } from "fastify";
import { serializerCompiler, validatorCompiler } from "fastify-type-provider-zod";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { installClientHeaderGuard } from "../src/http/client-header.ts";
import { installRouteGuard } from "../src/http/define-route.ts";
import { withData } from "../src/data/context.ts";
import { usersRepo } from "../src/data/index.ts";
import { installProblemHandler } from "../src/http/problems.ts";
import { userRoutes } from "../src/routes/v1/users.ts";
import { buildServer } from "../src/server.ts";
import {
  admin,
  closeFactories,
  createGroup,
  createMembership,
  createPost,
  createUser,
  uniq,
  type SeededGroup,
  type SeededUser,
} from "./factories.ts";
import { signIn } from "./groups-factories.ts";

/**
 * USERS AND PROFILES — spec §2.2
 *
 * Seven operations, and three things this file exists to pin that the group
 * slice's matrix does not already cover:
 *
 *  1. `GET /users` IS SCOPED IN THE HANDLER, not by the visibility guard. The
 *     group arrives as `?inGroup=` and `installRouteGuard` refuses a `group`
 *     rule on a URL with no `:ref`, so the content rule is applied by hand —
 *     which is exactly the unprefixed shape PR #107 leaked through. The
 *     negative matrix is therefore written out per principal against public /
 *     private / secret, explicitly, for this one route.
 *
 *  2. DS13 IS AN EXCLUSION FROM SEARCH AND NOT FROM EXISTENCE. A staged invite
 *     placeholder and a deactivated account are absent from `GET /users` and
 *     still resolve at `GET /users/{id}`. Both halves are asserted, because
 *     the difference between "not suggestible" and "not knowable" is the kind
 *     of thing that gets silently unified by a later refactor.
 *
 *  3. D11 CORRESPONDENCE, in both directions, for every capability on
 *     `UserProfile`: a `can` that says true means the route succeeds, and one
 *     that says false means it refuses. That is the whole point of shipping a
 *     `can` block instead of letting the client recompute the rule.
 *
 * WHY THIS FILE REGISTERS THE ROUTES ITSELF
 * `src/routes/v1/index.ts` is owned by the orchestrator and this domain does
 * not edit it (the two-line diff is in the handover). `buildServer()` returns
 * the app BEFORE `ready()`, so the suite registers `userRoutes` into a scope
 * that installs exactly what `apiV1Routes` installs — the Zod compilers, the
 * problem handler, the boot-time route guard and the client-header guard — and
 * every request below therefore goes through the real envelope, the real
 * serializer and the real error shape. When the registration lands in
 * `index.ts`, delete this block and nothing else in the file changes.
 */
async function buildAppWithUserRoutes(): Promise<FastifyInstance> {
  const app = await buildServer();
  if (!(await registeredInIndex())) {
    await app.register(
      async (scope) => {
        scope.setValidatorCompiler(validatorCompiler);
        scope.setSerializerCompiler(serializerCompiler);
        /**
         * `installProblemHandler` installs an error handler AND a not-found
         * handler, and Fastify permits exactly one not-found handler per
         * prefix — the real `/api/v1` scope already registered it. Shadow the
         * setter for this one call so only the error handler lands. Nothing is
         * lost: an unrouted `/api/v1` path is still answered by the primary
         * scope's handler, which is the identical function.
         */
        const shim = scope as unknown as { setNotFoundHandler: unknown };
        const original = shim.setNotFoundHandler;
        shim.setNotFoundHandler = () => scope;
        installProblemHandler(scope);
        shim.setNotFoundHandler = original;

        installRouteGuard(scope);
        installClientHeaderGuard(scope);
        await scope.register(userRoutes);
      },
      { prefix: "/api/v1" },
    );
  }
  await app.ready();
  return app;
}

/**
 * Has the orchestrator applied the two-line registration yet? If so this file
 * changes nothing and drives the real composition; if not, the scope above
 * stands in. Read from the source rather than from the router, because
 * registration has to happen before `ready()` and the router does not exist
 * until after it.
 */
async function registeredInIndex(): Promise<boolean> {
  const source = await readFile(
    new URL("../src/routes/v1/index.ts", import.meta.url),
    "utf8",
  );
  return source.includes("userRoutes");
}

let app: FastifyInstance;

/** The viewer most requests are made as. */
let me: SeededUser;
/** Shares `publicG` and `privateG` with `me`: messageable, searchable. */
let peer: SeededUser;
/** Shares nothing with `me`. */
let stranger: SeededUser;
let siteAdmin: SeededUser;
/** DS13's three exclusions, all three active members of `publicG`. */
let stagedUser: SeededUser;
let inactiveUser: SeededUser;
let deletedUser: SeededUser;

let publicG: SeededGroup;
let privateG: SeededGroup;
let secretG: SeededGroup;
/** A sub-group of `parentG`, for the affiliation chip. */
let parentG: SeededGroup;
let childG: SeededGroup;
/** Isolated, so the ranking fixtures cannot be polluted by anyone else. */
let rankG: SeededGroup;
let rankName: SeededUser;
let rankUser: SeededUser;
let rankSub: SeededUser;
/** Non-ACTIVE memberships of `privateG` — PR #107 / visibility.ts item 2. */
let pendingUser: SeededUser;
let bannedUser: SeededUser;
/** Twenty-six groups shared with `capViewer`, so the embedded array's cap is exceeded. */
let capUser: SeededUser;
let capViewer: SeededUser;
let capGroups: SeededGroup[];
/** Two people whose ONLY shared group is soft-deleted. */
let dmA: SeededUser;
let dmB: SeededUser;
let deletedG: SeededGroup;

const cookies: Record<string, string> = {};
const MISSING_ID = 987_654_321;
const CLIENT = { "x-theta-client": "theta-test/1.0" };

beforeAll(async () => {
  app = await buildAppWithUserRoutes();

  me = await createUser({ name: "Anna Andersen" });
  peer = await createUser({ name: "Bo Bendtsen" });
  stranger = await createUser({ name: "Carl Carlsen" });
  siteAdmin = await createUser({ name: "Site Admin", admin: true });
  stagedUser = await createUser({ name: "Staged Placeholder", staged: true });
  inactiveUser = await createUser({ name: "Inactive Konto", active: false });
  deletedUser = await createUser({ name: "Slettet Konto", deletedAt: new Date() });

  publicG = await createGroup({ privacyLevel: "public_group", slug: uniq("aaben") });
  privateG = await createGroup({ privacyLevel: "private_group", slug: uniq("privat") });
  secretG = await createGroup({ privacyLevel: "secret_group", slug: uniq("hemmelig") });
  parentG = await createGroup({ privacyLevel: "public_group", slug: uniq("forael") });
  childG = await createGroup({
    privacyLevel: "public_group",
    slug: uniq("barn"),
    parentId: parentG.id,
  });
  rankG = await createGroup({ privacyLevel: "public_group", slug: uniq("rang") });

  for (const user of [me, peer, stagedUser, inactiveUser, deletedUser]) {
    await createMembership(user.id, publicG.id);
  }
  await createMembership(me.id, privateG.id);
  await createMembership(peer.id, privateG.id, { role: "moderator" });
  await createMembership(stranger.id, secretG.id);
  // `peer` administers the PARENT and is a plain member of the CHILD, which is
  // exactly the shape the affiliation chip is drawn from.
  await createMembership(peer.id, parentG.id, { role: "admin" });
  await createMembership(peer.id, childG.id);
  await createMembership(me.id, childG.id);

  /**
   * The relevance tiers, in a group of their own. `?q=kat` must order them
   * the name's start, then a later word's start (OSO-2363: no match inside a
   * word any more). The handle tier went with the column (O-22), and
   * next-app/lib/peopleMatch.ts re-implements the same tiers client-side, so
   * the two must not disagree.
   *
   * `rankUser` matches NEITHER tier and is the control: they were the account
   * whose HANDLE started with the term, which is now no match at all.
   */
  rankName = await createUser({ name: "Katrine Nielsen" });
  rankUser = await createUser({ name: "Ove Olsen" });
  rankSub = await createUser({ name: "Mikkel Katzen" });
  for (const user of [rankName, rankUser, rankSub]) {
    await createMembership(user.id, rankG.id);
  }
  // Only those who run a group page it.
  await createMembership(me.id, rankG.id, { role: "moderator" });

  // `peer` writes one root + one comment in PUBLIC and one root in PRIVATE, so
  // the profile counts differ per viewer (A7).
  const root = await createPost({
    groupId: publicG.id,
    authorId: peer.id,
    bodyRaw: "Offentligt opslag",
  });
  await createPost({
    groupId: publicG.id,
    authorId: peer.id,
    bodyRaw: "Kommentar",
    parentId: root,
  });
  await createPost({
    groupId: privateG.id,
    authorId: peer.id,
    bodyRaw: "Privat opslag",
  });

  /**
   * NON-ACTIVE MEMBERSHIPS. `contentRuleAllows` requires `status = 'active'`,
   * and src/db/visibility.ts names the case: "a pending applicant seeing the
   * group's posts while awaiting approval is a leak, not a feature".
   */
  pendingUser = await createUser({ name: "Afventer Optagelse" });
  bannedUser = await createUser({ name: "Bortvist" });
  await createMembership(pendingUser.id, privateG.id, { status: "pending" });
  await createMembership(bannedUser.id, privateG.id, { status: "banned" });
  // `pendingUser` also holds a PENDING membership of a group `me` is in, so
  // `?messageableBy=me` has a non-active shared row to reject.
  await createMembership(pendingUser.id, publicG.id, { status: "pending" });

  /**
   * MORE VISIBLE GROUPS THAN `PROFILE_GROUP_LIMIT`. The names are padded so
   * `listProfileGroups`' `ORDER BY groups.name` puts `capGroups[25]` last —
   * the group that falls off the truncated array is the one the hover card is
   * opened from.
   */
  capUser = await createUser({ name: "Mange Grupper" });
  capViewer = await createUser({ name: "Mange Faelles" });
  capGroups = [];
  for (let i = 0; i < 26; i += 1) {
    const slug = `kap-${String(i).padStart(2, "0")}-${uniq("g")}`;
    const group = await createGroup({ privacyLevel: "public_group", slug, name: slug });
    capGroups.push(group);
    await createMembership(capUser.id, group.id, {
      role: i === 25 ? "moderator" : "member",
    });
    await createMembership(capViewer.id, group.id);
  }

  /**
   * THE SHARED-GROUP RULE'S ONE DISAGREEMENT: a group whose memberships are
   * untouched and still active, whose `groups.deleted_at` is set.
   */
  dmA = await createUser({ name: "Dm En" });
  dmB = await createUser({ name: "Dm To" });
  deletedG = await createGroup({ privacyLevel: "public_group", slug: uniq("slettet") });
  await createMembership(dmA.id, deletedG.id);
  await createMembership(dmB.id, deletedG.id);
  await admin`UPDATE groups SET deleted_at = now() WHERE id = ${deletedG.id}`;

  for (const user of [me, peer, stranger, siteAdmin, dmA, dmB, capUser, capViewer, pendingUser, bannedUser]) {
    cookies[user.id] = await signIn(user.id);
  }
});

afterAll(async () => {
  await app.close();
  await closeFactories();
});

const get = (url: string, user?: SeededUser) =>
  app.inject({
    method: "GET",
    url,
    ...(user ? { headers: { cookie: cookies[user.id]! } } : {}),
  });

const send = (
  method: "POST" | "PATCH" | "PUT" | "DELETE",
  url: string,
  user: SeededUser | null,
  payload?: Record<string, unknown>,
) =>
  app.inject({
    method,
    url,
    headers: {
      ...(user ? { cookie: cookies[user.id]! } : {}),
      ...CLIENT,
    },
    ...(payload === undefined ? {} : { payload: payload as object }),
  });

/** "Hvem kan skrive til dig" (OSO-1341), written as the person would through `PATCH /me`. */
const setDmSharedGroupsOnly = async (userId: number, only: boolean) => {
  const res = await app.inject({
    method: "PATCH",
    url: "/api/v1/me",
    headers: { cookie: cookies[userId]!, ...CLIENT },
    payload: { dmSharedGroupsOnly: only },
  });
  expect(res.statusCode).toBe(200);
  expect(res.json().data.dmSharedGroupsOnly).toBe(only);
};

/** Byte-identical but for the request id, which is per request by design. */
const strip = (body: string) => body.replace(/"requestId":"[^"]*"/, '"requestId":"*"');

const ids = (res: { json: <T = unknown>() => T }) =>
  res.json<{ data: { id: number }[] }>().data.map((u) => u.id);

async function createOwnedUpload(
  userId: number | null,
  scope: { type?: string; id?: number | null } = {},
): Promise<number> {
  const filename = `${uniq("photo")}.jpg`;
  const rows = await admin<{ id: number }[]>`
    INSERT INTO uploads (sha1, original_filename, url, extension, filesize,
                         width, height, user_id, scope_type, scope_id)
    VALUES (${uniq("sha")}, ${filename}, ${`/uploads/${filename}`}, 'jpg', 1234,
            800, 600, ${userId}, ${scope.type ?? "legacy"}, ${scope.id ?? null})
    RETURNING id`;
  const id = rows[0]?.id;
  if (id == null) throw new Error("upload insert returned no row");
  return Number(id);
}

/** A live 1:1 thread between two people, both seated and accepted. */
async function createDirectConversation(a: number, b: number): Promise<number> {
  const rows = await admin<{ id: number }[]>`
    INSERT INTO conversations DEFAULT VALUES RETURNING id`;
  const id = rows[0]?.id;
  if (id == null) throw new Error("conversation insert returned no row");
  for (const userId of [a, b]) {
    await admin`
      INSERT INTO conversation_participants (conversation_id, user_id, state)
      VALUES (${Number(id)}, ${userId}, 'accepted')`;
  }
  return Number(id);
}

/** A message by `authorId` in conversation `id` (empty body: the sealed-text check allows it). */
const writeIn = async (id: number, authorId: number, kind: "regular" | "system" = "regular") => {
  await admin`
    INSERT INTO messages (conversation_id, seq, author_id, kind, body_raw, body_html)
    VALUES (${id}, (SELECT coalesce(max(seq), 0) + 1 FROM messages WHERE conversation_id = ${id}),
            ${authorId}, ${kind}, '', '')`;
};

const participantState = async (conversationId: number, userId: number) => {
  const rows = await admin<{ state: string }[]>`
    SELECT state FROM conversation_participants
     WHERE conversation_id = ${conversationId} AND user_id = ${userId}`;
  return rows[0]?.state ?? null;
};

const blockRows = async (userId: number) => {
  const rows = await admin<{ blocked_user_id: number }[]>`
    SELECT blocked_user_id FROM dm_blocks WHERE user_id = ${userId}
     ORDER BY created_at DESC, id DESC`;
  return rows.map((r) => Number(r.blocked_user_id));
};

const clearBlocks = async (userId: number) => {
  await admin`DELETE FROM dm_blocks WHERE user_id = ${userId}`;
};

/**
 * GET /users — one search, scoped, ranked and paged (#121/#122/#101)
 */
describe("GET /api/v1/users", () => {
  it("refuses an anonymous caller with 401, not an empty list", async () => {
    const res = await get(`/api/v1/users?inGroup=${publicG.slug}`);
    expect(res.statusCode).toBe(401);
    expect(res.json().error.code).toBe("unauthenticated");
  });

  it("refuses an unscoped list with 400 scopeRequired (§1.4)", async () => {
    const res = await get("/api/v1/users", me);
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe("scopeRequired");

    // `?q=` alone is a FILTER, not a scope: "everybody named Bo that this
    // viewer may see" is still a list of everything.
    const withQ = await get("/api/v1/users?q=bo", me);
    expect(withQ.statusCode).toBe(400);
    expect(withQ.json().error.code).toBe("scopeRequired");
  });

  it("refuses an unknown query parameter rather than ignoring it (§1.4)", async () => {
    const res = await get(`/api/v1/users?inGroup=${publicG.slug}&qq=bo`, me);
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe("unknownParameter");
  });

  it("scopes to a group's active members and excludes DS13's three", async () => {
    const res = await get(`/api/v1/users?inGroup=${publicG.slug}&limit=50`, me);
    expect(res.statusCode).toBe(200);
    const found = ids(res);

    expect(found).toContain(me.id);
    expect(found).toContain(peer.id);
    // Staged invite placeholder, deactivated account, soft-deleted account.
    expect(found).not.toContain(stagedUser.id);
    expect(found).not.toContain(inactiveUser.id);
    expect(found).not.toContain(deletedUser.id);
  });

  it("carries a UserSummary and nothing wider — no email, no admin flag, no username", async () => {
    const res = await get(`/api/v1/users?inGroup=${publicG.slug}&limit=50`, me);
    const row = res.json<{ data: Record<string, unknown>[] }>().data[0]!;
    // O-21 took `username` off the wire and O-22 deleted the column, so there
    // is nothing to leak and nothing to search: `{id, name, avatar, isBot}` is
    // the whole of a person here — plus `sharedGroups` (OSO-1232), which is
    // about the viewer and the person, and `null` in this scope, and
    // `isContact` (OSO-2339), the viewer's own relation.
    expect(Object.keys(row).sort()).toEqual(["avatar", "id", "isBot", "isContact", "name", "nameVerified", "sharedGroups"]);
    expect(row.sharedGroups).toBeNull();
    expect(Object.keys(row.avatar as object).sort()).toEqual([
      "large",
      "medium",
      "small",
    ]);
  });

  /**
   * A TEST STOOD HERE: "does NOT search the handle any more"
   *
   * It seeded an account whose handle began with the search term and asserted
   * that `?q=<handle>` returned nothing. O-22 dropped `users.username`
   * (drizzle/0023), so the fixture it needed cannot be built and the assertion
   * degenerates to "a term nobody's NAME contains matches nobody" — which the
   * ranking test below already covers with `rankUser`.
   *
   * What the deleted test really pinned is now pinned one layer down, where it
   * cannot be argued with: `test/api-v1-auth.test.ts` asserts the column does
   * not exist.
   */

  it("addresses the group by id or by slug, identically (D8)", async () => {
    const bySlug = await get(`/api/v1/users?inGroup=${publicG.slug}&limit=50`, me);
    const byId = await get(`/api/v1/users?inGroup=${publicG.id}&limit=50`, me);
    expect(ids(byId)).toEqual(ids(bySlug));
  });

  it("honours a cursor minted against the OTHER form of the same ref", async () => {
    // The fingerprint is built from the RESOLVED group id, so a cursor from
    // `?inGroup=<slug>` is not a different filter set from `?inGroup=<id>`.
    const first = await get(`/api/v1/users?inGroup=${rankG.slug}&limit=1`, me);
    const cursor = first.json<{ page: { nextCursor: string } }>().page.nextCursor;
    const next = await get(
      `/api/v1/users?inGroup=${rankG.id}&limit=1&cursor=${encodeURIComponent(cursor)}`,
      me,
    );
    expect(next.statusCode).toBe(200);
    expect(ids(next)[0]).not.toBe(ids(first)[0]);
  });

  it("ranks the start of the name above the start of a later word, and nothing else (O-22)", async () => {
    // The handle tier went with the column (O-22). `rankUser` is named "Ove
    // Olsen" and matches neither tier, so they are simply absent.
    const res = await get(`/api/v1/users?inGroup=${rankG.slug}&q=kat`, me);
    expect(res.statusCode).toBe(200);
    expect(ids(res)).toEqual([rankName.id, rankSub.id]);
  });

  it("ranks the start of a LATER name, and finds nothing inside one (OSO-2363)", async () => {
    const group = await createGroup();
    const [inside, later, first] = [
      await createUser({ name: "Bozand Quist" }),
      await createUser({ name: "Zita Zandersen" }),
      await createUser({ name: "Zandra Quist" }),
    ];
    for (const u of [me, inside, later, first]) await createMembership(u.id, group.id);
    const res = await get(`/api/v1/users?inGroup=${group.slug}&q=zan&limit=2`, me);
    expect(ids(res)).toEqual([first.id, later.id]);
    const strangers = await get(`/api/v1/users?messageableBy=me&q=zan&inGroup=${group.slug}`, me);
    // "Bozand": "zan" is inside the word, not the start of one.
    expect(ids(strangers)).toEqual([first.id, later.id]);
  });

  /**
   * OSO-2363 (Kontakter R15): each typed word the start of any word of the
   * name, in any order, ø/o/oe, æ/ae and å/aa as one letter, no typo
   * tolerance. The same matcher as the web's and the app's
   * (next-app/lib/peopleMatch.ts), which show your contacts by it before
   * this answers. `Z` is a word nobody else in the suite carries.
   */
  describe("word by word, with Danish letters folded (OSO-2363)", () => {
    const Z = uniq("qvist").replace(/[^a-z0-9]/gi, "");
    let viewer: SeededUser;
    let niels: SeededUser;
    let aase: SeededUser;
    let lisa: SeededUser;
    let wordG: SeededGroup;
    const found = async (url: string) => ids(await get(url, viewer));

    beforeAll(async () => {
      viewer = await createUser({ name: `Anders ${Z}` });
      niels = await createUser({ name: `Niels Ørbæk-${Z}` });
      aase = await createUser({ name: `Åse ${Z}sen` });
      lisa = await createUser({ name: `Lisa ${Z}` });
      cookies[viewer.id] = await signIn(viewer.id);
      wordG = await createGroup({ privacyLevel: "private_group", name: uniq("ord") });
      for (const u of [viewer, niels, aase, lisa]) await createMembership(u.id, wordG.id);
    });

    it("matches the start of any word, in any order, and never inside one", async () => {
      const scopes = [`/api/v1/users?inGroup=${wordG.slug}`, "/api/v1/users?messageableBy=me"];
      for (const scope of scopes) {
        expect(await found(`${scope}&q=${Z}%20niels`)).toEqual([niels.id]);
        expect(await found(`${scope}&q=ni%20${Z}`)).toEqual([niels.id]);
        expect(await found(`${scope}&q=${Z}s`)).toEqual([aase.id]);
        expect(await found(`${scope}&q=isa%20${Z}`)).toEqual([]);
        // No typo tolerance.
        expect(await found(`${scope}&q=nils%20${Z}`)).toEqual([]);
      }
    });

    it("finds strangers only from a word of two letters as folded, and nobody from a word that folds to nothing", async () => {
      // Niels is a stranger outside the group: the messageable scope finds him by name alone.
      const outsider = await createUser({ name: `J${Z} Udenfor` });
      for (const q of [`j.`, `j'`]) {
        expect(await found(`/api/v1/users?messageableBy=me&q=${encodeURIComponent(q)}`)).not.toContain(outsider.id);
      }
      expect(await found(`/api/v1/users?messageableBy=me&q=${encodeURIComponent(`j${Z}`)}`)).toContain(outsider.id);
      expect(await found(`/api/v1/users?inGroup=${wordG.slug}&q=${encodeURIComponent("\u0301")}`)).toEqual([]);
      expect(await found(`/api/v1/users?inGroup=${wordG.slug}&q=${encodeURIComponent(`\u0301 ${Z}s`)}`)).toEqual([aase.id]);
    });

    it("folds ø/o/oe, æ/ae and å/aa, and accents, on both sides", async () => {
      for (const q of ["orbaek", "oerbaek", "ørbæk", "ØRBÆK", "orb"]) {
        expect([q, await found(`/api/v1/users?messageableBy=me&q=${encodeURIComponent(`${q} ${Z}`)}`)]).toEqual([q, [niels.id]]);
      }
      // The last is "åse" decomposed: an a and a combining ring.
      for (const q of ["aase", "åse", "a\u030ase"]) {
        expect(await found(`/api/v1/users?inGroup=${wordG.slug}&q=${encodeURIComponent(`${q} ${Z}`)}`)).toEqual([aase.id]);
      }
      // "ase" is not "åse": å is aa, not a.
      expect(await found(`/api/v1/users?inGroup=${wordG.slug}&q=ase%20${Z}`)).toEqual([]);
    });

    it("ranks your contacts first among a group's members once a name is typed", async () => {
      // Niels sorts last by name (the group's listing has the viewer too): first only as a contact.
      expect((await found(`/api/v1/users?inGroup=${wordG.slug}&q=${Z}`)).at(-1)).toBe(niels.id);
      const [a, b] = viewer.id < niels.id ? [viewer.id, niels.id] : [niels.id, viewer.id];
      await admin`INSERT INTO contacts (user_a_id, user_b_id) VALUES (${a}, ${b})`;
      try {
        const rows = await found(`/api/v1/users?inGroup=${wordG.slug}&q=${Z}`);
        expect(rows[0]).toBe(niels.id);
        expect(new Set(rows)).toEqual(new Set([viewer.id, lisa.id, niels.id, aase.id]));
      } finally {
        await admin`DELETE FROM contacts WHERE user_a_id = ${a} AND user_b_id = ${b}`;
      }
    });

    it("keeps the folded name in step with the name", async () => {
      await admin`UPDATE users SET last_name = ${`Østergård ${Z}`} WHERE id = ${aase.id}`;
      try {
        expect(await found(`/api/v1/users?inGroup=${wordG.slug}&q=ostergaard%20${Z}`)).toEqual([aase.id]);
        expect(await found(`/api/v1/users?inGroup=${wordG.slug}&q=${Z}s`)).toEqual([]);
        // Nothing but the trigger writes it.
        await admin`UPDATE users SET name_fold = ' nobody' WHERE id = ${aase.id}`;
        const [row] = await admin<{ name_fold: string }[]>`SELECT name_fold FROM users WHERE id = ${aase.id}`;
        expect(row!.name_fold).toBe(` aase ostergaard ${Z.toLowerCase()}`);
      } finally {
        await admin`UPDATE users SET last_name = ${`${Z}sen`} WHERE id = ${aase.id}`;
      }
    });
  });

  it("pages the ranked order without repeating or skipping a tier", async () => {
    const seen: number[] = [];
    let cursor: string | null = null;
    for (let i = 0; i < 2; i += 1) {
      const url =
        `/api/v1/users?inGroup=${rankG.slug}&q=kat&limit=1` +
        (cursor ? `&cursor=${encodeURIComponent(cursor)}` : "");
      const res: Awaited<ReturnType<typeof get>> = await get(url, me);
      expect(res.statusCode).toBe(200);
      seen.push(...ids(res));
      cursor = res.json<{ page: { nextCursor: string | null } }>().page.nextCursor;
    }
    expect(seen).toEqual([rankName.id, rankSub.id]);
    // `hasMore` is honest: the second page was the last one.
    expect(cursor).toBeNull();
  });

  it("refuses a cursor presented against a different filter set (§1.3)", async () => {
    const first = await get(`/api/v1/users?inGroup=${rankG.slug}&q=kat&limit=1`, me);
    const cursor = first.json<{ page: { nextCursor: string } }>().page.nextCursor;
    const res = await get(
      `/api/v1/users?inGroup=${rankG.slug}&q=ove&limit=1&cursor=${encodeURIComponent(cursor)}`,
      me,
    );
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe("cursorMismatch");
  });

  it("?messageableBy=me is the shared-group rule, and excludes the viewer", async () => {
    const res = await get("/api/v1/users?messageableBy=me&limit=50", me);
    expect(res.statusCode).toBe(200);
    const found = ids(res);
    expect(found).toContain(peer.id);
    expect(found).not.toContain(me.id);
    expect(found).not.toContain(stranger.id);
  });

  /**
   * OSO-1576: `messageableBy=me` is `messagingVerdict`'s rule — strangers who
   * take messages from strangers are found by NAME (never in the empty list),
   * below the people one shares a group with.
   */
  describe("?messageableBy=me beyond shared groups (OSO-1576)", () => {
    let viewer: SeededUser;
    let revoked: SeededUser;
    let shared: SeededUser;
    let sharedSubstring: SeededUser;
    let open: SeededUser;
    let choosy: SeededUser;
    let bot: SeededUser;
    let reviewer: SeededUser;

    beforeAll(async () => {
      viewer = await createUser({ name: "Zork Viewer" });
      revoked = await createUser({ name: "Zork Spærret" });
      for (const u of [viewer, revoked]) cookies[u.id] = await signIn(u.id);
      shared = await createUser({ name: "Zork Alfa" });
      sharedSubstring = await createUser({ name: "Ole Zorksen" });
      open = await createUser({ name: "Zork Beta" });
      choosy = await createUser({ name: "Zork Gamma" });
      bot = await createUser({ name: "Zork Bot", isBot: true });
      reviewer = await createUser({ name: "Zork Anmelder" });
      const g = await createGroup({ privacyLevel: "private_group", name: uniq("zork") });
      for (const u of [viewer, shared, sharedSubstring]) await createMembership(u.id, g.id);
      // The barred sender shares a group of their own with two of them.
      const g2 = await createGroup({ privacyLevel: "private_group", name: uniq("zork-to") });
      for (const u of [revoked, shared, sharedSubstring]) await createMembership(u.id, g2.id);
      await admin`UPDATE users SET review_account = true WHERE id = ${reviewer.id}`;
      await admin`UPDATE users SET dm_strangers_revoked = true WHERE id = ${revoked.id}`;
      await admin`
        INSERT INTO user_profiles (user_id, dm_shared_groups_only) VALUES (${choosy.id}, true)
        ON CONFLICT (user_id) DO UPDATE SET dm_shared_groups_only = true`;
    });

    it("finds a stranger by name, under the people one shares a group with", async () => {
      const found = ids(await get("/api/v1/users?messageableBy=me&q=zork&limit=50", viewer));
      // Shared first (prefix, then substring), then strangers by name; the viewer left out,
      // and so are the choosy one, the bot and the review account.
      expect(found).toEqual([shared.id, sharedSubstring.id, open.id, revoked.id]);
    });

    it("offers exactly whom GET /users/{id}/messaging lets the viewer write to", async () => {
      for (const who of [viewer, revoked]) {
        const found = new Set(ids(await get("/api/v1/users?messageableBy=me&q=zork&limit=50", who)));
        for (const subject of [shared, sharedSubstring, open, choosy, bot, reviewer]) {
          const verdict = (await get(`/api/v1/users/${subject.id}/messaging`, who)).json<{
            data: { canMessage: boolean };
          }>().data;
          // The ids ride along so a failure says whom it was about.
          expect([who.id, subject.id, found.has(subject.id)]).toEqual([who.id, subject.id, verdict.canMessage]);
        }
      }
    });

    it("never lists a stranger without a term, nor with sharedGroupsOnly", async () => {
      const empty = ids(await get("/api/v1/users?messageableBy=me&limit=100", viewer));
      expect(empty).toContain(shared.id);
      expect(empty).not.toContain(open.id);
      const onlyShared = ids(await get("/api/v1/users?messageableBy=me&sharedGroupsOnly=true&q=zork&limit=50", viewer));
      expect(onlyShared).toEqual([shared.id, sharedSubstring.id]);
    });

    it("is one page: says there is more, gives no cursor, and refuses one", async () => {
      const first = await get("/api/v1/users?messageableBy=me&q=zork&limit=1", viewer);
      expect(ids(first)).toEqual([shared.id]);
      expect(first.json().page).toMatchObject({ hasMore: true, nextCursor: null });
      const paged = await get("/api/v1/users?messageableBy=me&q=zork&limit=1&cursor=x.y", viewer);
      expect(paged.statusCode).toBe(404);
    });

    it("finds a stranger from two letters, at the start of a name, and never from one", async () => {
      const one = ids(await get("/api/v1/users?messageableBy=me&q=z", viewer));
      expect(one).toContain(shared.id);
      expect(one).not.toContain(open.id);
      expect(ids(await get("/api/v1/users?messageableBy=me&q=zo", viewer))).toContain(open.id);
      // "Zork Beta": "or" is inside the name, "be" starts a later word of it.
      expect(ids(await get("/api/v1/users?messageableBy=me&q=or", viewer))).not.toContain(open.id);
      expect(ids(await get("/api/v1/users?messageableBy=me&q=be", viewer))).toContain(open.id);
    });
  });

  /**
   * `includeSelf=true` — "Ny besked", a note to yourself. The viewer is RANKED,
   * not prepended: the same tier and name order as anybody else, so a name
   * that sorts before theirs comes first.
   */
  it("?includeSelf=true ranks the viewer like anyone else; without it they are left out", async () => {
    const viewer = await createUser({ name: "Mette Holm" });
    cookies[viewer.id] = await signIn(viewer.id);
    const prefix = await createUser({ name: "Holm Hansen" });
    const before = await createUser({ name: "Lars Holm" });
    const after = await createUser({ name: "Ulla Holm" });
    const g = await createGroup({ privacyLevel: "public_group", slug: uniq("holm") });
    for (const user of [viewer, prefix, before, after]) {
      await createMembership(user.id, g.id);
    }

    const withSelf = await get("/api/v1/users?messageableBy=me&includeSelf=true&q=holm", viewer);
    expect(withSelf.statusCode).toBe(200);
    expect(ids(withSelf)).toEqual([prefix.id, before.id, viewer.id, after.id]);

    for (const url of [
      "/api/v1/users?messageableBy=me&q=holm",
      "/api/v1/users?messageableBy=me&includeSelf=false&q=holm",
    ]) {
      expect(ids(await get(url, viewer))).toEqual([prefix.id, before.id, after.id]);
    }
  });

  /**
   * OSO-1232: the picker's "Fælles: …" line. Only groups BOTH are active
   * members of (not the peer's other group, not a deleted one, not one the
   * peer only applied to), two named in the VIEWER's menu order, and the
   * total. `null` for the viewer themself and outside `messageableBy=me`.
   */
  it("?messageableBy=me names the groups the two share, in the viewer's menu order", async () => {
    const viewer = await createUser({ name: "Fælles Viewer" });
    const peerA = await createUser({ name: "Fælles Anna" });
    const peerB = await createUser({ name: "Fælles Bo" });
    cookies[viewer.id] = await signIn(viewer.id);
    const group = (n: string) => createGroup({ privacyLevel: "private_group", name: uniq(`faelles-${n}`) });
    const plain = await group("plain");
    const favourite = await group("fav");
    const placed = await group("placed");
    const peersOwn = await group("egen");
    const gone = await group("slettet");
    const applied = await group("ansoegt");
    for (const g of [plain, favourite, placed, gone, applied]) await createMembership(viewer.id, g.id);
    for (const g of [plain, favourite, placed, peersOwn, gone]) await createMembership(peerA.id, g.id);
    await createMembership(peerA.id, applied.id, { status: "pending" });
    await createMembership(peerB.id, plain.id);
    await admin`UPDATE groups SET deleted_at = now() WHERE id = ${gone.id}`;
    await admin`UPDATE memberships SET is_favourite = true WHERE user_id = ${viewer.id} AND group_id = ${favourite.id}`;
    await admin`UPDATE memberships SET menu_position = 1 WHERE user_id = ${viewer.id} AND group_id = ${placed.id}`;

    type Row = { id: number; sharedGroups: { groups: { id: number; name: string }[]; total: number } | null };
    const res = await get("/api/v1/users?messageableBy=me&includeSelf=true&q=f%C3%A6lles", viewer);
    expect(res.statusCode).toBe(200);
    const byId = new Map(res.json<{ data: Row[] }>().data.map((r) => [r.id, r.sharedGroups]));
    expect(byId.get(peerA.id)).toEqual({
      groups: [
        { id: placed.id, slug: String(placed.id), name: placed.name },
        { id: favourite.id, slug: String(favourite.id), name: favourite.name },
      ],
      total: 3,
    });
    expect(byId.get(peerB.id)).toEqual({
      groups: [{ id: plain.id, slug: String(plain.id), name: plain.name }],
      total: 1,
    });
    expect(byId.get(viewer.id)).toBeNull();

    // A tie goes the side menu's way: joined within one millisecond (the
    // menu's key is milliseconds), neither placed nor a favourite, the higher
    // id first (`id DESC`), although the lower one joined 300 µs earlier,
    // which a full-precision key would have put first.
    const peerC = await createUser({ name: "Fælles Carl" });
    const [lo, hi] = [await group("tie-a"), await group("tie-b")].sort((x, y) => x.id - y.id) as [SeededGroup, SeededGroup];
    for (const g of [lo, hi]) {
      await createMembership(viewer.id, g.id);
      await createMembership(peerC.id, g.id);
    }
    await admin`UPDATE memberships SET joined_at = '2026-01-01T00:00:00.0001Z'
                 WHERE user_id = ${viewer.id} AND group_id = ${lo.id}`;
    await admin`UPDATE memberships SET joined_at = '2026-01-01T00:00:00.0004Z'
                 WHERE user_id = ${viewer.id} AND group_id = ${hi.id}`;
    const tie = await get("/api/v1/users?messageableBy=me&q=f%C3%A6lles%20carl", viewer);
    const carl = tie.json<{ data: Row[] }>().data.find((r) => r.id === peerC.id);
    expect(carl?.sharedGroups?.groups.map((g) => g.id)).toEqual([hi.id, lo.id]);

    // Another scope does not compute it.
    const members = await get(`/api/v1/users?inGroup=${plain.id}`, viewer);
    expect(members.json<{ data: Row[] }>().data.every((r) => r.sharedGroups === null)).toBe(true);
  });

  it("?includeSelf=true finds the viewer even in no group, and nobody else with them", async () => {
    const loner = await createUser({ name: "Ene Ejnersen" });
    cookies[loner.id] = await signIn(loner.id);
    expect(ids(await get("/api/v1/users?messageableBy=me&includeSelf=true", loner))).toEqual([loner.id]);
    expect(ids(await get("/api/v1/users?messageableBy=me", loner))).toEqual([]);
  });

  /**
   * One shared-group rule, not two.
   *
   * `?messageableBy=me` used to re-implement the rule as its own EXISTS over
   * `memberships` alone, which omitted `groups.deleted_at IS NULL` — so the
   * picker offered a person whose own `can.message` and whose
   * `GET /users/{id}/messaging` both said the operation was refused. That is
   * the dead button D11 exists to forbid.
   */
  it("excludes a peer whose only shared group is soft-deleted", async () => {
    const res = await get("/api/v1/users?messageableBy=me&limit=50", dmA);
    expect(res.statusCode).toBe(200);
    expect(ids(res)).not.toContain(dmB.id);
  });

  it("agrees with can.message and with /messaging on that peer", async () => {
    // Since OSO-1341 a 1:1 needs no shared group, so the soft-deleted group
    // only decides anything for a peer who takes messages from shared groups
    // alone — and there it must not count as one.
    await setDmSharedGroupsOnly(dmB.id, true);
    try {
      const messaging = await get(`/api/v1/users/${dmB.id}/messaging`, dmA);
      expect(messaging.json().data.canMessage).toBe(false);
      expect(messaging.json().data.reason).toBe("recipient_setting");
      const profile = await get(`/api/v1/users/${dmB.id}`, dmA);
      expect(profile.json().data.can.message).toBe(false);
    } finally {
      await setDmSharedGroupsOnly(dmB.id, false);
    }
  });

  it("counts a SECRET shared group, which only the two of them can see", async () => {
    // The predicate now JOINs `groups`, so a shared group the viewer may see
    // only by virtue of their own membership has to survive it — a secret one
    // is the case where an over-eager visibility term would silently empty the
    // picker.
    const a = await createUser({ name: "Hemmelig En" });
    const b = await createUser({ name: "Hemmelig To" });
    cookies[a.id] = await signIn(a.id);
    const hidden = await createGroup({
      privacyLevel: "secret_group",
      slug: uniq("kun-os"),
    });
    await createMembership(a.id, hidden.id);
    await createMembership(b.id, hidden.id);

    const res = await get("/api/v1/users?messageableBy=me&limit=50", a);
    expect(res.statusCode).toBe(200);
    expect(ids(res)).toEqual([b.id]);
    expect(
      (await get(`/api/v1/users/${b.id}/messaging`, a)).json().data.canMessage,
    ).toBe(true);
  });

  it("excludes a peer whose only shared membership is PENDING", async () => {
    const res = await get("/api/v1/users?messageableBy=me&limit=50", me);
    expect(ids(res)).not.toContain(pendingUser.id);
  });

  it("gives a site admin no wider reach than anybody else (OSO-357)", async () => {
    const res = await get("/api/v1/users?messageableBy=me&limit=50", siteAdmin);
    expect(res.statusCode).toBe(200);
    // Staff share no group with anyone here, so the picker is empty. An
    // ambient exemption is how an admin messaged an unrelated same-named
    // account.
    expect(ids(res)).toEqual([]);
  });

  /**
   * The negative matrix for the unprefixed scope (§1.9 / D7).
   *
   * Every principal against every privacy level, and every refusal is the SAME
   * 404 a nonexistent ref gets — the answer must not distinguish "no such
   * group", "not for you" and "malformed".
   */
  /**
   * NOT A DIRECTORY (2026-12-22). `?inGroup=` read out whole public groups for
   * any account, uncounted, beside a member list that had stopped doing so.
   */
  describe("the limits on listing people", () => {
    let big: SeededGroup;
    let insider: SeededUser;
    let outsider: SeededUser;
    let moderator: SeededUser;
    const STEM = "Kvistgaard";

    const shown = async (userId: number) => {
      const [row] = await admin<{ rows: number }[]>`SELECT rows FROM people_list_reads WHERE user_id = ${userId}`;
      return row?.rows ?? 0;
    };
    const spend = (userId: number) => admin`
      INSERT INTO people_list_reads (user_id, day, rows)
      VALUES (${userId}, (now() AT TIME ZONE 'Europe/Copenhagen')::date, ${PEOPLE_PER_DAY})
      ON CONFLICT (user_id, day) DO UPDATE SET rows = EXCLUDED.rows`;

    beforeAll(async () => {
      big = await createGroup({ privacyLevel: "public_group", slug: uniq("stor") });
      insider = await createUser({ name: "Inde Person" });
      outsider = await createUser({ name: "Ude Person" });
      moderator = await createUser({ name: "Mod Person" });
      await createMembership(insider.id, big.id);
      await createMembership(moderator.id, big.id, { role: "moderator" });
      for (let i = 0; i < 25; i += 1) {
        const u = await createUser({ name: `${STEM} ${String(i).padStart(2, "0")}` });
        await createMembership(u.id, big.id);
      }
      for (const u of [insider, outsider, moderator]) cookies[u.id] = await signIn(u.id);
    });
    beforeEach(async () => {
      await admin`DELETE FROM people_list_reads WHERE user_id IN (${insider.id}, ${outsider.id}, ${moderator.id}, ${siteAdmin.id})`;
    });

    it("gives one page and refuses a cursor: 20 outside the group, 20 for a search, all of a member's own group", async () => {
      const list = `/api/v1/users?inGroup=${big.slug}&limit=100`;
      const outside = await get(list, outsider);
      expect(ids(outside)).toHaveLength(PEOPLE_PAGE);
      expect(outside.json().page).toMatchObject({ hasMore: true, nextCursor: null });
      expect(ids(await get(list, insider))).toHaveLength(27);
      expect(ids(await get(`${list}&q=${STEM}`, insider))).toHaveLength(PEOPLE_PAGE);

      const page = await get(`/api/v1/users?inGroup=${big.slug}&limit=1`, moderator);
      const cursor = encodeURIComponent(page.json().page.nextCursor);
      const next = `/api/v1/users?inGroup=${big.slug}&limit=1&cursor=${cursor}`;
      expect((await get(next, insider)).statusCode).toBe(404);
      expect((await get(next, moderator)).statusCode).toBe(200);
    });

    it("counts every person shown, in a group or across Theta, on one allowance", async () => {
      await get(`/api/v1/users?inGroup=${big.slug}&limit=100`, insider);
      expect(await shown(insider.id)).toBe(27);
      await get(`/api/v1/users?messageableBy=me&q=${STEM}&limit=100`, insider);
      expect(await shown(insider.id)).toBe(27 + PEOPLE_PAGE);
    });

    it("opens a picker on every contact and others only up to a page, uncounted, past the allowance too", async () => {
      const viewer = await createUser({ name: "Kontakt Haver" });
      cookies[viewer.id] = await signIn(viewer.id);
      await createMembership(viewer.id, big.id);
      const friends: number[] = [];
      for (let i = 0; i < 22; i += 1) friends.push((await createUser({ name: `Ven ${String(i).padStart(2, "0")}` })).id);
      const befriend = (id: number) => admin`
        INSERT INTO contacts (user_a_id, user_b_id)
        VALUES (${Math.min(viewer.id, id)}, ${Math.max(viewer.id, id)})`;
      await befriend(friends[0]!);

      const opening = "/api/v1/users?messageableBy=me&limit=100";
      const few = await get(opening, viewer);
      expect(ids(few)).toHaveLength(PEOPLE_PAGE);
      expect(ids(few)[0]).toBe(friends[0]);
      expect(few.json().page).toMatchObject({ hasMore: true, nextCursor: null });

      for (const id of friends.slice(1)) await befriend(id);
      expect(ids(await get(opening, viewer))).toEqual(friends);
      expect(await shown(viewer.id)).toBe(0);
      await spend(viewer.id);
      expect(ids(await get(opening, viewer))).toEqual(friends);
    });

    it("answers 429 past it, but not to the group's moderator or to staff", async () => {
      for (const u of [insider, moderator]) await spend(u.id);
      const inGroup = `/api/v1/users?inGroup=${big.slug}&q=${STEM}&limit=100`;
      const everywhere = `/api/v1/users?messageableBy=me&q=${STEM}`;
      for (const url of [inGroup, everywhere]) {
        const refused = await get(url, insider);
        expect(refused.statusCode).toBe(429);
        expect(refused.json().error.code).toBe("rateLimited");
      }
      expect(ids(await get(inGroup, moderator))).toHaveLength(25);
      expect((await get(everywhere, siteAdmin)).statusCode).toBe(200);
      expect(await shown(siteAdmin.id)).toBe(0);
    });

    it("counts another person's profile, by an old number too, but not your own or one that is not there", async () => {
      const OLD = 990_187;
      await admin`
        INSERT INTO legacy_ids (entity, old_id, new_id) VALUES ('users', ${OLD}, ${outsider.id})`;
      const profile = (id: number, as: SeededUser) => get(`/api/v1/users/${id}`, as);

      expect((await profile(outsider.id, insider)).statusCode).toBe(200);
      expect((await profile(OLD, insider)).json().data.id).toBe(outsider.id);
      expect(await shown(insider.id)).toBe(2);
      expect((await profile(insider.id, insider)).statusCode).toBe(200);
      expect((await profile(OLD + 1, insider)).statusCode).toBe(404);
      expect(await shown(insider.id)).toBe(2);

      await spend(insider.id);
      for (const id of [outsider.id, OLD]) {
        const refused = await profile(id, insider);
        expect(refused.statusCode).toBe(429);
        expect(refused.body).not.toContain("Ude Person");
      }
      expect((await profile(insider.id, insider)).statusCode).toBe(200);
      expect((await profile(outsider.id, siteAdmin)).statusCode).toBe(200);
      expect(await shown(siteAdmin.id)).toBe(0);
    });
  });

  describe("the ?inGroup= content rule", () => {
    const cases: [string, () => SeededUser | undefined, () => string, number][] = [
      ["member of a public group", () => me, () => publicG.slug, 200],
      ["non-member of a public group", () => stranger, () => publicG.slug, 200],
      ["member of a private group", () => me, () => privateG.slug, 200],
      ["non-member of a private group", () => stranger, () => privateG.slug, 404],
      ["non-member of a secret group", () => me, () => secretG.slug, 404],
      ["member of a secret group", () => stranger, () => secretG.slug, 200],
      ["site admin against a private group", () => siteAdmin, () => privateG.slug, 404],
      ["site admin against a secret group", () => siteAdmin, () => secretG.slug, 404],
      /**
       * THE NON-ACTIVE STATES, which are the ones `contentRuleAllows` turns on
       * and which nothing else in the suite pins. A pending applicant is not a
       * member yet; a banned one is not a member any more.
       */
      ["pending member of a private group", () => pendingUser, () => privateG.slug, 404],
      ["banned member of a private group", () => bannedUser, () => privateG.slug, 404],
    ];

    for (const [label, principal, ref, expected] of cases) {
      it(`${label} -> ${expected}`, async () => {
        const res = await get(`/api/v1/users?inGroup=${ref()}`, principal());
        expect(res.statusCode).toBe(expected);
      });
    }

    it("answers a denied group with the same bytes as a missing one (D7)", async () => {
      const denied = await get(`/api/v1/users?inGroup=${privateG.slug}`, stranger);
      const missing = await get("/api/v1/users?inGroup=der-findes-ikke", stranger);
      const secret = await get(`/api/v1/users?inGroup=${secretG.slug}`, me);
      expect(denied.statusCode).toBe(404);
      expect(strip(denied.body)).toBe(strip(missing.body));
      expect(strip(secret.body)).toBe(strip(missing.body));
    });

    it("does not confirm a private group by leaking its membership", async () => {
      const res = await get(`/api/v1/users?inGroup=${privateG.slug}&limit=50`, me);
      expect(ids(res).sort()).toEqual([me.id, peer.id].sort());
    });
  });
});

/**
 * GET /users/{id} — the profile (#12)
 */
describe("GET /api/v1/users/{id}", () => {
  /**
   * A PROFILE IS LOGIN-ONLY — OSO-695. It used to be served to anybody, split
   * into a public half and a signed-in half, and the public half was still a
   * person: name, picture, bio and every public group they are in, on an
   * id-addressed route an unauthenticated caller can walk 1..N. The product
   * owner's ruling is that nobody outside Theta gets a person out of it.
   * Authorship on a public post stays; the profile behind it does not.
   *
   * THE REFUSAL STILL ANSWERS EXISTENCE, because `/profil/{id}` is
   * prerendered for the crawlers the middleware lets through and a page must
   * not answer 200 for an id that names nobody (a deleted profile could
   * never be de-indexed). An ACTIVE account is a 401 with no document
   * behind it; missing, staged and deactivated are ONE 404 (D7) — the same
   * ids the pre-695 anonymous route refused, minus the person the 200 used
   * to carry.
   */
  it("answers an anonymous caller 401 for an active account, with no person in the body", async () => {
    const res = await get(`/api/v1/users/${peer.id}`);
    expect(res.statusCode).toBe(401);
    expect(res.json().error.code).toBe("unauthenticated");
    expect(res.body).not.toContain("Bo Bendtsen");
  });

  it("404s an anonymous caller on missing, staged and deactivated ids alike", async () => {
    for (const id of [MISSING_ID, stagedUser.id, inactiveUser.id]) {
      const res = await get(`/api/v1/users/${id}`);
      expect(res.statusCode, `profile ${id}`).toBe(404);
      expect(res.json().error.code).toBe("notFound");
    }
  });

  it("serves a profile to a signed-in viewer", async () => {
    const res = await get(`/api/v1/users/${peer.id}`, me);
    expect(res.statusCode).toBe(200);
    const { data } = res.json();
    expect(data.id).toBe(peer.id);
    expect(data.name).toBe("Bo Bendtsen");
    expect(data.avatar).toHaveProperty("large");
    // A8: gone, and not emitted as null either.
    expect(data).not.toHaveProperty("location");
    expect(data).not.toHaveProperty("website");
    // D4: an unpaginated embedded collection has no home here.
    expect(data).not.toHaveProperty("recentActivity");
    // The resource id is the USER id; the profile row's own id is not a thing.
    expect(data).not.toHaveProperty("profileId");
  });

  /**
   * `users.is_bot` threaded onto `UserProfileSchema` — the hover card and the
   * profile page read this route, not `UserSummary`, so the AI badge needs
   * its own field here rather than inheriting the summary's.
   */
  it("reports isBot on a bot's profile, and false on an ordinary person's", async () => {
    const bot = await createUser({ name: "VoresAI" });
    await admin`UPDATE users SET is_bot = true WHERE id = ${bot.id}`;

    const botRes = await get(`/api/v1/users/${bot.id}`, me);
    expect(botRes.json().data.isBot).toBe(true);

    const personRes = await get(`/api/v1/users/${peer.id}`, me);
    expect(personRes.json().data.isBot).toBe(false);
  });

  it("has NO side effect — the read does not create a profile row (§1.6)", async () => {
    const fresh = await createUser({ name: "Uberoert" });
    const before = await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM user_profiles WHERE user_id = ${fresh.id}`;
    expect(Number(before[0]!.n)).toBe(0);

    const res = await get(`/api/v1/users/${fresh.id}`, me);
    expect(res.statusCode).toBe(200);
    // The defaults are indistinguishable from an empty row.
    expect(res.json().data.bioText).toBeNull();
    expect(res.json().data.mitIdVerifiedAt).toBeNull();

    const after = await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM user_profiles WHERE user_id = ${fresh.id}`;
    expect(Number(after[0]!.n)).toBe(0);
  });

  it("counts only the posts the VIEWER may read (A7)", async () => {
    const asMember = await get(`/api/v1/users/${peer.id}`, me);
    expect(asMember.json().data.postCount).toBe(2);
    expect(asMember.json().data.commentCount).toBe(1);

    const asStranger = await get(`/api/v1/users/${peer.id}`, stranger);
    // The private group's root post is not counted for somebody who cannot
    // read it. The old serializer counted every post in the database.
    expect(asStranger.json().data.postCount).toBe(1);
    expect(asStranger.json().data.commentCount).toBe(1);
  });

  /**
   * OSO-1302: the groups the two share, and no others. `parentG` is PUBLIC and
   * `peer` administers it, so it is visible to everybody, and it is still left
   * out for a viewer who is not in it: a profile is not a way to list a
   * person's groups.
   */
  it("lists only the groups the viewer and the subject share", async () => {
    const asMember = await get(`/api/v1/users/${peer.id}`, me);
    const { data } = asMember.json<{ data: { groups: { id: number; role: string }[]; groupCount: number } }>();
    expect(data.groups.map((g) => g.id).sort((a, b) => a - b)).toEqual(
      [publicG.id, privateG.id, childG.id].sort((a, b) => a - b),
    );
    expect(data.groupCount).toBe(3);
    // The SUBJECT's role, not the viewer's.
    expect(data.groups.find((g) => g.id === privateG.id)?.role).toBe("moderator");

    const asStranger = await get(`/api/v1/users/${peer.id}`, stranger);
    expect(asStranger.json().data.groups).toEqual([]);
    expect(asStranger.json().data.groupCount).toBe(0);
    expect(asStranger.json().data.hasMoreGroups).toBe(false);
  });

  it("does not count a group the viewer is only PENDING in as shared", async () => {
    // `pendingUser` applied to `publicG` and `privateG`, both of which `peer` is in.
    const res = await get(`/api/v1/users/${peer.id}`, pendingUser);
    expect(res.json().data.groups).toEqual([]);
  });

  it("gives each group its cover at list size, and null for a group without one (OSO-768)", async () => {
    const [upload] = await admin<{ id: number }[]>`
      INSERT INTO uploads (sha1, original_filename, url, extension, filesize)
      VALUES (${`sha-oso768-${publicG.id}`}, 'c.jpg', '/uploads/c.jpg', 'jpg', 10)
      RETURNING id`;
    await admin`UPDATE groups SET cover_image_id = ${upload!.id} WHERE id = ${publicG.id}`;
    try {
      const res = await get(`/api/v1/users/${peer.id}`, me);
      const byId = new Map(
        res
          .json<{ data: { groups: { id: number; coverImageUrl: string | null }[] } }>()
          .data.groups.map((g) => [g.id, g.coverImageUrl]),
      );
      expect(byId.get(publicG.id)).toMatch(new RegExp(`/${upload!.id}/sq192`));
      expect(byId.get(privateG.id)).toBeNull();
    } finally {
      await admin`UPDATE groups SET cover_image_id = NULL WHERE id = ${publicG.id}`;
    }
  });

  it("answers a soft-deleted account with the same 404 as a missing id (D7)", async () => {
    const deleted = await get(`/api/v1/users/${deletedUser.id}`, me);
    const missing = await get(`/api/v1/users/${MISSING_ID}`, me);
    expect(deleted.statusCode).toBe(404);
    expect(missing.statusCode).toBe(404);
    expect(strip(deleted.body)).toBe(strip(missing.body));
  });

  /**
   * Who is resolvable, and to whom.
   *
   * The route is id-addressed and O-21 made ids the ONLY way to address a
   * person, so `1..N` is a walk of the whole directory. The handler refuses
   * the anonymous walk with existence and nothing else (OSO-695, asserted
   * above); two rules remain for a signed-in viewer:
   *
   *   a STAGED placeholder      404. It is an account created from somebody
   *                             else's invite, by somebody else, for an
   *                             address that never signed in — there is no
   *                             person who agreed to have a profile.
   *   a DEACTIVATED account     resolves for a signed-in viewer (404 for the
   *                             anonymous one). A stored mention anchor
   *                             inside a group still has to resolve for the
   *                             members who can see it.
   */
  it("404s a STAGED placeholder for every signed-in viewer", async () => {
    expect((await get(`/api/v1/users/${stagedUser.id}`, me)).statusCode).toBe(404);
    expect((await get(`/api/v1/users/${stagedUser.id}`, siteAdmin)).statusCode).toBe(404);
    // Byte-identical to a missing id (D7).
    const missing = await get(`/api/v1/users/${MISSING_ID}`, me);
    expect(strip((await get(`/api/v1/users/${stagedUser.id}`, me)).body)).toBe(
      strip(missing.body),
    );
  });

  it("resolves a DEACTIVATED account for a signed-in viewer", async () => {
    expect((await get(`/api/v1/users/${inactiveUser.id}`, me)).statusCode).toBe(200);
  });

  it("hands a signed-in viewer the whole profile", async () => {
    await admin`
      INSERT INTO user_profiles (user_id, bio_text, base_location, verified_at)
      VALUES (${peer.id}, 'Om mig', 'kommune:0851', now())
      ON CONFLICT (user_id) DO UPDATE
        SET bio_text = excluded.bio_text,
            base_location = excluded.base_location,
            verified_at = excluded.verified_at`;

    // A stranger too: signing in is the line (OSO-695), not sharing a group.
    for (const viewer of [me, stranger]) {
      const res = await get(`/api/v1/users/${peer.id}`, viewer);
      expect(res.json().data.bioText).toBe("Om mig");
      expect(res.json().data.baseLocation).toBe("kommune:0851");
      expect(res.json().data.mitIdVerifiedAt).toEqual(expect.any(String));
      expect(res.json().data.createdAt).toEqual(expect.any(String));
    }
  });

  /**
   * The membership badge survives the group cap.
   *
   * `membershipInGroup` used to be looked up INSIDE the group array that the
   * serializer had just truncated at `PROFILE_GROUP_LIMIT`, so a real, visible
   * membership reported `null` for anybody with more than 25 visible groups —
   * and per the schema's own doc `null` means "not a member / not visible",
   * which is a lie the client renders by dropping the role badge.
   */
  it("reports membershipInGroup for a group past the embedded cap", async () => {
    const target = capGroups[25]!;
    const res = await get(`/api/v1/users/${capUser.id}?inGroup=${target.slug}`, capViewer);
    expect(res.statusCode).toBe(200);
    const { data } = res.json();

    // The cap is in force: the group is NOT in the embedded array...
    expect(data.groups).toHaveLength(25);
    expect(data.hasMoreGroups).toBe(true);
    expect(
      (data.groups as { id: number }[]).map((g) => g.id),
    ).not.toContain(target.id);

    // ...and the badge is still the truth.
    expect(data.membershipInGroup).not.toBeNull();
    expect(data.membershipInGroup.group.slug).toBe(String(target.id));
    expect(data.membershipInGroup.group.id).toBe(target.id);
    expect(data.membershipInGroup.role).toBe("moderator");
  });

  it("reports the FULL count of shared groups next to hasMoreGroups", async () => {
    const res = await get(`/api/v1/users/${capUser.id}`, capViewer);
    // `groups.length` is 25 and the truth is 26. A header that says "Medlem af
    // 26 grupper" cannot be rendered from a capped array.
    expect(res.json().data.groupCount).toBe(26);
    expect(res.json().data.groups).toHaveLength(25);
  });

  it("?inGroup= adds the membership badge and the affiliation chip", async () => {
    const res = await get(`/api/v1/users/${peer.id}?inGroup=${childG.slug}`, me);
    expect(res.statusCode).toBe(200);
    const { data } = res.json();
    expect(data.membershipInGroup.group.slug).toBe(String(childG.id));
    expect(data.membershipInGroup.role).toBe("member");
    // `peer` administers the PARENT of the group the profile was opened from.
    expect(data.affiliation.slug).toBe(String(parentG.id));
  });

  it("leaves both null without ?inGroup=", async () => {
    const res = await get(`/api/v1/users/${peer.id}`, me);
    // D14: an absent optional is null, never a missing key.
    expect(res.json().data.membershipInGroup).toBeNull();
    expect(res.json().data.affiliation).toBeNull();
  });

  it("answers a denied ?inGroup= with the same 404 as a missing one", async () => {
    const denied = await get(`/api/v1/users/${peer.id}?inGroup=${privateG.slug}`, stranger);
    const missing = await get(`/api/v1/users/${peer.id}?inGroup=findes-ikke`, stranger);
    expect(denied.statusCode).toBe(404);
    expect(strip(denied.body)).toBe(strip(missing.body));
  });

  it("refuses an unknown query parameter", async () => {
    const res = await get(`/api/v1/users/${peer.id}?categoryId=1`, me);
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe("unknownParameter");
  });
});

/**
 * GET /users/{id}/messaging — may I write to them (#102)
 */
describe("GET /api/v1/users/{id}/messaging", () => {
  it("says yes to somebody the viewer shares a group with", async () => {
    const res = await get(`/api/v1/users/${peer.id}/messaging`, me);
    expect(res.statusCode).toBe(200);
    expect(res.json().data).toMatchObject({
      canMessage: true,
      reason: null,
      conversationId: null,
      isRequest: null,
    });
  });

  it("says yes to the viewer themself — a note-to-self conversation", async () => {
    const res = await get(`/api/v1/users/${me.id}/messaging`, me);
    expect(res.json().data.canMessage).toBe(true);
    expect(res.json().data.reason).toBeNull();
  });

  it("says yes to a stranger: a 1:1 needs no shared group (OSO-1341)", async () => {
    const res = await get(`/api/v1/users/${stranger.id}/messaging`, me);
    expect(res.json().data.canMessage).toBe(true);
    expect(res.json().data.reason).toBeNull();
    expect((await get(`/api/v1/users/${stranger.id}`, me)).json().data.can.message).toBe(true);
  });

  it("says `recipient_setting` for a stranger who takes messages from shared groups only", async () => {
    await setDmSharedGroupsOnly(stranger.id, true);
    try {
      const res = await get(`/api/v1/users/${stranger.id}/messaging`, me);
      expect(res.json().data).toMatchObject({ canMessage: false, reason: "recipient_setting" });
      expect((await get(`/api/v1/users/${stranger.id}`, me)).json().data.can.message).toBe(false);
      // The setting is about strangers: somebody who shares a group still may.
      await setDmSharedGroupsOnly(peer.id, true);
      const shared = await get(`/api/v1/users/${peer.id}/messaging`, me);
      expect(shared.json().data).toMatchObject({ canMessage: true, reason: null });
    } finally {
      await setDmSharedGroupsOnly(stranger.id, false);
      await setDmSharedGroupsOnly(peer.id, false);
    }
  });

  it("NEVER says `blocked`, in either direction", async () => {
    await clearBlocks(me.id);
    await clearBlocks(peer.id);
    // The viewer blocked them...
    await send("PUT", `/api/v1/me/blocks/${peer.id}`, me);
    const outbound = await get(`/api/v1/users/${peer.id}/messaging`, me);
    expect(outbound.json().data.reason).toBeNull();
    expect(outbound.json().data.canMessage).toBe(true);

    // ...and they blocked the viewer. A blocked sender still gets a 201 from
    // the DM module, precisely so the block is never confirmed; reporting it
    // here would undo that in one field.
    await send("PUT", `/api/v1/me/blocks/${me.id}`, peer);
    const inbound = await get(`/api/v1/users/${peer.id}/messaging`, me);
    expect(inbound.json().data.canMessage).toBe(true);
    expect(inbound.json().data.reason).toBeNull();

    await clearBlocks(me.id);
    await clearBlocks(peer.id);
  });

  it("keeps `firstMessageIsRequest` the same when they block the viewer (an accepted 1:1)", async () => {
    const blocker = await createUser({ name: "Blokerer Accepteret" });
    cookies[blocker.id] = await signIn(blocker.id);
    await createDirectConversation(me.id, blocker.id);
    const ask = async () => (await get(`/api/v1/users/${blocker.id}/messaging`, me)).json().data;

    const before = await ask();
    expect(before.firstMessageIsRequest).toBe(false);
    await send("PUT", `/api/v1/me/blocks/${me.id}`, blocker);
    expect((await ask()).firstMessageIsRequest).toBe(before.firstMessageIsRequest);
    await clearBlocks(blocker.id);
  });

  it("keeps `firstMessageIsRequest` the same when they block the viewer (their request, declined)", async () => {
    const blocker = await createUser({ name: "Blokerer Afvist" });
    cookies[blocker.id] = await signIn(blocker.id);
    // They wrote first; the viewer declined. Their seat stays accepted: contact.
    const rows = await admin<{ id: number }[]>`
      INSERT INTO conversations (created_by_id) VALUES (${blocker.id}) RETURNING id`;
    const id = Number(rows[0]!.id);
    await admin`
      INSERT INTO conversation_participants (conversation_id, user_id, state)
      VALUES (${id}, ${blocker.id}, 'accepted'), (${id}, ${me.id}, 'declined')`;
    await writeIn(id, blocker.id);
    const ask = async () => (await get(`/api/v1/users/${blocker.id}/messaging`, me)).json().data;

    const before = await ask();
    expect(before).toMatchObject({ conversationId: null, leftConversationId: null, firstMessageIsRequest: false });
    await send("PUT", `/api/v1/me/blocks/${me.id}`, blocker);
    expect(await participantState(id, blocker.id)).toBe("declined");
    expect((await ask()).firstMessageIsRequest).toBe(before.firstMessageIsRequest);
    await clearBlocks(blocker.id);
  });

  it("keeps `firstMessageIsRequest` the same when they report and block the viewer in a group chat they wrote in", async () => {
    const blocker = await createUser({ name: "Blokerer Gruppechat" });
    const starter = await createUser({ name: "Gruppechat Starter" });
    cookies[blocker.id] = await signIn(blocker.id);
    // Somebody else started it; the blocker wrote in it. No 1:1 with the
    // viewer, and a group conversation is no contact: a request before and after.
    const rows = await admin<{ id: number }[]>`
      INSERT INTO conversations (created_by_id) VALUES (${starter.id}) RETURNING id`;
    const id = Number(rows[0]!.id);
    for (const userId of [starter.id, blocker.id, me.id]) {
      await admin`
        INSERT INTO conversation_participants (conversation_id, user_id, state)
        VALUES (${id}, ${userId}, 'accepted')`;
    }
    await writeIn(id, blocker.id);
    const ask = async () => (await get(`/api/v1/users/${blocker.id}/messaging`, me)).json().data;

    const before = await ask();
    expect(before).toMatchObject({ conversationId: null, firstMessageIsRequest: true });
    // "Rapportér" with block ticked: a block, and the reporter's seat here declined.
    await send("PUT", `/api/v1/me/blocks/${me.id}`, blocker);
    await admin`
      UPDATE conversation_participants SET state = 'declined'
       WHERE conversation_id = ${id} AND user_id = ${blocker.id}`;
    expect((await ask()).firstMessageIsRequest).toBe(before.firstMessageIsRequest);
    await clearBlocks(blocker.id);
  });

  it("keeps `firstMessageIsRequest` the same when the viewer adds someone who blocked them to a group chat", async () => {
    const blocker = await createUser({ name: "Blokerer Tilføjet" });
    const third = await createUser({ name: "Gruppechat Tredje" });
    cookies[blocker.id] = await signIn(blocker.id);
    await send("PUT", `/api/v1/me/blocks/${me.id}`, blocker);
    const ask = async () => (await get(`/api/v1/users/${blocker.id}/messaging`, me)).json().data;
    const before = await ask();
    // The viewer adds them: their seat is declined (they blocked the adder), and
    // the "added" line is authored by them. A system line is not writing.
    const rows = await admin<{ id: number }[]>`
      INSERT INTO conversations (created_by_id) VALUES (${me.id}) RETURNING id`;
    const id = Number(rows[0]!.id);
    await admin`
      INSERT INTO conversation_participants (conversation_id, user_id, state)
      VALUES (${id}, ${me.id}, 'accepted'), (${id}, ${third.id}, 'accepted'), (${id}, ${blocker.id}, 'declined')`;
    await writeIn(id, blocker.id, "system");
    expect((await ask()).firstMessageIsRequest).toBe(before.firstMessageIsRequest);
    await clearBlocks(blocker.id);
  });

  it("keeps `firstMessageIsRequest` the same when they block the viewer after replying in the viewer's 1:1 the viewer declined", async () => {
    const blocker = await createUser({ name: "Blokerer Svarede" });
    cookies[blocker.id] = await signIn(blocker.id);
    // The viewer started it, the blocker replied, the viewer then declined their own seat.
    const rows = await admin<{ id: number }[]>`
      INSERT INTO conversations (created_by_id) VALUES (${me.id}) RETURNING id`;
    const id = Number(rows[0]!.id);
    await admin`
      INSERT INTO conversation_participants (conversation_id, user_id, state)
      VALUES (${id}, ${me.id}, 'declined'), (${id}, ${blocker.id}, 'accepted')`;
    await writeIn(id, blocker.id);
    const ask = async () => (await get(`/api/v1/users/${blocker.id}/messaging`, me)).json().data;

    const before = await ask();
    expect(before).toMatchObject({ conversationId: null, leftConversationId: null, firstMessageIsRequest: false });
    await send("PUT", `/api/v1/me/blocks/${me.id}`, blocker);
    expect(await participantState(id, blocker.id)).toBe("declined");
    expect((await ask()).firstMessageIsRequest).toBe(before.firstMessageIsRequest);
    await clearBlocks(blocker.id);
  });

  it("reports an existing live 1:1 thread", async () => {
    const other = await createUser({ name: "Traad Ven" });
    await createMembership(other.id, publicG.id);
    const conversationId = await createDirectConversation(me.id, other.id);

    const res = await get(`/api/v1/users/${other.id}/messaging`, me);
    expect(res.json().data.conversationId).toBe(conversationId);
    expect(res.json().data.isRequest).toBe(false);
  });

  it("says a first message is a request to anyone without a 1:1, a group conversation shared or not", async () => {
    // A group conversation both sit in, accepted, is no contact: still a request.
    const chatFriend = await createUser({ name: "Gruppechat Ven" });
    const third = await createUser({ name: "Gruppechat Tredje" });
    const rows = await admin<{ id: number }[]>`
      INSERT INTO conversations DEFAULT VALUES RETURNING id`;
    for (const userId of [me.id, chatFriend.id, third.id]) {
      await admin`
        INSERT INTO conversation_participants (conversation_id, user_id, state)
        VALUES (${Number(rows[0]!.id)}, ${userId}, 'accepted')`;
    }
    const friend = (await get(`/api/v1/users/${chatFriend.id}/messaging`, me)).json().data;
    expect(friend).toMatchObject({ conversationId: null, firstMessageIsRequest: true });

    const loner = await createUser({ name: "Helt Fremmed" });
    const strangerAnswer = (await get(`/api/v1/users/${loner.id}/messaging`, me)).json().data;
    expect(strangerAnswer).toMatchObject({ conversationId: null, firstMessageIsRequest: true });

    expect((await get(`/api/v1/users/${me.id}/messaging`, me)).json().data.firstMessageIsRequest).toBe(false);
  });

  it("401s an anonymous caller and 404s an unknown or deleted id", async () => {
    expect((await get(`/api/v1/users/${peer.id}/messaging`)).statusCode).toBe(401);
    expect((await get(`/api/v1/users/${MISSING_ID}/messaging`, me)).statusCode).toBe(404);
    expect(
      (await get(`/api/v1/users/${deletedUser.id}/messaging`, me)).statusCode,
    ).toBe(404);
  });
});

/**
 * PATCH /me — the profile and the avatar, as one partial update (#13 / #10)
 */
describe("PATCH /api/v1/me", () => {
  it("writes the profile and answers with the Me document", async () => {
    const editor = await createUser({ name: "Redigerende" });
    cookies[editor.id] = await signIn(editor.id);

    const res = await send("PATCH", "/api/v1/me", editor, {
      firstName: "Nyt",
      lastName: "Navn",
      bioText: "Kort om mig",
      baseLocation: "kommune:0851",
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.id).toBe(editor.id);
    expect(res.json().data.name).toBe("Nyt Navn");
    expect(res.json().data.badges).toHaveProperty("unreadNotificationCount");

    const profile = await get(`/api/v1/users/${editor.id}`, editor);
    expect(profile.json().data.bioText).toBe("Kort om mig");
    expect(profile.json().data.baseLocation).toBe("kommune:0851");
    expect(profile.json().data.name).toBe("Nyt Navn");
  });

  it("leaves an omitted key alone and clears an explicit null (§1.7)", async () => {
    const editor = await createUser({ name: "Delvis" });
    cookies[editor.id] = await signIn(editor.id);

    await send("PATCH", "/api/v1/me", editor, {
      bioText: "Bevares",
      baseLocation: "region:1081",
    });
    // `bioText` absent: untouched.
    await send("PATCH", "/api/v1/me", editor, { baseLocation: null });

    const profile = await get(`/api/v1/users/${editor.id}`, editor);
    expect(profile.json().data.bioText).toBe("Bevares");
    expect(profile.json().data.baseLocation).toBeNull();
  });

  it("stores 'Hvem kan skrive til dig', Alle by default (OSO-1341)", async () => {
    const editor = await createUser({ name: "Vælger Selv" });
    cookies[editor.id] = await signIn(editor.id);

    const first = await send("PATCH", "/api/v1/me", editor, { bioText: "Hej" });
    expect(first.json().data.dmSharedGroupsOnly).toBe(false);

    const on = await send("PATCH", "/api/v1/me", editor, { dmSharedGroupsOnly: true });
    expect(on.statusCode).toBe(200);
    expect(on.json().data.dmSharedGroupsOnly).toBe(true);
    // An unrelated write leaves it alone.
    const later = await send("PATCH", "/api/v1/me", editor, { bioText: "Igen" });
    expect(later.json().data.dmSharedGroupsOnly).toBe(true);

    expect(
      (await send("PATCH", "/api/v1/me", editor, { dmSharedGroupsOnly: null })).statusCode,
    ).toBe(422);
  });

  /**
   * §1.7 says a server-owned field is refused and not silently ignored, and
   * that is what happens: `UpdateMeBodySchema` is a `z.strictObject`, so the
   * key never reaches the handler.
   *
   * THE STATUS IS 422, NOT §1.7's LITERAL `400 readOnlyField`, and that is the
   * shared validation path's decision rather than this route's: `fromIssues`
   * in src/http/problems.ts answers `400 unknownParameter` for an unknown
   * QUERYSTRING parameter and `422 validationFailed` for anything on a BODY.
   * The per-field code is still `unknownParameter` and it still names the
   * offending key, so a client can act on it. Changing the status would change
   * it for every body in the surface, which is not this domain's call.
   */
  it("refuses a server-owned field rather than ignoring it (§1.7)", async () => {
    // `name` joined this list with OSO-430: the label is GENERATED from the
    // halves, so writing it is exactly the server-owned-field refusal §1.7 means.
    for (const key of ["email", "username", "name", "mitIdVerifiedAt", "verifiedAt"]) {
      const res = await send("PATCH", "/api/v1/me", me, { [key]: "x" });
      expect(res.statusCode).toBe(422);
      const field = res.json<{
        error: { fields: { path: string; code: string; message: string }[] };
      }>().error.fields[0]!;
      expect(field.code).toBe("unknownParameter");
      // The offending key is in the MESSAGE, not the path: an unrecognized key
      // is an issue about the object, so Zod reports it at the object's path
      // (the empty string, here the body root) and names the key in the text.
      expect(field.message).toContain(key);
    }
  });

  it("refuses a baseLocation the CHECK constraint would reject", async () => {
    // 422 and a named field, rather than a 500 from
    // `user_profiles_base_location_format` being raised by the database.
    const res = await send("PATCH", "/api/v1/me", me, { baseLocation: "Odense" });
    expect(res.statusCode).toBe(422);
    expect(res.json().error.fields[0].path).toBe("baseLocation");
  });

  describe("links (OSO-1290)", () => {
    it("stores them in order, gives a bare host https://, and reads them back on the profile", async () => {
      const editor = await createUser({ name: "Med Links" });
      cookies[editor.id] = await signIn(editor.id);

      const res = await send("PATCH", "/api/v1/me", editor, {
        links: [
          { url: "  eksempel.dk/om  ", label: "  Min side " },
          { url: "http://foreningen.dk", label: "   " },
          { url: "https://www.example.com/a?b=1" },
        ],
      });
      expect(res.statusCode, res.body).toBe(200);

      const profile = await get(`/api/v1/users/${editor.id}`, me);
      expect(profile.json().data.links).toEqual([
        { url: "https://eksempel.dk/om", label: "Min side" },
        { url: "http://foreningen.dk/", label: null },
        { url: "https://www.example.com/a?b=1", label: null },
      ]);

      // Absent is untouched; `[]` clears.
      await send("PATCH", "/api/v1/me", editor, { bioText: "x" });
      expect((await get(`/api/v1/users/${editor.id}`, editor)).json().data.links).toHaveLength(3);
      await send("PATCH", "/api/v1/me", editor, { links: [] });
      expect((await get(`/api/v1/users/${editor.id}`, editor)).json().data.links).toEqual([]);
    });

    it("answers [] for somebody who never saved a profile", async () => {
      const fresh = await createUser({ name: "Uden Profil" });
      expect((await get(`/api/v1/users/${fresh.id}`, me)).json().data.links).toEqual([]);
    });

    it("refuses anything that is not an http(s) address, naming the link", async () => {
      for (const url of [
        "javascript:alert(1)",
        "data:text/html,<script>alert(1)</script>",
        "mailto:a@eksempel.dk",
        "ftp://eksempel.dk",
        "navn@eksempel.dk",
        "",
        `https://eksempel.dk/${"a".repeat(481)}`, // 501 characters
      ]) {
        const res = await send("PATCH", "/api/v1/me", me, {
          links: [{ url: "eksempel.dk" }, { url }],
        });
        expect(res.statusCode, url).toBe(422);
        expect(res.json().error.fields[0].path, url).toBe("links.1.url");
      }
    });

    it("holds the 500-character cap to the address as stored, not as typed", async () => {
      const editor = await createUser({ name: "Lange Links" });
      cookies[editor.id] = await signIn(editor.id);

      // 112 characters typed, 620 stored: every ø is %C3%B8.
      const long = await send("PATCH", "/api/v1/me", editor, {
        links: [{ url: "eksempel.dk" }, { url: `eksempel.dk/${"ø".repeat(100)}` }],
      });
      expect(long.statusCode).toBe(422);
      expect(long.json().error.fields[0].path).toBe("links.1.url");

      // 80 typed, 500 stored: exactly at the cap, and read back as stored.
      const atCap = await send("PATCH", "/api/v1/me", editor, {
        links: [{ url: `eksempel.dk/${"ø".repeat(80)}` }],
      });
      expect(atCap.statusCode, atCap.body).toBe(200);
      const stored = (await get(`/api/v1/users/${editor.id}`, editor)).json().data.links[0].url;
      expect(stored).toHaveLength(500);

      // So resending what the profile answered is accepted again.
      const again = await send("PATCH", "/api/v1/me", editor, { links: [{ url: stored }] });
      expect(again.statusCode).toBe(200);
    });

    it("refuses an eleventh link and an overlong title", async () => {
      const editor = await createUser({ name: "Mange Links" });
      cookies[editor.id] = await signIn(editor.id);
      const eleven = Array.from({ length: 11 }, (_, i) => ({ url: `eksempel.dk/${i}` }));
      const tooMany = await send("PATCH", "/api/v1/me", editor, { links: eleven });
      expect(tooMany.statusCode).toBe(422);
      expect(tooMany.json().error.fields[0].path).toBe("links");

      const ten = await send("PATCH", "/api/v1/me", editor, { links: eleven.slice(0, 10) });
      expect(ten.statusCode).toBe(200);

      const longLabel = await send("PATCH", "/api/v1/me", editor, {
        links: [{ url: "eksempel.dk", label: "x".repeat(61) }],
      });
      expect(longLabel.statusCode).toBe(422);
      expect(longLabel.json().error.fields[0].path).toBe("links.0.label");
    });
  });

  it("sets an avatar the caller owns", async () => {
    const editor = await createUser({ name: "Med Billede" });
    cookies[editor.id] = await signIn(editor.id);
    const uploadId = await createOwnedUpload(editor.id, { type: "avatar" });

    const res = await send("PATCH", "/api/v1/me", editor, { avatarUploadId: uploadId });
    expect(res.statusCode).toBe(200);
    // R1: the URL names the upload ROW, not its sha1.
    expect(res.json().data.avatar.medium).toContain(`/${uploadId}/`);
  });

  it("accepts a legacy-scoped upload, because every migrated file is one", async () => {
    const editor = await createUser({ name: "Legacy Billede" });
    cookies[editor.id] = await signIn(editor.id);
    const uploadId = await createOwnedUpload(editor.id);
    const res = await send("PATCH", "/api/v1/me", editor, { avatarUploadId: uploadId });
    expect(res.statusCode).toBe(200);
  });

  it("refuses an upload minted for a DIFFERENT purpose (§1.11)", async () => {
    const editor = await createUser({ name: "Forkert Scope" });
    cookies[editor.id] = await signIn(editor.id);
    const uploadId = await createOwnedUpload(editor.id, {
      type: "group",
      id: publicG.id,
    });
    const res = await send("PATCH", "/api/v1/me", editor, { avatarUploadId: uploadId });
    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe("attachmentNotOwned");
    expect(res.json().error.fields[0].path).toBe("avatarUploadId");
  });

  // OSO-2229: the profile cover is public like the avatar, so it is checked the same way.
  it("refuses a conversation's file as the profile cover, and takes `profile_cover` and legacy files", async () => {
    const editor = await createUser({ name: "Forkert Forside" });
    cookies[editor.id] = await signIn(editor.id);
    const storedCover = async () =>
      (await admin<{ cover_image_id: number | null }[]>`
        SELECT cover_image_id FROM user_profiles WHERE user_id = ${editor.id}`)[0]?.cover_image_id ?? null;

    const dmFile = await createOwnedUpload(editor.id, { type: "conversation", id: 1 });
    const res = await send("PATCH", "/api/v1/me", editor, { coverUploadId: dmFile });
    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe("attachmentNotOwned");
    expect(res.json().error.fields.map((f: { path: string }) => f.path)).toEqual(["coverUploadId"]);
    expect(await storedCover()).toBeNull();

    for (const scope of [{ type: "profile_cover" }, {}]) {
      const cover = await createOwnedUpload(editor.id, scope);
      expect((await send("PATCH", "/api/v1/me", editor, { coverUploadId: cover })).statusCode).toBe(200);
      expect(Number(await storedCover())).toBe(cover);
    }
  });

  it("reports BOTH bad uploads in one response, not just the first", async () => {
    const editor = await createUser({ name: "To Fejl" });
    cookies[editor.id] = await signIn(editor.id);
    const theirAvatar = await createOwnedUpload(peer.id);
    const theirCover = await createOwnedUpload(peer.id);

    const res = await send("PATCH", "/api/v1/me", editor, {
      avatarUploadId: theirAvatar,
      coverUploadId: theirCover,
    });
    expect(res.statusCode).toBe(422);
    const paths = res
      .json<{ error: { fields: { path: string }[] } }>()
      .error.fields.map((f) => f.path)
      .sort();
    expect(paths).toEqual(["avatarUploadId", "coverUploadId"]);
  });

  it("rolls the whole patch back when any part of it is refused", async () => {
    const editor = await createUser({ name: "Rulles Tilbage" });
    cookies[editor.id] = await signIn(editor.id);
    await send("PATCH", "/api/v1/me", editor, { bioText: "Original" });

    const notMine = await createOwnedUpload(peer.id);
    const res = await send("PATCH", "/api/v1/me", editor, {
      bioText: "Maa ikke gemmes",
      avatarUploadId: notMine,
    });
    expect(res.statusCode).toBe(422);

    const profile = await get(`/api/v1/users/${editor.id}`, editor);
    expect(profile.json().data.bioText).toBe("Original");
  });

  it("401s anonymous and refuses a cookie mutation with no X-Theta-Client (D6)", async () => {
    expect((await send("PATCH", "/api/v1/me", null, { bioText: "x" })).statusCode).toBe(
      401,
    );

    const noHeader = await app.inject({
      method: "PATCH",
      url: "/api/v1/me",
      headers: { cookie: cookies[me.id]! },
      payload: { bioText: "x" },
    });
    expect(noHeader.statusCode).toBe(403);
    expect(noHeader.json().error.code).toBe("clientHeaderRequired");
  });

  it("offers NO route for editing somebody else's profile, not even to staff", async () => {
    const res = await send("PATCH", `/api/v1/users/${peer.id}`, siteAdmin, {
      bioText: "Rettet af en admin",
    });
    expect(res.statusCode).toBe(404);
  });
});

/**
 * BLOCKS — §2.2 #98/#99/#100, ruling R3
 */
describe("/api/v1/me/blocks", () => {
  it("blocks, is idempotent, and lists newest first", async () => {
    const blocker = await createUser({ name: "Blokerer" });
    cookies[blocker.id] = await signIn(blocker.id);
    const first = await createUser({ name: "Foerste" });
    const second = await createUser({ name: "Anden" });

    const created = await send("PUT", `/api/v1/me/blocks/${first.id}`, blocker);
    expect(created.statusCode).toBe(200);
    expect(created.json().data.user.id).toBe(first.id);
    expect(created.json().data.createdAt).toEqual(expect.any(String));

    // A retry of a request whose answer was never seen must return the state,
    // not an error (D10b). Same row, same timestamp.
    const repeat = await send("PUT", `/api/v1/me/blocks/${first.id}`, blocker);
    expect(repeat.statusCode).toBe(200);
    expect(repeat.json().data.createdAt).toBe(created.json().data.createdAt);
    expect(await blockRows(blocker.id)).toEqual([first.id]);

    await send("PUT", `/api/v1/me/blocks/${second.id}`, blocker);
    const list = await get("/api/v1/me/blocks", blocker);
    expect(list.statusCode).toBe(200);
    expect(list.json<{ data: { user: { id: number } }[] }>().data.map((b) => b.user.id))
      .toEqual([second.id, first.id]);
    // The item is a Block, not a bare UserSummary: `createdAt` is both the
    // cursor key and a rendered field.
    expect(Object.keys(list.json().data[0]).sort()).toEqual(["createdAt", "user"]);
  });

  it("pages the block list (D4)", async () => {
    const blocker = await createUser({ name: "Mange Blokeringer" });
    cookies[blocker.id] = await signIn(blocker.id);
    const targets: number[] = [];
    for (let i = 0; i < 3; i += 1) {
      const victim = await createUser();
      targets.push(victim.id);
      await send("PUT", `/api/v1/me/blocks/${victim.id}`, blocker);
    }

    const seen: number[] = [];
    let cursor: string | null = null;
    for (let i = 0; i < 3; i += 1) {
      const url =
        "/api/v1/me/blocks?limit=1" +
        (cursor ? `&cursor=${encodeURIComponent(cursor)}` : "");
      const res: Awaited<ReturnType<typeof get>> = await get(url, blocker);
      seen.push(...res.json<{ data: { user: { id: number } }[] }>().data.map((b) => b.user.id));
      cursor = res.json<{ page: { nextCursor: string | null } }>().page.nextCursor;
    }
    expect(seen).toEqual([...targets].reverse());
    expect(cursor).toBeNull();
  });

  /**
   * Two blocks in one millisecond.
   *
   * `dm_blocks.created_at` is `timestamptz` — MICROSECONDS. A JS `Date`
   * rendered with `toISOString()` is milliseconds, so a keyset bound built
   * from one truncates, and `(created_at, id) < ('…123Z', id)` is FALSE for a
   * sibling row at `…123400`: that row is returned by no page at all. A
   * backfill inserting several blocks under one `now()` is all it takes.
   */
  it("pages two blocks that share a millisecond", async () => {
    const blocker = await createUser({ name: "Samme Millisekund" });
    cookies[blocker.id] = await signIn(blocker.id);
    const one = await createUser({ name: "Tvilling En" });
    const two = await createUser({ name: "Tvilling To" });

    await admin`
      INSERT INTO dm_blocks (user_id, blocked_user_id, created_at) VALUES
        (${blocker.id}, ${one.id}, '2026-01-01 12:00:00.123400+00'),
        (${blocker.id}, ${two.id}, '2026-01-01 12:00:00.123900+00')`;

    const seen: number[] = [];
    let cursor: string | null = null;
    for (let i = 0; i < 2; i += 1) {
      const url =
        "/api/v1/me/blocks?limit=1" +
        (cursor ? `&cursor=${encodeURIComponent(cursor)}` : "");
      const res: Awaited<ReturnType<typeof get>> = await get(url, blocker);
      expect(res.statusCode).toBe(200);
      seen.push(
        ...res.json<{ data: { user: { id: number } }[] }>().data.map((b) => b.user.id),
      );
      cursor = res.json<{ page: { nextCursor: string | null } }>().page.nextCursor;
    }
    expect(seen).toEqual([two.id, one.id]);
  });

  it("declines EVERY live 1:1 thread with the blocked person", async () => {
    const blocker = await createUser({ name: "To Traade" });
    cookies[blocker.id] = await signIn(blocker.id);
    const victim = await createUser({ name: "Blokeret" });
    const a = await createDirectConversation(blocker.id, victim.id);
    const b = await createDirectConversation(blocker.id, victim.id);

    const res = await send("PUT", `/api/v1/me/blocks/${victim.id}`, blocker);
    expect(res.statusCode).toBe(200);
    expect(await participantState(a, blocker.id)).toBe("declined");
    expect(await participantState(b, blocker.id)).toBe("declined");
    // The other seat is untouched — a block is one-sided.
    expect(await participantState(a, victim.id)).toBe("accepted");
  });

  it("refuses blocking or unblocking yourself with a 422", async () => {
    const block = await send("PUT", `/api/v1/me/blocks/${me.id}`, me);
    expect(block.statusCode).toBe(422);
    expect(block.json().error.code).toBe("validationFailed");

    const unblock = await send("DELETE", `/api/v1/me/blocks/${me.id}`, me);
    expect(unblock.statusCode).toBe(422);
  });

  it("404s an unknown or deleted target on PUT, which has to name the person", async () => {
    expect((await send("PUT", `/api/v1/me/blocks/${MISSING_ID}`, me)).statusCode).toBe(404);
    expect(
      (await send("PUT", `/api/v1/me/blocks/${deletedUser.id}`, me)).statusCode,
    ).toBe(404);
  });

  /**
   * DELETE IS NOT AN EXISTENCE ORACLE, and its published description says so.
   * It answered 404 for an unknown id and 204 for a known one, which is a
   * probe of the whole id space by a signed-in caller — with no rate limiter
   * (D19) in front of it. There is nothing to read: unblocking is a DELETE
   * keyed on two ids.
   */
  it("answers DELETE identically for an unknown, a deleted and a real id", async () => {
    const prober = await createUser({ name: "Prober" });
    cookies[prober.id] = await signIn(prober.id);

    const unknown = await send("DELETE", `/api/v1/me/blocks/${MISSING_ID}`, prober);
    const deleted = await send("DELETE", `/api/v1/me/blocks/${deletedUser.id}`, prober);
    const real = await send("DELETE", `/api/v1/me/blocks/${peer.id}`, prober);
    expect([unknown.statusCode, deleted.statusCode, real.statusCode]).toEqual([
      204, 204, 204,
    ]);
    expect([unknown.body, deleted.body, real.body]).toEqual(["", "", ""]);
  });

  it("unblocks with 204, and answers 204 when there was nothing to remove", async () => {
    const blocker = await createUser({ name: "Ophaever" });
    cookies[blocker.id] = await signIn(blocker.id);
    const victim = await createUser();

    await send("PUT", `/api/v1/me/blocks/${victim.id}`, blocker);
    const removed = await send("DELETE", `/api/v1/me/blocks/${victim.id}`, blocker);
    expect(removed.statusCode).toBe(204);
    expect(removed.body).toBe("");
    expect(await blockRows(blocker.id)).toEqual([]);

    // Idempotent: the old route 404'd here, which made an id-addressed
    // endpoint an existence oracle.
    const again = await send("DELETE", `/api/v1/me/blocks/${victim.id}`, blocker);
    expect(again.statusCode).toBe(204);
  });

  it("does NOT undo a decline when unblocking (the kept asymmetry)", async () => {
    const blocker = await createUser({ name: "Asymmetri" });
    cookies[blocker.id] = await signIn(blocker.id);
    const victim = await createUser();
    const conversationId = await createDirectConversation(blocker.id, victim.id);

    await send("PUT", `/api/v1/me/blocks/${victim.id}`, blocker);
    await send("DELETE", `/api/v1/me/blocks/${victim.id}`, blocker);
    expect(await participantState(conversationId, blocker.id)).toBe("declined");
  });

  it("401s every block operation for an anonymous caller", async () => {
    expect((await get("/api/v1/me/blocks")).statusCode).toBe(401);
    expect((await send("PUT", `/api/v1/me/blocks/${peer.id}`, null)).statusCode).toBe(401);
    expect((await send("DELETE", `/api/v1/me/blocks/${peer.id}`, null)).statusCode).toBe(
      401,
    );
  });

  it("keeps one viewer's blocks entirely out of another's list", async () => {
    const one = await createUser({ name: "En" });
    const two = await createUser({ name: "To" });
    cookies[one.id] = await signIn(one.id);
    cookies[two.id] = await signIn(two.id);
    const victim = await createUser();

    await send("PUT", `/api/v1/me/blocks/${victim.id}`, one);
    expect(ids(await get("/api/v1/me/blocks", two))).toEqual([]);
    expect((await get("/api/v1/me/blocks", two)).json().data).toEqual([]);
  });
});

/**
 * D11 — the `can` block IS the permission, in both directions
 *
 * §1.9 mechanism 3: `can.x === false` implies the operation refuses, and
 * `can.x === true` implies it succeeds. Asserted per capability, per
 * principal, by actually calling the route.
 */
describe("capability correspondence (D11)", () => {
  const capsOf = async (subjectId: number, viewer?: SeededUser) =>
    (await get(`/api/v1/users/${subjectId}`, viewer)).json<{
      data: { can: Record<string, boolean> };
    }>().data.can;

  it("can.edit is true only on your own profile, and only /me can act on it", async () => {
    const editor = await createUser({ name: "Kan Redigere" });
    cookies[editor.id] = await signIn(editor.id);

    expect((await capsOf(editor.id, editor)).edit).toBe(true);
    expect(
      (await send("PATCH", "/api/v1/me", editor, { bioText: "ok" })).statusCode,
    ).toBe(200);

    expect((await capsOf(peer.id, editor)).edit).toBe(false);
    // false, and there is no route at all — not a 403, a 404.
    expect(
      (await send("PATCH", `/api/v1/users/${peer.id}`, editor, { bioText: "nej" }))
        .statusCode,
    ).toBe(404);
  });

  /**
   * `can.message` IS CHECKED AGAINST AN OPERATION, NOT AGAINST ITSELF
   *
   * The first version of this test read `can` from `GET /users/{id}` and
   * `canMessage` from `GET /users/{id}/messaging` and asserted they were
   * equal. Both routes call `loadRelationship()` and then `messagingVerdict()`
   * — the same two functions, in the same process, over the same rows — so it
   * asserted that a function equals itself.
   *
   * Until OSO-1341 the operation was the recipient picker
   * (`GET /users?messageableBy=me`), because a 1:1 needed a shared group and
   * the picker is that rule. Now a 1:1 needs none while the picker stays
   * scoped to shared groups (no national directory), so the operation is the
   * one `can.message` draws a button for: starting the 1:1. `capUser` shares
   * no group with any of these viewers and takes messages from shared groups only, so
   * the matrix holds both answers; invert either arm of `messagingVerdict`
   * and it goes red. The picker is still checked, as a subset: it must never
   * offer somebody the button refuses.
   */
  const messageablePeople = async (viewer: SeededUser): Promise<number[]> => {
    const found: number[] = [];
    let cursor: string | null = null;
    for (let i = 0; i < 20; i += 1) {
      const url =
        "/api/v1/users?messageableBy=me&limit=50" +
        (cursor ? `&cursor=${encodeURIComponent(cursor)}` : "");
      const res: Awaited<ReturnType<typeof get>> = await get(url, viewer);
      expect(res.statusCode).toBe(200);
      found.push(...ids(res));
      cursor = res.json<{ page: { nextCursor: string | null } }>().page.nextCursor;
      if (!cursor) break;
    }
    return found;
  };

  it("can.message says yes exactly when starting the 1:1 succeeds", async () => {
    await setDmSharedGroupsOnly(capUser.id, true);
    try {
      for (const viewer of [me, stranger, dmA] as const) {
        const offered = await messageablePeople(viewer);
        for (const subject of [peer, me, stranger, dmB, capUser] as const) {
          const can = (await capsOf(subject.id, viewer)).message;
          const verdict = (
            await get(`/api/v1/users/${subject.id}/messaging`, viewer)
          ).json<{ data: { canMessage: boolean } }>().data.canMessage;
          if (subject.id === viewer.id) {
            // No "Send besked" on your own profile; a note to yourself starts
            // from "Ny besked", and the verdict route says yes to it.
            expect(can).toBe(false);
            expect(verdict).toBe(true);
            continue;
          }
          const started = await app.inject({
            method: "POST",
            url: "/api/v1/conversations",
            headers: {
              cookie: cookies[viewer.id]!,
              ...CLIENT,
              "idempotency-key": uniq("caps"),
            },
            payload: { recipientUserIds: [subject.id], bodyMarkdown: "Hej" },
          });
          const label = `${subject.id} as ${viewer.id}`;
          expect(can, `can.message for ${label}`).toBe(started.statusCode === 201);
          expect([201, 403], `POST /conversations for ${label}`).toContain(started.statusCode);
          expect(verdict, `/messaging for ${label}`).toBe(can);
          if (offered.includes(subject.id)) expect(can, `picker offers ${label}`).toBe(true);
        }
      }
    } finally {
      await setDmSharedGroupsOnly(capUser.id, false);
    }
  });

  it("offers the anonymous viewer nothing to act on — no profile, no picker", async () => {
    // No `can` block to read at all since OSO-695: the profile is 401.
    expect((await get(`/api/v1/users/${peer.id}`)).statusCode).toBe(401);
    expect((await get("/api/v1/users?messageableBy=me")).statusCode).toBe(401);
  });

  it("can.block/can.unblock track the state and the route follows them", async () => {
    const blocker = await createUser({ name: "Kan Blokere" });
    cookies[blocker.id] = await signIn(blocker.id);
    const victim = await createUser({ name: "Offer" });

    const before = await capsOf(victim.id, blocker);
    expect(before).toMatchObject({ block: true, unblock: false });
    expect((await send("PUT", `/api/v1/me/blocks/${victim.id}`, blocker)).statusCode).toBe(
      200,
    );

    const after = await capsOf(victim.id, blocker);
    expect(after).toMatchObject({ block: false, unblock: true });
    expect(
      (await send("DELETE", `/api/v1/me/blocks/${victim.id}`, blocker)).statusCode,
    ).toBe(204);
    expect((await capsOf(victim.id, blocker)).block).toBe(true);

    // Self: both false, and BOTH routes refuse — this is the arm where a
    // `false` really does mean "the route says no".
    const own = await capsOf(blocker.id, blocker);
    expect(own).toMatchObject({ block: false, unblock: false });
    expect((await send("PUT", `/api/v1/me/blocks/${blocker.id}`, blocker)).statusCode).toBe(
      422,
    );
    expect(
      (await send("DELETE", `/api/v1/me/blocks/${blocker.id}`, blocker)).statusCode,
    ).toBe(422);
  });
});

/**
 * `userSummariesByIds` — THE ONE BATCHED IDENTITY READER
 *
 * Moderation, Notifications, DMs and Discovery are all told to use this and
 * nothing else, and it shipped with no caller and no test. Four domains are
 * about to build on it, so its three promises are pinned here: it returns the
 * WIRE SHAPE (so a column that is not on `UserSummary` cannot be smuggled out
 * through it), a soft-deleted user is ABSENT rather than a placeholder, and a
 * junk id is dropped rather than sent to the database.
 */
describe("usersRepo.userSummariesByIds", () => {
  const read = (ids: number[], viewer: SeededUser | null = me) =>
    withData({ id: viewer?.id ?? null, isStaff: false }, (ctx) =>
      usersRepo.userSummariesByIds(ctx, ids),
    );

  it("returns exactly the wire shape, in one query, keyed by id", async () => {
    const map = await read([peer.id, stranger.id]);
    expect([...map.keys()].sort()).toEqual([peer.id, stranger.id].sort());

    const row = map.get(peer.id)!;
    // No email, no admin flag, no suspendedTill — and no `username`, which
    // O-21 removed from the wire and O-22 removed from the database.
    expect(Object.keys(row).sort()).toEqual(["avatar", "id", "isBot", "name", "nameVerified"]);
    expect(Object.keys(row.avatar).sort()).toEqual(["large", "medium", "small"]);
    expect(row.name).toBe("Bo Bendtsen");
  });

  it("omits a soft-deleted user rather than inventing a placeholder", async () => {
    const map = await read([peer.id, deletedUser.id]);
    expect(map.has(peer.id)).toBe(true);
    // "deleted account" and "anonymous author" are different facts and only
    // the caller knows which one it has.
    expect(map.has(deletedUser.id)).toBe(false);
  });

  it("still resolves a staged placeholder and a deactivated account", async () => {
    // DS13 is a rule about SEARCH. A notification actor or a flag's reviewer
    // must still render, or the row it is embedded in cannot be shown at all.
    const map = await read([stagedUser.id, inactiveUser.id]);
    expect(map.has(stagedUser.id)).toBe(true);
    expect(map.has(inactiveUser.id)).toBe(true);
  });

  it("de-duplicates, drops junk ids, and short-circuits an empty list", async () => {
    const map = await read([peer.id, peer.id, 0, -1, 1.5, Number.NaN, MISSING_ID]);
    expect([...map.keys()]).toEqual([peer.id]);
    expect((await read([])).size).toBe(0);
    expect((await read([0, -3])).size).toBe(0);
  });

  it("gives every person a label, even one with no name (O-21)", async () => {
    const nameless = await createUser({ name: null });
    const map = await read([nameless.id]);
    // `name` is the ONLY human label there is now. A row that would have
    // fallen back to `username` in the UI must not come back label-less.
    expect(map.get(nameless.id)!.name).toBe(`Bruger ${nameless.id}`);
  });

  it("answers the same identity to an anonymous reader", async () => {
    const map = await read([peer.id], null);
    expect(map.get(peer.id)!.name).toBe("Bo Bendtsen");
  });
});

/**
 * THE RELOCATED LEAK — the profile readers and a PRIVATE event's discussion
 *
 * `postVisible` IS `groupVisible` over the denormalised `posts.group_id`, and
 * a PRIVATE event hosted by a PUBLIC group is exactly the shape where that is
 * not the whole rule: the group key admits the world, the event key admits
 * only effective members. Round one gave `/posts/*` the container half; the
 * two PROFILE readers in `src/data/auth.ts` still keyed on the group alone,
 * so the body the `/posts/*` readers were fixed to withhold came back out
 * through the profile — as an excerpt on the legacy surface, and as a COUNT
 * on /api/v1.
 *
 *   `listRecentActivity`  `GET /theta/users/{username}/profile` (anonymous-
 *                         readable, live) rendered `left(body_raw, 200)` of
 *                         the private event's post under the public hosting
 *                         group's name.
 *   `countProfilePosts`   `GET /api/v1/users/{id}` published a `postCount`
 *                         that included it — an enumeration oracle over the
 *                         whole id space for an unauthenticated caller.
 *
 * Both assert BOTH directions: a member of the hosting group, whom the event
 * admits, still sees the excerpt and is still counted.
 */
describe("the profile readers and a private event hosted by a public group", () => {
  let hostG: SeededGroup;
  let evAuthor: SeededUser;
  let evMember: SeededUser;
  let privateEventId: number;
  let openEventId: number;

  beforeAll(async () => {
    hostG = await createGroup({ privacyLevel: "public_group", slug: uniq("vaert") });
    evAuthor = await createUser({ name: "Begivenhedsforfatter" });
    evMember = await createUser({ name: "Begivenhedsmedlem" });
    await createMembership(evAuthor.id, hostG.id, { role: "member" });
    await createMembership(evMember.id, hostG.id, { role: "member" });
    cookies[evMember.id] = await signIn(evMember.id);

    const [priv] = await admin<{ id: number }[]>`
      INSERT INTO events (author_id, title, starts_at, is_private)
      VALUES (${evAuthor.id}, 'Hemmelig begivenhed', now() + interval '7 days', true)
      RETURNING id`;
    privateEventId = Number(priv!.id);
    await admin`INSERT INTO event_groups (event_id, group_id)
                VALUES (${privateEventId}, ${hostG.id})`;
    await admin`
      INSERT INTO posts (container_type, container_id, group_id, author_id,
                         body_raw, body_html)
      VALUES ('event', ${privateEventId}, ${hostG.id}, ${evAuthor.id},
              'HEMMELIG-KROP-I-BEGIVENHED', '<p>HEMMELIG-KROP-I-BEGIVENHED</p>')`;

    const [open] = await admin<{ id: number }[]>`
      INSERT INTO events (author_id, title, starts_at, is_private)
      VALUES (${evAuthor.id}, 'Aaben begivenhed', now() + interval '7 days', false)
      RETURNING id`;
    openEventId = Number(open!.id);
    await admin`INSERT INTO event_groups (event_id, group_id)
                VALUES (${openEventId}, ${hostG.id})`;
    await admin`
      INSERT INTO posts (container_type, container_id, group_id, author_id,
                         body_raw, body_html)
      VALUES ('event', ${openEventId}, ${hostG.id}, ${evAuthor.id},
              'AABEN-KROP-I-BEGIVENHED', '<p>AABEN-KROP-I-BEGIVENHED</p>')`;
  });

  /**
   * The excerpt half is retired with its reader. The count half is below.
   *
   * Two tests stood here, driving `GET /theta/users/{username}/profile` — the
   * anonymous-readable profile page that rendered `left(body_raw, 200)` of a
   * recent post — in both directions: withheld from a stranger, served to a
   * member of the hosting group.
   *
   * Step 4 deleted that route, and `src/data/auth.ts#listRecentActivity` with
   * it, because THE PRODUCT NO LONGER HAS THE FEATURE: §2.2 designs one
   * profile operation, `GET /users/{id}`, which returns counts and no activity
   * list at all, and `next-app/app/profil/[id]/ProfileClient.tsx` renders no
   * such list. There is no v1 route to move the assertion to; there is no
   * excerpt on any wire to withhold.
   *
   * WHAT IS NOT RETIRED is the leak itself. The bug this describe exists for is
   * `postVisible` keying on the denormalised `posts.group_id` alone, and the
   * COUNT reader (`countProfilePosts`) is the other half of it — an
   * enumeration oracle over the whole id space for an unauthenticated caller,
   * which is the WORSE half. It is pinned in both directions immediately
   * below, and the fixture above is unchanged, so the private event's post is
   * still there to be leaked if the predicate regresses.
   */

  it("does not count the private event's post in GET /users/{id}", async () => {
    const res = await get(`/api/v1/users/${evAuthor.id}`, stranger);
    expect(res.statusCode).toBe(200);
    // Only the OPEN event's post is countable by somebody the event refuses.
    expect(res.json().data.postCount).toBe(1);
    expect(res.json().data.commentCount).toBe(0);
  });

  it("still counts it for a member of the hosting group", async () => {
    const res = await get(`/api/v1/users/${evAuthor.id}`, evMember);
    expect(res.json().data.postCount).toBe(2);
  });

  /**
   * THE COMMENT COUNTER IS THE SAME COLUMN, one `FILTER` over. A comment
   * inside the private event's discussion must not move `commentCount`
   * either — the count is the oracle, whichever half of it moves.
   */
  it("does not count a comment inside the private event either", async () => {
    const [root] = await admin<{ id: number }[]>`
      SELECT id FROM posts
       WHERE container_type = 'event' AND container_id = ${privateEventId}
         AND parent_id IS NULL LIMIT 1`;
    const [c] = await admin<{ id: number }[]>`
      INSERT INTO posts (container_type, container_id, group_id, parent_id,
                         author_id, body_raw, body_html)
      VALUES ('event', ${privateEventId}, ${hostG.id}, ${Number(root!.id)},
              ${evMember.id}, 'HEMMELIG-KOMMENTAR', '<p>HEMMELIG-KOMMENTAR</p>')
      RETURNING id`;
    try {
      const res = await get(`/api/v1/users/${evMember.id}`, stranger);
      expect(res.json().data.commentCount).toBe(0);
      const asMember = await get(`/api/v1/users/${evMember.id}`, evMember);
      expect(asMember.json().data.commentCount).toBe(1);
    } finally {
      await admin`DELETE FROM posts WHERE id = ${Number(c!.id)}`;
    }
  });
});
