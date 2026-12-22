import { readFileSync } from "node:fs";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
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
 * THE GROUP-PAGE SLICE — spec §4.2
 *
 * Four endpoints, chosen because between them they exercise every mechanism
 * the rest of the port inherits:
 *
 *   GET  /api/v1/groups/{ref}
 *   GET  /api/v1/groups/{ref}/posts
 *   POST /api/v1/groups/{ref}/posts
 *   PUT  /api/v1/posts/{id}/reaction
 *
 * THE MATRIX BELOW IS THE TEMPLATE EVERY LATER DOMAIN COPIES (§4.2). It is
 * privacy × role × path, with a REAL anonymous viewer rather than a mocked
 * one, because the bug it exists to prevent — PR #107 — was precisely a
 * group-scoped read that ignored group privacy for an anonymous caller. The
 * headline assertion is not "anonymous gets 404": it is that the 404 for a
 * private group's posts is BYTE-IDENTICAL to the 404 for a group that does not
 * exist. A body, a status or a header that differs is a way to enumerate
 * private groups, and so is a timing branch.
 */

let app: FastifyInstance;

/** The principals. One user per row of the matrix, so nothing is reused. */
let owner: SeededUser; //     active admin of every fixture group
let member: SeededUser; //    active member
let moderator: SeededUser; // active moderator
let pending: SeededUser; //   applied, not approved — grants NOTHING
let banned: SeededUser; //    was a member, is not
let stranger: SeededUser; //  signed in, no relationship
let siteAdmin: SeededUser; // platform staff, in no group
let parentAdmin: SeededUser; // admin of the PARENT of `childG`

let publicG: SeededGroup;
let privateG: SeededGroup;
let secretG: SeededGroup;
let parentG: SeededGroup;
let childG: SeededGroup;

const cookies: Record<string, string> = {};

/** A group id that certainly does not exist — the control for every 404. */
const MISSING_ID = 987_654_321;

/** D6: a cookie-authenticated mutation must name its client. */
const CLIENT = { "x-theta-client": "theta-test/1.0" };

let publicPostId: number;
let privatePostId: number;
let secretPostId: number;

beforeAll(async () => {
  app = await buildServer();
  await app.ready();

  owner = await createUser({ name: "Ejer" });
  member = await createUser({ name: "Medlem" });
  moderator = await createUser({ name: "Moderator" });
  pending = await createUser({ name: "Ansøger" });
  banned = await createUser({ name: "Bortvist" });
  stranger = await createUser({ name: "Fremmed" });
  siteAdmin = await createUser({ name: "Site Admin", admin: true });
  parentAdmin = await createUser({ name: "Foraeldre Admin" });

  for (const [name, user] of Object.entries({
    owner,
    member,
    moderator,
    pending,
    banned,
    stranger,
    siteAdmin,
    parentAdmin,
  })) {
    cookies[name] = await signIn(user.id);
  }

  publicG = await createGroup({ privacyLevel: "public_group", slug: uniq("aaben") });
  privateG = await createGroup({ privacyLevel: "private_group", slug: uniq("privat") });
  secretG = await createGroup({ privacyLevel: "secret_group", slug: uniq("hemmelig") });
  parentG = await createGroup({ privacyLevel: "public_group", slug: uniq("foraeldre") });
  childG = await createGroup({
    privacyLevel: "private_group",
    slug: uniq("barn"),
    parentId: parentG.id,
  });

  for (const group of [publicG, privateG, secretG]) {
    await createMembership(owner.id, group.id, { role: "admin" });
    await createMembership(member.id, group.id);
    await createMembership(moderator.id, group.id, { role: "moderator" });
    await createMembership(pending.id, group.id, { status: "pending" });
    await createMembership(banned.id, group.id, { status: "banned" });
  }
  await createMembership(parentAdmin.id, parentG.id, { role: "admin" });

  publicPostId = await createPost({
    groupId: publicG.id,
    authorId: owner.id,
    bodyRaw: "Hej fra den åbne gruppe",
  });
  privatePostId = await createPost({
    groupId: privateG.id,
    authorId: owner.id,
    bodyRaw: "Hemmeligt for udenforstående",
  });
  secretPostId = await createPost({
    groupId: secretG.id,
    authorId: owner.id,
    bodyRaw: "Kun for de indviede",
  });
  await createPost({
    groupId: childG.id,
    authorId: owner.id,
    bodyRaw: "I undergruppen",
  });
});

afterAll(async () => {
  await app.close();
  await closeFactories();
});

// helpers

interface Envelope<T> {
  data: T;
  page?: { nextCursor: string | null; hasMore: boolean; limit: number };
  meta: { requestId: string; state?: string; unchanged?: true; idempotentReplay?: true };
}

function get(url: string, who?: string) {
  return app.inject({
    method: "GET",
    url,
    ...(who ? { headers: { cookie: cookies[who]! } } : {}),
  });
}

function write(
  method: "POST" | "PUT" | "DELETE",
  url: string,
  who: string | null,
  body?: unknown,
  extra: Record<string, string> = {},
) {
  return app.inject({
    method,
    url,
    headers: {
      ...CLIENT,
      ...(who ? { cookie: cookies[who]! } : {}),
      ...extra,
    },
    ...(body === undefined ? {} : { payload: body as object }),
  });
}

function newKey(): string {
  return `key-${Math.random().toString(36).slice(2)}-${Date.now()}`;
}

function createPostBody(text: string, extra: Record<string, unknown> = {}) {
  return { bodyMarkdown: text, ...extra };
}

// GET /groups/{ref} — the EXISTENCE rule, and D8's slug-or-id

