import type { FastifyInstance } from "fastify";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildServer } from "../src/server.ts";
import { withData } from "../src/data/context.ts";
import { postReadsRepo } from "../src/data/index.ts";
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
 * POST READS — OSO-622's write half, and the card fields it feeds.
 *
 * The invariants under test are the ones the client's sticky highlights are
 * built on, so a regression here is a UI bug that no UI test would name:
 *
 *   FORWARD-ONLY   a late/duplicate flush can never un-read anything (D10b);
 *   CLAMPED        a lying clock cannot mark the future as seen;
 *   NO ROW = SEEN  the cold start renders quiet, `viewerLastSeenAt: null`;
 *   PER-ID RESULTS a dwell batch racing a deletion is not a failed mutation;
 *   OWN ACTIVITY   your own comment advances your mark and never counts
 *                  as unread to you.
 *
 * The FINGERPRINT half of OSO-622 (the mark deliberately not moving the feed
 * token) is pinned where the token harnesses live: test/api-v1-feed.test.ts
 * and test/api-v1-group-slice.test.ts.
 */

let app: FastifyInstance;

let ada: SeededUser; //  the marking viewer
let bo: SeededUser; //   another member — his comments are what can be unread
let stranger: SeededUser; // signed in, member of nothing

let publicG: SeededGroup;
let privateG: SeededGroup;

let rootPost: number;
let commentByBo: number;
let privatePost: number;

const cookies: Record<string, string> = {};
const CLIENT = { "x-theta-client": "theta-test/1.0" };
const MISSING_ID = 987_654_321;

function as(user: SeededUser): Record<string, string> {
  return { cookie: cookies[user.id] ?? "" };
}

function writing(user: SeededUser): Record<string, string> {
  return { ...as(user), ...CLIENT, "content-type": "application/json" };
}

async function markRead(
  user: SeededUser,
  marks: { id: number; seenAt: string }[],
): Promise<{ status: number; body: Record<string, any> }> {
  const res = await app.inject({
    method: "POST",
    url: "/api/v1/posts/read",
    headers: writing(user),
    payload: { marks },
  });
  return { status: res.statusCode, body: res.json() };
}

/** The viewer's stored mark, read with the admin eye (RLS has its own test). */
async function storedMark(userId: number, postId: number): Promise<Date | null> {
  const rows = await admin<{ last_seen_at: Date }[]>`
    SELECT last_seen_at FROM post_reads
     WHERE user_id = ${userId} AND post_id = ${postId}`;
  return rows[0] ? new Date(rows[0].last_seen_at) : null;
}

/**
 * Pin BOTH instants. The factory stamps `published_at = now()`, and the
 * unread predicate reads `coalesce(published_at, created_at)` — moving only
 * `created_at` back would leave the row "published just now" and therefore
 * unread forever. In production the two are equal for an instantly-published
 * row (`publishPost` rewrites both), which is what this recreates.
 */
async function backdate(postId: number, iso: string): Promise<void> {
  await admin`
    UPDATE posts SET created_at = ${iso}::timestamptz,
                     published_at = ${iso}::timestamptz
     WHERE id = ${postId}`;
}

beforeAll(async () => {
  app = await buildServer();
  await app.ready();

  ada = await createUser({ name: "Ada Læser" });
  bo = await createUser({ name: "Bo Skriver" });
  stranger = await createUser({ name: "Fremmed Frank" });

  publicG = await createGroup({ privacyLevel: "public_group", slug: uniq("aaben") });
  privateG = await createGroup({ privacyLevel: "private_group", slug: uniq("lukket") });

  for (const user of [ada, bo]) {
    await createMembership(user.id, publicG.id, { status: "active" });
  }
  await createMembership(bo.id, privateG.id, { status: "active" });

  rootPost = await createPost({
    groupId: publicG.id,
    authorId: bo.id,
    bodyRaw: "Er der nogen, der har en stige?",
  });
  await backdate(rootPost, "2026-09-01T08:00:00Z");
  commentByBo = await createPost({
    groupId: publicG.id,
    authorId: bo.id,
    bodyRaw: "Jeg har en i skuret",
    parentId: rootPost,
  });
  await backdate(commentByBo, "2026-09-01T09:00:00Z");
  privatePost = await createPost({
    groupId: privateG.id,
    authorId: bo.id,
    bodyRaw: "Kun for medlemmer",
  });

  for (const user of [ada, bo, stranger]) {
    cookies[user.id] = await signIn(user.id);
  }
});

