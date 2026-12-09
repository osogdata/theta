import { createHash, randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NOTIFICATION_TYPES } from "../src/modules/notifications/types.ts";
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
 * MODERATION — spec §2.11 #106-#111
 *
 * What this file is actually pinning, beyond "the routes work":
 *
 *  1. THE ACCESS MATRIX, per principal, for a surface where two of the three
 *     rules disagree. A flag is a per-row secret, so a non-moderator gets a
 *     404 that is byte-identical to a flag that does not exist — on the queue
 *     AND on all three verdicts. A wordlist is not a secret, so its writes are
 *     a 403. Both directions are asserted, because a rule stated in a comment
 *     and applied in one of six handlers is not a rule.
 *
 *  2. THE STAFF ARM. `canModerate()` grants platform staff and
 *     `app_can_see_group_content` does not, so a site admin who was never
 *     added to a private group would otherwise pass every application check
 *     and then have their `UPDATE posts` match zero rows. Asserted as a 404 on
 *     every route.
 *
 *  3. `can` CORRESPONDENCE IN BOTH DIRECTIONS (D11). `can.flag: true` must
 *     mean the report succeeds and `false` must mean it is refused — including
 *     the "already flagged" arm, which is the one that did not exist before
 *     this domain and which a card would otherwise advertise straight into a
 *     409.
 *
 *  4. THE ANONYMOUS AUTHOR REF (§6.1 ruling 1): stable per (author, group),
 *     different across groups, absent for everybody but a moderator, and
 *     never derivable back to an id.
 *
 *  5. THE MICROSECOND CURSOR. The queue's fixtures are written three
 *     microseconds apart INSIDE ONE MILLISECOND, because that is the only
 *     shape that catches a keyset bound minted from a JavaScript `Date`.
 */

let app: FastifyInstance;

let author: SeededUser;
let reporter: SeededUser;
let member2: SeededUser;
let moderator: SeededUser;
let groupAdmin: SeededUser;
let stranger: SeededUser;
let siteAdmin: SeededUser;

let publicG: SeededGroup;
let privateG: SeededGroup;

const cookies: Record<string, string> = {};

const CLIENT = { "x-theta-client": "theta-test/1.0" };
const MISSING_ID = 987_654_321;

const strip = (body: string) => body.replace(/"requestId":"[^"]*"/, '"requestId":"*"');

/** A post row with the columns `createPost` does not expose. */
async function seedPost(input: {
  groupId: number;
  authorId: number;
  bodyRaw: string;
  parentId?: number | null;
  isAnonymous?: boolean;
  hidden?: boolean;
}): Promise<number> {
  // `published_at` is stamped for the same reason `factories.createPost`
  // stamps it (OSO-490): a seeded post is a POSTED post, and a NULL here would
  // mean "still waiting on a transcode" — which hides the row from everyone
  // but its author, including the moderator this file is about. Orthogonal to
  // `hidden`: a HELD post is published and withdrawn, not unpublished.
  const rows = await admin<{ id: number }[]>`
    INSERT INTO posts (container_type, container_id, group_id, parent_id,
                       author_id, body_raw, body_html, is_anonymous, hidden_at,
                       published_at)
    VALUES ('group', ${input.groupId}, ${input.groupId}, ${input.parentId ?? null},
            ${input.authorId}, ${input.bodyRaw}, ${`<p>${input.bodyRaw}</p>`},
            ${input.isAnonymous ?? false},
            ${input.hidden ? admin.unsafe("now()") : null},
            now())
    RETURNING id`;
  return Number(rows[0]!.id);
}

/**
 * A flag row with an EXACT `created_at`.
 *
 * The timestamp goes in as a LITERAL, not a parameter: postgres.js serialises
 * an interpolated string destined for `timestamptz` through a `Date`, which is
 * millisecond precision, so the microseconds this test is about would never
 * reach the column. Same reasoning as `seedDocumentAt` in
 * test/api-v1-documents.test.ts, and the same value written the same way.
 */
async function seedFlag(input: {
  postId: number;
  groupId: number;
  flaggedById?: number | null;
  status?: "pending" | "dismissed" | "post_hidden" | "post_deleted";
  reason?: string | null;
  createdAt?: string;
  /**
   * Defaults to "authorless means the wordlist raised it", which is what the
   * two production inserts write (`contentRepo.flagPostForReview` sets it,
   * `moderationRepo.insertFlag` clears it). Passed explicitly only by the test
   * that erases a HUMAN reporter — the case `flagged_by_id IS NULL` can no
   * longer be inferred from, and the reason the column exists (drizzle/0018).
   */
  isAutomatic?: boolean;
}): Promise<number> {
  const rows = await admin<{ id: number }[]>`
    INSERT INTO moderation_flags (post_id, group_id, flagged_by_id, is_automatic,
                                  status, reason, created_at)
    VALUES (${input.postId}, ${input.groupId}, ${input.flaggedById ?? null},
            ${input.isAutomatic ?? input.flaggedById == null},
            ${input.status ?? "pending"}, ${input.reason ?? null},
            ${
              input.createdAt
                ? admin.unsafe(`timestamptz '${input.createdAt}'`)
                : admin.unsafe("now()")
            })
    RETURNING id`;
  return Number(rows[0]!.id);
}

const get = (url: string, user?: SeededUser) =>
  app.inject({
    method: "GET",
    url,
    ...(user ? { headers: { cookie: cookies[user.id]! } } : {}),
  });

const send = (
  method: "POST" | "DELETE",
  url: string,
  user: SeededUser | null,
  payload?: Record<string, unknown>,
  options: { idempotencyKey?: string | null } = {},
) =>
  app.inject({
    method,
    url,
    headers: {
      ...CLIENT,
      ...(user ? { cookie: cookies[user.id]! } : {}),
      ...(options.idempotencyKey === null
        ? {}
        : { "idempotency-key": options.idempotencyKey ?? randomUUID() }),
    },
    ...(payload === undefined ? {} : { payload: payload as object }),
  });

/**
 * A member of the open group with no reports of their own yet, for a test that
 * files a flag and expects it taken. The shared `reporter` and `member2` carry
 * the flags this file seeds for them, so either can sit past the daily cap
 * (OSO-2216) by the time a test runs, depending on the order.
 */
async function newReporter(name = "Anmelder"): Promise<SeededUser> {
  const user = await createUser({ name: uniq(name) });
  await createMembership(user.id, publicG.id);
  cookies[user.id] = await signIn(user.id);
  return user;
}

beforeAll(async () => {
  app = await buildServer();
  await app.ready();

  author = await createUser({ name: "Forfatter" });
  reporter = await createUser({ name: "Anmelder" });
  member2 = await createUser({ name: "Medlem To" });
  moderator = await createUser({ name: "Moderator" });
  groupAdmin = await createUser({ name: "Gruppeadmin" });
  stranger = await createUser({ name: "Fremmed" });
  siteAdmin = await createUser({ name: "Siteadmin", admin: true });

  publicG = await createGroup({ privacyLevel: "public_group", slug: uniq("aaben") });
  privateG = await createGroup({ privacyLevel: "private_group", slug: uniq("privat") });

  for (const [user, role] of [
    [author, "member"],
    [reporter, "member"],
    [member2, "member"],
    [moderator, "moderator"],
    [groupAdmin, "admin"],
  ] as const) {
    await createMembership(user.id, publicG.id, { role });
  }
  await createMembership(author.id, privateG.id, { role: "member" });
  await createMembership(reporter.id, privateG.id, { role: "member" });
  await createMembership(moderator.id, privateG.id, { role: "moderator" });

  await admin`UPDATE groups SET allow_anonymous_posts = true WHERE id IN (${publicG.id}, ${privateG.id})`;

  for (const user of [
    author,
    reporter,
    member2,
    moderator,
    groupAdmin,
    stranger,
    siteAdmin,
  ]) {
    cookies[user.id] = await signIn(user.id);
  }
});

afterAll(async () => {
  await app.close();
  await closeFactories();
});

// #106 — POST /posts/{id}/flags