describe("GET /api/v1/groups/{ref}", () => {
  it("answers to the id and to the slug with the same resource (D8)", async () => {
    const byId = await get(`/api/v1/groups/${publicG.id}`);
    const bySlug = await get(`/api/v1/groups/${publicG.slug}`);

    expect(byId.statusCode).toBe(200);
    expect(bySlug.statusCode).toBe(200);

    const a = byId.json<Envelope<Record<string, unknown>>>();
    const b = bySlug.json<Envelope<Record<string, unknown>>>();
    // Everything but the per-response request id is identical: the two paths
    // are the same resource, which is what deletes `useGroupBySlug` and the
    // by-slug -> id -> request waterfall behind it.
    expect(a.data).toEqual(b.data);
    expect(a.data.id).toBe(publicG.id);
    expect(a.data.slug).toBe(String(publicG.id));
  });

  it("is case-insensitive on the slug but not on the id space", async () => {
    const upper = await get(`/api/v1/groups/${publicG.slug.toUpperCase()}`);
    expect(upper.statusCode).toBe(200);

    // A group whose slug were all digits would make `{ref}` ambiguous. The
    // database forbids it (drizzle/0012), so a numeric ref is unambiguously
    // an id — and an id that does not exist is a plain 404.
    const numeric = await get(`/api/v1/groups/${MISSING_ID}`);
    expect(numeric.statusCode).toBe(404);
  });

  it("shows a PRIVATE group's shell to a stranger and to anonymous", async () => {
    for (const who of [undefined, "stranger", "pending", "banned"]) {
      const res = await get(`/api/v1/groups/${privateG.slug}`, who);
      expect(res.statusCode, `shell for ${who ?? "anonymous"}`).toBe(200);
      const { data } = res.json<Envelope<{ privacyLevel: string; can: Record<string, boolean> }>>();
      expect(data.privacyLevel).toBe("private_group");
      // The shell exists so somebody can decide to apply. That is what the
      // capability says, and for the banned and the pending it says no.
      expect(data.can.createPost).toBe(false);
    }
  });

  it("hides a SECRET group from everyone who is not in it — identically to a missing one", async () => {
    const missing = await get(`/api/v1/groups/${MISSING_ID}`);

    for (const who of [undefined, "stranger", "siteAdmin", "pending", "banned"]) {
      const res = await get(`/api/v1/groups/${secretG.slug}`, who);
      expect(res.statusCode, `secret for ${who ?? "anonymous"}`).toBe(404);
      // Ruling 3: NO AMBIENT SUPERUSER. `siteAdmin` is platform staff and is
      // in this list on purpose — a site admin sees a secret group only by
      // membership; cross-cutting reads live under audited `/admin/*`.
      expect(res.json<{ error: unknown }>().error).toEqual(
        missing.json<{ error: unknown }>().error,
      );
    }

    const asMember = await get(`/api/v1/groups/${secretG.slug}`, "member");
    expect(asMember.statusCode).toBe(200);
  });

  it("carries the capabilities the routes actually enforce (D11)", async () => {
    const rows: [string, Partial<Record<string, boolean>>][] = [
      ["owner", { readContent: true, createPost: true, moderate: true, administer: true, join: false }],
      ["moderator", { readContent: true, createPost: true, moderate: true, administer: false }],
      ["member", { readContent: true, createPost: true, moderate: false, administer: false, leave: true, withdraw: false }],
      // The shell is readable and the CONTENT is not — the two rules, in one
      // capability block. This is the boolean the frontend's lock panel reads
      // instead of recomputing `privacy_level === "private" && !member`.
      //
      // `leave: false, withdraw: true` is the pair OSO-478 added. One address
      // (`DELETE …/membership`) answers both, but ending a membership and
      // taking an application back are different acts to the person doing
      // them, so the block says which one this viewer is looking at.
      ["pending", { readContent: false, createPost: false, join: false, leave: false, withdraw: true }],
      ["banned", { readContent: false, createPost: false, join: false, withdraw: false }],
      ["stranger", { readContent: false, createPost: false, join: true, withdraw: false }],
    ];

    for (const [who, expected] of rows) {
      const res = await get(`/api/v1/groups/${privateG.slug}`, who);
      const { data } = res.json<Envelope<{ can: Record<string, boolean> }>>();
      for (const [capability, value] of Object.entries(expected)) {
        expect(data.can[capability], `${who}.can.${capability}`).toBe(value);
      }
    }

    // Anonymous can do nothing, and `join` is false rather than true-with-a-
    // login-prompt: the capability describes what THIS viewer may do.
    const anon = await get(`/api/v1/groups/${privateG.slug}`);
    const { data } = anon.json<Envelope<{ can: Record<string, boolean> }>>();
    expect(Object.values(data.can).every((v) => v === false)).toBe(true);
  });

  it("gives the privileged counters only to the viewers who can act on them", async () => {
    const asAdmin = await get(`/api/v1/groups/${privateG.slug}`, "owner");
    const asMod = await get(`/api/v1/groups/${privateG.slug}`, "moderator");
    const asMember = await get(`/api/v1/groups/${privateG.slug}`, "member");

    type Counts = { pendingCounts: { requests: number | null; flags: number } | null };
    // One pending applicant was seeded on every fixture group.
    expect(asAdmin.json<Envelope<Counts>>().data.pendingCounts?.requests).toBe(1);
    /**
     * A MODERATOR NOW SEES THE APPROVAL QUEUE TOO — ruling O-20a changed this.
     *
     * This used to assert `null`, and the reason was sound at the time:
     * approving was admin-gated, so showing a moderator the number would have
     * linked them straight to a 403. `drizzle/0017` gave moderators a real RLS
     * write arm on `memberships`, so approving is now something they can
     * actually do, and withholding the count would hide a queue they are
     * expected to work.
     */
    expect(asMod.json<Envelope<Counts>>().data.pendingCounts?.requests).toBe(1);
    expect(asMod.json<Envelope<Counts>>().data.pendingCounts?.flags).toBe(0);
    expect(asMember.json<Envelope<Counts>>().data.pendingCounts).toBeNull();
  });

  /**
   * The count is computed only where `app_is_group_moderator` holds (it read
   * every membership of every listed group before, 2026-12-07). That SQL rule
   * must admit everyone the serializer's `canModerate` does, or a moderator
   * gets the badge with a 0 in it: the INHERITED admin of a parent included.
   */
  it("counts the queue for an admin inherited from the parent group", async () => {
    const applicant = await createUser({ name: "Ansoeger Barn" });
    await createMembership(applicant.id, childG.id, { status: "pending" });
    const res = await get(`/api/v1/groups/${childG.slug}`, "parentAdmin");
    type Counts = { pendingCounts: { requests: number | null } | null };
    expect(res.json<Envelope<Counts>>().data.pendingCounts?.requests).toBe(1);
  });

  it("counts a private group's members for the stranger the shell exists for (F-3)", async () => {
    const res = await get(`/api/v1/groups/${privateG.slug}`, "stranger");
    const { data } = res.json<Envelope<{ memberCount: number; memberCountBasis: string }>>();
    // owner + member + moderator are active; pending and banned are not.
    expect(data.memberCount).toBe(3);
    expect(data.memberCountBasis).toBe("live");
  });

  it("refuses an unknown query parameter rather than ignoring it (§1.4)", async () => {
    const res = await get(`/api/v1/groups/${publicG.slug}?expand=members`);
    expect(res.statusCode).toBe(400);
    expect(res.json<{ error: { code: string } }>().error.code).toBe("unknownParameter");
  });
});

// GET /groups/{ref}/posts — the CONTENT rule. The PR #107 regression test.

