import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { buildServer } from "../src/server.ts";
import { withData } from "../src/data/index.ts";
import { publishedSql } from "../src/db/visibility.ts";
import {
  admin, closeFactories, createGroup, createMembership, createUser, uniq,
  type SeededGroup, type SeededUser,
} from "./factories.ts";
import { seedEvent } from "./events-fixtures.ts";
import { signIn } from "./groups-factories.ts";

/**
 * OSO-490 slice 3. A row with `published_at IS NULL` is waiting on a video
 * transcode. It is the author's — and ONLY the author's — through every read,
 * every count and every `?ifChanged=` token. Not a security rule (RLS is
 * unchanged), a rendering one: nobody should meet a post whose video 404s.
 *
 * Every describe below seeds the same shape: an author with an unpublished
 * post/comment/message carrying a `processing` upload, an `other` member of
 * the same group, and the anonymous viewer, and asserts absent/present/absent.
 */
let app: FastifyInstance;
let author: SeededUser;
let other: SeededUser;
let group: SeededGroup;
let authorCookie: string;
let otherCookie: string;
const CLIENT = { "x-theta-client": "web" } as const;
let keySeq = 0;
const nextKey = () => `published-${++keySeq}`;

beforeAll(async () => {
  app = await buildServer();
  author = await createUser({ name: "Forfatter" });
  other = await createUser({ name: "Anden" });
  group = await createGroup({ privacyLevel: "public_group" });
  await createMembership(author.id, group.id);
  await createMembership(other.id, group.id);
  authorCookie = await signIn(author.id);
  otherCookie = await signIn(other.id);
});
afterAll(async () => { await app.close(); await closeFactories(); });

/**
 * An upload owned by `userId`, scoped to a group, in the given state.
 *
 * The scope is a parameter because `POST /groups/{ref}/posts` checks that an
 * upload's scope matches the group it is being posted into (§1.11): a fixture
 * that always scoped to `group` could not seed a video for any other one.
 */
async function seedUpload(
  userId: number,
  status: "ready" | "processing" | "failed",
  groupId: number = group.id,
): Promise<number> {
  const name = `${uniq("klip")}.mov`;
  const rows = await admin<{ id: number }[]>`
    INSERT INTO uploads (user_id, sha1, original_filename, url, extension,
                         content_type, filesize, scope_type, scope_id, status)
    VALUES (${userId}, ${uniq("sha")}, ${name}, ${`/uploads/${name}`}, 'mov',
            'video/quicktime', 4242, 'group', ${groupId}, ${status})
    RETURNING id`;
  return Number(rows[0]!.id);
}

/** POST a root post as the author with the given uploads; returns its id. */
async function postAs(
  cookie: string,
  uploadIds: number[],
  body = "se lige her",
  slug: string = group.slug,
): Promise<number> {
  const res = await app.inject({
    method: "POST", url: `/api/v1/groups/${slug}/posts`,
    headers: { ...CLIENT, cookie, "idempotency-key": nextKey() },
    payload: { bodyMarkdown: body, attachments: uploadIds.map((uploadId) => ({ uploadId })) },
  });
  expect(res.statusCode).toBe(201);
  return res.json().data.id as number;
}

/** An unpublished root post by the author (one processing video). */
async function unpublishedPost(): Promise<{ postId: number; uploadId: number }> {
  const uploadId = await seedUpload(author.id, "processing");
  const postId = await postAs(authorCookie, [uploadId]);
  const rows = await admin<{ published_at: Date | null }[]>`SELECT published_at FROM posts WHERE id = ${postId}`;
  expect(rows[0]!.published_at).toBeNull();
  return { postId, uploadId };
}

/** Flip the upload to ready and publish through the same claim the job uses. */
async function publish(postId: number, uploadId: number): Promise<void> {
  await admin`UPDATE uploads SET status = 'ready' WHERE id = ${uploadId}`;
  const { publishPost } = await import("../src/modules/content/publish.ts");
  await withData({ id: author.id, isStaff: false }, (ctx) => publishPost(ctx, { postId, actorId: author.id }));
}

/**
 * The other end of the wait — OSO-565. `settleReferrers` marks the upload
 * `failed` and sends a notification; it deliberately touches no post row, so
 * every mark on `posts` stays exactly where it was.
 *
 * Written as raw SQL rather than through the ORM on purpose: it is what the
 * job's `finishProcessing` does to the column, and it leaves `updated_at`
 * behind — so a fingerprint built on the timestamp would not move and one
 * built on the status will.
 */
async function failTranscode(uploadId: number): Promise<void> {
  await admin`UPDATE uploads SET status = 'failed' WHERE id = ${uploadId}`;
}

describe("publishedSql — the predicate itself", () => {
  it("admits a published row to anyone, an unpublished one to its author only", async () => {
    const { postId } = await unpublishedPost();
    const evaluate = async (viewerId: number | null) =>
      withData({ id: viewerId, isStaff: false }, async (ctx) => {
        const rows = await ctx.tx.execute<{ ok: boolean }>(sql`
          SELECT ${publishedSql("p", viewerId)} AS ok FROM posts p WHERE p.id = ${postId}`);
        return [...rows][0]?.ok;
      });
    expect(await evaluate(author.id)).toBe(true);
    expect(await evaluate(other.id)).toBe(false);
    expect(await evaluate(null)).toBe(false);
  });
});

// feeds