afterAll(async () => {
  await app.close();
  await closeFactories();
});

describe("POST /posts/read", () => {
  it("401s an anonymous caller and refuses a mutation with no X-Theta-Client", async () => {
    const anonymous = await app.inject({
      method: "POST",
      url: "/api/v1/posts/read",
      headers: { ...CLIENT, "content-type": "application/json" },
      payload: { marks: [{ id: rootPost, seenAt: "2026-09-01T09:00:00Z" }] },
    });
    expect(anonymous.statusCode).toBe(401);

    const headerless = await app.inject({
      method: "POST",
      url: "/api/v1/posts/read",
      headers: { ...as(ada), "content-type": "application/json" },
      payload: { marks: [{ id: rootPost, seenAt: "2026-09-01T09:00:00Z" }] },
    });
    expect(headerless.statusCode).toBe(403);
    expect(headerless.json().error.code).toBe("clientHeaderRequired");
  });

  it("advances the mark to the echoed instant, and only ever FORWARD", async () => {
    const later = "2026-09-01T09:00:00.000Z";
    const earlier = "2026-09-01T08:30:00.000Z";

    const first = await markRead(ada, [{ id: rootPost, seenAt: later }]);
    expect(first.status).toBe(200);
    expect(first.body.data).toEqual({
      results: [{ id: rootPost, status: "marked" }],
      okCount: 1,
      failedCount: 0,
    });
    expect((await storedMark(ada.id, rootPost))?.toISOString()).toBe(later);

    // The late flush from a card that scrolled by: still `marked` (the state
    // "seen through <earlier>" HOLDS), and the marker has not moved back —
    // which is the whole of D10b's idempotent-by-construction argument.
    const second = await markRead(ada, [{ id: rootPost, seenAt: earlier }]);
    expect(second.status).toBe(200);
    expect(second.body.data.results).toEqual([{ id: rootPost, status: "marked" }]);
    expect((await storedMark(ada.id, rootPost))?.toISOString()).toBe(later);
  });

  it("clamps a future seenAt to now() — client clocks are echoes, not authorities", async () => {
    const before = Date.now();
    await markRead(ada, [{ id: rootPost, seenAt: "2036-01-01T00:00:00Z" }]);
    const stored = await storedMark(ada.id, rootPost);
    expect(stored).not.toBeNull();
    expect(stored!.getTime()).toBeGreaterThanOrEqual(before - 1000);
    expect(stored!.getTime()).toBeLessThanOrEqual(Date.now() + 1000);
  });

  it("answers per id, in caller order, duplicates included — never a 404", async () => {
    const seenAt = "2026-09-01T09:00:00Z";
    const { status, body } = await markRead(ada, [
      { id: rootPost, seenAt }, //     visible root — marked
      { id: commentByBo, seenAt }, //  a COMMENT — the mark is per-card
      { id: privatePost, seenAt }, //  invisible to ada (private group)
      { id: MISSING_ID, seenAt }, //   does not exist
      { id: rootPost, seenAt }, //     duplicate — answered again, same status
    ]);
    expect(status).toBe(200);
    expect(body.data.results).toEqual([
      { id: rootPost, status: "marked" },
      { id: commentByBo, status: "not_found" },
      { id: privatePost, status: "not_found" },
      { id: MISSING_ID, status: "not_found" },
      { id: rootPost, status: "marked" },
    ]);
    expect(body.data.okCount).toBe(2);
    expect(body.data.failedCount).toBe(3);
    // Nothing leaked into the table for the refused ids — in particular no
    // comment-level row, which nothing on the read side would ever consult.
    expect(await storedMark(ada.id, commentByBo)).toBeNull();
    expect(await storedMark(ada.id, privatePost)).toBeNull();
  });

  it("refuses an empty batch and one past the cap (§1.4 strict bodies)", async () => {
    // 422, the house answer for a body that parses but fails validation —
    // the same status the notifications marker gives `{ids: []}`.
    expect((await markRead(ada, [])).status).toBe(422);
    const oversized = Array.from({ length: 51 }, () => ({
      id: rootPost,
      seenAt: "2026-09-01T09:00:00Z",
    }));
    expect((await markRead(ada, oversized)).status).toBe(422);
  });

  it("marks nothing, and does not fail, for an account deleted while its flush was in flight", async () => {
    // Sentry THETA-APP-A3: the session was resolved, then the account went.
    const gone = await createUser({ name: "Slettet Sofie" });
    await admin`DELETE FROM users WHERE id = ${gone.id}`;
    const { marked } = await withData({ id: gone.id, isStaff: false }, (ctx) =>
      postReadsRepo.markPostsSeen(ctx, [{ id: rootPost, seenAt: new Date("2026-09-01T09:00:00Z") }]),
    );
    expect([...marked]).toEqual([]);
  });
});