describe("GET /api/v1/groups/{ref}/posts", () => {
  it("serves a public group's feed to a real anonymous viewer (C11)", async () => {
    const res = await get(`/api/v1/groups/${publicG.slug}/posts`);
    expect(res.statusCode).toBe(200);

    const body = res.json<Envelope<{ id: number; bodyHtml: string }[]>>();
    expect(body.data.map((p) => p.id)).toContain(publicPostId);
    expect(body.page?.limit).toBe(20);
    expect(body.meta.state).toMatch(/^st_/);
  });

  /**
   * The one this slice exists for.
   *
   * A private group's shell is 200 and its posts are 404, and that 404 has to
   * be indistinguishable from a group that never existed — otherwise the pair
   * of responses is an oracle for "is there a private group at this slug".
   */
  it("answers a private group's posts with a 404 IDENTICAL to a nonexistent group's", async () => {
    const missing = await get(`/api/v1/groups/${MISSING_ID}/posts`);
    expect(missing.statusCode).toBe(404);

    for (const who of [undefined, "stranger", "pending", "banned", "siteAdmin"]) {
      const denied = await get(`/api/v1/groups/${privateG.slug}/posts`, who);

      expect(denied.statusCode, `posts for ${who ?? "anonymous"}`).toBe(404);
      expect(denied.body).toBe(missing.body.replace(missing.json<Envelope<null>>().meta.requestId, denied.json<Envelope<null>>().meta.requestId));
      expect(denied.headers["content-type"]).toBe(missing.headers["content-type"]);
      // And nothing about the group leaks through a header either.
      expect(JSON.stringify(denied.body)).not.toContain(privateG.slug);
    }

    // The shell, meanwhile, is 200 for exactly those viewers. The two rules
    // are different and both are declared, not inferred.
    expect((await get(`/api/v1/groups/${privateG.slug}`)).statusCode).toBe(200);
  });

  it("serves the same feed to an active member, a moderator and an admin", async () => {
    for (const who of ["member", "moderator", "owner"]) {
      const res = await get(`/api/v1/groups/${privateG.slug}/posts`, who);
      expect(res.statusCode, who).toBe(200);
      expect(res.json<Envelope<{ id: number }[]>>().data.map((p) => p.id)).toContain(
        privatePostId,
      );
    }
  });

  it("serves a secret group's feed to its members and 404s it for everyone else", async () => {
    const asMember = await get(`/api/v1/groups/${secretG.slug}/posts`, "member");
    expect(asMember.statusCode).toBe(200);
    expect(asMember.json<Envelope<{ id: number }[]>>().data.map((p) => p.id)).toContain(
      secretPostId,
    );

    for (const who of [undefined, "stranger", "siteAdmin", "pending"]) {
      expect((await get(`/api/v1/groups/${secretG.slug}/posts`, who)).statusCode).toBe(404);
    }
  });

  /**
   * Quirk G4/QR5, closed by `effective_memberships` (drizzle/0010): an admin
   * of a PARENT group reads a private sub-group's content without holding a
   * membership row on it. Asserted here because the service layer has always
   * said so and the database used to disagree.
   */
  it("admits a parent group's admin to a private sub-group's feed", async () => {
    const res = await get(`/api/v1/groups/${childG.slug}/posts`, "parentAdmin");
    expect(res.statusCode).toBe(200);
    expect(res.json<Envelope<unknown[]>>().data.length).toBe(1);

    // …and the capability block does NOT promise them a write, because an
    // inherited admin holds no active membership row and the RLS write
    // policies ask for one.
    const shell = await get(`/api/v1/groups/${childG.slug}`, "parentAdmin");
    const { data } = shell.json<Envelope<{ can: Record<string, boolean> }>>();
    expect(data.can.moderate).toBe(true);
    expect(data.can.createPost).toBe(false);
  });

  it("carries a bounded, ancestor-closed comment preview on the card", async () => {
    // Comments belong to the post the feed is already returning, so the
    // preview costs no extra request — that is the whole point of putting it
    // back on the card rather than behind `GET /posts/{id}/comments`.
    const parent = await createPost({
      groupId: publicG.id,
      authorId: owner.id,
      bodyRaw: "Et spørgsmål",
      parentId: publicPostId,
    });
    const reply = await createPost({
      groupId: publicG.id,
      authorId: member.id,
      bodyRaw: "Et svar",
      parentId: parent,
    });

    const res = await get(`/api/v1/groups/${publicG.slug}/posts`, "member");
    const cards = res.json<Envelope<Record<string, unknown>[]>>().data;
    const card = cards.find((c) => c["id"] === publicPostId)!;
    const comments = card["comments"] as Record<string, unknown>[];

    expect(comments.map((c) => c["id"])).toEqual([parent, reply]);
    // The reply names its parent BY ID, and that parent is in the same array —
    // the client never has to fetch to render the nesting.
    expect(comments[0]!["parentId"]).toBeNull();
    expect(comments[1]!["parentId"]).toBe(parent);
    // `replyCount` is deliberately NOT asserted here: it is a denormalised
    // counter that `refreshThreadCounters` maintains on the write path, and
    // this fixture inserts rows straight into the table. Asserting it would
    // test the factory, not the preview.

    expect(Object.keys(comments[1]!).sort()).toEqual([
      // §6.1 ruling 1: the opaque per-group author ref. It is `null` here and
      // for every viewer but a moderator of the group looking at an ANONYMOUS
      // comment — the KEY is always present, because D14 says an absent
      // optional is null and never a missing key.
      "anonymousAuthorRef",
      "attachments",
      "author",
      "authorAffiliation",
      // Contracts §6: an external verification's badge, `null` here (no rule).
      "authorBadge",
      // OSO-777: the body as blocks, beside the HTML.
      "bodyBlocks",
      "bodyFormat",
      "bodyHtml",
      // OSO-1663: the "Forfatter til opslaget" chip, `false` on a named comment.
      "byAnonymousPostAuthor",
      // The preview used to stop short of `can`, and the card drew its
      // comments' controls off it — so every comment in every feed lost its
      // edit/delete/hide menu and its report link, for its own author too
      // (OSO-538). A glance you may act on has to say what may be done.
      "can",
      "createdAt",
      // OSO-568: the link whose preview card the author closed in the
      // composer, or `null`. On the preview because the card is derived from
      // the body at render time — a comment shown without it draws a card its
      // author closed.
      "dismissedLinkPreviewUrl",
      "editedAt",
      "id",
      "isAnonymous",
      // OSO-2354: the viewer saved it ("Gem kommentar"), private to them.
      "isBookmarked",
      // OSO-582: held, and on the page anyway — for its author and for a
      // moderator of the group. `false` here and for everybody else, who
      // never receive the row at all.
      "isHidden",
      "parentId",
      // OSO-490 §4: when the comment became everybody's, or `null` while it
      // waits on a video. Present on the preview too, because a feed card is
      // where the author meets their own still-encoding comment.
      "publishedAt",
      "reactions",
      "replyCount",
      // OSO-1192: the connected app a person wrote it through, `null` here.
      "viaApp",
    ]);
    // The reply is the MEMBER's own, and this viewer is that member.
    expect(comments[1]!["can"]).toEqual({
      edit: true,
      delete: true,
      hide: false,
      unhide: false,
      react: true,
      reply: true,
      // False on your own comment — the same fourth arm a post's `flag` has.
      flag: false,
      // Nor report their own to Theta (OSO-1594).
      reportIllegal: false,
      // A plain member, and the group's documents are moderators' (OSO-1143).
      addToDocuments: false,
      // Their own: deleting it tells nobody (OSO-672).
      removalNotifiesAuthor: false,
      // A member may save a comment in their group's feed (OSO-2354).
      bookmark: true,
    });
  });

  it("shapes each card the way the contract says, and no wider (§3.2)", async () => {
    const res = await get(`/api/v1/groups/${publicG.slug}/posts`, "member");
    const card = res.json<Envelope<Record<string, unknown>[]>>().data[0]!;

    expect(Object.keys(card).sort()).toEqual([
      // §6.1 ruling 1 — see the note on the comment preview above.
      "anonymousAuthorRef",
      // Contracts §4.1: a connected app's card, `null` here (no app).
      "appCard",
      "attachments",
      "author",
      "authorAffiliation",
      // Contracts §6: an external verification's badge, `null` here (no rule).
      "authorBadge",
      // OSO-777: the body as blocks, beside the HTML.
      "bodyBlocks",
      "bodyFormat",
      "bodyHtml",
      "broadcast",
      "bumpedAt",
      "can",
      "comments",
      "createdAt",
      // OSO-568 — see the comment preview above.
      "dismissedLinkPreviewUrl",
      "editedAt",
      "excerpt",
      "group",
      "id",
      "isAnonymous",
      "isBookmarked",
      // OSO-582 — see the comment preview above. It moved up from `Post`
      // when a feed became a place a held row can appear.
      "isHidden",
      "isPinned",
      // OSO-931 — readable by anyone with the link (the "Offentligt" badge).
      "isPublic",
      // OSO-1640 — the viewer switched the post's notifications off.
      "notificationsMuted",
      "permalink",
      "polls",
      // OSO-490 §4 — see the comment preview above.
      "publishedAt",
      "reactions",
      "replyCount",
      "title",
      // OSO-646 — the trailing gap button's honest count; see the comment
      // preview above.
      "topLevelCommentCount",
      // OSO-622 — the unread pair; null mark + 0 means quiet, and the mark
      // deliberately does not move the `?ifChanged=` token (see below).
      "unreadCommentCount",
      // Contracts §4: the app a post came in through, `null` here.
      "viaApp",
      "viewerLastSeenAt",
    ]);
    // Nothing named after Discourse survived (§1.2). `comments` is a BOUNDED
    // preview — the thing the old `topComments` was not — so that name staying
    // absent is still the assertion worth making.
    for (const gone of ["cooked", "raw", "post_number", "topic_id", "topComments", "first_post_id"]) {
      expect(card).not.toHaveProperty(gone);
    }
  });
});

// Cursor pagination (§1.3 / D4)