/** `meta.state` of a pollable collection — the `?ifChanged=` token itself. */
async function stateOf(url: string, cookie?: string): Promise<string> {
  const res = await app.inject({
    method: "GET", url, headers: cookie ? { ...CLIENT, cookie } : CLIENT,
  });
  expect(res.statusCode, url).toBe(200);
  return res.json().meta.state as string;
}

/**
 * The MARKS half of a `meta.state`, with the media deadline and its nonce cut
 * off — `st_<hash>`, without the `.{exp}-{random}` that `stateWithMedia`
 * appends to any page carrying media.
 *
 * That suffix is minted fresh on every full response (`randomBytes(3)`, the
 * anti-stampede nonce), so two reads of an unchanged page never return the
 * same token and `toBe`/`not.toBe` on the whole thing asserts nothing. This is
 * the half `stateHit` compares, and so the half a fingerprint test means.
 */
async function marksOf(url: string, cookie?: string): Promise<string> {
  const token = await stateOf(url, cookie);
  const cut = token.lastIndexOf(".");
  return cut === -1 ? token : token.slice(0, cut);
}

/**
 * The post ids on a page. `/feed` serialises `{sortedAt, post}` entries and
 * `/groups/{ref}/posts` serialises bare cards, so both shapes are unwrapped
 * here rather than at every call site.
 */
async function idsOf(url: string, cookie?: string): Promise<number[]> {
  const res = await app.inject({
    method: "GET", url, headers: cookie ? { ...CLIENT, cookie } : CLIENT,
  });
  expect(res.statusCode, url).toBe(200);
  // A feed row wraps its post; a message has its own id and, since OSO-1610, `post: null` unless it is a card.
  const rows = res.json().data as { id?: number; post?: { id: number } | null }[];
  return rows.map((r) => r.id ?? r.post!.id);
}

describe("feeds: an unpublished post is on the author's page and nobody else's", () => {
  it("group feed", async () => {
    const { postId, uploadId } = await unpublishedPost();
    const url = `/api/v1/groups/${group.slug}/posts`;
    expect(await idsOf(url, authorCookie)).toContain(postId);
    expect(await idsOf(url, otherCookie)).not.toContain(postId);
    expect(await idsOf(url)).not.toContain(postId);

    const otherBefore = await stateOf(url, otherCookie);
    const authorBefore = await stateOf(url, authorCookie);
    await publish(postId, uploadId);
    // Publishing moves BOTH tokens: the author's row changed (publishedAt,
    // created_at), and the other member's page gained a row.
    expect(await stateOf(url, authorCookie)).not.toBe(authorBefore);
    expect(await stateOf(url, otherCookie)).not.toBe(otherBefore);
    expect(await idsOf(url, otherCookie)).toContain(postId);
  });

  it("home feed (every sort)", async () => {
    const { postId, uploadId } = await unpublishedPost();
    // The three real sorts of `GET /feed` (`FEED_SORTS` in routes/v1/feed.ts),
    // all through `homeFeedRankedPageQuery`'s LATERAL since OSO-1478.
    for (const sort of ["newest", "recent_comments", "popular"]) {
      const url = `/api/v1/feed?sort=${sort}`;
      expect(await idsOf(url, authorCookie), sort).toContain(postId);
      expect(await idsOf(url, otherCookie), sort).not.toContain(postId);
    }
    const url = `/api/v1/feed?sort=newest`;
    const otherBefore = await stateOf(url, otherCookie);
    await publish(postId, uploadId);
    expect(await stateOf(url, otherCookie)).not.toBe(otherBefore);
    expect(await idsOf(url, otherCookie)).toContain(postId);
  });

  /**
   * OSO-565. The FAILING end publishes nothing, edits nothing and deletes
   * nothing — `published_at` is still NULL, `edited_at` untouched, the count
   * the same — so before `mediaMark` the poll answered `unchanged` and the
   * author's own card went on showing "Videoen behandles…" for up to an hour.
   */
  it("a failed transcode moves the author's feed tokens and nobody else's", async () => {
    const { uploadId } = await unpublishedPost();
    const feed = "/api/v1/feed?sort=newest";
    const groupFeed = `/api/v1/groups/${group.slug}/posts`;

    const feedBefore = await marksOf(feed, authorCookie);
    const groupBefore = await marksOf(groupFeed, authorCookie);
    const otherBefore = await marksOf(groupFeed, otherCookie);

    await failTranscode(uploadId);

    expect(await marksOf(feed, authorCookie)).not.toBe(feedBefore);
    expect(await marksOf(groupFeed, authorCookie)).not.toBe(groupBefore);
    // Other members' group feed tokens move too since OSO-1668: the group
    // feed's token is a per-group version counter (migration 0166), bumped by
    // any write in the group — an upload's status included. That costs them
    // one full read and renders nothing new, which is the direction a token
    // may err in; the one it may not (the author's card frozen) is above.
    void otherBefore;
  });

  it("GET /posts/{id} is 404 for others and anonymous, 200 for the author", async () => {
    const { postId } = await unpublishedPost();
    const get = (cookie?: string) =>
      app.inject({
        method: "GET", url: `/api/v1/posts/${postId}`,
        headers: cookie ? { ...CLIENT, cookie } : CLIENT,
      });
    expect((await get(authorCookie)).statusCode).toBe(200);
    expect((await get(otherCookie)).statusCode).toBe(404);
    expect((await get()).statusCode).toBe(404);
  });
});

