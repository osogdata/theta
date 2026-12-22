import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildServer } from "../src/server.ts";
import { cursorFingerprint, encodeCursor } from "../src/http/cursor.ts";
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
import { withData } from "../src/data/context.ts";
import { contentRepo, groupsRepo } from "../src/data/index.ts";
import {
  assembleCards,
  viewersForGroups,
} from "../src/modules/content/assemble.ts";
import { defaultPermalink } from "../src/modules/content/serialize.ts";

/**
 * THE HOME FEED — spec §2.6 #43
 *
 * Two things are pinned here that no other test in the surface covers.
 *
 * 1. THE POLLABLE-READ FINGERPRINT. §1.10 says this token is the thing most
 *    likely to be got wrong, and the failure is invisible: a mark that does
 *    not move produces a screen that looks alive and is frozen. `movesFor`
 *    below mutates EVERY rendered element in turn and asserts the token moved.
 *
 * 2. SCOPE. The home feed is "my groups" and nothing else — narrower than
 *    `groupVisible`, so a public group the viewer has not joined is absent
 *    even though they may read it at its own address.
 */

let app: FastifyInstance;

let viewer: SeededUser;
let other: SeededUser;

let groupA: SeededGroup;
let groupB: SeededGroup;
/** A PUBLIC group the viewer is NOT a member of. */
let unjoined: SeededGroup;

const cookies: Record<string, string> = {};

beforeAll(async () => {
  app = await buildServer();
  await app.ready();

  viewer = await createUser({ name: "Læser" });
  other = await createUser({ name: "Anden" });

  groupA = await createGroup({ privacyLevel: "public_group", slug: uniq("ga") });
  groupB = await createGroup({ privacyLevel: "private_group", slug: uniq("gb") });
  unjoined = await createGroup({ privacyLevel: "public_group", slug: uniq("uden") });

  await createMembership(viewer.id, groupA.id);
  await createMembership(viewer.id, groupB.id);
  await createMembership(other.id, groupA.id);
  await createMembership(other.id, unjoined.id);

  for (const user of [viewer, other]) {
    cookies[user.id] = await signIn(user.id);
  }
});

afterAll(async () => {
  await app.close();
  await closeFactories();
});

interface Page<T> {
  data: T[] | null;
  page?: { nextCursor: string | null; hasMore: boolean; limit: number };
  meta: { requestId: string; state?: string; unchanged?: true; pollAfterMs?: number };
}

const get = (url: string, user?: SeededUser) =>
  app.inject({
    method: "GET",
    url,
    ...(user ? { headers: { cookie: cookies[user.id]! } } : {}),
  });

interface Entry {
  sortedAt: string;
  post: Record<string, unknown>;
}

function postIdOf(entry: Entry | undefined): number | undefined {
  return entry ? (entry.post as { id: number }).id : undefined;
}

async function feed(
  user: SeededUser,
  query = "",
): Promise<Page<Entry>> {
  const res = await get(`/api/v1/feed${query}`, user);
  expect(res.statusCode).toBe(200);
  return res.json<Page<Entry>>();
}

/** `posts.created_at` is what `newest` ranks by; set it explicitly. */
async function postAt(input: {
  groupId: number;
  authorId: number;
  body: string;
  at: string;
}): Promise<number> {
  const id = await createPost({
    groupId: input.groupId,
    authorId: input.authorId,
    bodyRaw: input.body,
  });
  await admin`
    UPDATE posts SET created_at = ${input.at}::timestamptz,
                     bumped_at  = ${input.at}::timestamptz
     WHERE id = ${id}`;
  return id;
}