describe("cursor pagination", () => {
  let pagedG: SeededGroup;
  const ids: number[] = [];

  beforeAll(async () => {
    pagedG = await createGroup({ privacyLevel: "public_group", slug: uniq("sider") });
    await createMembership(member.id, pagedG.id);
    for (let i = 0; i < 7; i += 1) {
      ids.push(
        await createPost({
          groupId: pagedG.id,
          authorId: member.id,
          bodyRaw: `Opslag ${i}`,
        }),
      );
    }
  });

  it("walks every row exactly once and stops honestly", async () => {
    const seen: number[] = [];
    let cursor: string | null = null;
    let pages = 0;

    for (;;) {
      const url =
        `/api/v1/groups/${pagedG.slug}/posts?limit=3` +
        (cursor ? `&cursor=${encodeURIComponent(cursor)}` : "");
      const res = await get(url, "member");
      expect(res.statusCode).toBe(200);

      const body = res.json<Envelope<{ id: number }[]>>();
      seen.push(...body.data.map((p) => p.id));
      pages += 1;
      if (!body.page?.hasMore) {
        // `hasMore: false` and a null cursor are the same statement, and the
        // client's `getNextPageParam` reads the cursor.
        expect(body.page?.nextCursor).toBeNull();
        break;
      }
      cursor = body.page.nextCursor;
      expect(cursor).toBeTruthy();
      expect(pages).toBeLessThan(10);
    }

    expect(pages).toBe(3);
    expect(new Set(seen).size).toBe(7);
    // Newest first, and the ids were created in order.
    expect(seen).toEqual([...ids].reverse());
  });

  it("refuses a cursor from a different sort (400 cursorMismatch)", async () => {
    const first = await get(`/api/v1/groups/${pagedG.slug}/posts?limit=3`, "member");
    const cursor = first.json<Envelope<unknown[]>>().page!.nextCursor!;

    const wrongSort = await get(
      `/api/v1/groups/${pagedG.slug}/posts?limit=3&sort=popular&cursor=${encodeURIComponent(cursor)}`,
      "member",
    );
    expect(wrongSort.statusCode).toBe(400);
    expect(wrongSort.json<{ error: { code: string } }>().error.code).toBe("cursorMismatch");

    // And a cursor from ANOTHER GROUP's feed, which is the same failure with a
    // worse consequence if it were allowed to page.
    const otherGroup = await get(
      `/api/v1/groups/${publicG.slug}/posts?limit=3&cursor=${encodeURIComponent(cursor)}`,
      "member",
    );
    expect(otherGroup.statusCode).toBe(400);
  });

  it("refuses a tampered cursor", async () => {
    const first = await get(`/api/v1/groups/${pagedG.slug}/posts?limit=3`, "member");
    const cursor = first.json<Envelope<unknown[]>>().page!.nextCursor!;
    const [body, mac] = cursor.split(".");

    // The signature is over the blob, so editing the blob invalidates it —
    // which is what stops a caller from choosing which rows a query starts at.
    const forged = `${Buffer.from(
      JSON.stringify({ f: "x", u: true, k: "1970-01-01T00:00:00Z", i: 1 }),
    ).toString("base64url")}.${mac}`;
    expect((await get(`/api/v1/groups/${pagedG.slug}/posts?cursor=${forged}`, "member")).statusCode).toBe(400);
    expect(body).toBeTruthy();
  });

  it("caps and validates ?limit=", async () => {
    expect((await get(`/api/v1/groups/${pagedG.slug}/posts?limit=101`, "member")).statusCode).toBe(400);
    expect((await get(`/api/v1/groups/${pagedG.slug}/posts?limit=0`, "member")).statusCode).toBe(400);
    const ok = await get(`/api/v1/groups/${pagedG.slug}/posts?limit=100`, "member");
    expect(ok.statusCode).toBe(200);
    expect(ok.json<Envelope<unknown[]>>().page!.limit).toBe(100);
  });
});

// ?ifChanged= (§1.10) — the test the spec says every pollable read must have

describe("?ifChanged= on the group feed", () => {
  let pollG: SeededGroup;
  let postId: number;

  async function stateNow(who = "member"): Promise<string> {
    const res = await get(`/api/v1/groups/${pollG.slug}/posts`, who);
    return res.json<Envelope<unknown[]>>().meta.state!;
  }

  beforeAll(async () => {
    pollG = await createGroup({ privacyLevel: "public_group", slug: uniq("poll") });
    await createMembership(member.id, pollG.id);
    postId = await createPost({
      groupId: pollG.id,
      authorId: member.id,
      bodyRaw: "Noget at polle på",
    });
  });

  it("answers `unchanged` in the steady state", async () => {
    const state = await stateNow();
    const again = await get(
      `/api/v1/groups/${pollG.slug}/posts?ifChanged=${encodeURIComponent(state)}`,
      "member",
    );

    expect(again.statusCode).toBe(200);
    const body = again.json<Envelope<null>>();
    expect(body.data).toBeNull();
    expect(body.meta.unchanged).toBe(true);
    // The token comes back even though it did not move, so a client that keeps
    // only the last response still has one for the next poll.
    expect(body.meta.state).toBe(state);
    expect(body.page).toBeUndefined();
  });

  /**
   * ONE MUTATION PER RENDERED ELEMENT, and the token must move for every one.
   *
   * §1.10: "anything the document renders must move the state token", and it
   * names this exact failure — a token built from `updatedAt` moves for an
   * edit and NOT for a reaction, so the screen silently stops updating. Each
   * step below is a thing a `PostCard` draws.
   */
  it("moves the state token when ANY rendered element changes", async () => {
    let previous = await stateNow();
    const moved = async (what: string) => {
      const next = await stateNow();
      expect(next, what).not.toBe(previous);
      previous = next;
    };

    await admin`UPDATE posts SET body_html = '<p>redigeret</p>', edited_at = now() WHERE id = ${postId}`;
    await moved("an edit");

    await admin`
      INSERT INTO reactions (post_id, user_id, emoji) VALUES (${postId}, ${owner.id}, '👍')`;
    await moved("a reaction added");

    // A SWAP: one row deleted, one inserted, so the COUNT is unchanged. This
    // is why the fingerprint carries max(reaction.created_at) as well.
    await admin`DELETE FROM reactions WHERE post_id = ${postId} AND user_id = ${owner.id}`;
    await admin`
      INSERT INTO reactions (post_id, user_id, emoji) VALUES (${postId}, ${owner.id}, '🎉')`;
    await moved("a reaction swapped");

    await admin`UPDATE posts SET reply_count = reply_count + 1 WHERE id = ${postId}`;
    await moved("a reply count");

    await admin`UPDATE posts SET pinned_at = now() WHERE id = ${postId}`;
    await moved("a pin");

    await admin`
      INSERT INTO bookmarks (user_id, post_id) VALUES (${member.id}, ${postId})`;
    await moved("the viewer's own bookmark");

    // OSO-1640: `notificationsMuted` on the card. Off again with the count
    // back where it was, and on again with only the newest row moved.
    await admin`INSERT INTO post_mutes (post_id, user_id) VALUES (${postId}, ${member.id})`;
    await moved("the viewer's own post mute");
    await admin`DELETE FROM post_mutes WHERE post_id = ${postId} AND user_id = ${member.id}`;
    await moved("the post mute taken back");
    await admin`INSERT INTO post_mutes (post_id, user_id) VALUES (${postId}, ${member.id})`;
    await moved("the post muted again");

    const second = await createPost({
      groupId: pollG.id,
      authorId: member.id,
      bodyRaw: "Endnu et opslag",
    });
    await moved("a new post");

    await admin`UPDATE posts SET deleted_at = now() WHERE id = ${second}`;
    await moved("a deleted post");

    await admin`UPDATE posts SET hidden_at = now() WHERE id = ${postId}`;
    await moved("a hidden post");

    // A poll closing BY THE CLOCK: no column is written when `close_at`
    // passes, and the wire's `status` is derived from it — see the home
    // feed's copy of this step for the full reasoning.
    const pollRows = await admin<{ id: number }[]>`
      INSERT INTO polls (post_id, name, type, status, close_at)
      VALUES (${postId}, 'Hvornår?', 'regular', 'open', now() + interval '1 hour')
      RETURNING id`;
    await moved("a poll appearing");
    await admin`
      UPDATE polls SET close_at = now() - interval '1 second' WHERE id = ${pollRows[0]!.id}`;
    await moved("a poll crossing its closing time — `status` still says open");
  });

  /**
   * THE DELIBERATE EXCEPTION (OSO-622): the viewer's own `post_reads` mark
   * is rendered on the card and deliberately NOT watched by
   * `groupFeedFingerprint` — and at THIS read's 1 Hz cadence the omission is
   * the whole point: a continuously-dwelling viewer would otherwise turn
   * every tick into a full page rebuild, to deliver an un-highlight the
   * sticky-per-pageview design forbids. The full argument sits on
   * `homeFeedFingerprint`; the home feed's harness pins the same inverse.
   */
  it("does NOT move the token when only the viewer's own read mark advances (OSO-622)", async () => {
    const before = await stateNow();
    await admin`
      INSERT INTO post_reads (user_id, post_id, last_seen_at)
      VALUES (${member.id}, ${postId}, now())
      ON CONFLICT (user_id, post_id) DO UPDATE SET last_seen_at = now()`;
    expect(await stateNow()).toBe(before);
  });

  it("gives two different viewers two different tokens", async () => {
    // The document renders `can`, `mine` and `isBookmarked`, all of which are
    // per-viewer. One shared token would let one viewer's poll go quiet
    // because another viewer's document had not changed.
    const asMember = await stateNow("member");
    const asStranger = await stateNow("stranger");
    expect(asMember).not.toBe(asStranger);
  });

  it("does not report `unchanged` for a different page of the same feed", async () => {
    const first = await get(`/api/v1/groups/${pollG.slug}/posts?limit=1`, "member");
    const state = first.json<Envelope<unknown[]>>().meta.state!;

    // Same data, different page. The cursor is in the token because the
    // DOCUMENT is the page, not the feed.
    const other = await get(
      `/api/v1/groups/${pollG.slug}/posts?limit=2&ifChanged=${encodeURIComponent(state)}`,
      "member",
    );
    expect(other.json<Envelope<unknown[] | null>>().meta.unchanged).toBeUndefined();
  });

  it("hints its own cadence instead of the client hard-coding 1 Hz", async () => {
    const res = await get(`/api/v1/groups/${pollG.slug}/posts`, "member");
    expect(res.json<Envelope<unknown[]> & { meta: { pollAfterMs: number } }>().meta.pollAfterMs).toBe(1000);
  });
});