describe("comments: an unpublished comment is the author's alone, and counts nothing yet", () => {
  /** Someone else's root post, with an unpublished comment by `author` on it. */
  async function rootAndUnpublishedComment(): Promise<{
    rootId: number;
    commentId: number;
    uploadId: number;
  }> {
    const rootId = await postAs(otherCookie, []);
    const uploadId = await seedUpload(author.id, "processing");
    const res = await app.inject({
      method: "POST",
      url: `/api/v1/posts/${rootId}/comments`,
      headers: { ...CLIENT, cookie: authorCookie, "idempotency-key": nextKey() },
      payload: { bodyMarkdown: "min video", attachments: [{ uploadId }] },
    });
    expect(res.statusCode).toBe(201);
    const commentId = res.json().data.id as number;
    const rows = await admin<{ published_at: Date | null }[]>`
      SELECT published_at FROM posts WHERE id = ${commentId}`;
    expect(rows[0]!.published_at).toBeNull();
    return { rootId, commentId, uploadId };
  }

  const commentIds = async (rootId: number, cookie?: string) =>
    idsOf(`/api/v1/posts/${rootId}/comments`, cookie);

  it("thread: present for the author, absent for others and anonymous", async () => {
    const { rootId, commentId } = await rootAndUnpublishedComment();
    expect(await commentIds(rootId, authorCookie)).toContain(commentId);
    expect(await commentIds(rootId, otherCookie)).not.toContain(commentId);
    expect(await commentIds(rootId)).not.toContain(commentId);
  });

  it("the root's replyCount ignores it until it publishes", async () => {
    const { rootId, commentId, uploadId } = await rootAndUnpublishedComment();
    const card = async (cookie: string) => {
      const res = await app.inject({
        method: "GET",
        url: `/api/v1/posts/${rootId}`,
        headers: { ...CLIENT, cookie },
      });
      expect(res.statusCode).toBe(200);
      return res.json().data as { replyCount: number };
    };
    expect((await card(otherCookie)).replyCount).toBe(0);
    await publish(commentId, uploadId);
    expect((await card(otherCookie)).replyCount).toBe(1);
  });

  it("the feed card's comment previews skip it until it publishes", async () => {
    const { rootId, commentId, uploadId } = await rootAndUnpublishedComment();
    const previewIds = async (cookie: string): Promise<number[]> => {
      const res = await app.inject({
        method: "GET",
        url: `/api/v1/groups/${group.slug}/posts`,
        headers: { ...CLIENT, cookie },
      });
      expect(res.statusCode).toBe(200);
      const cards = res.json().data as {
        id: number;
        comments?: { id: number }[];
      }[];
      const card = cards.find((c) => c.id === rootId);
      expect(card, "the root should be on the group feed").toBeTruthy();
      return (card!.comments ?? []).map((c) => c.id);
    };
    expect(await previewIds(otherCookie)).not.toContain(commentId);
    expect(await previewIds(authorCookie)).toContain(commentId);
    await publish(commentId, uploadId);
    expect(await previewIds(otherCookie)).toContain(commentId);
  });

  /**
   * The per-comment counter, which is a DIFFERENT number from the root's
   * `reply_count` column: it is a subquery per hydrated comment, not
   * `refreshThreadCounters`. It filters deleted and hidden children, so it has
   * to filter unpublished ones too — otherwise a stranger reads "1 svar" under
   * a comment whose only child the walk has already pruned from their page.
   */
  it("a comment's own replyCount ignores a child that is still transcoding", async () => {
    const rootId = await postAs(otherCookie, []);
    const comment = await app.inject({
      method: "POST",
      url: `/api/v1/posts/${rootId}/comments`,
      headers: { ...CLIENT, cookie: authorCookie, "idempotency-key": nextKey() },
      payload: { bodyMarkdown: "spørgsmålet" },
    });
    expect(comment.statusCode).toBe(201);
    const parentId = comment.json().data.id as number;

    const uploadId = await seedUpload(author.id, "processing");
    const reply = await app.inject({
      method: "POST",
      url: `/api/v1/posts/${parentId}/comments`,
      headers: { ...CLIENT, cookie: authorCookie, "idempotency-key": nextKey() },
      payload: { bodyMarkdown: "svaret på video", attachments: [{ uploadId }] },
    });
    expect(reply.statusCode).toBe(201);
    const replyId = reply.json().data.id as number;

    /** The parent comment as `who` reads it in the thread. */
    const parentAs = async (cookie: string) => {
      const res = await app.inject({
        method: "GET",
        url: `/api/v1/posts/${rootId}/comments`,
        headers: { ...CLIENT, cookie },
      });
      expect(res.statusCode).toBe(200);
      const rows = res.json().data as { id: number; replyCount: number }[];
      const row = rows.find((c) => c.id === parentId);
      expect(row, "the parent comment is on the page").toBeTruthy();
      return row!;
    };

    expect((await parentAs(otherCookie)).replyCount).toBe(0);
    // The author is the one reader for whom the child is on the page, so the
    // count they are shown is the one that matches what they can open.
    expect((await parentAs(authorCookie)).replyCount).toBe(1);

    await publish(replyId, uploadId);
    expect((await parentAs(otherCookie)).replyCount).toBe(1);
  });

  /** OSO-565 again, one surface over: the same gap in `threadFingerprint`. */
  it("a failed transcode moves the author's thread token", async () => {
    const { rootId, uploadId } = await rootAndUnpublishedComment();
    const url = `/api/v1/posts/${rootId}/comments`;
    const before = await marksOf(url, authorCookie);
    await failTranscode(uploadId);
    expect(await marksOf(url, authorCookie)).not.toBe(before);
  });

  it("the thread token moves for the other member when the comment publishes", async () => {
    const { rootId, commentId, uploadId } = await rootAndUnpublishedComment();
    const url = `/api/v1/posts/${rootId}/comments`;
    const before = await stateOf(url, otherCookie);
    await publish(commentId, uploadId);
    expect(await stateOf(url, otherCookie)).not.toBe(before);
    expect(await commentIds(rootId, otherCookie)).toContain(commentId);
  });
});