describe("POST /api/v1/posts/{id}/flags", () => {
  it("files a report and answers 201 with the Flag and a Location", async () => {
    const postId = await createPost({
      groupId: publicG.id,
      authorId: author.id,
      bodyRaw: "Noget stoedende",
    });
    const reporter = await newReporter();

    const res = await send("POST", `/api/v1/posts/${postId}/flags`, reporter, {
      reason: "Det er spam",
    });
    expect(res.statusCode).toBe(201);
    const { data } = res.json();

    expect(res.headers.location).toBe(`/api/v1/flags/${data.id}`);
    expect(data.status).toBe("pending");
    expect(data.reason).toBe("Det er spam");
    expect(data.isAutomatic).toBe(false);
    expect(data.reportedBy.id).toBe(reporter.id);
    // O-21: the person stanza is {id, name, avatar} and carries no username.
    expect(data.reportedBy).not.toHaveProperty("username");
    expect(data.reviewedBy).toBeNull();
    expect(data.reviewedAt).toBeNull();
    // The reporter is not a moderator, so every verdict is closed to them.
    expect(data.can).toEqual({
      dismiss: false,
      hidePost: false,
      deletePost: false,
    });
    // The flagged content comes back as a live POST.
    expect(data.content.state).toBe("post");
    expect(data.content.post.id).toBe(postId);
    expect(data.content.post.isHidden).toBe(false);
  });

  it("requires an Idempotency-Key and replays one", async () => {
    const reporter = await newReporter();
    const postId = await createPost({
      groupId: publicG.id,
      authorId: author.id,
      bodyRaw: "Idempotens",
    });

    const missing = await send(
      "POST",
      `/api/v1/posts/${postId}/flags`,
      reporter,
      { reason: null },
      { idempotencyKey: null },
    );
    expect(missing.statusCode).toBe(400);

    const key = randomUUID();
    const first = await send(
      "POST",
      `/api/v1/posts/${postId}/flags`,
      reporter,
      { reason: "en gang" },
      { idempotencyKey: key },
    );
    expect(first.statusCode).toBe(201);

    const replay = await send(
      "POST",
      `/api/v1/posts/${postId}/flags`,
      reporter,
      { reason: "en gang" },
      { idempotencyKey: key },
    );
    expect(replay.statusCode).toBe(201);
    expect(replay.json().meta.idempotentReplay).toBe(true);
    expect(replay.json().data.id).toBe(first.json().data.id);

    // One row, not two.
    const rows = await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM moderation_flags WHERE post_id = ${postId}`;
    expect(rows[0]!.n).toBe(1);
  });

  it("refuses a second report with 409, and can.flag said so first", async () => {
    const postId = await createPost({
      groupId: publicG.id,
      authorId: author.id,
      bodyRaw: "Kun en gang",
    });
    const reporter = await newReporter();
    const member2 = await newReporter("Medlem");

    /**
     * D11 IN BOTH DIRECTIONS, and this is the pair the "already flagged" arm
     * exists for: `can.flag` is true, the operation succeeds; the operation
     * having succeeded, `can.flag` goes false and the operation is refused.
     * Before `flaggedByViewerFor` the second half was a card advertising a
     * button that 409s for the one person guaranteed to press it.
     */
    const before = await get(`/api/v1/posts/${postId}`, reporter);
    expect(before.json().data.can.flag).toBe(true);

    expect(
      (await send("POST", `/api/v1/posts/${postId}/flags`, reporter, {})).statusCode,
    ).toBe(201);

    const after = await get(`/api/v1/posts/${postId}`, reporter);
    expect(after.json().data.can.flag).toBe(false);

    const second = await send("POST", `/api/v1/posts/${postId}/flags`, reporter, {});
    expect(second.statusCode).toBe(409);
    expect(second.json().error.code).toBe("conflict");

    // Somebody else may still report it: the arm is per viewer, not per post.
    const other = await get(`/api/v1/posts/${postId}`, member2);
    expect(other.json().data.can.flag).toBe(true);
    expect(
      (await send("POST", `/api/v1/posts/${postId}/flags`, member2, {})).statusCode,
    ).toBe(201);
  });

  it("refuses the author, a moderator, a non-member and anonymous", async () => {
    const postId = await createPost({
      groupId: publicG.id,
      authorId: author.id,
      bodyRaw: "Afvisninger",
    });

    const own = await send("POST", `/api/v1/posts/${postId}/flags`, author, {});
    expect(own.statusCode).toBe(403);

    // NEW: the legacy handler permitted this and the UI never offered it.
    const mod = await send("POST", `/api/v1/posts/${postId}/flags`, moderator, {});
    expect(mod.statusCode).toBe(403);

    const nonMember = await send(
      "POST",
      `/api/v1/posts/${postId}/flags`,
      stranger,
      {},
    );
    expect(nonMember.statusCode).toBe(403);
    expect(nonMember.json().error.code).toBe("membershipRequired");

    const anon = await send("POST", `/api/v1/posts/${postId}/flags`, null, {});
    expect(anon.statusCode).toBe(401);

    // …and every refusal above is what the post's own `can.flag` published.
    expect((await get(`/api/v1/posts/${postId}`, author)).json().data.can.flag).toBe(
      false,
    );
    expect(
      (await get(`/api/v1/posts/${postId}`, moderator)).json().data.can.flag,
    ).toBe(false);
    expect(
      (await get(`/api/v1/posts/${postId}`, stranger)).json().data.can.flag,
    ).toBe(false);
  });

  it("answers an invisible post with the same 404 as a missing one", async () => {
    const privatePostId = await createPost({
      groupId: privateG.id,
      authorId: author.id,
      bodyRaw: "Privat",
    });

    const denied = await send(
      "POST",
      `/api/v1/posts/${privatePostId}/flags`,
      stranger,
      {},
    );
    const missing = await send(
      "POST",
      `/api/v1/posts/${MISSING_ID}/flags`,
      stranger,
      {},
    );
    expect(denied.statusCode).toBe(404);
    expect(missing.statusCode).toBe(404);
    expect(strip(denied.body)).toBe(strip(missing.body));
  });

  it("reports a COMMENT, and the queue does not call it a post card", async () => {
    const postId = await createPost({
      groupId: publicG.id,
      authorId: author.id,
      bodyRaw: "Rod",
    });
    const commentId = await createPost({
      groupId: publicG.id,
      authorId: author.id,
      bodyRaw: "En daarlig kommentar",
      parentId: postId,
    });
    const reporter = await newReporter();

    const res = await send("POST", `/api/v1/posts/${commentId}/flags`, reporter, {});
    expect(res.statusCode).toBe(201);
    const { content } = res.json().data;
    expect(content.state).toBe("comment");
    expect(content.comment.id).toBe(commentId);
    expect(content.comment.rootPostId).toBe(postId);
    // A comment is not a card: no title, no polls, no pinned state, no depth.
    expect(content.comment).not.toHaveProperty("title");
    expect(content.comment).not.toHaveProperty("polls");
    expect(content.comment).not.toHaveProperty("depth");
  });

  /**
   * A hidden post is not reportable, because it is not readable.
   *
   * The 201 answer EMBEDS the reported content, so admitting a row this route
   * may not read is the same disclosure as serving it from `GET /posts/{id}`
   * — by another door, and to the one principal the hide was aimed at. The
   * read rule is therefore the same rule, stated the same way it is stated in
   * routes/v1/posts.ts: hidden is a 404 for everybody but the author and a
   * moderator, and that 404 is byte-identical to a post that never existed.
   */
  it("does not admit a HIDDEN post, and 404s it exactly as GET /posts/{id} does", async () => {
    const postId = await seedPost({
      groupId: publicG.id,
      authorId: author.id,
      bodyRaw: "HEMMELIGT INDHOLD",
      hidden: true,
    });

    // The premise: the same principal is refused the same row by the read.
    const read = await get(`/api/v1/posts/${postId}`, member2);
    expect(read.statusCode).toBe(404);

    const flagged = await send("POST", `/api/v1/posts/${postId}/flags`, member2, {});
    const missing = await send("POST", `/api/v1/posts/${MISSING_ID}/flags`, member2, {});
    expect(flagged.statusCode).toBe(404);
    expect(strip(flagged.body)).toBe(strip(missing.body));
    // The body of a hidden post never appears on the wire for this viewer.
    expect(flagged.body).not.toContain("HEMMELIGT");
    // And nothing was filed against it either.
    const rows = await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM moderation_flags WHERE post_id = ${postId}`;
    expect(rows[0]!.n).toBe(0);

    /**
     * THE TWO PRINCIPALS THE READ RULE ADMITS still get their own refusal, and
     * a 403 rather than a 404 — which is what proves the new guard is the
     * VISIBILITY rule and not a second copy of `can.flag`. The author may see
     * their own hidden post and may not report it; a moderator may see it and
     * acts directly instead.
     */
    expect(
      (await send("POST", `/api/v1/posts/${postId}/flags`, author, {})).statusCode,
    ).toBe(403);
    expect(
      (await send("POST", `/api/v1/posts/${postId}/flags`, moderator, {})).statusCode,
    ).toBe(403);
  });

  it("does not admit a HIDDEN comment either", async () => {
    const rootId = await createPost({
      groupId: publicG.id,
      authorId: author.id,
      bodyRaw: "Rod med skjult svar",
    });
    const commentId = await seedPost({
      groupId: publicG.id,
      authorId: author.id,
      bodyRaw: "SKJULT KOMMENTAR",
      parentId: rootId,
      hidden: true,
    });

    // The thread does not show it to a plain member…
    const thread = await get(`/api/v1/posts/${rootId}/comments`, member2);
    expect(thread.json().data).toEqual([]);
    // …so neither may reporting it hand back its body.
    const flagged = await send("POST", `/api/v1/posts/${commentId}/flags`, member2, {});
    expect(flagged.statusCode).toBe(404);
    expect(flagged.body).not.toContain("SKJULT");
  });

  it("does not admit a visible comment under a HIDDEN root either", async () => {
    /**
     * The residual arm of the same disclosure, and the one with no read to
     * compare against: a comment under a hidden thread is served by NOTHING —
     * `GET /posts/{root}/comments` 404s the thread, and `GET /posts/{id}` is
     * root-only, so a comment has no detail page. Reporting it was the only
     * way to get its body, for anybody who could guess an id.
     */
    const rootId = await seedPost({
      groupId: publicG.id,
      authorId: author.id,
      bodyRaw: "SKJULT TRAAD",
      hidden: true,
    });
    const commentId = await createPost({
      groupId: publicG.id,
      authorId: reporter.id,
      bodyRaw: "SYNLIGT SVAR I SKJULT TRAAD",
      parentId: rootId,
    });

    expect((await get(`/api/v1/posts/${rootId}/comments`, member2)).statusCode).toBe(404);

    const flagged = await send("POST", `/api/v1/posts/${commentId}/flags`, member2, {});
    expect(flagged.statusCode).toBe(404);
    expect(flagged.body).not.toContain("SYNLIGT SVAR");
  });

  /**
   * One report per (post, viewer) is a constraint, not a check.
   *
   * `can.flag` advertises it and the 409 promises it, and until drizzle/0018
   * nothing behind either was serialised: `flaggedByViewerFor` ran in a
   * separate statement from the insert, so three simultaneous taps all read
   * "not flagged yet" and all inserted. Three queue rows and three moderator
   * notification fan-outs, from one member, on a route §2.11 #106 does not
   * rate-limit. The unique index is what makes the second and third requests
   * conflict instead of race.
   */
  it("refuses CONCURRENT duplicate reports: one 201, the rest 409, one row", async () => {
    const postId = await createPost({
      groupId: publicG.id,
      authorId: author.id,
      bodyRaw: "Tre paa en gang",
    });
    const member2 = await newReporter("Medlem");

    // Distinct keys, so idempotency cannot be what deduplicates them.
    const results = await Promise.all(
      [0, 1, 2].map(() =>
        send("POST", `/api/v1/posts/${postId}/flags`, member2, {}, {
          idempotencyKey: randomUUID(),
        }),
      ),
    );

    expect(results.map((r) => r.statusCode).sort()).toEqual([201, 409, 409]);
    for (const res of results) {
      if (res.statusCode === 409) expect(res.json().error.code).toBe("conflict");
    }

    const rows = await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM moderation_flags WHERE post_id = ${postId}`;
    expect(rows[0]!.n).toBe(1);
  });

  it("refuses an unknown body field rather than dropping it", async () => {
    const postId = await createPost({
      groupId: publicG.id,
      authorId: author.id,
      bodyRaw: "Strict",
    });
    /**
     * `z.strictObject` (§1.4 applied to a body). The legacy shape carried
     * `post_id` in the body; a client still sending it must be TOLD, not
     * quietly obeyed with the field dropped — which is how a report ends up
     * filed against a different post from the one the caller named.
     *
     * 422 `validationFailed`, not 400: a body that fails its schema is
     * §1.5's "schema-valid but semantically rejected" bucket, and 400 is
     * reserved for the malformed request line — a bad cursor, an unknown
     * QUERY parameter, a wrong id type.
     */
    const res = await send("POST", `/api/v1/posts/${postId}/flags`, reporter, {
      reason: "ok",
      postId: 5,
    });
    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe("validationFailed");
  });

  it("caps a person at twenty a day, and nobody else (OSO-2216)", async () => {
    const eager = await newReporter("Ivrig");
    const other = await newReporter("Anden");
    const postIds = await Promise.all(
      Array.from({ length: 21 }, (_, i) =>
        createPost({ groupId: publicG.id, authorId: author.id, bodyRaw: `Opslag ${i}` }),
      ),
    );
    for (const postId of postIds.slice(0, 20)) {
      expect((await send("POST", `/api/v1/posts/${postId}/flags`, eager, {})).statusCode).toBe(201);
    }

    const refused = await send("POST", `/api/v1/posts/${postIds[20]}/flags`, eager, {});
    expect(refused.statusCode).toBe(429);
    expect(refused.json().error).toMatchObject({
      code: "rateLimited",
      message: "Du kan højst sende 20 anmeldelser i døgnet. Prøv igen senere.",
    });
    expect((await send("POST", `/api/v1/posts/${postIds[20]}/flags`, other, {})).statusCode).toBe(201);

    // A day later the allowance is back.
    await admin`UPDATE moderation_flags SET created_at = now() - interval '25 hours' WHERE flagged_by_id = ${eager.id}`;
    expect((await send("POST", `/api/v1/posts/${postIds[20]}/flags`, eager, {})).statusCode).toBe(201);
  });

  it("holds the cap against reports sent at the same time (OSO-2216)", async () => {
    const eager = await newReporter("Samtidig");
    const postIds = await Promise.all(
      Array.from({ length: 22 }, (_, i) =>
        createPost({ groupId: publicG.id, authorId: author.id, bodyRaw: `Samtidig ${i}` }),
      ),
    );
    for (const postId of postIds.slice(0, 19)) {
      await seedFlag({ postId, groupId: publicG.id, flaggedById: eager.id, isAutomatic: false });
    }
    const results = await Promise.all(
      postIds.slice(19).map((postId) => send("POST", `/api/v1/posts/${postId}/flags`, eager, {})),
    );
    expect(results.map((r) => r.statusCode).sort()).toEqual([201, 429, 429]);
  });
});

// #107 — GET /groups/{ref}/flags

describe("GET /api/v1/groups/{ref}/flags", () => {
  it("serves the queue to a moderator, with the content embedded", async () => {
    const g = await createGroup({ privacyLevel: "public_group", slug: uniq("koe") });
    await createMembership(moderator.id, g.id, { role: "moderator" });
    await createMembership(author.id, g.id, { role: "member" });
    const postId = await createPost({
      groupId: g.id,
      authorId: author.id,
      bodyRaw: "I koeen",
    });
    const flagId = await seedFlag({
      postId,
      groupId: g.id,
      flaggedById: reporter.id,
      reason: "hov",
    });

    const res = await get(`/api/v1/groups/${g.slug}/flags`, moderator);
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.data).toHaveLength(1);

    const row = body.data[0];
    expect(row.id).toBe(flagId);
    expect(row.status).toBe("pending");
    expect(row.group.slug).toBe(String(g.id));
    expect(row.reportedBy.id).toBe(reporter.id);
    expect(row.can).toEqual({ dismiss: true, hidePost: true, deletePost: true });
    expect(row.content.state).toBe("post");

    /**
     * §2.11 #107 pays off G6: there is no `post.topic.{id,title,slug}`, and
     * the row carries a `permalink` instead — pointed at the QUEUE, through
     * `serializePostCard`'s own override, so a moderator clicking it does not
     * lose their place. That override is why the queue does not fork the card
     * serializer.
     */
    expect(row.content.post).not.toHaveProperty("topic");
    expect(row.content.post.permalink).toBe(
      `/grupper/${g.id}/admin/moderering#anmeldelse-${flagId}`,
    );
    expect(row.content.post.permalink).not.toContain("/opslag/");

    /**
     * `bodyMarkdown` is present iff `can.edit`, and editing is AUTHOR-ONLY —
     * so a moderator reviewing somebody else's post gets null. Asserted so
     * nobody later "fixes" it into a moderator-readable field.
     */
    expect(row.content.post.can.edit).toBe(false);
    expect(row.content.post.bodyMarkdown).toBeNull();

    // D4: a collection has no total, at any size.
    expect(body.page).not.toHaveProperty("total");
    expect(body).not.toHaveProperty("meta.total");
  });

  it("is a 404 for a plain member, byte-identical to a group that is not there", async () => {
    const denied = await get(`/api/v1/groups/${publicG.slug}/flags`, member2);
    const missing = await get(`/api/v1/groups/${uniq("ingen")}/flags`, member2);
    expect(denied.statusCode).toBe(404);
    expect(missing.statusCode).toBe(404);
    expect(strip(denied.body)).toBe(strip(missing.body));

    // …and the group itself already told them so.
    const group = await get(`/api/v1/groups/${publicG.slug}`, member2);
    expect(group.json().data.can.moderate).toBe(false);
  });

  it("is a 404 for anonymous, for a non-member, and for platform staff", async () => {
    expect((await get(`/api/v1/groups/${publicG.slug}/flags`)).statusCode).toBe(404);
    expect(
      (await get(`/api/v1/groups/${publicG.slug}/flags`, stranger)).statusCode,
    ).toBe(404);

    /**
     * THE STAFF ARM. `canModerate()` returns true for a site admin and
     * `app_can_see_group_content` does not grant them (ruling 3 — no ambient
     * superuser), so a staff non-member must be refused by the CONTENT rule
     * before the moderator predicate is ever consulted. Otherwise they would
     * be told 200 and handed rows the database then refuses to write.
     */
    const staff = await get(`/api/v1/groups/${privateG.slug}/flags`, siteAdmin);
    const missing = await get(`/api/v1/groups/${uniq("ingen")}/flags`, siteAdmin);
    expect(staff.statusCode).toBe(404);
    expect(strip(staff.body)).toBe(strip(missing.body));
  });

  it("pages with a keyset cursor that survives three rows in one millisecond", async () => {
    const g = await createGroup({ privacyLevel: "public_group", slug: uniq("side") });
    await createMembership(moderator.id, g.id, { role: "moderator" });
    await createMembership(author.id, g.id, { role: "member" });
    const postId = await createPost({
      groupId: g.id,
      authorId: author.id,
      bodyRaw: "Sideindhold",
    });

    /**
     * `.123400`, `.123500`, `.123600` — THE SAME MILLISECOND. A cursor minted
     * from a JavaScript `Date` renders `.123Z`, and `created_at < '.123Z'` is
     * false for all three, so the second page would come back empty and the
     * middle row would appear on no page at all. This is the only fixture
     * shape that catches it.
     */
    const ids = [
      await seedFlag({
        postId,
        groupId: g.id,
        flaggedById: reporter.id,
        createdAt: "2026-01-05 10:00:00.123400+00",
      }),
      await seedFlag({
        postId,
        groupId: g.id,
        flaggedById: member2.id,
        createdAt: "2026-01-05 10:00:00.123500+00",
      }),
      await seedFlag({
        postId,
        groupId: g.id,
        flaggedById: author.id,
        createdAt: "2026-01-05 10:00:00.123600+00",
      }),
    ];

    const first = await get(`/api/v1/groups/${g.slug}/flags?limit=2`, moderator);
    expect(first.statusCode).toBe(200);
    const page1 = first.json();
    // Newest first.
    expect(page1.data.map((f: { id: number }) => f.id)).toEqual([ids[2], ids[1]]);
    expect(page1.page.hasMore).toBe(true);
    expect(page1.page.limit).toBe(2);

    const second = await get(
      `/api/v1/groups/${g.slug}/flags?limit=2&cursor=${encodeURIComponent(page1.page.nextCursor)}`,
      moderator,
    );
    const page2 = second.json();
    expect(page2.data.map((f: { id: number }) => f.id)).toEqual([ids[0]]);
    expect(page2.page.hasMore).toBe(false);
    expect(page2.page.nextCursor).toBeNull();
  });

  it("refuses a cursor minted against a different filter", async () => {
    const g = await createGroup({ privacyLevel: "public_group", slug: uniq("fp") });
    await createMembership(moderator.id, g.id, { role: "moderator" });
    await createMembership(author.id, g.id, { role: "member" });
    const postId = await createPost({
      groupId: g.id,
      authorId: author.id,
      bodyRaw: "Fingerprint",
    });
    await seedFlag({ postId, groupId: g.id, flaggedById: reporter.id });
    await seedFlag({ postId, groupId: g.id, flaggedById: member2.id });

    const pending = await get(`/api/v1/groups/${g.slug}/flags?limit=1`, moderator);
    const cursor = pending.json().page.nextCursor as string;

    const crossed = await get(
      `/api/v1/groups/${g.slug}/flags?limit=1&status=all&cursor=${encodeURIComponent(cursor)}`,
      moderator,
    );
    expect(crossed.statusCode).toBe(400);
    expect(crossed.json().error.code).toBe("cursorMismatch");
  });

  it("refuses an unknown query parameter rather than ignoring it", async () => {
    const res = await get(
      `/api/v1/groups/${publicG.slug}/flags?statuss=pending`,
      moderator,
    );
    expect(res.statusCode).toBe(400);
  });

  it("filters by the effect-named status vocabulary", async () => {
    const g = await createGroup({ privacyLevel: "public_group", slug: uniq("st") });
    await createMembership(moderator.id, g.id, { role: "moderator" });
    await createMembership(author.id, g.id, { role: "member" });
    const postId = await createPost({
      groupId: g.id,
      authorId: author.id,
      bodyRaw: "Status",
    });
    const open = await seedFlag({ postId, groupId: g.id, flaggedById: reporter.id });
    const closed = await seedFlag({
      postId,
      groupId: g.id,
      flaggedById: member2.id,
      status: "dismissed",
    });

    const pending = await get(`/api/v1/groups/${g.slug}/flags`, moderator);
    expect(pending.json().data.map((f: { id: number }) => f.id)).toEqual([open]);

    /**
     * `dismissed` says what happened to the REPORT. `approved` — the label
     * this enum carried until drizzle/0032 — said the CONTENT was approved,
     * which is the same fact stated so that it reads as its own opposite.
     * That is the ambiguity §2.11's rename removed, and the reason the old
     * spelling is not accepted here even now that nothing translates.
     */
    const dismissed = await get(
      `/api/v1/groups/${g.slug}/flags?status=dismissed`,
      moderator,
    );
    expect(dismissed.json().data.map((f: { id: number }) => f.id)).toEqual([closed]);
    expect(dismissed.json().data[0].status).toBe("dismissed");

    const all = await get(`/api/v1/groups/${g.slug}/flags?status=all`, moderator);
    expect(all.json().data).toHaveLength(2);

    // The pg labels are NOT accepted on the wire.
    expect(
      (await get(`/api/v1/groups/${g.slug}/flags?status=approved`, moderator))
        .statusCode,
    ).toBe(400);
  });

  /**
   * `isAutomatic` IS RECORDED, NOT INFERRED FROM `flagged_by_id`.
   *
   * `moderation_flags.flagged_by_id` is `ON DELETE SET NULL`, so a human
   * report whose reporter is later erased would otherwise render as "the
   * wordlist raised this and no person did" — the audit value inverted rather
   * than merely reduced. A SOFT-deleted reporter already behaved correctly
   * (`userSummariesByIds` filters `deleted_at`), which is exactly why the hard
   * delete has to as well.
   */
  it("still calls an erased reporter's report a human one", async () => {
    const doomed = await createUser({ name: "Slettet Anmelder" });
    await createMembership(doomed.id, publicG.id, { role: "member" });
    const postId = await createPost({
      groupId: publicG.id,
      authorId: author.id,
      bodyRaw: "Anmeldt af en der forsvinder",
    });
    const flagId = await seedFlag({
      postId,
      groupId: publicG.id,
      flaggedById: doomed.id,
      reason: "Et menneske skrev dette",
    });

    await admin`DELETE FROM users WHERE id = ${doomed.id}`;

    const rows = (
      await get(`/api/v1/groups/${publicG.slug}/flags?status=all&limit=100`, moderator)
    ).json().data as { id: number; reportedBy: unknown; isAutomatic: boolean }[];
    const row = rows.find((r) => r.id === flagId)!;

    expect(row.reportedBy).toBeNull();
    expect(row.isAutomatic).toBe(false);
  });

  it("names nobody for an automatic flag", async () => {
    const g = await createGroup({ privacyLevel: "public_group", slug: uniq("auto") });
    await createMembership(moderator.id, g.id, { role: "moderator" });
    await createMembership(author.id, g.id, { role: "member" });
    const postId = await createPost({
      groupId: g.id,
      authorId: author.id,
      bodyRaw: "Ordliste ramte",
    });
    await seedFlag({
      postId,
      groupId: g.id,
      flaggedById: null,
      reason: "Indeholder: spam",
    });

    const row = (await get(`/api/v1/groups/${g.slug}/flags`, moderator)).json()
      .data[0];
    expect(row.isAutomatic).toBe(true);
    expect(row.reportedBy).toBeNull();
    expect(row.reason).toBe("Indeholder: spam");
  });
});