describe("POST /api/v1/groups/{ref}/posts", () => {
  it("creates a post and answers 201 with the resource and a Location", async () => {
    const res = await write("POST", `/api/v1/groups/${publicG.slug}/posts`, "member", createPostBody("Et nyt opslag"), { "idempotency-key": newKey() });

    expect(res.statusCode).toBe(201);
    const body = res.json<Envelope<{ id: number; bodyHtml: string; can: Record<string, boolean>; author: { id: number } | null }>>();
    expect(body.data.bodyHtml).toContain("Et nyt opslag");
    expect(body.data.author?.id).toBe(member.id);
    // The author's own capabilities come back with the post, so the composer
    // can render the card it just created without a second read.
    expect(body.data.can.edit).toBe(true);
    expect(res.headers["location"]).toBe(`/api/v1/posts/${body.data.id}`);
  });

  it("refuses a non-member of a PRIVATE group with 403, not 404 (§1.5)", async () => {
    for (const who of ["stranger", "pending", "banned"]) {
      const res = await write("POST", `/api/v1/groups/${privateG.slug}/posts`, who, createPostBody("nej"), { "idempotency-key": newKey() });
      expect(res.statusCode, who).toBe(403);
      expect(res.json<{ error: { code: string } }>().error.code).toBe("membershipRequired");
    }
  });

  it("refuses a non-member of a SECRET group with the 404 it gets everywhere else", async () => {
    const res = await write("POST", `/api/v1/groups/${secretG.slug}/posts`, "stranger", createPostBody("nej"), { "idempotency-key": newKey() });
    expect(res.statusCode).toBe(404);
    // The write refusal must not be the one place a secret group answers
    // differently from a group that does not exist.
    const missing = await write("POST", `/api/v1/groups/${MISSING_ID}/posts`, "stranger", createPostBody("nej"), { "idempotency-key": newKey() });
    expect(res.json<{ error: { code: string } }>().error.code).toBe(
      missing.json<{ error: { code: string } }>().error.code,
    );
  });

  it("answers 401 when signed out — not 403 (D7)", async () => {
    const res = await write("POST", `/api/v1/groups/${publicG.slug}/posts`, null, createPostBody("hej"), { "idempotency-key": newKey() });
    expect(res.statusCode).toBe(401);
    expect(res.headers["www-authenticate"]).toBe("Bearer");
  });

  it("requires X-Theta-Client on a cookie-authenticated mutation (D6)", async () => {
    const res = await app.inject({
      method: "POST",
      url: `/api/v1/groups/${publicG.slug}/posts`,
      headers: { cookie: cookies.member!, "idempotency-key": newKey() },
      payload: createPostBody("uden klientheader"),
    });
    expect(res.statusCode).toBe(403);
    expect(res.json<{ error: { code: string } }>().error.code).toBe("clientHeaderRequired");
  });

  it("refuses an empty post", async () => {
    const res = await write("POST", `/api/v1/groups/${publicG.slug}/posts`, "member", createPostBody("   "), { "idempotency-key": newKey() });
    expect(res.statusCode).toBe(422);
    expect(res.json<{ error: { code: string } }>().error.code).toBe("bodyEmpty");
  });

  it("refuses an anonymous post in a group that does not allow one (§1.12)", async () => {
    const res = await write("POST", `/api/v1/groups/${publicG.slug}/posts`, "member", createPostBody("hemmeligt", { isAnonymous: true }), { "idempotency-key": newKey() });
    expect(res.statusCode).toBe(422);
    expect(res.json<{ error: { code: string } }>().error.code).toBe("anonymousNotAllowed");
  });

  it("writes an anonymous post with NO author on the wire when the group allows it", async () => {
    await admin`UPDATE groups SET allow_anonymous_posts = true WHERE id = ${publicG.id}`;
    const res = await write("POST", `/api/v1/groups/${publicG.slug}/posts`, "member", createPostBody("anonymt", { isAnonymous: true }), { "idempotency-key": newKey() });
    await admin`UPDATE groups SET allow_anonymous_posts = false WHERE id = ${publicG.id}`;

    expect(res.statusCode).toBe(201);
    const { data } = res.json<Envelope<{ isAnonymous: boolean; author: unknown; can: Record<string, boolean> }>>();
    expect(data.isAnonymous).toBe(true);
    // `author: null`, not a placeholder user. Every viewer, including the
    // author, sees the same absence — but the AUTHOR still gets their own
    // affordances, because anonymity is not a disguise from yourself.
    expect(data.author).toBeNull();
    expect(data.can.edit).toBe(true);
  });

  describe("attachments are rows (§1.12)", () => {
    async function upload(ownerId: number): Promise<number> {
      const rows = await admin<{ id: number }[]>`
        INSERT INTO uploads (user_id, sha1, original_filename, url, extension, filesize, width, height)
        VALUES (${ownerId}, ${uniq("sha")}, 'billede.jpg', ${`/uploads/${uniq("f")}.jpg`},
                'jpg', 4321, 800, 600)
        RETURNING id`;
      return Number(rows[0]!.id);
    }

    it("attaches an upload the author owns, as a row with renditions", async () => {
      const uploadId = await upload(member.id);
      const res = await write("POST", `/api/v1/groups/${publicG.slug}/posts`, "member", createPostBody("med billede", { attachments: [{ uploadId, kind: "image" }] }), { "idempotency-key": newKey() });

      expect(res.statusCode).toBe(201);
      const { data } = res.json<Envelope<{ attachments: { uploadId: number; renditions: { thumb: string } | null; position: number }[] }>>();
      expect(data.attachments).toHaveLength(1);
      expect(data.attachments[0]!.uploadId).toBe(uploadId);
      expect(data.attachments[0]!.renditions?.thumb).toContain(String(uploadId));
      // No `![](upload://…)` token survived into the body, in either direction.
      expect(JSON.stringify(data)).not.toContain("upload://");
    });

    it("takes a post that is only a picture, with no text (OSO-1189)", async () => {
      const uploadId = await upload(member.id);
      const res = await write("POST", `/api/v1/groups/${publicG.slug}/posts`, "member", createPostBody("", { attachments: [{ uploadId }] }), { "idempotency-key": newKey() });

      expect(res.statusCode).toBe(201);
      const { data } = res.json<Envelope<{ bodyHtml: string; excerpt: string; attachments: unknown[] }>>();
      expect(data.attachments).toHaveLength(1);
      expect(data.bodyHtml).toBe("");
      expect(data.excerpt).toBe("");
    });

    it("refuses an upload belonging to somebody else, naming the field", async () => {
      const foreign = await upload(stranger.id);
      const res = await write("POST", `/api/v1/groups/${publicG.slug}/posts`, "member", createPostBody("tyveri", { attachments: [{ uploadId: foreign }] }), { "idempotency-key": newKey() });

      expect(res.statusCode).toBe(422);
      const { error } = res.json<{ error: { code: string; fields: { path: string; code: string }[] } }>();
      expect(error.code).toBe("attachmentNotOwned");
      expect(error.fields[0]!.path).toBe("attachments.0.uploadId");
    });
  });

  describe("Idempotency-Key (D13)", () => {
    it("is required", async () => {
      const res = await write("POST", `/api/v1/groups/${publicG.slug}/posts`, "member", createPostBody("uden nøgle"));
      expect(res.statusCode).toBe(400);
      expect(res.json<{ error: { message: string } }>().error.message).toContain("Idempotency-Key");
    });

    it("replays the original response instead of posting twice", async () => {
      const key = newKey();
      const body = createPostBody("kun én gang");

      const first = await write("POST", `/api/v1/groups/${publicG.slug}/posts`, "member", body, { "idempotency-key": key });
      const second = await write("POST", `/api/v1/groups/${publicG.slug}/posts`, "member", body, { "idempotency-key": key });

      expect(first.statusCode).toBe(201);
      expect(second.statusCode).toBe(201);

      const a = first.json<Envelope<{ id: number }>>();
      const b = second.json<Envelope<{ id: number }>>();
      expect(b.data.id).toBe(a.data.id);
      expect(b.meta.idempotentReplay).toBe(true);
      // …and the first response did NOT claim to be a replay.
      expect(a.meta.idempotentReplay).toBeUndefined();

      // One row, not two. This is the whole feature.
      const rows = await admin<{ n: number }[]>`
        SELECT count(*)::int AS n FROM posts
         WHERE group_id = ${publicG.id} AND body_raw = 'kun én gang'`;
      expect(rows[0]!.n).toBe(1);
    });

    it("refuses the same key with a different body (409)", async () => {
      const key = newKey();
      await write("POST", `/api/v1/groups/${publicG.slug}/posts`, "member", createPostBody("første"), { "idempotency-key": key });
      const clash = await write("POST", `/api/v1/groups/${publicG.slug}/posts`, "member", createPostBody("anden"), { "idempotency-key": key });

      expect(clash.statusCode).toBe(409);
      expect(clash.json<{ error: { code: string } }>().error.code).toBe("idempotencyKeyReused");
    });

    it("keys are per user, not global", async () => {
      const key = newKey();
      const mine = await write("POST", `/api/v1/groups/${publicG.slug}/posts`, "member", createPostBody("mit"), { "idempotency-key": key });
      const theirs = await write("POST", `/api/v1/groups/${publicG.slug}/posts`, "owner", createPostBody("mit"), { "idempotency-key": key });

      expect(mine.statusCode).toBe(201);
      expect(theirs.statusCode).toBe(201);
      expect(theirs.json<Envelope<{ id: number }>>().data.id).not.toBe(
        mine.json<Envelope<{ id: number }>>().data.id,
      );
    });

    it("leaves no claim behind when the request fails", async () => {
      const key = newKey();
      const failed = await write("POST", `/api/v1/groups/${publicG.slug}/posts`, "member", createPostBody("  "), { "idempotency-key": key });
      expect(failed.statusCode).toBe(422);

      // The claim is taken inside the transaction that does the work, so a
      // rollback takes it with it — the user pressing the button again after
      // fixing their post is a FIRST attempt, not a replay of a failure.
      const retry = await write("POST", `/api/v1/groups/${publicG.slug}/posts`, "member", createPostBody("nu med tekst"), { "idempotency-key": key });
      expect(retry.statusCode).toBe(201);
    });
  });
});