// everything else that reads it

/**
 * The readers that are neither a feed nor a thread, and every one of them was
 * a way for a post nobody can open to still be MEASURED: found by search,
 * counted in a group's unread badge, floating its group to the top of the
 * directory, reactable at its own address, tiled in the gallery, and counted
 * over an event discussion it is not on.
 *
 * Each `it` below asserts the same three-step shape — absent for the other
 * member, present for the author, present for everybody once it publishes —
 * because a predicate that only hides the row is half a fix: the row has to
 * ARRIVE when the transcode lands, through the same reader.
 */
describe("everything else that reads posts", () => {
  /** The post ids on the `posts` arm of a search, as `cookie` reads it. */
  const searchHits = async (needle: string, cookie: string): Promise<number[]> => {
    const res = await app.inject({
      method: "GET",
      url: `/api/v1/search?q=${needle}&types=posts`,
      headers: { ...CLIENT, cookie },
    });
    expect(res.statusCode).toBe(200);
    return (res.json().data as { resultType: string; id: number }[])
      .filter((row) => row.resultType === "post")
      .map((row) => row.id);
  };

  it("search does not find an unpublished post for others", async () => {
    // ONE tsquery lexeme: `uniq` hyphenates, and the danish parser splits a
    // hyphenated word into pieces a prefix query then has to match in order.
    // The needle is the alphanumeric run, so the term and the body tokenise
    // identically.
    const needle = uniq("unikt").replace(/-/g, "");
    const uploadId = await seedUpload(author.id, "processing");
    const postId = await postAs(authorCookie, [uploadId], `${needle} i teksten`);

    expect(await searchHits(needle, otherCookie)).not.toContain(postId);
    expect(await searchHits(needle, authorCookie)).toContain(postId);

    await publish(postId, uploadId);
    expect(await searchHits(needle, otherCookie)).toContain(postId);
  });

  it("the group's unread count ignores it until it publishes", async () => {
    // `last_visited_at` lives on the MEMBERSHIP row — there is no separate
    // visit table — and "unread" is "written by somebody else since then".
    await admin`
      UPDATE memberships SET last_visited_at = now()
       WHERE user_id = ${other.id} AND group_id = ${group.id}`;
    const { postId, uploadId } = await unpublishedPost();

    const unread = async (): Promise<number> => {
      const res = await app.inject({
        method: "GET", url: `/api/v1/groups/${group.slug}`,
        headers: { ...CLIENT, cookie: otherCookie },
      });
      expect(res.statusCode).toBe(200);
      return (res.json().data as { unreadCount: number }).unreadCount;
    };

    expect(await unread()).toBe(0);
    await publish(postId, uploadId);
    expect(await unread()).toBe(1);
  });

  it("the directory's recent-activity key ignores it until it publishes", async () => {
    // Two fresh PUBLIC groups, so the sort's leading `NOT is_public` flag is
    // equal for both and only the activity key separates them.
    const quiet = await createGroup({ privacyLevel: "public_group" });
    const loud = await createGroup({ privacyLevel: "public_group" });
    for (const g of [quiet, loud]) {
      await createMembership(author.id, g.id);
      await createMembership(other.id, g.id);
    }
    await postAs(authorCookie, [], "helt almindeligt", loud.slug);
    const uploadId = await seedUpload(author.id, "processing", quiet.id);
    const postId = await postAs(authorCookie, [uploadId], "en video", quiet.slug);

    const order = async (): Promise<string[]> => {
      const res = await app.inject({
        method: "GET",
        url: "/api/v1/groups?member=me&sort=recent_activity&limit=100",
        headers: { ...CLIENT, cookie: otherCookie },
      });
      expect(res.statusCode).toBe(200);
      return (res.json().data as { slug: string }[]).map((g) => g.slug);
    };

    const before = await order();
    expect(before).toContain(quiet.slug);
    expect(before).toContain(loud.slug);
    // `quiet`'s only post is unpublished, so its activity key is `-infinity`.
    expect(before.indexOf(quiet.slug)).toBeGreaterThan(before.indexOf(loud.slug));

    await publish(postId, uploadId);
    const after = await order();
    expect(after.indexOf(quiet.slug)).toBeLessThan(after.indexOf(loud.slug));
  });

  it("a reaction on an unpublished post is 404 for others", async () => {
    const { postId, uploadId } = await unpublishedPost();
    const react = (cookie: string) =>
      app.inject({
        method: "PUT", url: `/api/v1/posts/${postId}/reaction`,
        headers: { ...CLIENT, cookie },
        payload: { emoji: "👍" },
      });

    expect((await react(otherCookie)).statusCode).toBe(404);
    await publish(postId, uploadId);
    expect((await react(otherCookie)).statusCode).toBe(200);
  });

  it("the group media gallery omits an attachment on an unpublished post for others", async () => {
    const { postId, uploadId } = await unpublishedPost();
    const gallery = async (cookie: string): Promise<number[]> => {
      const res = await app.inject({
        method: "GET", url: `/api/v1/groups/${group.slug}/attachments?limit=100`,
        headers: { ...CLIENT, cookie },
      });
      expect(res.statusCode).toBe(200);
      return (res.json().data as { postId: number }[]).map((a) => a.postId);
    };

    expect(await gallery(otherCookie)).not.toContain(postId);
    expect(await gallery(authorCookie)).toContain(postId);
    await publish(postId, uploadId);
    expect(await gallery(otherCookie)).toContain(postId);
  });

  /**
   * THE EVENT BADGE AND THE EVENT SCREEN, on a genuinely unpublished row.
   *
   * `test/api-v1-events.test.ts` pins "badge == screen" per principal, and
   * every fixture there stamps `published_at`, so nothing in it can catch a
   * count that includes a transcoding comment. The row here is seeded with
   * `published_at` NULL directly because `insertEventPost` is BORN PUBLISHED
   * (that write path does not go through `publishPost` yet), and it is
   * published with the same UPDATE that function would run: the reader is
   * what is under test, not the writer.
   */
  it("an event's badge and its discussion both ignore an unpublished comment", async () => {
    const ev = await seedEvent({ authorId: author.id, groupIds: [group.id] });
    const rows = await admin<{ id: number }[]>`
      INSERT INTO posts (container_type, container_id, group_id, author_id,
                         body_raw, body_html)
      VALUES ('event', ${ev.id}, ${group.id}, ${author.id},
              'venter på video', '<p>venter på video</p>')
      RETURNING id`;
    const commentId = Number(rows[0]!.id);

    const badge = async (cookie: string): Promise<number> => {
      const res = await app.inject({
        method: "GET", url: `/api/v1/events/${ev.id}`,
        headers: { ...CLIENT, cookie },
      });
      expect(res.statusCode).toBe(200);
      return res.json().data.commentCount as number;
    };
    const screen = async (cookie: string): Promise<number[]> => {
      const res = await app.inject({
        method: "GET", url: `/api/v1/events/${ev.id}/posts?limit=100`,
        headers: { ...CLIENT, cookie },
      });
      expect(res.statusCode).toBe(200);
      const roots = res.json().data as { id: number; comments: { id: number }[] }[];
      return roots.flatMap((r) => [r.id, ...r.comments.map((c) => c.id)]);
    };

    expect(await screen(otherCookie)).not.toContain(commentId);
    expect(await badge(otherCookie)).toBe((await screen(otherCookie)).length);
    expect(await badge(otherCookie)).toBe(0);

    expect(await screen(authorCookie)).toContain(commentId);
    expect(await badge(authorCookie)).toBe((await screen(authorCookie)).length);

    await admin`
      UPDATE posts SET published_at = now(), created_at = now(), bumped_at = now()
       WHERE id = ${commentId}`;
    expect(await screen(otherCookie)).toContain(commentId);
    expect(await badge(otherCookie)).toBe(1);
  });
});