// #108/#109/#110 — the three verdicts

describe("the three verdicts", () => {
  async function scenario(options: { approval?: boolean } = {}) {
    const g = await createGroup({
      privacyLevel: "public_group",
      slug: uniq("dom"),
    });
    if (options.approval) {
      await admin`UPDATE groups SET moderation_mode = 'approval_mode' WHERE id = ${g.id}`;
    }
    await createMembership(moderator.id, g.id, { role: "moderator" });
    await createMembership(author.id, g.id, { role: "member" });
    await createMembership(member2.id, g.id, { role: "member" });
    const postId = await seedPost({
      groupId: g.id,
      authorId: author.id,
      bodyRaw: "Til bedoemmelse",
      hidden: options.approval ?? false,
    });
    const flagId = await seedFlag({
      postId,
      groupId: g.id,
      flaggedById: reporter.id,
    });
    return { g, postId, flagId };
  }

  it("dismiss closes the case and leaves the post standing", async () => {
    const { flagId, postId } = await scenario();

    const res = await send("POST", `/api/v1/flags/${flagId}/dismiss`, moderator, {
      note: "Set og godkendt",
    });
    expect(res.statusCode).toBe(200);
    const { data } = res.json();
    expect(data.status).toBe("dismissed");
    expect(data.reviewedBy.id).toBe(moderator.id);
    expect(data.reviewNote).toBe("Set og godkendt");
    expect(data.reviewedAt).not.toBeNull();
    // The case is closed, so every verdict is closed with it.
    expect(data.can).toEqual({
      dismiss: false,
      hidePost: false,
      deletePost: false,
    });
    expect(data.content.state).toBe("post");
    expect(data.content.post.isHidden).toBe(false);

    // The post is untouched and still readable.
    expect((await get(`/api/v1/posts/${postId}`, member2)).statusCode).toBe(200);
  });

  it("dismiss PUBLISHES a post held by approval mode, and only there", async () => {
    const held = await scenario({ approval: true });
    // Held for review: nobody but its author and a moderator can read it.
    expect((await get(`/api/v1/posts/${held.postId}`, member2)).statusCode).toBe(404);

    const res = await send(
      "POST",
      `/api/v1/flags/${held.flagId}/dismiss`,
      moderator,
      {},
    );
    expect(res.statusCode).toBe(200);
    expect(res.json().data.content.post.isHidden).toBe(false);
    expect((await get(`/api/v1/posts/${held.postId}`, member2)).statusCode).toBe(200);

    /**
     * IN `flag_mode` THE HIDE STAYS. A post hidden there was hidden by a
     * moderator's explicit decision, and dismissing some other report on it
     * must not silently reverse that. Same column, two reasons for being set,
     * and only one of them is this route's to clear.
     */
    const flagged = await scenario();
    await admin`UPDATE posts SET hidden_at = now() WHERE id = ${flagged.postId}`;
    await send("POST", `/api/v1/flags/${flagged.flagId}/dismiss`, moderator, {});
    const rows = await admin<{ hidden_at: Date | null }[]>`
      SELECT hidden_at FROM posts WHERE id = ${flagged.postId}`;
    expect(rows[0]!.hidden_at).not.toBeNull();
  });

  it("one verdict closes every open report on the same post, and no other", async () => {
    const { g, postId, flagId } = await scenario();
    const second = await seedFlag({ postId, groupId: g.id, flaggedById: member2.id });
    const automatic = await seedFlag({ postId, groupId: g.id, flaggedById: null });
    const settled = await seedFlag({ postId, groupId: g.id, flaggedById: author.id, status: "dismissed" });
    const otherPost = await seedPost({ groupId: g.id, authorId: author.id, bodyRaw: "Andet opslag" });
    const elsewhere = await seedFlag({ postId: otherPost, groupId: g.id, flaggedById: reporter.id });
    // The badge counts what the queue shows: two posts, not four reports.
    const badge = async () => (await get(`/api/v1/groups/${g.slug}`, moderator)).json().data.pendingCounts.flags;
    expect(await badge()).toBe(2);

    const res = await send("POST", `/api/v1/flags/${second}/hide-post`, moderator, { note: "Én afgørelse" });
    expect(res.statusCode).toBe(200);

    const rows = await admin<{ id: number; status: string; reviewed_by_id: string | null; review_note: string | null }[]>`
      SELECT id, status, reviewed_by_id::text, review_note FROM moderation_flags
       WHERE id IN ${admin([flagId, second, automatic, settled, elsewhere])}`;
    const byId = new Map(rows.map((r) => [Number(r.id), r]));
    for (const id of [flagId, second, automatic]) {
      expect(byId.get(id)).toMatchObject({ status: "post_hidden", reviewed_by_id: String(moderator.id), review_note: "Én afgørelse" });
    }
    // A report already ruled on keeps its own ruling; another post's report stays open.
    expect(byId.get(settled)!.status).toBe("dismissed");
    expect(byId.get(elsewhere)!.status).toBe("pending");
    // The queue is down to the other post, and a closed sibling is a 409.
    const queue = (await get(`/api/v1/groups/${g.slug}/flags`, moderator)).json().data;
    expect(queue.map((f: { id: number }) => f.id)).toEqual([elsewhere]);
    expect(await badge()).toBe(1);
    expect((await send("POST", `/api/v1/flags/${flagId}/dismiss`, moderator, {})).statusCode).toBe(409);
  });

  it("hide-post hides the post and notifies its author first", async () => {
    const { flagId, postId } = await scenario();

    const res = await send("POST", `/api/v1/flags/${flagId}/hide-post`, moderator, {
      note: "Bryder reglerne",
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.status).toBe("post_hidden");
    expect(res.json().data.content.post.isHidden).toBe(true);

    // Hidden means "not in a feed": a plain member no longer sees it at all.
    expect((await get(`/api/v1/posts/${postId}`, member2)).statusCode).toBe(404);
    // Its author still does, and is told why by their notification.
    expect((await get(`/api/v1/posts/${postId}`, author)).statusCode).toBe(200);

    const notes = await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM notifications
       WHERE user_id = ${author.id} AND post_id = ${postId}`;
    expect(notes[0]!.n).toBe(1);
  });

  it("hide-post tells the author once: not again for a post a moderator already hid, still for a held one (OSO-672)", async () => {
    const rejections = async (postId: number) =>
      (await admin<{ n: number }[]>`
        SELECT count(*)::int AS n FROM notifications
         WHERE user_id = ${author.id} AND post_id = ${postId} AND notification_type = ${NOTIFICATION_TYPES.postRejected}`)[0]!.n;

    // Hidden from the ⋮-menu first (one notice), then the report upheld from the queue.
    const hidden = await scenario();
    expect((await send("POST", `/api/v1/posts/${hidden.postId}/hide`, moderator, {})).statusCode).toBe(200);
    expect(await rejections(hidden.postId)).toBe(1);
    const verdict = await send("POST", `/api/v1/flags/${hidden.flagId}/hide-post`, moderator, {});
    expect(verdict.statusCode).toBe(200);
    expect(verdict.json().data.status).toBe("post_hidden");
    expect(await rejections(hidden.postId)).toBe(1);

    // Held for approval is hidden too, but its author was never told: rejecting it tells them.
    const held = await scenario({ approval: true });
    await admin`UPDATE posts SET hidden_reason = 'Afventer godkendelse' WHERE id = ${held.postId}`;
    expect((await send("POST", `/api/v1/flags/${held.flagId}/hide-post`, moderator, {})).statusCode).toBe(200);
    expect(await rejections(held.postId)).toBe(1);
  });

  it("says in can.removalNotifiesAuthor whether a removal reaches the author (OSO-672)", async () => {
    const { g, postId } = await scenario();
    const notifies = async (id: number, viewer: SeededUser) =>
      (await get(`/api/v1/posts/${id}`, viewer)).json().data.can.removalNotifiesAuthor;

    // A moderator removing somebody else's post: the author is told.
    expect(await notifies(postId, moderator)).toBe(true);
    // The author, and a plain member, remove nothing that tells anybody.
    expect(await notifies(postId, author)).toBe(false);
    expect(await notifies(postId, member2)).toBe(false);
    // An anonymous post's author is still told, though `author` is withheld.
    const anonymous = await seedPost({ groupId: g.id, authorId: author.id, bodyRaw: "Anonymt", isAnonymous: true });
    expect(await notifies(anonymous, moderator)).toBe(true);
    // A post whose author's account is gone has nobody to tell.
    const orphan = await seedPost({ groupId: g.id, authorId: author.id, bodyRaw: "Forældreløs" });
    await admin`UPDATE posts SET author_id = NULL WHERE id = ${orphan}`;
    expect(await notifies(orphan, moderator)).toBe(false);
  });

  it("delete-post removes the post and still renders what was removed", async () => {
    const { flagId, postId } = await scenario();

    const res = await send(
      "POST",
      `/api/v1/flags/${flagId}/delete-post`,
      moderator,
      { note: "Vaek" },
    );
    expect(res.statusCode).toBe(200);
    const { data } = res.json();
    expect(data.status).toBe("post_deleted");

    /**
     * A DELETED POST IS NOT A PostCard. `posts_all` has no `deleted_at`
     * filter, so the row is still readable — but `app_can_see_post` DOES,
     * so its attachments and reactions are not. A card assembled for it would
     * be quietly missing its pictures, so the union's third arm says what it
     * actually is.
     */
    expect(data.content.state).toBe("removed");
    expect(data.content.removed.id).toBe(postId);
    expect(data.content.removed.isComment).toBe(false);
    expect(data.content.removed.deletedAt).not.toBeNull();
    expect(data.content.removed.bodyHtml).toContain("Til bedoemmelse");
    expect(data.content.removed).not.toHaveProperty("attachments");
    expect(data.content.removed).not.toHaveProperty("reactions");
    expect(data.content.removed.author.id).toBe(author.id);

    expect((await get(`/api/v1/posts/${postId}`, member2)).statusCode).toBe(404);
    // The flag row survives: it IS the audit record.
    expect(
      (await get(`/api/v1/groups/${data.group.slug}/flags?status=post_deleted`, moderator))
        .json().data,
    ).toHaveLength(1);
  });

  it("delete-post on a COMMENT recomputes the thread counters", async () => {
    const g = await createGroup({ privacyLevel: "public_group", slug: uniq("traad") });
    await createMembership(moderator.id, g.id, { role: "moderator" });
    await createMembership(author.id, g.id, { role: "member" });
    const rootId = await createPost({
      groupId: g.id,
      authorId: author.id,
      bodyRaw: "Rod",
    });
    const commentId = await createPost({
      groupId: g.id,
      authorId: author.id,
      bodyRaw: "Kommentar",
      parentId: rootId,
    });
    await admin`UPDATE posts SET reply_count = 1 WHERE id = ${rootId}`;
    const flagId = await seedFlag({
      postId: commentId,
      groupId: g.id,
      flaggedById: reporter.id,
    });

    const res = await send(
      "POST",
      `/api/v1/flags/${flagId}/delete-post`,
      moderator,
      {},
    );
    expect(res.statusCode).toBe(200);
    expect(res.json().data.content.state).toBe("removed");
    expect(res.json().data.content.removed.isComment).toBe(true);
    expect(res.json().data.content.removed.rootPostId).toBe(rootId);

    /**
     * THE LEGACY VERDICT PATH DID NOT DO THIS, so `replyCount` drifted the
     * moment a moderator removed a comment through the queue instead of
     * through the post. `DELETE /posts/{id}` has always recomputed; the two
     * paths now leave the thread in the same state.
     */
    const rows = await admin<{ reply_count: number }[]>`
      SELECT reply_count FROM posts WHERE id = ${rootId}`;
    expect(rows[0]!.reply_count).toBe(0);
  });

  it("refuses a second verdict on a closed case with 409", async () => {
    const { flagId } = await scenario();

    expect(
      (await send("POST", `/api/v1/flags/${flagId}/dismiss`, moderator, {}))
        .statusCode,
    ).toBe(200);

    /**
     * The legacy `reviewFlag` had NO status guard: a resolved flag could be
     * reviewed again, the author re-notified, and the record of who closed the
     * case silently overwritten. The queue only drew the buttons on pending
     * rows, which is why nobody saw it.
     */
    for (const action of ["dismiss", "hide-post", "delete-post"] as const) {
      const res = await send(
        "POST",
        `/api/v1/flags/${flagId}/${action}`,
        moderator,
        {},
      );
      expect(res.statusCode).toBe(409);
      expect(res.json().error.code).toBe("conflict");
    }

    // And the record of the first verdict is intact.
    const rows = await admin<
      { status: string; reviewed_by_id: number | null }[]
    >`SELECT status, reviewed_by_id FROM moderation_flags WHERE id = ${flagId}`;
    expect(rows[0]!.status).toBe("dismissed");
    expect(Number(rows[0]!.reviewed_by_id)).toBe(moderator.id);
  });

  it("is a 404 for a non-moderator, byte-identical to a flag that is not there", async () => {
    const { flagId } = await scenario();

    for (const action of ["dismiss", "hide-post", "delete-post"] as const) {
      const denied = await send(
        "POST",
        `/api/v1/flags/${flagId}/${action}`,
        member2,
        {},
      );
      const missing = await send(
        "POST",
        `/api/v1/flags/${MISSING_ID}/${action}`,
        member2,
        {},
      );
      expect(denied.statusCode).toBe(404);
      expect(missing.statusCode).toBe(404);
      // A flag is a per-row secret: a member must not learn this one exists.
      expect(strip(denied.body)).toBe(strip(missing.body));
    }

    // The reporter holds the id and still may not act on their own report.
    expect(
      (await send("POST", `/api/v1/flags/${flagId}/dismiss`, reporter, {}))
        .statusCode,
    ).toBe(404);

    expect(
      (await send("POST", `/api/v1/flags/${flagId}/dismiss`, null, {})).statusCode,
    ).toBe(401);
  });

  it("refuses platform staff who are not members of a private group", async () => {
    const postId = await createPost({
      groupId: privateG.id,
      authorId: author.id,
      bodyRaw: "Privat indhold",
    });
    const flagId = await seedFlag({
      postId,
      groupId: privateG.id,
      flaggedById: reporter.id,
    });

    /**
     * Without the explicit content rule in the handler this is the WORST
     * available outcome, not a leak: `moderation_flags` admits staff, so the
     * flag resolves; `canModerate()` grants staff, so the verdict is recorded
     * and the author is notified — and then `UPDATE posts` matches zero rows,
     * because `app_can_see_group_content` has no staff arm. A 200 that hid
     * nothing.
     */
    const staff = await send(
      "POST",
      `/api/v1/flags/${flagId}/hide-post`,
      siteAdmin,
      {},
    );
    const missing = await send(
      "POST",
      `/api/v1/flags/${MISSING_ID}/hide-post`,
      siteAdmin,
      {},
    );
    expect(staff.statusCode).toBe(404);
    expect(strip(staff.body)).toBe(strip(missing.body));

    const rows = await admin<{ status: string; hidden_at: Date | null }[]>`
      SELECT f.status, p.hidden_at FROM moderation_flags f
        JOIN posts p ON p.id = f.post_id WHERE f.id = ${flagId}`;
    expect(rows[0]!.status).toBe("pending");
    expect(rows[0]!.hidden_at).toBeNull();

    // A moderator of that same private group is not affected.
    expect(
      (await send("POST", `/api/v1/flags/${flagId}/dismiss`, moderator, {}))
        .statusCode,
    ).toBe(200);
  });

  it("has can.* that means what the routes do, in both directions", async () => {
    const { g, flagId } = await scenario();

    const open = (await get(`/api/v1/groups/${g.slug}/flags`, moderator)).json()
      .data[0];
    expect(open.can.hidePost).toBe(true);
    expect(
      (await send("POST", `/api/v1/flags/${flagId}/hide-post`, moderator, {}))
        .statusCode,
    ).toBe(200);

    const closed = (
      await get(`/api/v1/groups/${g.slug}/flags?status=post_hidden`, moderator)
    ).json().data[0];
    expect(closed.can.hidePost).toBe(false);
    expect(
      (await send("POST", `/api/v1/flags/${flagId}/hide-post`, moderator, {}))
        .statusCode,
    ).toBe(409);
  });
});

// §6.1 ruling 1 — the anonymous author ref

describe("the anonymous author ref", () => {
  it("is stable per (author, group), different across groups, and moderator-only", async () => {
    const anon1 = await seedPost({
      groupId: publicG.id,
      authorId: author.id,
      bodyRaw: "Anonymt et",
      isAnonymous: true,
    });
    const anon2 = await seedPost({
      groupId: publicG.id,
      authorId: author.id,
      bodyRaw: "Anonymt to",
      isAnonymous: true,
    });
    const anonOther = await seedPost({
      groupId: publicG.id,
      authorId: member2.id,
      bodyRaw: "Anonymt af en anden",
      isAnonymous: true,
    });
    const anonElsewhere = await seedPost({
      groupId: privateG.id,
      authorId: author.id,
      bodyRaw: "Anonymt andetsteds",
      isAnonymous: true,
    });
    const named = await createPost({
      groupId: publicG.id,
      authorId: author.id,
      bodyRaw: "Med navn",
    });

    const f1 = await seedFlag({ postId: anon1, groupId: publicG.id, flaggedById: reporter.id });
    const f2 = await seedFlag({ postId: anon2, groupId: publicG.id, flaggedById: reporter.id });
    const f3 = await seedFlag({
      postId: anonOther,
      groupId: publicG.id,
      flaggedById: reporter.id,
    });
    const f4 = await seedFlag({
      postId: anonElsewhere,
      groupId: privateG.id,
      flaggedById: reporter.id,
    });
    const f5 = await seedFlag({ postId: named, groupId: publicG.id, flaggedById: reporter.id });

    const refOf = async (flagId: number, user: SeededUser, slug: string) => {
      const rows = (
        await get(`/api/v1/groups/${slug}/flags?status=all&limit=100`, user)
      ).json().data as { id: number; content: { state: string; post: Record<string, unknown> } }[];
      const row = rows.find((r) => r.id === flagId);
      return row?.content.post as {
        author: unknown;
        isAnonymous: boolean;
        anonymousAuthorRef: string | null;
      };
    };

    const one = await refOf(f1, moderator, publicG.slug);
    const two = await refOf(f2, moderator, publicG.slug);
    const other = await refOf(f3, moderator, publicG.slug);
    const elsewhere = await refOf(f4, moderator, privateG.slug);
    const withName = await refOf(f5, moderator, publicG.slug);

    // ANONYMITY IS STILL THE FEATURE: the author is absent, not masked.
    expect(one.author).toBeNull();
    expect(one.isAnonymous).toBe(true);

    // STABLE per (author, group) — this is the whole grant.
    expect(one.anonymousAuthorRef).toMatch(/^anon_[0-9a-f]{32}$/);
    expect(two.anonymousAuthorRef).toBe(one.anonymousAuthorRef);

    // A DIFFERENT PERSON in the same group is a different ref.
    expect(other.anonymousAuthorRef).not.toBe(one.anonymousAuthorRef);

    // The same person in another group does not correlate.
    expect(elsewhere.anonymousAuthorRef).not.toBe(one.anonymousAuthorRef);

    // A signed post has no ref: the author is named and a second identifier
    // would be a correlation handle nobody asked for.
    expect(withName.anonymousAuthorRef).toBeNull();

    /**
     * KEYED, NOT PLAIN — the half of ruling 1 that says a hash of the raw user
     * id "is not sufficient, since the id space is small and enumerable".
     * `users.id` is sequential 1..101130, so an unkeyed digest is broken by a
     * hundred thousand hash computations. Every unkeyed spelling an attacker
     * would reach for is checked against the emitted ref; none of them
     * matches, because the real construction is an HMAC under a secret the
     * caller never sees (src/modules/content/anon-ref.ts).
     */
    const unkeyed = [
      String(author.id),
      `${publicG.id}:${author.id}`,
      `${publicG.id} ${author.id}`,
      `${author.id}:${publicG.id}`,
    ].map(
      (message) =>
        `anon_${createHash("sha256").update(message).digest("hex").slice(0, 32)}`,
    );
    expect(unkeyed).not.toContain(one.anonymousAuthorRef);
  });

  /**
   * PLATFORM STAFF ARE NOT A MODERATOR OF EVERY GROUP (§6.1 ruling 3).
   *
   * `canModerate(access)` grants a site admin every group's moderator rights,
   * which is what the hide/delete affordances want; the ref is a different
   * grant. Ruling 1 gives ONE person the ability to tell that three anonymous
   * posts came from the same member — the moderator of THAT group — and
   * `PostCard.anonymousAuthorRef`'s own doc says so. Handing the same stable
   * per-(author, group) handle to staff who moderate nothing turns it into a
   * platform-wide correlation key across every public group.
   */
  it("never reaches platform staff who moderate nothing", async () => {
    const anon = await seedPost({
      groupId: publicG.id,
      authorId: author.id,
      bodyRaw: "Anonymt, set af en siteadmin",
      isAnonymous: true,
    });

    // siteAdmin holds no membership in publicG; the group is public, so the
    // post itself is readable and the 200 is not in question.
    const staffView = await get(`/api/v1/posts/${anon}`, siteAdmin);
    expect(staffView.statusCode).toBe(200);
    expect(staffView.json().data.anonymousAuthorRef).toBeNull();

    // The people the ruling names still get it: this group's moderator and
    // this group's admin.
    for (const user of [moderator, groupAdmin]) {
      const seen = await get(`/api/v1/posts/${anon}`, user);
      expect(seen.json().data.anonymousAuthorRef).toMatch(/^anon_[0-9a-f]{32}$/);
    }
  });

  it("never reaches a non-moderator", async () => {
    const anon = await seedPost({
      groupId: publicG.id,
      authorId: author.id,
      bodyRaw: "Anonymt for alle",
      isAnonymous: true,
    });

    // The reporter gets their own 201 back and it names nobody.
    const fresh = await newReporter();
    const filed = await send("POST", `/api/v1/posts/${anon}/flags`, fresh, {});
    expect(filed.statusCode).toBe(201);
    expect(filed.json().data.content.post.author).toBeNull();
    expect(filed.json().data.content.post.anonymousAuthorRef).toBeNull();

    // Nor does it appear on the ordinary feed card, for anybody.
    for (const user of [fresh, reporter, member2, author, moderator, undefined]) {
      const card = await get(`/api/v1/posts/${anon}`, user);
      expect(card.statusCode).toBe(200);
      expect(card.json().data.author).toBeNull();
      if (user === moderator) {
        // …except a moderator, who is exactly who the ruling granted it to.
        expect(card.json().data.anonymousAuthorRef).not.toBeNull();
      } else {
        expect(card.json().data.anonymousAuthorRef).toBeNull();
      }
    }
  });
});

// #111 — banned words

describe("/api/v1/groups/{ref}/banned-words", () => {
  it("lists the wordlist to a moderator, cursor-paged", async () => {
    const g = await createGroup({ privacyLevel: "public_group", slug: uniq("ord") });
    await createMembership(moderator.id, g.id, { role: "moderator" });
    await createMembership(member2.id, g.id, { role: "member" });
    await admin`
      INSERT INTO moderation_words (group_id, word)
      VALUES (${g.id}, 'aaa'), (${g.id}, 'bbb'), (${g.id}, 'ccc')`;

    const first = await get(`/api/v1/groups/${g.slug}/banned-words?limit=2`, moderator);
    expect(first.statusCode).toBe(200);
    const page1 = first.json();
    expect(page1.data.map((w: { word: string }) => w.word)).toEqual(["aaa", "bbb"]);
    expect(page1.data[0].can.delete).toBe(true);
    expect(page1.data[0].createdAt).toBeTruthy();
    expect(page1.page.hasMore).toBe(true);
    expect(page1.page).not.toHaveProperty("total");

    const second = await get(
      `/api/v1/groups/${g.slug}/banned-words?limit=2&cursor=${encodeURIComponent(page1.page.nextCursor)}`,
      moderator,
    );
    expect(second.json().data.map((w: { word: string }) => w.word)).toEqual(["ccc"]);
    expect(second.json().page.hasMore).toBe(false);
  });

  it("answers a plain member with the same 404 as a missing group", async () => {
    const denied = await get(`/api/v1/groups/${publicG.slug}/banned-words`, member2);
    const missing = await get(`/api/v1/groups/${uniq("ingen")}/banned-words`, member2);
    expect(denied.statusCode).toBe(404);
    expect(strip(denied.body)).toBe(strip(missing.body));
    expect((await get(`/api/v1/groups/${publicG.slug}/banned-words`)).statusCode).toBe(
      404,
    );
  });

  it("adds a word lower-cased, refuses a duplicate, and removes it", async () => {
    const g = await createGroup({ privacyLevel: "public_group", slug: uniq("tilf") });
    await createMembership(moderator.id, g.id, { role: "moderator" });
    await createMembership(member2.id, g.id, { role: "member" });

    const created = await send(
      "POST",
      `/api/v1/groups/${g.slug}/banned-words`,
      moderator,
      { word: "  SPAM  " },
    );
    expect(created.statusCode).toBe(201);
    expect(created.json().data.word).toBe("spam");
    expect(created.headers.location).toBe(
      `/api/v1/groups/${g.id}/banned-words/${created.json().data.id}`,
    );

    // The unique index means what an admin expects, in either casing.
    const dup = await send(
      "POST",
      `/api/v1/groups/${g.slug}/banned-words`,
      moderator,
      { word: "spam" },
    );
    expect(dup.statusCode).toBe(409);

    const wordId = created.json().data.id as number;
    const removed = await send(
      "DELETE",
      `/api/v1/groups/${g.slug}/banned-words/${wordId}`,
      moderator,
    );
    expect(removed.statusCode).toBe(204);
    expect(removed.body).toBe("");

    // Gone: a second delete is a 404, not a silent success.
    expect(
      (
        await send(
          "DELETE",
          `/api/v1/groups/${g.slug}/banned-words/${wordId}`,
          moderator,
        )
      ).statusCode,
    ).toBe(404);
  });

  it("refuses a plain member's writes with 403, before looking anything up", async () => {
    const g = await createGroup({ privacyLevel: "public_group", slug: uniq("skriv") });
    await createMembership(moderator.id, g.id, { role: "moderator" });
    await createMembership(member2.id, g.id, { role: "member" });
    const created = await send(
      "POST",
      `/api/v1/groups/${g.slug}/banned-words`,
      moderator,
      { word: "ulovligt" },
    );
    const wordId = created.json().data.id as number;

    /**
     * A WORDLIST IS NOT A PER-ROW SECRET — every group has one and
     * `can.moderate: false` has already told the client not to offer the
     * screen — so a denied WRITE is §1.5's 403. The check runs before the
     * lookup, so an existing word id and a nonexistent one answer identically
     * and the 403 cannot be used to enumerate.
     */
    const post = await send(
      "POST",
      `/api/v1/groups/${g.slug}/banned-words`,
      member2,
      { word: "noget" },
    );
    expect(post.statusCode).toBe(403);

    const del = await send(
      "DELETE",
      `/api/v1/groups/${g.slug}/banned-words/${wordId}`,
      member2,
    );
    const delMissing = await send(
      "DELETE",
      `/api/v1/groups/${g.slug}/banned-words/${MISSING_ID}`,
      member2,
    );
    expect(del.statusCode).toBe(403);
    expect(strip(del.body)).toBe(strip(delMissing.body));

    // The word is still there.
    expect(
      (await get(`/api/v1/groups/${g.slug}/banned-words`, moderator)).json().data,
    ).toHaveLength(1);
  });

  it("scopes the delete to the group, so another group's id is a 404", async () => {
    const a = await createGroup({ privacyLevel: "public_group", slug: uniq("ga") });
    const b = await createGroup({ privacyLevel: "public_group", slug: uniq("gb") });
    await createMembership(moderator.id, a.id, { role: "moderator" });
    await createMembership(moderator.id, b.id, { role: "moderator" });
    const inB = await send("POST", `/api/v1/groups/${b.slug}/banned-words`, moderator, {
      word: "kunib",
    });
    const wordId = inB.json().data.id as number;

    const cross = await send(
      "DELETE",
      `/api/v1/groups/${a.slug}/banned-words/${wordId}`,
      moderator,
    );
    expect(cross.statusCode).toBe(404);
    expect(
      (await get(`/api/v1/groups/${b.slug}/banned-words`, moderator)).json().data,
    ).toHaveLength(1);
  });

  it("gives a group ADMIN the same wordlist rights as a moderator (§2.11 #111)", async () => {
    const res = await send(
      "POST",
      `/api/v1/groups/${publicG.slug}/banned-words`,
      groupAdmin,
      { word: uniq("adm").slice(0, 40) },
    );
    expect(res.statusCode).toBe(201);
    expect(
      (await get(`/api/v1/groups/${publicG.slug}/banned-words`, groupAdmin)).statusCode,
    ).toBe(200);
  });
});

// THE POLICY BEHIND THE ROUTE — drizzle/0018

/**
 * The application layer already refuses every one of these (asserted above).
 * These assert what the DATABASE refuses, because the domain's handoff claims
 * the policy carries the reporter arm and, until 0018, it did not: the shipped
 * `moderation_flags_insert` was `WITH CHECK (app_can_see_group_content OR
 * app_is_staff())` alone, so any content-visible member could forge a report
 * attributed to somebody else, with a verdict already recorded on it. A report
 * that asserts a guarantee the database does not make is worse than no report.
 */
describe("moderation_flags row-level security", () => {
  let asApp: postgres.Sql;

  beforeAll(() => {
    asApp = postgres(process.env.DATABASE_URL!, { max: 1, prepare: false });
  });
  afterAll(async () => {
    await asApp.end({ timeout: 5 });
  });

  /** Exactly how a request sets its viewer: one transaction, one setting. */
  const asViewer = <T>(
    viewerId: number,
    fn: (tx: postgres.TransactionSql) => Promise<T>,
  ): Promise<T> =>
    asApp.begin(async (tx) => {
      await tx`SELECT set_config('app.user_id', ${String(viewerId)}, true)`;
      return fn(tx);
    }) as Promise<T>;

  it("refuses a report a member attributes to somebody else", async () => {
    const postId = await createPost({
      groupId: publicG.id,
      authorId: author.id,
      bodyRaw: "RLS: forfalsket anmelder",
    });

    await expect(
      asViewer(member2.id, (tx) =>
        tx`INSERT INTO moderation_flags (post_id, group_id, flagged_by_id, status)
           VALUES (${postId}, ${publicG.id}, ${reporter.id}, 'dismissed')`,
      ),
    ).rejects.toThrow(/row-level security/i);

    const rows = await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM moderation_flags WHERE post_id = ${postId}`;
    expect(rows[0]!.n).toBe(0);
  });

  it("admits a report filed as oneself, and the wordlist's authorless one", async () => {
    const postId = await createPost({
      groupId: publicG.id,
      authorId: author.id,
      bodyRaw: "RLS: egen anmeldelse",
    });

    await asViewer(member2.id, (tx) =>
      tx`INSERT INTO moderation_flags (post_id, group_id, flagged_by_id, status)
         VALUES (${postId}, ${publicG.id}, ${member2.id}, 'pending')`,
    );
    // `flagged_by_id IS NULL` is `contentRepo.flagPostForReview`, which runs as
    // the POSTING member — the automatic arm the policy has to keep admitting.
    await asViewer(author.id, (tx) =>
      tx`INSERT INTO moderation_flags (post_id, group_id, flagged_by_id, status)
         VALUES (${postId}, ${publicG.id}, NULL, 'pending')`,
    );

    const rows = await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM moderation_flags WHERE post_id = ${postId}`;
    expect(rows[0]!.n).toBe(2);
  });

  it("refuses a second report of one post by one member, in the database", async () => {
    const postId = await createPost({
      groupId: publicG.id,
      authorId: author.id,
      bodyRaw: "RLS: kun een gang",
    });

    await asViewer(member2.id, (tx) =>
      tx`INSERT INTO moderation_flags (post_id, group_id, flagged_by_id, status)
         VALUES (${postId}, ${publicG.id}, ${member2.id}, 'pending')`,
    );
    await expect(
      asViewer(member2.id, (tx) =>
        tx`INSERT INTO moderation_flags (post_id, group_id, flagged_by_id, status)
           VALUES (${postId}, ${publicG.id}, ${member2.id}, 'pending')`,
      ),
    ).rejects.toThrow(/moderation_flags_post_flagged_by_uniq|duplicate key/i);
  });
});

/**
 * THE QUEUE'S EMBEDDED CARD IS A CARD, AND IT OWES THE SAME `can` (D11)
 *
 * The events domain wrote `modules/events/post-container.ts#eventPostCard()`
 * precisely to withdraw the affordances an event post's address cannot honour:
 * `edit`, `hide` and `comment` are 404 on `/posts/{id}` for a
 * `container_type = 'event'` row, and `react` and `flag` are 404 on a HELD
 * one. Both of the event domain's own card sites go through it.
 *
 * The moderation queue did not. `assembleFlags` widened into event containers
 * — that is what makes a moderator able to read what they are ruling on — and
 * then built the embedded card's `can` straight from `postCapabilities`, which
 * knows nothing about containers. MEASURED before this fix, on a held event
 * post read by the group's moderator:
 *
 *   content.post.can = {edit:false, delete:true, hide:false,
 *                       react:true, comment:true, flag:false}
 *   PUT  /api/v1/posts/{id}/reaction -> 404
 *   POST /api/v1/posts/{id}/comments -> 404
 *
 * Two lies on one card, on the surface whose whole purpose is to be acted on.
 * `react` is fixed at the source (`postCapabilities` now consults `isHidden`);
 * `comment` and `edit` and `hide` are the CONTAINER axis and can only be
 * answered by the row's container, so the queue reads `containerType` and
 * routes the card through the same function the feed cards use.
 */
describe("the queue card for a post inside an event", () => {
  let evtGroup: SeededGroup;
  let evtMod: SeededUser;
  let evtAuthor: SeededUser;
  let eventId: number;
  let heldEventPost: number;
  let openEventPost: number;
  let groupPost: number;

  beforeAll(async () => {
    evtGroup = await createGroup({
      privacyLevel: "public_group",
      slug: uniq("begivenhedsvaert"),
    });
    evtMod = await createUser({ name: "Begivenhedsmoderator" });
    evtAuthor = await createUser({ name: "Begivenhedsforfatter" });
    await createMembership(evtMod.id, evtGroup.id, { role: "moderator" });
    await createMembership(evtAuthor.id, evtGroup.id, { role: "member" });
    cookies[evtMod.id] = await signIn(evtMod.id);
    cookies[evtAuthor.id] = await signIn(evtAuthor.id);

    const [evt] = await admin<{ id: number }[]>`
      INSERT INTO events (author_id, title, starts_at, is_private)
      VALUES (${evtAuthor.id}, 'Koeplan', now() + interval '9 days', false)
      RETURNING id`;
    eventId = Number(evt!.id);
    await admin`INSERT INTO event_groups (event_id, group_id)
                VALUES (${eventId}, ${evtGroup.id})`;

    // `published_at` is stamped: held is not unpublished (OSO-490). These rows
    // wait on a MODERATOR, and the real writer (`insertEventPost` in
    // src/data/events.ts) is born published.
    const insertEventPost = async (body: string, held: boolean) => {
      const [row] = await admin<{ id: number }[]>`
        INSERT INTO posts (container_type, container_id, group_id, author_id,
                           body_raw, body_html, hidden_at, hidden_reason,
                           published_at)
        VALUES ('event', ${eventId}, ${evtGroup.id}, ${evtAuthor.id},
                ${body}, ${`<p>${body}</p>`},
                ${held ? admin.unsafe("now()") : null},
                ${held ? "Afventer godkendelse" : null}, now())
        RETURNING id`;
      return Number(row!.id);
    };

    heldEventPost = await insertEventPost("TILBAGEHOLDT-I-BEGIVENHED", true);
    openEventPost = await insertEventPost("AABEN-I-BEGIVENHED", false);
    groupPost = await seedPost({
      groupId: evtGroup.id,
      authorId: evtAuthor.id,
      bodyRaw: "TILBAGEHOLDT-I-GRUPPE",
      hidden: true,
    });

    for (const id of [heldEventPost, openEventPost, groupPost]) {
      await seedFlag({
        postId: id,
        groupId: evtGroup.id,
        reason: "Afventer godkendelse",
      });
    }
  });

  const queueCan = async (postId: number) => {
    const res = await get(`/api/v1/groups/${evtGroup.slug}/flags?limit=50`, evtMod);
    expect(res.statusCode).toBe(200);
    const row = res
      .json<{
        data: {
          content: {
            state: string;
            post?: { id: number; isHidden: boolean; can: Record<string, boolean> };
          } | null;
        }[];
      }>()
      .data.find((f) => f.content?.post?.id === postId);
    expect(row, `no queue row embedded post ${postId}`).toBeDefined();
    return row!.content!.post!;
  };

  const react = (id: number, user: SeededUser) =>
    app.inject({
      method: "PUT",
      url: `/api/v1/posts/${id}/reaction`,
      headers: { ...CLIENT, cookie: cookies[user.id]! },
      payload: { emoji: "👍" },
    });

  const comment = (id: number, user: SeededUser) =>
    send("POST", `/api/v1/posts/${id}/comments`, user, { bodyMarkdown: "svar" });

  it("advertises nothing on a HELD EVENT post that its routes refuse", async () => {
    const post = await queueCan(heldEventPost);
    expect(post.isHidden).toBe(true);

    expect((await react(heldEventPost, evtMod)).statusCode).toBe(404);
    expect(post.can.react).toBe(false);

    // A held post may still be answered by the two who can read it, as on a
    // group post — and an event post takes comments now.
    expect((await comment(heldEventPost, evtMod)).statusCode).toBe(201);
    expect(post.can.comment).toBe(true);

    // `edit` and `hide` were already false for this principal for other
    // reasons (not the author; already hidden) — asserted so a future change
    // to either arm cannot quietly re-open them at an address that 404s.
    expect(post.can.edit).toBe(false);
    expect(post.can.hide).toBe(false);

    // `delete` SURVIVES: `DELETE /posts/{id}` resolves through
    // `findPostForWrite`, which carries neither a container nor a hidden
    // filter, and a moderator removing held event content is the case.
    expect(post.can.delete).toBe(true);
  });

  it("offers comment on an OPEN event post — the route takes an event parent", async () => {
    const post = await queueCan(openEventPost);
    expect(post.isHidden).toBe(false);
    expect((await comment(openEventPost, evtMod)).statusCode).toBe(201);
    expect(post.can.comment).toBe(true);
    // Not held, and the reaction route admits an event container.
    expect((await react(openEventPost, evtMod)).statusCode).toBe(200);
    expect(post.can.react).toBe(true);
  });

  /**
   * OSO-416. `can` says what a moderator may DO to the row; `container` says
   * where the row IS, and the queue was the one surface with no way to answer
   * the second. Without it the client can only build
   * `/grupper/{slug}/opslag/{id}`, which `GET /posts/{id}` answers 404 for
   * every event-container row — so the queue's only route to the flagged
   * content went nowhere for the whole class.
   */
  it("names the EVENT its post lives in, so a client can address it", async () => {
    const res = await get(`/api/v1/groups/${evtGroup.slug}/flags?limit=50`, evtMod);
    expect(res.statusCode).toBe(200);
    const rows = res.json<{
      data: {
        content:
          | { state: string; container?: { type: string; eventId?: number }; post?: { id: number } }
          | null;
      }[];
    }>().data;

    const inEvent = rows.find((f) => f.content?.post?.id === openEventPost);
    expect(inEvent!.content!.container).toEqual({ type: "event", eventId });

    // And a group post says so, rather than carrying an absent field the
    // client would have to read as "probably a group".
    const inGroup = rows.find((f) => f.content?.post?.id === groupPost);
    expect(inGroup!.content!.container).toEqual({ type: "group" });
  });

  it("leaves a GROUP post's card alone but for the hold", async () => {
    const post = await queueCan(groupPost);
    expect(post.isHidden).toBe(true);
    // The container axis does not apply; only the hold does.
    expect((await react(groupPost, evtMod)).statusCode).toBe(404);
    expect(post.can.react).toBe(false);
    // `POST /posts/{id}/comments` really does answer on a held GROUP parent
    // (`findPostForWrite` carries no `hidden_at` filter), so the `true` is
    // honest and must stay — D11 in the other direction.
    expect(post.can.comment).toBe(true);
    expect((await comment(groupPost, evtMod)).statusCode).toBe(201);
  });
});

/**
 * And the same for the queue's comment card.
 *
 * A flag on a COMMENT is serialized down a different arm of `assembleFlags` —
 * `serializeComment`, so a comment in the queue and the same comment in its
 * thread are identical. `commentCapabilities` is `postCapabilities` at comment
 * depth with `reply` where `comment` is, and it knows about the hold and not
 * about the container either.
 *
 * An event comment is reachable here for the same reason an event post is:
 * `approval_mode` holds it and `flagPostForReview` raises the automatic flag,
 * and `hydrateFlaggedContent` admits the container. `PATCH /posts/{id}`,
 * `POST /posts/{id}/hide` and `POST /posts/{id}/comments` all answer 404 on
 * it, so all three affordances have to be withdrawn — through the SAME
 * `eventPostCard`, with `reply` mapped onto the `comment` slot it is the
 * comment-depth spelling of.
 */
describe("the queue card for a COMMENT inside an event", () => {
  let evtGroup: SeededGroup;
  let evtMod: SeededUser;
  let evtAuthor: SeededUser;
  let eventId: number;
  let eventComment: number;
  let groupComment: number;

  beforeAll(async () => {
    evtGroup = await createGroup({
      privacyLevel: "public_group",
      slug: uniq("kommentarvaert"),
    });
    evtMod = await createUser({ name: "Kommentarmoderator" });
    evtAuthor = await createUser({ name: "Kommentarforfatter" });
    await createMembership(evtMod.id, evtGroup.id, { role: "moderator" });
    await createMembership(evtAuthor.id, evtGroup.id, { role: "member" });
    cookies[evtMod.id] = await signIn(evtMod.id);

    const [evt] = await admin<{ id: number }[]>`
      INSERT INTO events (author_id, title, starts_at, is_private)
      VALUES (${evtAuthor.id}, 'Traad i begivenhed', now() + interval '11 days', false)
      RETURNING id`;
    eventId = Number(evt!.id);
    await admin`INSERT INTO event_groups (event_id, group_id)
                VALUES (${eventId}, ${evtGroup.id})`;

    const [root] = await admin<{ id: number }[]>`
      INSERT INTO posts (container_type, container_id, group_id, author_id,
                         body_raw, body_html, published_at)
      VALUES ('event', ${eventId}, ${evtGroup.id}, ${evtAuthor.id},
              'ROD-I-BEGIVENHED', '<p>ROD-I-BEGIVENHED</p>', now())
      RETURNING id`;
    const [cmt] = await admin<{ id: number }[]>`
      INSERT INTO posts (container_type, container_id, group_id, parent_id,
                         author_id, body_raw, body_html, published_at)
      VALUES ('event', ${eventId}, ${evtGroup.id}, ${Number(root!.id)},
              ${evtAuthor.id}, 'KOMMENTAR-I-BEGIVENHED',
              '<p>KOMMENTAR-I-BEGIVENHED</p>', now())
      RETURNING id`;
    eventComment = Number(cmt!.id);

    const rootPost = await seedPost({
      groupId: evtGroup.id,
      authorId: evtAuthor.id,
      bodyRaw: "ROD-I-GRUPPE",
    });
    groupComment = await seedPost({
      groupId: evtGroup.id,
      authorId: evtAuthor.id,
      bodyRaw: "KOMMENTAR-I-GRUPPE",
      parentId: rootPost,
    });

    for (const id of [eventComment, groupComment]) {
      await seedFlag({ postId: id, groupId: evtGroup.id, reason: "Anmeldt" });
    }
  });

  const queueCan = async (postId: number) => {
    const res = await get(`/api/v1/groups/${evtGroup.slug}/flags?limit=50`, evtMod);
    expect(res.statusCode).toBe(200);
    const row = res
      .json<{
        data: {
          content: {
            state: string;
            comment?: { id: number; can: Record<string, boolean> };
          } | null;
        }[];
      }>()
      .data.find((f) => f.content?.comment?.id === postId);
    expect(row, `no queue row embedded comment ${postId}`).toBeDefined();
    return row!.content!.comment!;
  };

  it("offers hide and reply on an event comment, as on a group's", async () => {
    const cmt = await queueCan(eventComment);

    expect(
      (await send("POST", `/api/v1/posts/${eventComment}/comments`, evtMod, {
        bodyMarkdown: "svar",
      })).statusCode,
    ).toBe(201);
    expect(cmt.can.reply).toBe(true);

    expect(cmt.can.hide).toBe(true);
    expect(cmt.can.delete).toBe(true);
    expect(
      (await send("POST", `/api/v1/posts/${eventComment}/hide`, evtMod, {
        reason: "nej",
      })).statusCode,
    ).toBe(200);
  });

  it("names the EVENT its comment lives in too", async () => {
    const res = await get(`/api/v1/groups/${evtGroup.slug}/flags?limit=50`, evtMod);
    const rows = res.json<{
      data: {
        content:
          | { container?: { type: string; eventId?: number }; comment?: { id: number } }
          | null;
      }[];
    }>().data;

    expect(
      rows.find((f) => f.content?.comment?.id === eventComment)!.content!.container,
    ).toEqual({ type: "event", eventId });
    expect(
      rows.find((f) => f.content?.comment?.id === groupComment)!.content!.container,
    ).toEqual({ type: "group" });
  });

  it("leaves a GROUP comment's card alone", async () => {
    const cmt = await queueCan(groupComment);
    expect(cmt.can.hide).toBe(true);
    expect(cmt.can.reply).toBe(true);
    expect(
      (await send("POST", `/api/v1/posts/${groupComment}/hide`, evtMod, {
        reason: "ja",
      })).statusCode,
    ).toBe(200);
  });
});