// PUT / DELETE /posts/{id}/reaction

describe("PUT /api/v1/posts/{id}/reaction", () => {
  it("returns the complete, authoritative summary so the client can splice it", async () => {
    await admin`DELETE FROM reactions WHERE post_id = ${publicPostId}`;
    const set = await write("PUT", `/api/v1/posts/${publicPostId}/reaction`, "member", { emoji: "👍" });
    expect(set.statusCode).toBe(200);

    const body = set.json<Envelope<{ postId: number; reactions: { counts: { emoji: string; count: number; mine: boolean }[]; mine: string | null } }>>();
    expect(body.data.postId).toBe(publicPostId);
    expect(body.data.reactions.mine).toBe("👍");
    expect(body.data.reactions.counts).toEqual([
      { emoji: "👍", count: 1, url: null, mine: true },
    ]);
  });

  type Summary = { counts: { emoji: string; count: number; mine: boolean }[]; mine: string | null };
  const summaryOf = (res: { json: <T>() => T }) => res.json<Envelope<{ reactions: Summary }>>().data.reactions;

  it("accumulates: several emojis per person, in the order first used (OSO-1242)", async () => {
    await admin`DELETE FROM reactions WHERE post_id = ${publicPostId}`;
    await write("PUT", `/api/v1/posts/${publicPostId}/reaction`, "owner", { emoji: "🎉" });
    await write("PUT", `/api/v1/posts/${publicPostId}/reaction`, "member", { emoji: "👍" });
    await write("PUT", `/api/v1/posts/${publicPostId}/reaction`, "member", { emoji: "🎉" });
    // The same emoji again is nothing: idempotent, and it does not move the
    // pill or make it the most recent.
    const res = await write("PUT", `/api/v1/posts/${publicPostId}/reaction`, "member", { emoji: "👍" });

    expect(res.statusCode).toBe(200);
    expect(summaryOf(res)).toEqual({
      counts: [
        { emoji: "🎉", count: 2, url: null, mine: true },
        { emoji: "👍", count: 1, url: null, mine: true },
      ],
      mine: "🎉",
    });
  });

  it("serialises two quick taps on one post: the later answer carries both emojis", async () => {
    await admin`DELETE FROM reactions WHERE post_id = ${publicPostId}`;
    const answers = await Promise.all(
      ["❤️", "👍"].map((emoji) => write("PUT", `/api/v1/posts/${publicPostId}/reaction`, "member", { emoji })),
    );
    // Whichever ran second saw the first's committed row (lockPostReactions);
    // without the lock each answered only its own.
    expect(answers.map((a) => summaryOf(a).counts.length).sort()).toEqual([1, 2]);
  });

  it("DELETE ?emoji= takes back that one; without it, the most recent (an old app build)", async () => {
    await admin`DELETE FROM reactions WHERE post_id = ${publicPostId}`;
    for (const emoji of ["👍", "🎉", "❤️"]) {
      await write("PUT", `/api/v1/posts/${publicPostId}/reaction`, "member", { emoji });
    }

    const one = await write("DELETE", `/api/v1/posts/${publicPostId}/reaction?emoji=${encodeURIComponent("🎉")}`, "member");
    expect(one.statusCode).toBe(200);
    expect(summaryOf(one).counts.map((c) => c.emoji)).toEqual(["👍", "❤️"]);
    expect(summaryOf(one).mine).toBe("❤️");

    const latest = await write("DELETE", `/api/v1/posts/${publicPostId}/reaction`, "member");
    expect(summaryOf(latest).counts.map((c) => c.emoji)).toEqual(["👍"]);
    expect(summaryOf(latest).mine).toBe("👍");
  });

  it("refuses an emoji with nothing visible in it, a lone U+FE0F (OSO-1242)", async () => {
    const res = await write("PUT", `/api/v1/posts/${publicPostId}/reaction`, "member", { emoji: "\uFE0F" });
    expect(res.statusCode).toBe(422);
  });

  it("0125 deletes stored blank emoji and nothing else", async () => {
    await admin`DELETE FROM reactions WHERE post_id = ${publicPostId}`;
    await admin`
      INSERT INTO reactions (post_id, user_id, emoji)
      SELECT ${publicPostId}, author_id, e FROM posts, unnest(ARRAY[${"\uFE0F"}, ${"\u200D\uFE0F"}, ${"❤️"}, ${"👍"}]) e
      WHERE posts.id = ${publicPostId}`;
    const file = readFileSync(new URL("../drizzle/0125_drop_blank_emoji.sql", import.meta.url), "utf8");
    for (const statement of file.split("--> statement-breakpoint")) await admin.unsafe(statement);
    const left = await admin<{ emoji: string }[]>`SELECT emoji FROM reactions WHERE post_id = ${publicPostId} ORDER BY emoji`;
    expect(left.map((r) => r.emoji).sort()).toEqual(["❤️", "👍"].sort());
  });

  it("refuses a 101st different emoji with 409, and still lets anyone join one", async () => {
    await admin`DELETE FROM reactions WHERE post_id = ${publicPostId}`;
    // A hundred different emojis, written straight to the table.
    const hundred = Array.from({ length: 100 }, (_, i) => String.fromCodePoint(0x1f300 + i));
    for (const [i, emoji] of hundred.entries()) {
      await admin`
        INSERT INTO reactions (post_id, user_id, emoji, created_at)
        SELECT ${publicPostId}, author_id, ${emoji}, now() - ${`${100 - i} minutes`}::interval
        FROM posts WHERE id = ${publicPostId}`;
    }

    const refused = await write("PUT", `/api/v1/posts/${publicPostId}/reaction`, "member", { emoji: "🎉" });
    expect(refused.statusCode).toBe(409);
    expect(refused.json<{ error: { code: string; message: string } }>().error).toMatchObject({
      code: "conflict",
      message: expect.stringContaining("ikke plads til flere forskellige reaktioner"),
    });

    const joined = await write("PUT", `/api/v1/posts/${publicPostId}/reaction`, "member", { emoji: hundred[3] });
    expect(joined.statusCode).toBe(200);
    expect(summaryOf(joined).counts).toHaveLength(100);
    expect(summaryOf(joined).counts[3]).toMatchObject({ emoji: hundred[3], count: 2, mine: true });
  });

  it("removes idempotently: DELETE with nothing to remove is 200 (QR8)", async () => {
    await admin`DELETE FROM reactions WHERE post_id = ${publicPostId}`;
    await write("DELETE", `/api/v1/posts/${publicPostId}/reaction`, "member");
    const again = await write("DELETE", `/api/v1/posts/${publicPostId}/reaction`, "member");

    expect(again.statusCode).toBe(200);
    expect(again.json<Envelope<{ reactions: { mine: string | null } }>>().data.reactions.mine).toBeNull();
  });

  it("404s a post the viewer cannot see, identically to one that does not exist", async () => {
    const invisible = await write("PUT", `/api/v1/posts/${privatePostId}/reaction`, "stranger", { emoji: "👍" });
    const missing = await write("PUT", `/api/v1/posts/${MISSING_ID}/reaction`, "stranger", { emoji: "👍" });

    expect(invisible.statusCode).toBe(404);
    expect(missing.statusCode).toBe(404);
    expect(invisible.json<{ error: unknown }>().error).toEqual(
      missing.json<{ error: unknown }>().error,
    );
  });

  it("refuses a signed-in non-member of a PUBLIC group with 403 (ruling 4's rule)", async () => {
    const res = await write("PUT", `/api/v1/posts/${publicPostId}/reaction`, "stranger", { emoji: "👍" });
    expect(res.statusCode).toBe(403);
    expect(res.json<{ error: { code: string } }>().error.code).toBe("membershipRequired");
  });

  it("answers 401 when signed out", async () => {
    const res = await write("PUT", `/api/v1/posts/${publicPostId}/reaction`, null, { emoji: "👍" });
    expect(res.statusCode).toBe(401);
  });
});