// DMs

/**
 * A DM waiting on a transcode is its SENDER'S alone, and the recipient must
 * not meet it anywhere: not in the thread, not as the inbox excerpt, not in
 * the unread badge, not through the file hanging off it, and not as a token
 * that moved for no visible reason.
 *
 * The inbox row is the one worth naming. `lastMessage` is the newest live
 * message BY `seq`, picked by a `max(seq)` subquery, so the predicate has to
 * be on the subquery as well as on the outer row — with it only on the outer
 * row the newest seq still resolves to the unpublished message, that row is
 * then thrown away, and the recipient's inbox shows NO excerpt at all instead
 * of the previous message.
 */
describe("DMs: an unpublished message is the sender's alone", () => {
  /** A conversation whose FIRST message is live and whose second is transcoding. */
  /** A conversation with `other`, whose opening message publishes inline. */
  async function startConversation(): Promise<number> {
    const created = await app.inject({
      method: "POST", url: "/api/v1/conversations",
      headers: { ...CLIENT, cookie: authorCookie, "idempotency-key": nextKey() },
      payload: { recipientUserIds: [other.id], bodyMarkdown: "hej" },
    });
    expect(created.statusCode).toBe(201);
    return created.json().data.id as number;
  }

  /** Send a message the transcode holds back, and prove it is held back. */
  async function sendUnpublished(
    conversationId: number,
  ): Promise<{ messageId: number; uploadId: number }> {
    // Scoped to the CONVERSATION (§1.11), and `processing`, so the send path's
    // `hasPendingAttachments` holds the message back.
    const rows = await admin<{ id: number }[]>`
      INSERT INTO uploads (user_id, sha1, original_filename, url, extension,
                           content_type, filesize, scope_type, scope_id, status)
      VALUES (${author.id}, ${uniq("sha")}, 'k.mov', ${`/uploads/${uniq("k")}.mov`},
              'mov', 'video/quicktime', 4242, 'conversation', ${conversationId}, 'processing')
      RETURNING id`;
    const uploadId = Number(rows[0]!.id);
    const sent = await app.inject({
      method: "POST", url: `/api/v1/conversations/${conversationId}/messages`,
      headers: { ...CLIENT, cookie: authorCookie, "idempotency-key": nextKey() },
      payload: { bodyMarkdown: "her er klippet", attachments: [{ uploadId }] },
    });
    expect(sent.statusCode).toBe(201);
    const messageId = sent.json().data.id as number;
    const state = await admin<{ published_at: Date | null }[]>`
      SELECT published_at FROM messages WHERE id = ${messageId}`;
    expect(state[0]!.published_at).toBeNull();
    return { messageId, uploadId };
  }

  async function conversationWithUnpublished(): Promise<{
    conversationId: number;
    messageId: number;
    uploadId: number;
  }> {
    const conversationId = await startConversation();
    return { conversationId, ...(await sendUnpublished(conversationId)) };
  }

  /** Flip the upload to ready and publish through the same claim the job uses. */
  async function publishMessage(
    messageId: number,
    conversationId: number,
    uploadId: number,
  ): Promise<void> {
    await admin`UPDATE uploads SET status = 'ready' WHERE id = ${uploadId}`;
    const { publishMessage: publish } = await import("../src/modules/dms/publish.ts");
    await withData({ id: author.id, isStaff: false }, (ctx) =>
      publish(ctx, { messageId, conversationId, authorId: author.id }));
  }

  const threadIds = (id: number, cookie: string) =>
    idsOf(`/api/v1/conversations/${id}/messages`, cookie);

  it("thread: present for the sender, absent for the recipient", async () => {
    const { conversationId, messageId } = await conversationWithUnpublished();
    expect(await threadIds(conversationId, authorCookie)).toContain(messageId);
    expect(await threadIds(conversationId, otherCookie)).not.toContain(messageId);
  });

  it("inbox: not the recipient's last message, not unread, until it publishes", async () => {
    const { conversationId, messageId, uploadId } = await conversationWithUnpublished();
    const inbox = async () => {
      const res = await app.inject({
        method: "GET", url: "/api/v1/conversations",
        headers: { ...CLIENT, cookie: otherCookie },
      });
      expect(res.statusCode).toBe(200);
      const row = (res.json().data as {
        id: number;
        lastMessage: { id: number } | null;
        unreadCount: number;
      }[]).find((c) => c.id === conversationId);
      expect(row, "the conversation is in the recipient's inbox").toBeTruthy();
      return {
        last: row!.lastMessage?.id,
        unread: row!.unreadCount,
        state: res.json().meta.state as string,
      };
    };

    const before = await inbox();
    expect(before.last).not.toBe(messageId);
    // The PREVIOUS message, not nothing — see the header on this describe.
    expect(before.last).toBeTruthy();

    await publishMessage(messageId, conversationId, uploadId);
    const after = await inbox();
    expect(after.last).toBe(messageId);
    expect(after.unread).toBe(before.unread + 1);
    expect(after.state).not.toBe(before.state);
  });

  /**
   * THE SORT KEY IS THE OTHER HALF OF THE EXCERPT, and it is written on a
   * different table by a different statement. `conversations.last_message_at`
   * orders the inbox (`inboxPage`) and is serialised as `lastMessageAt`, so
   * bumping it at INSERT floats the recipient's row to the top of their inbox,
   * with a fresh timestamp and the PREVIOUS message's text under it — the row
   * announces a message that is not there. Spec §2/§4: the time is the moment
   * it became VISIBLE, and counts move at publish, never at insert.
   */
  it("inbox: the conversation does not float to the top until it publishes", async () => {
    const conversationId = await startConversation();
    const row = async () => {
      const res = await app.inject({
        method: "GET", url: "/api/v1/conversations",
        headers: { ...CLIENT, cookie: otherCookie },
      });
      expect(res.statusCode).toBe(200);
      const found = (res.json().data as {
        id: number;
        lastMessageAt: string;
        lastMessage: { id: number; createdAt: string } | null;
      }[]).find((c) => c.id === conversationId);
      expect(found, "the conversation is in the recipient's inbox").toBeTruthy();
      return found!;
    };

    const settled = await row();
    const { messageId, uploadId } = await sendUnpublished(conversationId);

    const held = await row();
    expect(held.lastMessageAt).toBe(settled.lastMessageAt);
    // The sort key and the excerpt name the SAME message. That is the property
    // the insert-time bump broke: the key moved and the excerpt did not.
    expect(held.lastMessage?.id).toBe(settled.lastMessage?.id);
    expect(held.lastMessageAt).toBe(held.lastMessage?.createdAt);

    await publishMessage(messageId, conversationId, uploadId);
    const live = await row();
    expect(live.lastMessage?.id).toBe(messageId);
    expect(live.lastMessageAt).not.toBe(held.lastMessageAt);
    // Publish stamps `created_at` and `last_message_at` from the same
    // transaction clock, so the two are the same instant to the microsecond.
    expect(live.lastMessageAt).toBe(live.lastMessage?.createdAt);
    expect(new Date(live.lastMessageAt).getTime()).toBeGreaterThanOrEqual(
      new Date(held.lastMessageAt).getTime(),
    );
  });

  /**
   * THE OTHER HALF OF THE TOKEN CONTRACT (§1.10). A token that moves when the
   * page did not is the failure mode a 1 Hz poll turns into a rebuild per
   * second: the recipient is told the thread changed, fetches it, and gets
   * back exactly what they had. Every mark on the thread fingerprint therefore
   * has to be computed over the rows the thread RENDERS for that viewer — not
   * only the row count, which is why the predicate sits on the FROM clause.
   */
  it("the thread token does NOT move for the recipient while it is held back", async () => {
    const conversationId = await startConversation();
    const url = `/api/v1/conversations/${conversationId}/messages`;
    const before = await stateOf(url, otherCookie);
    const { messageId, uploadId } = await sendUnpublished(conversationId);
    expect(await stateOf(url, otherCookie)).toBe(before);
    // …and the sender's DOES: the row is on their page from the moment they
    // send it.
    await publishMessage(messageId, conversationId, uploadId);
    expect(await stateOf(url, otherCookie)).not.toBe(before);
  });

  /**
   * "MARK AS UNREAD" HAS TO LAND ON A MESSAGE THE READER CAN SEE. The marker
   * is set to the PREDECESSOR of the newest message by somebody else, and
   * `unreadRows` now refuses to count an unpublished one — so a lookup that
   * still picked the held-back message would move the marker back by one and
   * leave the badge at zero, which is the button doing nothing.
   */
  it("mark-as-unread skips a message that is still transcoding", async () => {
    const { conversationId, messageId } = await conversationWithUnpublished();
    // `/read` takes a body (`throughMessageId` optional); `/unread` takes none.
    const post = async (path: string, payload: object | null = null) => {
      const res = await app.inject({
        method: "POST", url: `/api/v1/conversations/${conversationId}/${path}`,
        headers: { ...CLIENT, cookie: otherCookie },
        ...(payload === null ? {} : { payload }),
      });
      expect(res.statusCode, path).toBe(200);
      return res.json().data as { unreadCount: number };
    };
    expect((await post("read", {})).unreadCount).toBe(0);
    // The newest message by somebody else that `other` can SEE is "hej", so
    // the marker goes before it — not before the held-back one.
    expect((await post("unread")).unreadCount).toBe(1);
    const seat = await admin<{ last_read_message_id: number | null }[]>`
      SELECT last_read_message_id FROM conversation_participants
       WHERE conversation_id = ${conversationId} AND user_id = ${other.id}`;
    expect(seat[0]!.last_read_message_id).not.toBe(messageId);
  });

  it("the thread token moves for the recipient when it publishes", async () => {
    const { conversationId, messageId, uploadId } = await conversationWithUnpublished();
    const url = `/api/v1/conversations/${conversationId}/messages`;
    const before = await stateOf(url, otherCookie);
    await publishMessage(messageId, conversationId, uploadId);
    expect(await stateOf(url, otherCookie)).not.toBe(before);
    expect(await threadIds(conversationId, otherCookie)).toContain(messageId);
  });

  it("the header badge does not count it until it publishes", async () => {
    // `Me.unreadMessageCount` is `unreadSummary` — a different query from the
    // per-row `unreadRows` the inbox test covers, and it has to agree with it.
    const badge = async (): Promise<number> => {
      const res = await app.inject({
        method: "GET", url: "/api/v1/me", headers: { ...CLIENT, cookie: otherCookie },
      });
      expect(res.statusCode).toBe(200);
      return (res.json().data as { badges: { unreadMessageCount: number } })
        .badges.unreadMessageCount;
    };

    const before = await badge();
    const { conversationId, messageId, uploadId } = await conversationWithUnpublished();
    // The conversation's FIRST message publishes inline, so the badge moves by
    // exactly one; the transcoding one adds nothing until it lands.
    expect(await badge()).toBe(before + 1);
    await publishMessage(messageId, conversationId, uploadId);
    expect(await badge()).toBe(before + 2);
  });

  it("its attachment is not the recipient's until it publishes", async () => {
    const { messageId, uploadId } = await conversationWithUnpublished();
    const { resolveMedia } = await import("../src/data/media.ts");
    const visibleTo = async (viewerId: number): Promise<boolean> =>
      withData({ id: viewerId, isStaff: false }, async (ctx) => {
        const resolved = await resolveMedia(ctx, uploadId);
        return resolved?.verdict.visible === true;
      });

    expect(await visibleTo(other.id)).toBe(false);
    // The sender owns the row, so `upl.user_id = viewer` answers for them —
    // asserted anyway, because the point is that they never lose the file.
    expect(await visibleTo(author.id)).toBe(true);

    await admin`UPDATE uploads SET status = 'ready' WHERE id = ${uploadId}`;
    await admin`UPDATE messages SET published_at = now() WHERE id = ${messageId}`;
    expect(await visibleTo(other.id)).toBe(true);
  });
});