describe("the card fields", () => {
  /** The viewer's card for `rootPost`, off the group feed (the same
   *  `hydrateFeed`/`assembleCards` path the home feed and detail use). */
  async function card(user?: SeededUser): Promise<Record<string, any>> {
    const res = await app.inject({
      method: "GET",
      url: `/api/v1/groups/${publicG.slug}/posts`,
      ...(user ? { headers: as(user) } : {}),
    });
    expect(res.statusCode).toBe(200);
    const found = (res.json().data as Record<string, any>[]).find(
      (c) => c.id === rootPost,
    );
    expect(found).toBeDefined();
    return found!;
  }

  it("no row = everything seen: null mark and zero unread — and logged-out likewise", async () => {
    const cold = await card(stranger); // signed in, never marked anything
    expect(cold.viewerLastSeenAt).toBeNull();
    expect(cold.unreadCommentCount).toBe(0);

    const anonymous = await card(); // public group, no session at all
    expect(anonymous.viewerLastSeenAt).toBeNull();
    expect(anonymous.unreadCommentCount).toBe(0);
  });

  it("counts OTHER people's newer visible comments — not your own, not hidden ones", async () => {
    // The clamp test above left Ada's mark at ~now(), and forward-only means
    // no API call can lower it again — resetting is an admin-eye operation,
    // which is itself the invariant working as designed.
    await admin`
      DELETE FROM post_reads WHERE user_id = ${ada.id} AND post_id = ${rootPost}`;
    // Ada's mark sits between Bo's first comment and everything below.
    const mark = "2026-09-01T10:00:00.000Z";
    await markRead(ada, [{ id: rootPost, seenAt: mark }]);

    const unreadByBo = await createPost({
      groupId: publicG.id,
      authorId: bo.id,
      bodyRaw: "Ny besked efter mærket",
      parentId: rootPost,
    });
    await backdate(unreadByBo, "2026-09-01T11:00:00Z");

    // Ada's OWN later comment: `author != viewer` keeps it out of HER count
    // (and in Bo's, below) — own activity is never new-to-you.
    const ownByAda = await createPost({
      groupId: publicG.id,
      authorId: ada.id,
      bodyRaw: "Mit eget svar",
      parentId: rootPost,
    });
    await backdate(ownByAda, "2026-09-01T12:00:00Z");

    // A HIDDEN newer comment: visible only to its author and moderators, so
    // it must not be advertised in a plain member's count.
    const hiddenByBo = await createPost({
      groupId: publicG.id,
      authorId: bo.id,
      bodyRaw: "Skjult af moderation",
      parentId: rootPost,
    });
    await backdate(hiddenByBo, "2026-09-01T13:00:00Z");
    await admin`UPDATE posts SET hidden_at = now() WHERE id = ${hiddenByBo}`;

    const adasCard = await card(ada);
    expect(adasCard.viewerLastSeenAt).toBe(mark);
    expect(adasCard.unreadCommentCount).toBe(1); // exactly `unreadByBo`

    // Bo has no mark at all, so nothing is unread — including Ada's reply.
    const bosCard = await card(bo);
    expect(bosCard.viewerLastSeenAt).toBeNull();
    expect(bosCard.unreadCommentCount).toBe(0);

    // Tidy the thread up for the tests below.
    await admin`
      DELETE FROM posts WHERE id IN (${unreadByBo}, ${ownByAda}, ${hiddenByBo})`;
  });
});