// D11: `can` is not decoration — false MEANS refused, true MEANS allowed

describe("capabilities correspond to what the routes enforce (§1.9 mechanism 3)", () => {
  /**
   * §1.9: "a test asserts, per resource and per principal, that
   * `can.x === false` implies the corresponding operation returns 403/404 and
   * vice versa". This is that test. It is what turns C21 — "the server allows
   * it, the UI just never offers it" — from a latent hole into a red build.
   */
  it("readContent says exactly what the posts endpoint answers", async () => {
    const principals = ["owner", "member", "pending", "banned", "stranger", "siteAdmin"];

    for (const group of [publicG, privateG]) {
      for (const who of principals) {
        const shell = await get(`/api/v1/groups/${group.slug}`, who);
        if (shell.statusCode !== 200) continue;
        const claimed = shell.json<Envelope<{ can: { readContent: boolean } }>>().data.can
          .readContent;

        const feed = await get(`/api/v1/groups/${group.slug}/posts`, who);
        expect(
          feed.statusCode === 200,
          `${who} in ${group.slug}: can.readContent=${claimed} but the feed was ${feed.statusCode}`,
        ).toBe(claimed);
      }
    }

    // Anonymous, which has no shell capability of its own to compare against
    // on a public group, still gets the same answer both ways.
    expect(
      (await get(`/api/v1/groups/${publicG.slug}`)).json<Envelope<{ can: { readContent: boolean } }>>()
        .data.can.readContent,
    ).toBe(true);
    expect(
      (await get(`/api/v1/groups/${privateG.slug}`)).json<Envelope<{ can: { readContent: boolean } }>>()
        .data.can.readContent,
    ).toBe(false);
  });

  it("createPost, for every principal on every privacy level", async () => {
    const principals = ["owner", "moderator", "member", "pending", "banned", "stranger", "siteAdmin"];

    for (const group of [publicG, privateG]) {
      for (const who of principals) {
        const shell = await get(`/api/v1/groups/${group.slug}`, who);
        if (shell.statusCode !== 200) continue;
        const claimed = shell.json<Envelope<{ can: { createPost: boolean } }>>().data.can.createPost;

        const attempt = await write("POST", `/api/v1/groups/${group.slug}/posts`, who, createPostBody(`fra ${who}`), { "idempotency-key": newKey() });

        expect(
          attempt.statusCode === 201,
          `${who} in ${group.slug}: can.createPost=${claimed} but POST was ${attempt.statusCode}`,
        ).toBe(claimed);
        if (!claimed) expect([403, 404]).toContain(attempt.statusCode);
      }
    }
  });

  it("react, for every principal that can see the post", async () => {
    for (const who of ["member", "stranger", "pending"]) {
      const feed = await get(`/api/v1/groups/${publicG.slug}/posts`, who);
      const card = feed
        .json<Envelope<{ id: number; can: { react: boolean } }[]>>()
        .data.find((p) => p.id === publicPostId)!;

      const attempt = await write("PUT", `/api/v1/posts/${publicPostId}/reaction`, who, { emoji: "😀" });
      expect(
        attempt.statusCode === 200,
        `${who}: can.react=${card.can.react} but PUT was ${attempt.statusCode}`,
      ).toBe(card.can.react);
    }
  });
});

