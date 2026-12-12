import { randomUUID } from "node:crypto";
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
import { seedEvent, seedEventComment } from "./events-fixtures.ts";

/**
 * "GEMTE OPSLAG": `PUT/DELETE /posts/{id}/bookmark` and `GET /me/bookmarks`.
 * Private to the saver, idempotent, and the list holds only what the saver
 * can still see, without losing a visible one to paging.
 */

let app: FastifyInstance;
let author: SeededUser;
let reader: SeededUser;
let stranger: SeededUser;
let group: SeededGroup;
let closed: SeededGroup;
const cookies: Record<number, string> = {};

const call = (method: "GET" | "PUT" | "DELETE", url: string, user: SeededUser | null) =>
  app.inject({
    method,
    url: `/api/v1${url}`,
    headers: {
      "x-theta-client": "theta-test/1.0",
      "idempotency-key": randomUUID(),
      ...(user ? { cookie: cookies[user.id]! } : {}),
    },
  });

const save = (post: number, user: SeededUser | null = reader) => call("PUT", `/posts/${post}/bookmark`, user);

interface Entry {
  sortedAt: string;
  post: { id: number; isBookmarked: boolean; event?: { id: number } };
}

/** Every page of `GET /me/bookmarks`, following `nextCursor`. */
const savedIds = async (user: SeededUser, limit = 20): Promise<number[]> => {
  const ids: number[] = [];
  let cursor: string | null = null;
  for (let pages = 0; pages < 50; pages++) {
    const q = `limit=${limit}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
    const res = await call("GET", `/me/bookmarks?${q}`, user);
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json() as { data: Entry[]; page: { nextCursor: string | null } };
    ids.push(...body.data.map((e) => e.post.id));
    cursor = body.page.nextCursor;
    // Filtered before the LIMIT: a page with more after it is a full page.
    if (cursor) expect(body.data).toHaveLength(limit);
    if (!cursor) return ids;
  }
  throw new Error("never reached the last page");
};

/** An event's card in `group`'s feed: a group post with `event_id` (0119). */
const eventCard = async (): Promise<number> => {
  const event = await seedEvent({ authorId: author.id, groupIds: [group.id] });
  const [card] = await admin<{ id: number }[]>`
    INSERT INTO posts (container_type, container_id, group_id, author_id,
                       body_raw, body_html, event_id, published_at)
    VALUES ('group', ${group.id}, ${group.id}, ${author.id}, 'Ny begivenhed', '<p>Ny begivenhed</p>',
            ${event.id}, now())
    RETURNING id`;
  return Number(card!.id);
};

const rowsFor = (user: SeededUser, post: number) =>
  admin<{ n: number }[]>`SELECT count(*)::int AS n FROM bookmarks WHERE user_id = ${user.id} AND post_id = ${post}`;

beforeAll(async () => {
  app = await buildServer();
  await app.ready();
  author = await createUser({ name: "Forfatter" });
  reader = await createUser({ name: "Laeser" });
  stranger = await createUser({ name: "Fremmed" });
  group = await createGroup({ privacyLevel: "public_group", name: uniq("Gruppe") });
  closed = await createGroup({ privacyLevel: "private_group", name: uniq("Lukket") });
  for (const user of [author, reader]) {
    await createMembership(user.id, group.id);
    await createMembership(user.id, closed.id);
  }
  for (const user of [author, reader, stranger]) cookies[user.id] = await signIn(user.id);
});

afterAll(async () => {
  await app.close();
  await closeFactories();
});

describe("PUT / DELETE /posts/{id}/bookmark", () => {
  it("saves for the caller alone, shows on the card, and moves the feed's poll token", async () => {
    const post = await createPost({ groupId: closed.id, authorId: author.id, bodyRaw: "Gem mig" });
    const feed = await call("GET", "/feed", reader);
    expect(feed.statusCode, feed.body).toBe(200);
    const state = (feed.json() as { meta: { state: string } }).meta.state;
    const notices = async () =>
      (await admin<{ n: number }[]>`SELECT count(*)::int AS n FROM notifications WHERE user_id = ${author.id}`)[0]!.n;
    const before = await notices();

    expect((await save(post)).statusCode).toBe(204);

    const card = (user: SeededUser) =>
      call("GET", "/feed", user).then((r) => (r.json() as { data: Entry[] }).data.find((e) => e.post.id === post));
    expect((await card(reader))?.post.isBookmarked).toBe(true);
    expect((await card(author))?.post.isBookmarked).toBe(false);

    const polled = await call("GET", `/feed?ifChanged=${encodeURIComponent(state)}`, reader);
    expect(polled.statusCode).toBe(200);
    expect((polled.json() as { meta: { unchanged?: boolean } }).meta.unchanged).not.toBe(true);

    // Nobody is told.
    expect(await notices()).toBe(before);
  });

  it("is idempotent both ways: one row at most", async () => {
    const post = await createPost({ groupId: group.id, authorId: author.id, bodyRaw: "To gange" });
    expect((await save(post)).statusCode).toBe(204);
    expect((await save(post)).statusCode).toBe(204);
    expect((await rowsFor(reader, post))[0]!.n).toBe(1);
    expect((await call("DELETE", `/posts/${post}/bookmark`, reader)).statusCode).toBe(204);
    expect((await call("DELETE", `/posts/${post}/bookmark`, reader)).statusCode).toBe(204);
    expect((await rowsFor(reader, post))[0]!.n).toBe(0);
  });

  it("404s a comment, an unknown id and a post the caller cannot see, and writes nothing", async () => {
    const post = await createPost({ groupId: closed.id, authorId: author.id, bodyRaw: "Lukket" });
    const comment = await createPost({ groupId: closed.id, authorId: author.id, bodyRaw: "svar", parentId: post });
    expect((await save(comment)).statusCode).toBe(404);
    expect((await save(999_999_999_999)).statusCode).toBe(404);
    expect((await save(post, stranger)).statusCode).toBe(404);
    expect((await rowsFor(reader, comment))[0]!.n).toBe(0);
    expect((await rowsFor(stranger, post))[0]!.n).toBe(0);
  });

  it("404s a held post, and a public post in a group the caller is not in", async () => {
    const held = await createPost({ groupId: group.id, authorId: author.id, bodyRaw: "holdt" });
    await admin`UPDATE posts SET hidden_at = now() WHERE id = ${held}`;
    expect((await save(held, author)).statusCode).toBe(404);

    // A group of its own, so the setting cannot leak into later tests.
    const sharing = await createGroup({ privacyLevel: "private_group", name: uniq("Deler") });
    await admin`UPDATE groups SET allow_public_posts = true WHERE id = ${sharing.id}`;
    const shared = await createPost({ groupId: sharing.id, authorId: author.id, bodyRaw: "delt" });
    await admin`UPDATE posts SET is_public = true WHERE id = ${shared}`;
    expect((await call("GET", `/posts/${shared}`, stranger)).statusCode).toBe(200);
    expect((await save(shared, stranger)).statusCode).toBe(404);
  });

  it("DELETE answers 204 for any id, touching only the caller's own row", async () => {
    const post = await createPost({ groupId: closed.id, authorId: author.id, bodyRaw: "Lukket" });
    const comment = await createPost({ groupId: closed.id, authorId: author.id, bodyRaw: "svar", parentId: post });
    expect((await call("DELETE", `/posts/${comment}/bookmark`, reader)).statusCode).toBe(204);
    expect((await call("DELETE", "/posts/999999999999/bookmark", reader)).statusCode).toBe(204);
    expect((await save(post)).statusCode).toBe(204);
    expect((await call("DELETE", `/posts/${post}/bookmark`, stranger)).statusCode).toBe(204);
    expect((await rowsFor(reader, post))[0]!.n).toBe(1);
  });

  it("lets the author unsave a post that was held after they saved it", async () => {
    const post = await createPost({ groupId: group.id, authorId: author.id, bodyRaw: "Min egen" });
    expect((await save(post, author)).statusCode).toBe(204);
    await admin`UPDATE posts SET hidden_at = now() WHERE id = ${post}`;
    // Still on their list, as it is still on their feed…
    expect(await savedIds(author)).toContain(post);
    // …so taking it off has to work.
    expect((await call("DELETE", `/posts/${post}/bookmark`, author)).statusCode).toBe(204);
    expect(await savedIds(author)).not.toContain(post);
    expect((await rowsFor(author, post))[0]!.n).toBe(0);
  });

  it("404s a post inside an event's discussion, which the list cannot show", async () => {
    const event = await seedEvent({ authorId: author.id, groupIds: [group.id] });
    const inside = await seedEventComment({ eventId: event.id, groupId: group.id, authorId: author.id, body: "inde" });
    expect((await save(inside)).statusCode).toBe(404);
    expect((await rowsFor(reader, inside))[0]!.n).toBe(0);
  });

  it("refuses an anonymous caller", async () => {
    const post = await createPost({ groupId: group.id, authorId: author.id, bodyRaw: "Anonym" });
    expect((await save(post, null)).statusCode).toBe(401);
    expect((await call("GET", "/me/bookmarks", null)).statusCode).toBe(401);
  });
});

describe("GET /me/bookmarks", () => {
  it("lists the caller's saved posts, newest saved first, sortedAt = when saved", async () => {
    const saver = await createUser({ name: "Samler" });
    cookies[saver.id] = await signIn(saver.id);
    await createMembership(saver.id, group.id);
    const a = await createPost({ groupId: group.id, authorId: author.id, bodyRaw: "A" });
    const b = await createPost({ groupId: group.id, authorId: author.id, bodyRaw: "B" });
    expect((await save(a, saver)).statusCode).toBe(204);
    expect((await save(b, saver)).statusCode).toBe(204);

    const res = await call("GET", "/me/bookmarks", saver);
    const body = res.json() as { data: Entry[] };
    expect(body.data.map((e) => e.post.id)).toEqual([b, a]);
    expect(body.data.every((e) => e.post.isBookmarked)).toBe(true);
    const [savedAt] = await admin<{ at: Date }[]>`
      SELECT created_at AS at FROM bookmarks WHERE user_id = ${saver.id} AND post_id = ${b}`;
    expect(body.data[0]!.sortedAt).toBe(savedAt!.at.toISOString());

    // Somebody else's list does not have them.
    expect(await savedIds(author)).not.toContain(a);
  });

  it("leaves out what the caller lost sight of, and pages past it without losing a visible one", async () => {
    const saver = await createUser({ name: "Pager" });
    cookies[saver.id] = await signIn(saver.id);
    const left = await createGroup({ privacyLevel: "private_group", name: uniq("Forladt") });
    const turned = await createGroup({ privacyLevel: "public_group", name: uniq("Bliver lukket") });
    for (const g of [group, left]) await createMembership(saver.id, g.id);

    const visible1 = await createPost({ groupId: group.id, authorId: author.id, bodyRaw: "v1" });
    const inLeft = await createPost({ groupId: left.id, authorId: author.id, bodyRaw: "forladt" });
    const visible2 = await createPost({ groupId: group.id, authorId: author.id, bodyRaw: "v2" });
    const held = await createPost({ groupId: group.id, authorId: author.id, bodyRaw: "holdt" });
    const deleted = await createPost({ groupId: group.id, authorId: author.id, bodyRaw: "slettet" });
    const inTurned = await createPost({ groupId: turned.id, authorId: author.id, bodyRaw: "offentlig" });
    const visible3 = await createPost({ groupId: group.id, authorId: author.id, bodyRaw: "v3" });
    for (const post of [visible1, inLeft, visible2, held, deleted, inTurned, visible3]) {
      expect((await save(post, saver)).statusCode).toBe(204);
    }

    await admin`DELETE FROM memberships WHERE user_id = ${saver.id} AND group_id = ${left.id}`;
    await admin`UPDATE posts SET hidden_at = now() WHERE id = ${held}`;
    await admin`UPDATE posts SET deleted_at = now() WHERE id = ${deleted}`;
    await admin`UPDATE groups SET privacy_level = 'private_group' WHERE id = ${turned.id}`;

    expect(await savedIds(saver, 1)).toEqual([visible3, visible2, visible1]);
    expect(await savedIds(saver, 2)).toEqual([visible3, visible2, visible1]);
    expect(await savedIds(saver)).toEqual([visible3, visible2, visible1]);

    // The rows stay: regaining access brings the post back.
    await createMembership(saver.id, left.id);
    expect(await savedIds(saver)).toEqual([visible3, visible2, inLeft, visible1]);
  });

  it("cannot save an event's card, and leaves an older save of one off the list without losing a page", async () => {
    const saver = await createUser({ name: "Gaest" });
    cookies[saver.id] = await signIn(saver.id);
    await createMembership(saver.id, group.id);
    const cardId = await eventCard();
    expect((await save(cardId, saver)).statusCode).toBe(404);
    expect((await rowsFor(saver, cardId))[0]!.n).toBe(0);

    // A save from before the rule (or from Discourse) stays in the table.
    const before = await createPost({ groupId: group.id, authorId: author.id, bodyRaw: "foer" });
    expect((await save(before, saver)).statusCode).toBe(204);
    await admin`INSERT INTO bookmarks (user_id, post_id) VALUES (${saver.id}, ${cardId})`;
    const after = await createPost({ groupId: group.id, authorId: author.id, bodyRaw: "efter" });
    expect((await save(after, saver)).statusCode).toBe(204);

    expect(await savedIds(saver, 1)).toEqual([after, before]);
    expect((await rowsFor(saver, cardId))[0]!.n).toBe(1);
  });

  it("refuses a cursor minted for another list", async () => {
    const res = await call("GET", "/feed?limit=1", reader);
    const cursor = (res.json() as { page: { nextCursor: string | null } }).page.nextCursor;
    expect(cursor).not.toBeNull();
    const crossed = await call("GET", `/me/bookmarks?cursor=${encodeURIComponent(cursor!)}`, reader);
    expect(crossed.statusCode).toBe(400);
  });
});

describe("can.bookmark", () => {
  /** The post's `can.bookmark` where `user` reads it, and whether PUT then saves it. */
  const both = async (user: SeededUser, readUrl: string, post: number) => {
    const read = await call("GET", readUrl, user);
    expect(read.statusCode, read.body).toBe(200);
    const can = (read.json() as { data: { can: { bookmark?: boolean } } }).data.can.bookmark === true;
    const put = (await save(post, user)).statusCode;
    expect([204, 404]).toContain(put);
    return { can, saves: put === 204 };
  };

  it("is true exactly where PUT saves, and false everywhere it 404s", async () => {
    const follower = await createUser({ name: "Foelger" });
    cookies[follower.id] = await signIn(follower.id);
    const open = await createGroup({ privacyLevel: "public_group", name: uniq("Aaben") });
    await admin`INSERT INTO group_follows (user_id, group_id) VALUES (${follower.id}, ${open.id})`;
    const inOpen = await createPost({ groupId: open.id, authorId: author.id, bodyRaw: "aaben" });

    const inGroup = await createPost({ groupId: group.id, authorId: author.id, bodyRaw: "medlem" });
    const held = await createPost({ groupId: group.id, authorId: author.id, bodyRaw: "holdt" });
    await admin`UPDATE posts SET hidden_at = now() WHERE id = ${held}`;
    const comment = await createPost({ groupId: group.id, authorId: author.id, bodyRaw: "svar", parentId: inGroup });
    const event = await seedEvent({ authorId: author.id, groupIds: [group.id] });
    const inside = await seedEventComment({ eventId: event.id, groupId: group.id, authorId: author.id, body: "inde" });
    const card = await eventCard();
    const sharing = await createGroup({ privacyLevel: "private_group", name: uniq("Deler") });
    await admin`UPDATE groups SET allow_public_posts = true WHERE id = ${sharing.id}`;
    const shared = await createPost({ groupId: sharing.id, authorId: author.id, bodyRaw: "delt" });
    await admin`UPDATE posts SET is_public = true WHERE id = ${shared}`;

    const cases: [string, SeededUser, string, number, boolean][] = [
      ["a public group's post, for a follower who is not a member", follower, `/posts/${inOpen}`, inOpen, true],
      ["a member's own group's post", reader, `/posts/${inGroup}`, inGroup, true],
      ["a held post, for its author", author, `/posts/${held}`, held, false],
      ["a comment", reader, `/posts/${comment}`, comment, false],
      ["a post in an event's discussion", reader, `/events/${event.id}/posts/${inside}`, inside, false],
      ["an event's card", reader, `/posts/${card}`, card, false],
      ["a public post in a private group, for a stranger", stranger, `/posts/${shared}`, shared, false],
    ];
    for (const [name, user, url, post, expected] of cases) {
      const { can, saves } = await both(user, url, post);
      expect({ name, can }).toEqual({ name, can: expected });
      expect({ name, saves }).toEqual({ name, saves: can });
    }

    // On the feed card too, and for the follower's home feed.
    const feed = (await call("GET", "/feed", follower)).json() as {
      data: { post: { id: number; can: { bookmark: boolean } } }[];
    };
    expect(feed.data.find((e) => e.post.id === inOpen)?.post.can.bookmark).toBe(true);
  });
});