describe("own activity advances the mark", () => {
  async function commentVia(
    user: SeededUser,
    parentId: number,
    body: string,
  ): Promise<number> {
    const res = await app.inject({
      method: "POST",
      url: `/api/v1/posts/${parentId}/comments`,
      headers: writing(user),
      payload: { bodyMarkdown: body },
    });
    expect(res.statusCode).toBe(201);
    return res.json().data.id as number;
  }

  it("writing a comment moves the author's mark on the ROOT to the comment's instant", async () => {
    const before = await storedMark(ada.id, rootPost);
    const id = await commentVia(ada, rootPost, "Godt tip, tak!");

    const after = await storedMark(ada.id, rootPost);
    const commentCreatedAt = (
      await admin<{ created_at: Date }[]>`
        SELECT created_at FROM posts WHERE id = ${id}`
    )[0]!.created_at;
    expect(after?.toISOString()).toBe(new Date(commentCreatedAt).toISOString());
    // And forward-only holds here too — the advance can only have grown it.
    if (before) expect(after!.getTime()).toBeGreaterThanOrEqual(before.getTime());
  });

  it("a REPLY to a comment advances the root's mark — the mark is per-card", async () => {
    await admin`DELETE FROM post_reads WHERE user_id = ${bo.id}`;
    const id = await commentVia(bo, commentByBo, "Svar på svaret");

    const rootMark = await storedMark(bo.id, rootPost);
    const commentCreatedAt = (
      await admin<{ created_at: Date }[]>`
        SELECT created_at FROM posts WHERE id = ${id}`
    )[0]!.created_at;
    expect(rootMark?.toISOString()).toBe(new Date(commentCreatedAt).toISOString());
    // No row for the intermediate comment: nothing reads comment-level marks.
    expect(await storedMark(bo.id, commentByBo)).toBeNull();
  });
});

describe("RLS backstop", () => {
  // The unprivileged app role, exactly as src/db/client.ts connects — what is
  // asserted is the DATABASE refusing, not a repository remembering.
  const appDb = postgres(process.env.DATABASE_URL!, { max: 1, prepare: false });

  afterAll(async () => {
    await appDb.end();
  });

  async function asViewer<T>(
    viewerId: number,
    fn: (tx: postgres.TransactionSql) => Promise<T>,
  ): Promise<T> {
    return appDb.begin(async (tx) => {
      await tx`select set_config('app.user_id', ${String(viewerId)}, true)`;
      return fn(tx);
    }) as Promise<T>;
  }

  it("shows a viewer their own rows and NOBODY else's", async () => {
    await markRead(ada, [{ id: rootPost, seenAt: "2026-09-01T09:00:00Z" }]);

    const own = await asViewer(ada.id, (tx) =>
      tx`SELECT post_id FROM post_reads WHERE user_id = ${ada.id}`,
    );
    expect(own.length).toBeGreaterThan(0);

    const foreign = await asViewer(bo.id, (tx) =>
      tx`SELECT post_id FROM post_reads WHERE user_id = ${ada.id}`,
    );
    expect(foreign.length).toBe(0);
  });

  it("refuses writing another user's mark, on UPDATE and on INSERT", async () => {
    // UPDATE filtered to nothing by USING — zero rows, not an error.
    const updated = await asViewer(bo.id, (tx) =>
      tx`UPDATE post_reads SET last_seen_at = now() WHERE user_id = ${ada.id}`,
    );
    expect(updated.count).toBe(0);

    // INSERT refused outright by WITH CHECK.
    await expect(
      asViewer(bo.id, (tx) =>
        tx`INSERT INTO post_reads (user_id, post_id, last_seen_at)
           VALUES (${ada.id}, ${rootPost}, now())`,
      ),
    ).rejects.toThrow(/row-level security/);
  });
});