describe("keyset cursors survive rows that share a millisecond", () => {
  /**
   * AN INVARIANT, not a regression — this feed never had the bug, and the
   * distinction is worth writing down because it is entirely accidental.
   *
   * `timestamptz` stores MICROSECONDS; a JS `Date` holds milliseconds. A
   * cursor bound rendered with `toISOString()` truncates, and the next page's
   * `column < '…123Z'` is FALSE for a row at `…123400`, so that row is
   * returned by no page at all. Two pagers written in batch 1 (documents,
   * blocks) had exactly that, because Drizzle's QUERY BUILDER maps a
   * timestamptz column to a `Date`.
   *
   * `groupFeedPage` escaped it only because it uses a RAW `execute`, where
   * postgres-js hands the column back as a full-precision STRING
   * ("…10:40:15.477761+00") and `String(...)` preserved the microseconds.
   * Convert this query to the builder and the bug arrives silently.
   *
   * So: the query now selects the sort key `::text` explicitly rather than
   * relying on driver behaviour, `timestampKey()` in src/http/cursor.ts throws
   * if a `Date` ever reaches it, and this test pins the observable property.
   * It writes three posts with a SINGLE `now()` — what a broadcast fan-out and
   * the ETL import do — and asserts every one of them is reachable by paging.
   */
  it("returns every post when three share one created_at millisecond", async () => {
    const g = await createGroup({ privacyLevel: "public_group", slug: uniq("ms") });
    await createMembership(owner.id, g.id, { role: "admin" });

    // One statement, one now(): identical to the microsecond for all three.
    await admin`
      INSERT INTO posts (container_type, container_id, group_id, author_id,
                         body_raw, body_html, created_at, bumped_at)
      SELECT 'group', ${g.id}, ${g.id}, ${owner.id},
             'krop ' || i, '<p>krop ' || i || '</p>', now(), now()
        FROM generate_series(1, 3) AS i`;

    const seen: number[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 5; page++) {
      const url: string =
        `/api/v1/groups/${g.slug}/posts?limit=1` +
        (cursor ? `&cursor=${encodeURIComponent(cursor)}` : "");
      const res = await app.inject({
        method: "GET",
        url,
        headers: { cookie: cookies.owner! },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json<{
        data: { id: number }[];
        page: { hasMore: boolean; nextCursor: string | null };
      }>();
      for (const row of body.data) seen.push(row.id);
      if (!body.page.hasMore) break;
      cursor = body.page.nextCursor;
      expect(cursor).not.toBeNull();
    }

    // All three, each exactly once.
    expect(seen).toHaveLength(3);
    expect(new Set(seen).size).toBe(3);
  });
});

/**
 * OSO-582 — A HELD ROW IS ON THE FEED, DIMMED, FOR TWO PRINCIPALS.
 *
 * The reversal of a decision `heldPostVisible`'s header used to record: the
 * feed hard-filtered `hidden_at IS NULL` for everybody, so a post held for
 * approval simply evaporated — its author was told nothing and a moderator saw
 * it only in the queue. It is on the page now for the author and for a
 * moderator of the group, and for NOBODY else, which is the half of the old
 * rule that has to keep holding.
 *
 * D11 IS THE OTHER HALF, and it is what these assertions are really about: a
 * held row that reaches a card advertising `can.react` publishes a capability
 * `src/data/reactions.ts` refuses for every principal. `isHidden` on the wire
 * and `can.react: false` beside it are one fact, asserted together.
 */
describe("a held post and a held comment in the group feed (OSO-582)", () => {
  let heldPost: number;
  let livePost: number;
  let heldComment: number;

  beforeAll(async () => {
    heldPost = await createPost({
      groupId: publicG.id,
      authorId: member.id,
      bodyRaw: "Tilbageholdt til godkendelse",
    });
    livePost = await createPost({
      groupId: publicG.id,
      authorId: member.id,
      bodyRaw: "Et helt almindeligt opslag",
    });
    heldComment = await createPost({
      groupId: publicG.id,
      authorId: member.id,
      bodyRaw: "En tilbageholdt kommentar",
      parentId: livePost,
    });
    await admin`UPDATE posts SET hidden_at = now()
                 WHERE id IN (${heldPost}, ${heldComment})`;
  });

  afterAll(async () => {
    await admin`DELETE FROM posts WHERE id IN (${heldComment}, ${heldPost}, ${livePost})`;
  });

  async function cards(who: string) {
    const res = await get(`/api/v1/groups/${publicG.slug}/posts?limit=100`, who);
    expect(res.statusCode).toBe(200);
    return res.json<Envelope<Record<string, unknown>[]>>().data;
  }

  it("is on the AUTHOR's feed, marked hidden and with reactions withdrawn", async () => {
    const held = (await cards("member")).find((c) => c["id"] === heldPost);
    expect(held).toBeDefined();
    expect(held!["isHidden"]).toBe(true);
    // The whole point of D11: `findVisiblePost` refuses an interaction with a
    // hidden row for EVERYBODY, author included, so the card must not offer
    // one. Commenting is deliberately still offered — the author answering a
    // question about their own held post is what keeps that arm open.
    const can = held!["can"] as Record<string, boolean>;
    expect(can["react"]).toBe(false);
    expect(can["comment"]).toBe(true);
  });

  it("is on a MODERATOR's feed on the same terms", async () => {
    const held = (await cards("moderator")).find((c) => c["id"] === heldPost);
    expect(held).toBeDefined();
    expect(held!["isHidden"]).toBe(true);
    const can = held!["can"] as Record<string, boolean>;
    expect(can["react"]).toBe(false);
    // A moderator is the principal who can end the hold, and only they.
    expect(can["unhide"]).toBe(true);
    expect(can["hide"]).toBe(false);
  });

  it("is on nobody else's — not another member's, not an anonymous reader's", async () => {
    for (const who of ["stranger", undefined]) {
      const ids = (await cards(who as string)).map((c) => c["id"]);
      expect(ids).toContain(livePost);
      expect(ids).not.toContain(heldPost);
    }
  });

  it("carries the held COMMENT in the preview the same way", async () => {
    const forAuthor = (await cards("member")).find((c) => c["id"] === livePost)!;
    const preview = forAuthor["comments"] as Record<string, unknown>[];
    const held = preview.find((c) => c["id"] === heldComment);
    expect(held).toBeDefined();
    expect(held!["isHidden"]).toBe(true);
    expect((held!["can"] as Record<string, boolean>)["react"]).toBe(false);

    // And not for a reader who is neither its author nor a moderator.
    const forStranger = (await cards("stranger")).find((c) => c["id"] === livePost)!;
    expect(
      (forStranger["comments"] as Record<string, unknown>[]).map((c) => c["id"]),
    ).not.toContain(heldComment);
  });

  it("says so at the post's own address too, with the same `can`", async () => {
    const res = await get(`/api/v1/posts/${heldPost}`, "member");
    expect(res.statusCode).toBe(200);
    const detail = res.json<Envelope<Record<string, unknown>>>().data;
    expect(detail["isHidden"]).toBe(true);
    expect((detail["can"] as Record<string, boolean>)["react"]).toBe(false);
  });
});
