import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hashToken, mintToken } from "../src/auth/tokens.ts";
import { buildServer } from "../src/server.ts";
import { groupsRepo, withData } from "../src/data/index.ts";
import {
  admin,
  closeFactories,
  createGroup,
  createMembership,
  createPost,
  createUser,
  uniq,
} from "./factories.ts";

/**
 * Check-then-write, under concurrency (S4)
 *
 * Verification found several mutating routes that read a fact and then wrote
 * based on it, with the read and the write in different transactions or merely
 * in different statements. Under READ COMMITTED that is not a limit; it is a
 * limit most of the time.
 *
 * These tests run the two halves AT THE SAME TIME rather than in sequence,
 * because a sequential test passes against the broken version. They are the
 * regression tests for the sites that were genuinely racy, and each one
 * asserts the MECHANISM rather than a symptom:
 *
 *   1. two simultaneous poll creations produce one poll and one 409, not one
 *      poll and one 500,
 *   2. the moderation-notify toggle is one conditional UPDATE, so the "still
 *      an active member" test cannot go stale between reading and writing.
 *
 * A third case covered `lockActor`, the per-actor advisory lock, through the
 * remote-account subscription cap. That feature is gone (ruling O-23) and it
 * was the lock's only caller, so the case went with it; the mechanism itself
 * is still in src/data/context.ts, unused and documented as such.
 *
 * The two sites verification flagged that were NOT racy are asserted too, at
 * the bottom, so nobody re-opens the question.
 */

let app: FastifyInstance;

async function sessionCookie(userId: number): Promise<string> {
  const token = mintToken();
  await admin`
    INSERT INTO sessions (user_id, token_hash, expires_at)
    VALUES (${userId}, ${hashToken(token)}, now() + interval '1 day')`;
  return token;
}

/**
 * D6 replaced the CSRF token with `X-Theta-Client`, and D13 wants an
 * `Idempotency-Key` on the writes that declare one. A FRESH key per call, which
 * matters here more than anywhere else in the suite: two racing requests that
 * shared one would be de-duplicated by `once()` and the race would never
 * happen, so the test would pass by not running.
 */
async function authFor(userId: number): Promise<Record<string, string>> {
  const session = await sessionCookie(userId);
  return {
    "x-theta-client": "theta-test/1.0",
    "idempotency-key": randomUUID(),
    cookie: `_t=${session}`,
  };
}

beforeAll(async () => {
  app = await buildServer();
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await closeFactories();
});

/**
 * Rewritten at step 4, on the write that replaced it.
 *
 * `POST /theta/polls` was a poll-CREATION endpoint of its own, and two
 * simultaneous calls with the same `(post_id, name)` raced onto
 * `polls_post_id_name_key`. §1.12 removed the endpoint: a poll is a ROW ON THE
 * POST now, written by `PATCH /posts/{id} {polls}` through `replacePolls`,
 * whose opening `DELETE FROM polls WHERE post_id = $1` is followed by inserts.
 *
 * THE RACE DID NOT GO AWAY WITH THE ENDPOINT — it moved into the delete/insert
 * pair, which is the same check-then-write shape one statement further down.
 * Two concurrent PATCHes naming the same poll can interleave between one's
 * DELETE and the other's INSERT, and the unique key is still there to be
 * violated. What must never happen is what this file exists for: the driver
 * reporting `polls_post_id_name_key` as a 500.
 *
 * The RELATED race — a PATCH against a VOTE, where the cascade destroys an
 * acknowledged ballot — is twenty rounds in test/api-v1-posts.test.ts.
 */