describe("GET /api/v1/feed", () => {
  it("401s an anonymous caller — the home feed is `my groups`", async () => {
    const res = await get("/api/v1/feed");
    expect(res.statusCode).toBe(401);
    expect(res.json().error.code).toBe("unauthenticated");
  });

  it("serves the viewer's own groups, newest first, as FeedEntry rows", async () => {
    const user = await createUser({ name: "Skopetest" });
    cookies[user.id] = await signIn(user.id);
    const mine = await createGroup({ privacyLevel: "public_group", slug: uniq("min") });
    await createMembership(user.id, mine.id);

    const older = await postAt({
      groupId: mine.id,
      authorId: user.id,
      body: "Ældre",
      at: "2026-01-01T10:00:00Z",
    });
    const newer = await postAt({
      groupId: mine.id,
      authorId: user.id,
      body: "Nyere",
      at: "2026-01-02T10:00:00Z",
    });

    const body = await feed(user);
    expect(body.data!).toHaveLength(2);
    expect(body.data!.map(postIdOf)).toEqual([newer, older]);

    const first = body.data![0]!;
    const card = first.post;
    // It IS a PostCard — the same object the group feed serves.
    expect(card.permalink).toBe(`/grupper/${mine.id}/opslag/${newer}`);
    expect((card.can as { react: boolean }).react).toBe(true);
    expect(card.reactions).toBeDefined();
    // `sortedAt` is what THIS page was ordered by, so a client can render and
    // group by one field without re-deriving the server's ordering rule.
    expect(first.sortedAt).toBe(new Date("2026-01-02T10:00:00Z").toISOString());
  });

  it("excludes a PUBLIC group the viewer has not joined", async () => {
    const id = await postAt({
      groupId: unjoined.id,
      authorId: other.id,
      body: "Ikke mit",
      at: "2026-02-01T10:00:00Z",
    });
    // …and it is readable at its own address, so the absence is scope and not
    // visibility.
    expect((await get(`/api/v1/posts/${id}`, viewer)).statusCode).toBe(200);

    const body = await feed(viewer);
    expect(body.data!.map(postIdOf)).not.toContain(id);
  });

  it("includes a PRIVATE group the viewer IS in", async () => {
    const id = await postAt({
      groupId: groupB.id,
      authorId: viewer.id,
      body: "Privat men mit",
      at: "2026-02-02T10:00:00Z",
    });
    const body = await feed(viewer);
    expect(body.data!.map(postIdOf)).toContain(id);
  });

  it("pages without repeating or dropping a row", async () => {
    const user = await createUser({ name: "Sidetest" });
    cookies[user.id] = await signIn(user.id);
    const g = await createGroup({ privacyLevel: "public_group", slug: uniq("sider") });
    await createMembership(user.id, g.id);

    const ids: number[] = [];
    for (let i = 0; i < 5; i += 1) {
      ids.push(
        await postAt({
          groupId: g.id,
          authorId: user.id,
          body: `nr ${i}`,
          at: `2026-03-0${i + 1}T10:00:00Z`,
        }),
      );
    }

    const seen: number[] = [];
    let cursor: string | null = null;
    for (let guard = 0; guard < 10; guard += 1) {
      const body: Page<Entry> = await feed(
        user,
        `?limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
      );
      seen.push(...(body.data!.map(postIdOf) as number[]));
      cursor = body.page!.nextCursor;
      if (!cursor) break;
    }

    expect([...seen].sort()).toEqual([...ids].sort());
    expect(new Set(seen).size).toBe(seen.length);
  });

  it("refuses a ranked-sort cursor minted before OSO-802, and keeps a newest one", async () => {
    // A pre-OSO-802 cursor carries no `key:` tag. Read under the new order its
    // `unpinned` flag would be ignored and rows skipped, so the two RANKED
    // sorts must refuse it. `newest` must keep paging, also across OSO-1478's
    // change of key (feed.ts says why): a reader's open feed would otherwise
    // retry a dead cursor.
    const oldCursor = (sort: string, key: string) =>
      encodeCursor(cursorFingerprint("feed", sort, viewer.id), { unpinned: false, key, id: 1 });

    for (const [sort, key] of [
      ["recent_comments", "2026-01-01 00:00:00+00"],
      ["popular", "1.5"],
    ] as const) {
      const res = await get(
        `/api/v1/feed?sort=${sort}&cursor=${encodeURIComponent(oldCursor(sort, key))}`,
        viewer,
      );
      expect(res.statusCode, sort).toBe(400);
      expect(res.json().error.code, sort).toBe("cursorMismatch");
    }

    // A pre-change `newest` cursor positioned after every post pages from the
    // top: the same rows, in the same order, as the first page without one.
    const top = await feed(viewer, "?sort=newest&limit=3");
    const resumed = await feed(
      viewer,
      `?sort=newest&limit=3&cursor=${encodeURIComponent(
        encodeCursor(cursorFingerprint("feed", "newest", viewer.id), {
          unpinned: true,
          key: "2099-01-01 00:00:00+00",
          id: 1,
        }),
      )}`,
    );
    const ids = (page: Page<Entry>) => page.data!.map(postIdOf);
    expect(ids(top).length).toBeGreaterThan(0);
    expect(ids(resumed)).toEqual(ids(top));
  });

  it("refuses a cursor presented against a different sort (§1.3)", async () => {
    const first = await feed(viewer, "?limit=1");
    const cursor = first.page!.nextCursor;
    if (cursor) {
      const wrong = await get(
        `/api/v1/feed?sort=popular&cursor=${encodeURIComponent(cursor)}`,
        viewer,
      );
      expect(wrong.statusCode).toBe(400);
      expect(wrong.json().error.code).toBe("cursorMismatch");
    }
  });

  it("serves the two ranked sorts", async () => {
    for (const sort of ["recent_comments", "popular"] as const) {
      const res = await get(`/api/v1/feed?sort=${sort}`, viewer);
      expect(res.statusCode, sort).toBe(200);
      expect(Array.isArray(res.json().data)).toBe(true);
    }
  });

  /**
   * THE TWO RANKED SORTS PAGE, AND THE PAGE THEY PRODUCE IS THE ONE SQL ORDERED
   * Both were served but never PAGED by the suite, and both were wrong in a
   * way only paging shows:
   *
   *  - the cursor was minted with `unpinned: true` regardless of the tail, so
   *    a page that ended on a PINNED post built a keyset predicate whose first
   *    arm is dead and whose second arm excludes every unpinned row newer than
   *    that pinned one. The rest of the feed simply never arrives.
   *  - the merged array was re-sorted with a TEXT comparison of the sort key,
   *    which is right for `timestamptz::text` and wrong for `numeric::text`:
   *    "10.6" sorts before "9.5".
   *
   * OSO-802 took pinned-first out of the home feed, so the pinned rows now
   * page in among the rest by their own key — and the group's own listing,
   * over the same four rows, still puts them first.
   */
  it("pages a ranked sort past pinned posts without putting them first or losing rows", async () => {
    const user = await createUser({ name: "Fastgjort" });
    cookies[user.id] = await signIn(user.id);
    const g = await createGroup({ privacyLevel: "public_group", slug: uniq("pin") });
    await createMembership(user.id, g.id);

    // Two PINNED posts with an OLD bumped_at, two unpinned with a NEW one —
    // the arrangement in which "pinned first" and "newest bump first" disagree.
    const pinnedA = await postAt({ groupId: g.id, authorId: user.id, body: "P1", at: "2020-01-01T00:00:00Z" });
    const pinnedB = await postAt({ groupId: g.id, authorId: user.id, body: "P2", at: "2020-01-02T00:00:00Z" });
    const freshC = await postAt({ groupId: g.id, authorId: user.id, body: "C", at: "2026-01-03T00:00:00Z" });
    const freshD = await postAt({ groupId: g.id, authorId: user.id, body: "D", at: "2026-01-04T00:00:00Z" });
    await admin`UPDATE posts SET pinned_at = now() WHERE id IN (${pinnedA}, ${pinnedB})`;

    const seen: number[] = [];
    let cursor: string | null = null;
    for (let i = 0; i < 6; i += 1) {
      const page: Page<Entry> = await feed(
        user,
        `?sort=recent_comments&limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
      );
      for (const entry of page.data!) seen.push(postIdOf(entry)!);
      cursor = page.page!.nextCursor;
      if (!cursor) break;
    }

    // Newest bump first, pinned or not — and EVERY row, on some page.
    expect(seen).toEqual([freshD, freshC, pinnedB, pinnedA]);

    const listing = await get(`/api/v1/groups/${g.slug}/posts?sort=recent_comments`, user);
    expect(listing.json<{ data: { id: number }[] }>().data.map((p) => p.id)).toEqual([
      pinnedB,
      pinnedA,
      freshD,
      freshC,
    ]);
  });

  it("orders `popular` by the SCORE, not by the score rendered as text", async () => {
    const user = await createUser({ name: "Populaer" });
    cookies[user.id] = await signIn(user.id);
    const g = await createGroup({ privacyLevel: "public_group", slug: uniq("pop") });
    await createMembership(user.id, g.id);

    /**
     * ONE INSTANT — `now()` — for all three, so only `reply_count` separates
     * the scores, and at age 0 the denominator is 2^1.5 = 2.83:
     *
     *     10 replies -> 30/2.83 = 10.60
     *      9 replies -> 27/2.83 =  9.55
     *      1 reply   ->  3/2.83 =  1.06
     *
     * The first two STRADDLE 10, which is precisely where a text comparison
     * inverts them: "9.55" > "10.60" as strings. A fixture whose scores all
     * begin "0.0…" (any post more than a few days old) proves nothing.
     */
    const hot = await postAt({ groupId: g.id, authorId: user.id, body: "hot", at: "2026-05-01T12:00:00Z" });
    const warm = await postAt({ groupId: g.id, authorId: user.id, body: "warm", at: "2026-05-01T12:00:00Z" });
    const cold = await postAt({ groupId: g.id, authorId: user.id, body: "cold", at: "2026-05-01T12:00:00Z" });
    await admin`
      UPDATE posts SET created_at = now(), bumped_at = now(),
                       reply_count = CASE id WHEN ${hot} THEN 10
                                             WHEN ${warm} THEN 9
                                             ELSE 1 END
       WHERE id IN (${hot}, ${warm}, ${cold})`;

    const one = await feed(user, "?sort=popular&limit=3");
    expect(one.data!.map((e) => postIdOf(e))).toEqual([hot, warm, cold]);

    /**
     * …and the cursor's bound is the LEAST popular row of the page, not the
     * most popular one. `popular` pages on a decaying key, so a boundary row
     * legitimately reappears (documented on `FeedCursorPosition`); a row from
     * the TOP of page one reappearing is the text-sort defect, not the decay.
     */
    const paged = await feed(user, "?sort=popular&limit=2");
    expect(paged.data!.map((e) => postIdOf(e))).toEqual([hot, warm]);
    const next: Page<Entry> = await feed(
      user,
      `?sort=popular&limit=2&cursor=${encodeURIComponent(paged.page!.nextCursor!)}`,
    );
    expect(next.data!.map((e) => postIdOf(e))).not.toContain(hot);
  });

  /**
   * `FeedEntry.sortedAt` IS THE INSTANT THE PAGE PUT THE ROW AT, which the
   * schema tells a client to render and group by. It was always `feedAt`
   * (`created_at` for a post the viewer has not taken part in), so a
   * correctly DESCENDING `recent_comments` list carried timestamps that
   * ASCENDED — and a client that grouped by the documented field drew a
   * broken list.
   */
  it("reports `sortedAt` as the value the page was ordered by", async () => {
    const user = await createUser({ name: "Sorteret" });
    cookies[user.id] = await signIn(user.id);
    const g = await createGroup({ privacyLevel: "public_group", slug: uniq("sort") });
    await createMembership(user.id, g.id);

    // Created long ago, bumped by a recent comment; and a newer post that has
    // never been bumped. `recent_comments` orders [old-but-bumped, new].
    const bumped = await postAt({ groupId: g.id, authorId: user.id, body: "gammelt", at: "2020-01-01T00:00:00Z" });
    await admin`UPDATE posts SET bumped_at = '2026-06-01T00:00:00Z' WHERE id = ${bumped}`;
    const quiet = await postAt({ groupId: g.id, authorId: user.id, body: "nyt", at: "2026-02-01T00:00:00Z" });

    const page = await feed(user, "?sort=recent_comments&limit=2");
    expect(page.data!.map((e) => postIdOf(e))).toEqual([bumped, quiet]);
    // Descending order, descending timestamps.
    expect(page.data![0]!.sortedAt).toBe("2026-06-01T00:00:00.000Z");
    expect(page.data![1]!.sortedAt).toBe("2026-02-01T00:00:00.000Z");

    /**
     * `newest` ranks by `createdAt` alone (OSO-1478), even for a thread the
     * viewer has taken part in (they authored both): a reply lifts a post
     * only under `recent_comments`. It reports that same value.
     */
    const byNewest = await feed(user, "?sort=newest&limit=2");
    expect(byNewest.data!.map((e) => postIdOf(e))).toEqual([quiet, bumped]);
    expect(byNewest.data!.map((e) => e.sortedAt)).toEqual([
      "2026-02-01T00:00:00.000Z",
      "2020-01-01T00:00:00.000Z",
    ]);
  });

  it("rejects an unknown query parameter rather than ignoring it (§1.4)", async () => {
    const res = await get("/api/v1/feed?sortt=newest", viewer);
    expect(res.statusCode).toBe(400);
  });
});