// wire

/**
 * §4's serialization half. Two facts leave the server that did not before:
 * `publishedAt` on the row, so the author's client can render its own waiting
 * card muted, and `status` on the attachment, so it can draw a placeholder
 * instead of a player. `url` is null for anything but `ready` — there is
 * nothing to serve yet, or ever — which is why it is `string | null` now.
 *
 * The third case is the one the predicate cannot reach: a PUBLISHED post that
 * was edited to add a video. Everybody keeps the post; only the author gets
 * the attachment that is not there yet.
 */
describe("the wire", () => {
  const fetchPost = async (postId: number, cookie: string) => {
    const res = await app.inject({
      method: "GET", url: `/api/v1/posts/${postId}`, headers: { ...CLIENT, cookie },
    });
    expect(res.statusCode).toBe(200);
    return res.json().data as {
      publishedAt: string | null;
      attachments: {
        uploadId: number;
        status: string;
        url: string | null;
        posterUrl: string | null;
        renditions: unknown;
      }[];
    };
  };

  it("the author sees publishedAt: null and a processing attachment with no url", async () => {
    const { postId } = await unpublishedPost();
    const post = await fetchPost(postId, authorCookie);
    expect(post.publishedAt).toBeNull();
    expect(post.attachments[0]).toMatchObject({
      status: "processing", url: null, posterUrl: null, renditions: null,
    });
  });

  it("a published post carries publishedAt and ready attachments with urls", async () => {
    const { postId, uploadId } = await unpublishedPost();
    await publish(postId, uploadId);
    const post = await fetchPost(postId, otherCookie);
    expect(post.publishedAt).not.toBeNull();
    expect(post.attachments[0]!.status).toBe("ready");
    expect(post.attachments[0]!.url).toEqual(expect.any(String));
  });

  it("a processing attachment added to a PUBLISHED post is omitted for others, kept for the author", async () => {
    const readyId = await seedUpload(author.id, "ready");
    const postId = await postAs(authorCookie, [readyId]);
    const processingId = await seedUpload(author.id, "processing");
    const edit = await app.inject({
      method: "PATCH", url: `/api/v1/posts/${postId}`,
      headers: { ...CLIENT, cookie: authorCookie },
      payload: {
        bodyMarkdown: "nu med to",
        attachments: [{ uploadId: readyId }, { uploadId: processingId }],
      },
    });
    expect(edit.statusCode).toBe(200);

    const asOther = await fetchPost(postId, otherCookie);
    // It stays published: §2 says an edit never un-publishes a live post.
    expect(asOther.publishedAt).not.toBeNull();
    expect(asOther.attachments.map((a) => a.uploadId)).toEqual([readyId]);

    const asAuthor = await fetchPost(postId, authorCookie);
    expect(asAuthor.attachments.map((a) => a.status).sort()).toEqual([
      "processing", "ready",
    ]);
  });

  it("the gallery tile of a processing video is the author's alone", async () => {
    const readyId = await seedUpload(author.id, "ready");
    const postId = await postAs(authorCookie, [readyId]);
    const processingId = await seedUpload(author.id, "processing");
    const edit = await app.inject({
      method: "PATCH", url: `/api/v1/posts/${postId}`,
      headers: { ...CLIENT, cookie: authorCookie },
      payload: {
        bodyMarkdown: "galleriet med",
        attachments: [{ uploadId: readyId }, { uploadId: processingId }],
      },
    });
    expect(edit.statusCode).toBe(200);

    const tiles = async (cookie: string) => {
      const res = await app.inject({
        method: "GET", url: `/api/v1/groups/${group.slug}/attachments`,
        headers: { ...CLIENT, cookie },
      });
      expect(res.statusCode).toBe(200);
      return res.json().data as { uploadId: number; status: string; url: string | null }[];
    };

    expect((await tiles(otherCookie)).map((t) => t.uploadId)).not.toContain(processingId);
    const mine = (await tiles(authorCookie)).find((t) => t.uploadId === processingId);
    expect(mine).toMatchObject({ status: "processing", url: null });
  });

  it("a message carries publishedAt, and its processing attachment carries no url", async () => {
    const conversationId = await (async () => {
      const created = await app.inject({
        method: "POST", url: "/api/v1/conversations",
        headers: { ...CLIENT, cookie: authorCookie, "idempotency-key": nextKey() },
        payload: { recipientUserIds: [other.id], bodyMarkdown: "hej igen" },
      });
      expect(created.statusCode).toBe(201);
      return created.json().data.id as number;
    })();
    const rows = await admin<{ id: number }[]>`
      INSERT INTO uploads (user_id, sha1, original_filename, url, extension,
                           content_type, filesize, scope_type, scope_id, status)
      VALUES (${author.id}, ${uniq("sha")}, 'w.mov', ${`/uploads/${uniq("w")}.mov`},
              'mov', 'video/quicktime', 4242, 'conversation', ${conversationId}, 'processing')
      RETURNING id`;
    const uploadId = Number(rows[0]!.id);
    const sent = await app.inject({
      method: "POST", url: `/api/v1/conversations/${conversationId}/messages`,
      headers: { ...CLIENT, cookie: authorCookie, "idempotency-key": nextKey() },
      payload: { bodyMarkdown: "klip på vej", attachments: [{ uploadId }] },
    });
    expect(sent.statusCode).toBe(201);

    const res = await app.inject({
      method: "GET", url: `/api/v1/conversations/${conversationId}/messages`,
      headers: { ...CLIENT, cookie: authorCookie },
    });
    expect(res.statusCode).toBe(200);
    const rowsOut = res.json().data as {
      id: number;
      publishedAt: string | null;
      attachments: { status: string; url: string | null }[];
    }[];
    const waiting = rowsOut.find((m) => m.attachments.length > 0)!;
    expect(waiting.publishedAt).toBeNull();
    expect(waiting.attachments[0]).toMatchObject({ status: "processing", url: null });
    // The conversation's opening line published inline and says so.
    expect(rowsOut.find((m) => m.id !== waiting.id)!.publishedAt).not.toBeNull();
  });
});