describe("two simultaneous poll writes on one post", () => {
  it("leave one poll and never a 500", async () => {
    const author = await createUser();
    const group = await createGroup({ privacyLevel: "public_group" });
    await createMembership(author.id, group.id, { status: "active", role: "admin" });
    const postId = await createPost({
      groupId: group.id,
      authorId: author.id,
      bodyRaw: "afstemning",
    });

    const body = {
      polls: [{ name: "Hvornår mødes vi?", options: ["Mandag", "Tirsdag"] }],
    };
    const [a, b] = await Promise.all([
      app.inject({
        method: "PATCH",
        url: `/api/v1/posts/${postId}`,
        headers: { ...(await authFor(author.id)), "content-type": "application/json" },
        payload: body,
      }),
      app.inject({
        method: "PATCH",
        url: `/api/v1/posts/${postId}`,
        headers: { ...(await authFor(author.id)), "content-type": "application/json" },
        payload: body,
      }),
    ]);

    for (const res of [a, b]) {
      expect(res.statusCode, res.body).toBeLessThan(500);
    }
    // At least one of the two must have succeeded — otherwise "never a 500" is
    // satisfied by a route that refuses everything.
    expect([a.statusCode, b.statusCode]).toContain(200);

    const [row] = await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM polls WHERE post_id = ${postId}`;
    expect(row?.n).toBe(1);
  });
});

describe("the moderation-notify toggle is one statement", () => {
  it("writes only when the viewer still holds an ACTIVE membership", async () => {
    const mod = await createUser();
    const group = await createGroup({ privacyLevel: "public_group" });
    await createMembership(mod.id, group.id, { status: "active", role: "moderator" });

    const on = await withData({ id: mod.id, isStaff: false }, (ctx) =>
      groupsRepo.setNotifyOnFlags(ctx, group.id, mod.id, true),
    );
    expect(on).toBe(true);

    // The membership goes away between one call and the next — the state the
    // old read-then-write could not notice.
    await admin`
      UPDATE memberships SET status = 'expelled'
      WHERE user_id = ${mod.id} AND group_id = ${group.id}`;

    const off = await withData({ id: mod.id, isStaff: false }, (ctx) =>
      groupsRepo.setNotifyOnFlags(ctx, group.id, mod.id, false),
    );
    expect(off).toBeNull();

    // ...and the flag is untouched, rather than written to a row the caller
    // was no longer entitled to write.
    const [row] = await admin<{ notify_on_flags: boolean }[]>`
      SELECT notify_on_flags FROM memberships
      WHERE user_id = ${mod.id} AND group_id = ${group.id}`;
    expect(row?.notify_on_flags).toBe(true);
  });

  it("never touches somebody else's membership row", async () => {
    const [mine, theirs] = [await createUser(), await createUser()];
    const group = await createGroup({ privacyLevel: "public_group" });
    await createMembership(mine.id, group.id, { status: "active", role: "moderator" });
    await createMembership(theirs.id, group.id, { status: "active", role: "moderator" });
    // Against the default (drizzle/0036 made it true), so that the assertion
    // below is about this write leaving their row alone rather than about two
    // rows happening to agree.
    await admin`
      UPDATE memberships SET notify_on_flags = false
      WHERE user_id = ${theirs.id} AND group_id = ${group.id}`;

    await withData({ id: mine.id, isStaff: false }, (ctx) =>
      groupsRepo.setNotifyOnFlags(ctx, group.id, mine.id, true),
    );

    const [row] = await admin<{ notify_on_flags: boolean }[]>`
      SELECT notify_on_flags FROM memberships
      WHERE user_id = ${theirs.id} AND group_id = ${group.id}`;
    expect(row?.notify_on_flags).toBe(false);
  });
});

/**
 * The two sites verification listed that were NOT races, asserted so the
 * question does not get re-opened by the next scan.
 *
 * `POST /api/v1/me/push-subscriptions` writes through a single
 * `INSERT ... ON CONFLICT DO UPDATE`, one transaction per request, and the
 * upsert is atomic by construction. (The legacy route reached the same
 * repository call through two `request.data(...)` arms of one `if` — an Expo
 * token or a browser endpoint, never both — which is what the scan flagged;
 * the v1 body is a discriminated union on `kind`, so there is one arm on the
 * wire as well as one statement underneath.)
 */
describe("push subscription upserts are atomic, not a read-then-write", () => {
  it("survives the same device registering twice at once", async () => {
    const user = await createUser();
    const endpoint = `https://fcm.googleapis.com/fcm/send/${uniq("ep")}`;
    const payload = {
      kind: "web" as const,
      endpoint,
      keys: { p256dh: "p256dh-key", auth: "auth-key" },
    };

    const [a, b] = await Promise.all([
      app.inject({
        method: "POST",
        url: "/api/v1/me/push-subscriptions",
        headers: { ...(await authFor(user.id)), "content-type": "application/json" },
        payload,
      }),
      app.inject({
        method: "POST",
        url: "/api/v1/me/push-subscriptions",
        headers: { ...(await authFor(user.id)), "content-type": "application/json" },
        payload,
      }),
    ]);
    expect([a.statusCode, b.statusCode], `${a.body} ${b.body}`).toEqual([201, 201]);

    const [row] = await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM push_subscriptions WHERE endpoint = ${endpoint}`;
    expect(row?.n).toBe(1);
  });
});

/**
 * ADDED WITH OSO-663, WHICH IS WHAT MADE IT VISIBLE.
 *
 * The direct removals — the ⋮ menu's Skjul and Slet — are check-then-write:
 * read the row, refuse on `hiddenAt`/`deletedAt`, then write. That race was
 * survivable while nothing depended on winning it (the loser simply wrote the
 * same state twice); OSO-663 made both routes NOTIFY THE AUTHOR, so a lost
 * race became a second "dit opslag blev afvist" for one removal — the same
 * double notification the queue's conditional `reviewFlagIfPending` exists to
 * prevent, arriving through the door that had no flag row to claim.
 *
 * `lockPostRemoval` is the serialisation, and these are its regression tests:
 * the SECOND moderator must be refused, and the author told ONCE.
 */
describe("two moderators removing the same post at once", () => {
  async function scenario() {
    const author = await createUser();
    const modA = await createUser();
    const modB = await createUser();
    const group = await createGroup({ privacyLevel: "public_group" });
    await createMembership(author.id, group.id, { status: "active", role: "member" });
    for (const mod of [modA, modB]) {
      await createMembership(mod.id, group.id, { status: "active", role: "moderator" });
    }
    const postId = await createPost({
      groupId: group.id,
      authorId: author.id,
      bodyRaw: "til fjernelse",
    });
    return { author, modA, modB, postId };
  }

  const rejections = async (userId: number, postId: number) => {
    const [row] = await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM notifications
       WHERE user_id = ${userId} AND post_id = ${postId}`;
    return row?.n ?? 0;
  };

  it("hide: one 200, one 409, and the author is told exactly once", async () => {
    const { author, modA, modB, postId } = await scenario();

    const [a, b] = await Promise.all([
      app.inject({
        method: "POST",
        url: `/api/v1/posts/${postId}/hide`,
        headers: { ...(await authFor(modA.id)), "content-type": "application/json" },
        payload: {},
      }),
      app.inject({
        method: "POST",
        url: `/api/v1/posts/${postId}/hide`,
        headers: { ...(await authFor(modB.id)), "content-type": "application/json" },
        payload: {},
      }),
    ]);

    expect([a.statusCode, b.statusCode].sort(), `${a.body} ${b.body}`).toEqual([200, 409]);
    expect(await rejections(author.id, postId)).toBe(1);
  });

  it("delete: one 204, one 404, and the author is told exactly once", async () => {
    const { author, modA, modB, postId } = await scenario();

    const [a, b] = await Promise.all([
      app.inject({
        method: "DELETE",
        url: `/api/v1/posts/${postId}`,
        headers: await authFor(modA.id),
      }),
      app.inject({
        method: "DELETE",
        url: `/api/v1/posts/${postId}`,
        headers: await authFor(modB.id),
      }),
    ]);

    expect([a.statusCode, b.statusCode].sort(), `${a.body} ${b.body}`).toEqual([204, 404]);
    expect(await rejections(author.id, postId)).toBe(1);
  });

  // Each verdict closes every open report on the post, so the two lock the
  // same rows: one wins, the other is told it was handled, and neither deadlocks.
  it("hide-post on two reports of one post: one 200, one 409, the author told once", async () => {
    const { author, modA, modB, postId } = await scenario();
    const [groupRow] = await admin<{ group_id: number }[]>`SELECT group_id FROM posts WHERE id = ${postId}`;
    const flags = await admin<{ id: number }[]>`
      INSERT INTO moderation_flags (post_id, group_id, flagged_by_id, is_automatic, status)
      VALUES (${postId}, ${groupRow!.group_id}, ${modA.id}, false, 'pending'),
             (${postId}, ${groupRow!.group_id}, ${modB.id}, false, 'pending')
      RETURNING id`;

    const [a, b] = await Promise.all(
      [modA, modB].map(async (mod, i) =>
        app.inject({
          method: "POST",
          url: `/api/v1/flags/${flags[i]!.id}/hide-post`,
          headers: { ...(await authFor(mod.id)), "content-type": "application/json" },
          payload: {},
        }),
      ),
    );

    expect([a!.statusCode, b!.statusCode].sort(), `${a!.body} ${b!.body}`).toEqual([200, 409]);
    expect(await rejections(author.id, postId)).toBe(1);
  });
});

/**
 * OSO-1030, under opt-in seats (drizzle/0193). The chat's creation seats only
 * its creator, and a membership never seats anyone — but ENDING one still
 * unseats, so the creator's own membership ending in the instant they create
 * the chat is the race left: the creation could seat an expelled creator, or
 * the trigger miss a seat it cannot see yet. Drizzle/0098's per-group advisory
 * lock still serialises the two, and these hold one side's transaction open
 * until the other is PROVABLY waiting on that lock — without it neither waits
 * and the seat comes out wrong. (0098's header has the one deadlock it accepts,
 * a hard delete cascading in the same instant; 40P01, retried.)
 */
describe("a membership ending while its group's chat is created", () => {
  let held: postgres.Sql;
  beforeAll(() => {
    held = postgres(process.env.DATABASE_ADMIN_URL!, { max: 1, prepare: false });
  });
  afterAll(async () => {
    await held.end({ timeout: 5 });
  });

  /**
   * Runs `first` in a transaction that commits once `second` waits on THIS
   * group's chat lock (or is done). Scoped to this database and that key: the
   * server is shared, and any other advisory wait would end the hold early.
   */
  async function race<T>(
    groupId: number,
    first: (tx: postgres.TransactionSql) => Promise<unknown>,
    second: () => Promise<T>,
  ): Promise<T> {
    let pending!: Promise<T>;
    await held.begin(async (tx) => {
      await first(tx);
      let settled = false;
      pending = second();
      pending.then(
        () => (settled = true),
        () => (settled = true),
      );
      const deadline = Date.now() + 10_000;
      while (!settled && Date.now() < deadline) {
        // A bigint key shows as classid = its high 32 bits, objid = its low 32, objsubid = 1.
        const [row] = await admin<{ waiting: boolean }[]>`
          WITH k AS (SELECT hashtextextended('group_chat:' || ${groupId}::text, 0) AS key)
          SELECT count(*) > 0 AS waiting FROM pg_locks, k
           WHERE locktype = 'advisory' AND NOT granted AND objsubid = 1
             AND database = (SELECT oid FROM pg_database WHERE datname = current_database())
             AND classid::bigint = (k.key >> 32) & 4294967295
             AND objid::bigint = k.key & 4294967295`;
        if (row?.waiting) return;
        await new Promise((r) => setTimeout(r, 20));
      }
    });
    return pending;
  }

  async function scenario() {
    const owner = await createUser();
    const group = await createGroup({ privacyLevel: "private_group" });
    await createMembership(owner.id, group.id, { role: "admin" });
    const expel = (sql: postgres.Sql | postgres.TransactionSql) => sql`
      UPDATE memberships SET status = 'expelled'
       WHERE user_id = ${owner.id} AND group_id = ${group.id}`;
    const createChat = async (tx: postgres.TransactionSql) => {
      await tx`SELECT set_config('app.user_id', ${String(owner.id)}, true)`;
      await tx`SELECT app_create_group_chat(${group.id})`;
    };
    const seated = async () => {
      const [row] = await admin<{ n: number }[]>`
        SELECT count(*)::int AS n FROM conversation_participants p
          JOIN conversations c ON c.id = p.conversation_id
         WHERE c.group_id = ${group.id} AND p.user_id = ${owner.id}`;
      return row?.n === 1;
    };
    return { owner, group, expel, createChat, seated };
  }

  it("unseats a creator expelled while they create the chat — creation first", async () => {
    const { group, expel, createChat, seated } = await scenario();
    await race(group.id, createChat, () => expel(admin));
    expect(await seated()).toBe(false);
  });

  it("refuses the chat to a creator expelled while they create it — expulsion first", async () => {
    const { owner, group, expel, seated } = await scenario();
    const res = await race(
      group.id,
      (tx) => expel(tx),
      async () =>
        app.inject({ method: "PUT", url: `/api/v1/groups/${group.id}/chat`, headers: await authFor(owner.id) }),
    );
    expect(res.statusCode, res.body).toBe(403);
    expect(await seated()).toBe(false);
  });

  // `app_join_group_chat` takes turns with `app_delete_group_chat` (0175) on
  // the chat's lock: a join that waited on a delete finds no chat to join.
  for (const reported of [false, true]) {
    it(`refuses a join that waited on the chat's delete — ${reported ? "kept for a report" : "deleted"}`, async () => {
      const { owner, group, createChat } = await scenario();
      await held.begin(createChat);
      const [chat] = await admin<{ id: string }[]>`SELECT id FROM conversations WHERE group_id = ${group.id}`;
      const chatId = Number(chat!.id);
      const member = await createUser();
      await createMembership(member.id, group.id);
      if (reported) {
        await admin`
          INSERT INTO dm_reports (conversation_id, reported_user_id, reported_by_id, group_id, reason, messages_snapshot, status)
          VALUES (${chatId}, ${owner.id}, ${member.id}, ${group.id}, 'spam', '[]'::jsonb, 'pending')`;
      }
      const res = await race(
        group.id,
        async (tx) => {
          await tx`SELECT set_config('app.user_id', ${String(owner.id)}, true)`;
          await tx`SELECT app_delete_group_chat(${group.id})`;
        },
        async () =>
          app.inject({ method: "POST", url: `/api/v1/conversations/${chatId}/join`, headers: await authFor(member.id) }),
      );
      expect(res.statusCode, res.body).toBe(404);
      const [row] = await admin<{ n: number }[]>`
        SELECT count(*)::int AS n FROM conversation_participants WHERE conversation_id = ${chatId} AND user_id = ${member.id}`;
      expect(row?.n).toBe(0);
    });
  }
});