/**
 * `?ifChanged=` — THE HARNESS §1.10 DEMANDS, AND WHY IT LOOKS LIKE THIS
 * "Anything the document renders must move the state token." The failure mode
 * is a mark that does NOT move when something rendered changes: no error, no
 * log line, just a screen that quietly stops updating. No ordinary test
 * catches it, because every ordinary test asks for the document.
 *
 * So this asks for the TOKEN, mutates exactly one rendered element, and asks
 * again — once per element, in a loop that names each mutation, so a failure
 * says WHICH element the fingerprint is blind to.
 *
 * DMs and Notifications copy this shape for their own pollable reads.
 */
describe("?ifChanged= on the home feed", () => {
  let pollUser: SeededUser;
  let pollG: SeededGroup;
  let secondG: SeededGroup;
  let postId: number;

  async function stateNow(user = pollUser, query = ""): Promise<string> {
    const res = await get(`/api/v1/feed${query}`, user);
    expect(res.statusCode).toBe(200);
    return res.json<Page<Entry>>().meta.state!;
  }

  beforeAll(async () => {
    pollUser = await createUser({ name: "Poller" });
    cookies[pollUser.id] = await signIn(pollUser.id);
    pollG = await createGroup({ privacyLevel: "public_group", slug: uniq("poll") });
    secondG = await createGroup({ privacyLevel: "public_group", slug: uniq("poll2") });
    await createMembership(pollUser.id, pollG.id);
    await createMembership(other.id, pollG.id);
    postId = await postAt({
      groupId: pollG.id,
      authorId: pollUser.id,
      body: "Noget at polle på",
      at: "2026-10-01T10:00:00Z",
    });
  });

  it("answers `unchanged` in the steady state", async () => {
    const state = await stateNow();
    const res = await get(
      `/api/v1/feed?ifChanged=${encodeURIComponent(state)}`,
      pollUser,
    );

    expect(res.statusCode).toBe(200);
    const body = res.json<Page<Entry>>();
    expect(body.data).toBeNull();
    expect(body.meta.unchanged).toBe(true);
    // The token comes back even though it did not move, so a client that keeps
    // only the last response still has one for the next poll.
    expect(body.meta.state).toBe(state);
    expect(body.page).toBeUndefined();
  });

  it("hints its own cadence rather than the client hard-coding 10 s", async () => {
    const res = await get("/api/v1/feed", pollUser);
    expect(res.json<Page<Entry>>().meta.pollAfterMs).toBe(10_000);
  });

  /**
   * ONE MUTATION PER RENDERED ELEMENT. Each step below is a thing the feed
   * draws, and each one must move the token.
   */
  it("moves the token when ANY rendered element changes", async () => {
    let previous = await stateNow();
    const moved = async (what: string) => {
      const next = await stateNow();
      expect(next, what).not.toBe(previous);
      previous = next;
    };

    // the post card's own fields ---------------------------------

    await admin`
      UPDATE posts SET body_html = '<p>redigeret</p>', edited_at = now()
       WHERE id = ${postId}`;
    await moved("an edit");

    await admin`UPDATE posts SET reply_count = reply_count + 1 WHERE id = ${postId}`;
    await moved("a reply count");

    await admin`UPDATE posts SET bumped_at = now() WHERE id = ${postId}`;
    await moved("a bump");

    await admin`UPDATE posts SET pinned_at = now() WHERE id = ${postId}`;
    await moved("a pin");

    // reactions: added, and SWAPPED with the count flat -----------

    await admin`
      INSERT INTO reactions (post_id, user_id, emoji)
      VALUES (${postId}, ${other.id}, '👍')`;
    await moved("a reaction added");

    await admin`DELETE FROM reactions WHERE post_id = ${postId} AND user_id = ${other.id}`;
    await admin`
      INSERT INTO reactions (post_id, user_id, emoji)
      VALUES (${postId}, ${other.id}, '🎉')`;
    await moved("a reaction SWAPPED — the count does not move, max(createdAt) does");

    // polls: a vote, and a CHANGED ballot (S0-12) -----------------

    const pollRows = await admin<{ id: number }[]>`
      INSERT INTO polls (post_id, name, type, status)
      VALUES (${postId}, 'Hvornår?', 'regular', 'open') RETURNING id`;
    const pollId = Number(pollRows[0]!.id);
    const optionRows = await admin<{ id: number }[]>`
      INSERT INTO poll_options (poll_id, digest, html, position)
      VALUES (${pollId}, 'd1', '<span>A</span>', 0),
             (${pollId}, 'd2', '<span>B</span>', 1)
      RETURNING id`;
    await moved("a poll appearing (its post's edited_at is untouched)");

    await admin`
      INSERT INTO poll_votes (poll_id, poll_option_id, user_id)
      VALUES (${pollId}, ${optionRows[0]!.id}, ${other.id})`;
    await moved("a poll VOTE — nothing on `posts` moves for this (S0-12)");

    await admin`DELETE FROM poll_votes WHERE poll_id = ${pollId} AND user_id = ${other.id}`;
    await admin`
      INSERT INTO poll_votes (poll_id, poll_option_id, user_id)
      VALUES (${pollId}, ${optionRows[1]!.id}, ${other.id})`;
    await moved("a poll ballot CHANGED — same count, different option");

    // CLOSING BY THE CLOCK. `status` on the wire is derived from `close_at`
    // and nothing writes the column when the moment passes, so the mark has
    // to read the clock too. Moving `close_at` behind `now()` is the test's
    // stand-in for the clock moving past it.
    await admin`UPDATE polls SET close_at = now() - interval '1 second' WHERE id = ${pollId}`;
    await moved("a poll crossing its closing time — `status` still says open");

    /**
     * The comment previews, which every card renders.
     *
     * `PostCardSchema.comments` carries up to `FEED_COMMENT_LIMIT` rows from
     * `commentPreviewsFor`, and NOT ONE of the marks above watches them:
     * `max_edited`, `max_id` and `post_count` are all filtered by
     * `feedItemPredicateSql`, which requires `parent_id IS NULL`, and
     * `reply_count` counts `deleted_at IS NULL` only — so hiding a comment
     * moves it too. §1.10's failure is exactly this: an abusive comment a
     * moderator has hidden stays on the polling viewer's screen indefinitely
     * because the token never moves.
     */
    const comment = await createPost({
      groupId: pollG.id,
      authorId: other.id,
      bodyRaw: "En kommentar",
      parentId: postId,
    });
    await moved("a COMMENT appearing — the card renders it in `comments`");

    await admin`
      UPDATE posts SET body_html = '<p>rettet</p>', edited_at = now()
       WHERE id = ${comment}`;
    await moved("a comment EDITED — no root post row moves for this");

    await admin`UPDATE posts SET hidden_at = now() WHERE id = ${comment}`;
    await moved("a comment HIDDEN — the abusive-comment case §1.10 exists for");

    await admin`UPDATE posts SET hidden_at = NULL WHERE id = ${comment}`;
    await moved("a held comment APPROVED — `reply_count` never moved");

    /**
     * A SWAP, with the visible count flat: one comment hidden and another
     * un-hidden in the same breath. The same shape as the reaction swap, and
     * the reason a bare count is not enough on its own.
     */
    const otherComment = await createPost({
      groupId: pollG.id,
      authorId: other.id,
      bodyRaw: "Endnu en kommentar",
      parentId: postId,
    });
    await admin`UPDATE posts SET hidden_at = now() WHERE id = ${otherComment}`;
    await moved("a second comment, hidden");

    await admin`
      UPDATE posts SET hidden_at = now() WHERE id = ${comment}`;
    await admin`UPDATE posts SET hidden_at = NULL WHERE id = ${otherComment}`;
    await moved("a comment SWAPPED for another — the visible count is flat");

    await admin`UPDATE posts SET deleted_at = now() WHERE id = ${otherComment}`;
    await moved("a comment DELETED");

    // the viewer's own state -------------------------------------

    await admin`
      INSERT INTO bookmarks (user_id, post_id) VALUES (${pollUser.id}, ${postId})`;
    await moved("the viewer's own bookmark");

    // OSO-1640: `notificationsMuted` on the card. Off again with the count
    // back where it was, and on again with only the newest row moved.
    await admin`INSERT INTO post_mutes (post_id, user_id) VALUES (${postId}, ${pollUser.id})`;
    await moved("the viewer's own post mute");
    await admin`DELETE FROM post_mutes WHERE post_id = ${postId} AND user_id = ${pollUser.id}`;
    await moved("the post mute taken back");
    await admin`INSERT INTO post_mutes (post_id, user_id) VALUES (${postId}, ${pollUser.id})`;
    await moved("the post muted again");

    // the corpus --------------------------------------------------

    const second = await createPost({
      groupId: pollG.id,
      authorId: pollUser.id,
      bodyRaw: "Endnu et opslag",
    });
    await moved("a new post");

    await admin`UPDATE posts SET hidden_at = now() WHERE id = ${second}`;
    await moved("a hidden post");

    /**
     * AND BACK — the arm `maxHidden` cannot see (OSO-582). This post is the
     * viewer's OWN, so hiding it no longer removes it from their page: it goes
     * dim and stays, `postCount` and `maxId` do not move, and clearing
     * `hidden_at` LOWERS the max. `hiddenCount` is the only mark left.
     */
    await admin`UPDATE posts SET hidden_at = NULL WHERE id = ${second}`;
    await moved("the viewer's own held post brought back");

    /**
     * A SEPARATE post to delete. Deleting the one that was just hidden and
     * un-hidden would still be a fair test since OSO-582 kept it on the page,
     * but a fresh row keeps the case independent of that.
     */
    const third = await createPost({
      groupId: pollG.id,
      authorId: pollUser.id,
      bodyRaw: "Til sletning",
    });
    await moved("a third post");

    await admin`UPDATE posts SET deleted_at = now() WHERE id = ${third}`;
    await moved("a deleted post");

    // THE VIEWER'S GROUP SET, which §1.10 names for this read -----

    await createMembership(pollUser.id, secondG.id);
    await moved("JOINING a group — the whole document changes, no post moves");

    await admin`
      UPDATE memberships SET role = 'admin'
       WHERE user_id = ${pollUser.id} AND group_id = ${secondG.id}`;
    await moved("a ROLE change — `can` on every card in that group moves");

    await admin`
      DELETE FROM memberships
       WHERE user_id = ${pollUser.id} AND group_id = ${secondG.id}`;
    await moved("LEAVING a group");

    // A RENAME. No timestamp this token would otherwise watch moves.

    await admin`UPDATE groups SET name = 'Nyt navn' WHERE id = ${pollG.id}`;
    await moved("a GROUP RENAME — every card renders `group.name`, and its `permalink` slug");
  });

  /**
   * THE DELIBERATE EXCEPTION (OSO-622) — the inverse of everything above,
   * and it is pinned precisely because it looks like a bug to a §1.10 sweep.
   *
   * The card RENDERS `viewerLastSeenAt`/`unreadCommentCount`, and the
   * fingerprint deliberately does not watch `post_reads`: highlights are
   * sticky per pageview (the client snapshots the mark on mount), so a token
   * that moved on the viewer's own dwell flush would force a full page
   * rebuild every poll — to deliver an un-highlight the design forbids the
   * client to apply. See `homeFeedVersion`'s "ALSO NOT WATCHED" block.
   * If you are here to "fix" the missing mark: that comment is the decision,
   * and this test failing is the reintroduced poll-churn loop, not a catch.
   */
  it("does NOT move the token when only the viewer's own read mark advances (OSO-622)", async () => {
    const before = await stateNow();

    await admin`
      INSERT INTO post_reads (user_id, post_id, last_seen_at)
      VALUES (${pollUser.id}, ${postId}, now())
      ON CONFLICT (user_id, post_id) DO UPDATE SET last_seen_at = now()`;
    expect(await stateNow()).toBe(before);

    // And another advance — the steady drip of a scrolling session.
    await admin`
      UPDATE post_reads SET last_seen_at = now()
       WHERE user_id = ${pollUser.id} AND post_id = ${postId}`;
    expect(await stateNow()).toBe(before);
  });

  /**
   * The pair the highlights hang off rides every home-feed card (OSO-622):
   * the mark the harness above wrote comes back, and the count is a number.
   * The COUNTING rules live in test/api-v1-post-reads.test.ts.
   */
  it("carries viewerLastSeenAt and unreadCommentCount on the cards", async () => {
    const page = await feed(pollUser);
    const entry = page.data!.find((e) => postIdOf(e) === postId);
    expect(entry).toBeDefined();
    const post = entry!.post as {
      viewerLastSeenAt: string | null;
      unreadCommentCount: number;
    };
    expect(typeof post.viewerLastSeenAt).toBe("string");
    expect(post.unreadCommentCount).toBeGreaterThanOrEqual(0);
  });

  it("gives two viewers two different tokens", async () => {
    // The document renders `can`, `mine` and `isBookmarked`, all per-viewer.
    // One shared token would let one viewer's poll go quiet because another
    // viewer's document had not changed.
    await createMembership(other.id, pollG.id, { status: "active" }).catch(() => {});
    const mine = await stateNow(pollUser);
    const theirs = await stateNow(other);
    expect(mine).not.toBe(theirs);
  });

  it("does not report `unchanged` for a different page or a different sort", async () => {
    const state = await stateNow(pollUser, "?limit=1");

    const otherPage = await get(
      `/api/v1/feed?limit=2&ifChanged=${encodeURIComponent(state)}`,
      pollUser,
    );
    expect(otherPage.json<Page<Entry>>().meta.unchanged).toBeUndefined();

    const otherSort = await get(
      `/api/v1/feed?sort=popular&ifChanged=${encodeURIComponent(state)}`,
      pollUser,
    );
    expect(otherSort.json<Page<Entry>>().meta.unchanged).toBeUndefined();
  });
});

/**
 * THE `permalink` OVERRIDE — one serializer, not three
 * Moderation (batch 3) and Events (batch 4) both embed a `PostCard` outside
 * `/grupper/{slug}/opslag/{id}`, and without a hook each would fork
 * `serializePostCard` to change one string. This asserts the hook exists,
 * applies PER ROW (a page spans groups, so a constant would be wrong for all
 * but one of them), and leaves every other field identical to the default —
 * which is the property that makes forking unnecessary.
 */
describe("assembleCards — the permalink override", () => {
  it("defaults to the canonical address and accepts a per-row override", async () => {
    const user = await createUser({ name: "Permalink" });
    const g1 = await createGroup({ privacyLevel: "public_group", slug: uniq("pa") });
    const g2 = await createGroup({ privacyLevel: "public_group", slug: uniq("pb") });
    await createMembership(user.id, g1.id);
    await createMembership(user.id, g2.id);
    const a = await createPost({ groupId: g1.id, authorId: user.id, bodyRaw: "a" });
    const b = await createPost({ groupId: g2.id, authorId: user.id, bodyRaw: "b" });

    const { plain, overridden } = await withData(
      { id: user.id, isStaff: false },
      async (ctx) => {
        const rows = [
          (await contentRepo.findFeedItem(ctx, a))!,
          (await contentRepo.findFeedItem(ctx, b))!,
        ];
        const access = await groupsRepo.loadGroupAccessMany(
          ctx,
          rows.map((r) => r.groupId),
        );
        const viewerOf = viewersForGroups(access, user.id);
        return {
          plain: await assembleCards(ctx, rows, viewerOf),
          overridden: await assembleCards(ctx, rows, viewerOf, {
            permalink: (row) => `/moderation/${row.groupId}#opslag-${row.id}`,
          }),
        };
      },
    );

    expect(plain.map((c) => c.permalink)).toEqual([
      `/grupper/${g1.id}/opslag/${a}`,
      `/grupper/${g2.id}/opslag/${b}`,
    ]);
    // Per ROW, so a page spanning two groups gets two different answers.
    expect(overridden.map((c) => c.permalink)).toEqual([
      `/moderation/${g1.id}#opslag-${a}`,
      `/moderation/${g2.id}#opslag-${b}`,
    ]);

    // EVERYTHING ELSE IS IDENTICAL. That is the point: an embedder changes
    // where the card links to and inherits every other decision.
    expect(
      overridden.map(({ permalink: _p, ...rest }) => rest),
    ).toEqual(plain.map(({ permalink: _p, ...rest }) => rest));
  });

  it("exports the default so an embedder can compose rather than restate it", () => {
    expect(
      defaultPermalink({ id: 7, groupId: 123456789012345 }),
    ).toBe("/grupper/123456789012345/opslag/7");
  });
});
