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

/**
 * THE "SKJULT" TAB — `GET /groups/{ref}/hidden-posts` (drizzle/0185).
 *
 * The tab used to list flags whose verdict was a hide, so a post hidden
 * straight from its ⋮ menu, with no report behind it, was on no list a
 * moderator could open. What is pinned here:
 *
 *  1. Both ways of hiding land on the list, with who hid it and why.
 *  2. Unhiding takes it off, and clears who hid it.
 *  3. A post approval mode is holding is NOT on it (it waits in "Afventer")
 *     until a verdict hides it, which turns the hold into the moderator's hide.
 *  4. Theta's staff hides and deleted posts are not on it.
 *  5. Comments are, and every row's `can.unhide` is the route's answer.
 *  6. A non-moderator gets the queue's 404.
 */

let app: FastifyInstance;
let author: SeededUser;
let member: SeededUser;
let moderator: SeededUser;
let reporter: SeededUser;
const cookies: Record<string, string> = {};

const get = (url: string, user: SeededUser) =>
  app.inject({ method: "GET", url, headers: { cookie: cookies[user.id]! } });

const post = (url: string, user: SeededUser, payload: Record<string, unknown> = {}) =>
  app.inject({
    method: "POST",
    url,
    headers: {
      "x-theta-client": "theta-test/1.0",
      cookie: cookies[user.id]!,
      "idempotency-key": randomUUID(),
    },
    payload,
  });

async function scenario(options: { approval?: boolean } = {}): Promise<SeededGroup> {
  const g = await createGroup({ privacyLevel: "public_group", slug: uniq("skjult") });
  if (options.approval) {
    await admin`UPDATE groups SET moderation_mode = 'approval_mode' WHERE id = ${g.id}`;
  }
  await createMembership(moderator.id, g.id, { role: "moderator" });
  await createMembership(author.id, g.id, { role: "member" });
  await createMembership(member.id, g.id, { role: "member" });
  await createMembership(reporter.id, g.id, { role: "member" });
  return g;
}

async function hiddenList(g: SeededGroup, query = "") {
  const res = await get(`/api/v1/groups/${g.id}/hidden-posts${query}`, moderator);
  expect(res.statusCode).toBe(200);
  return res.json();
}

async function hiddenBy(postId: number): Promise<number | null> {
  const rows = await admin<{ hidden_by_id: string | null }[]>`
    SELECT hidden_by_id FROM posts WHERE id = ${postId}`;
  return rows[0]!.hidden_by_id == null ? null : Number(rows[0]!.hidden_by_id);
}

beforeAll(async () => {
  app = await buildServer();
  await app.ready();
  author = await createUser({ name: "Forfatter" });
  member = await createUser({ name: "Medlem" });
  moderator = await createUser({ name: "Moderator" });
  reporter = await createUser({ name: "Anmelder" });
  for (const user of [author, member, moderator, reporter]) {
    cookies[user.id] = await signIn(user.id);
  }
});

afterAll(async () => {
  await app.close();
  await closeFactories();
});

describe("GET /api/v1/groups/{ref}/hidden-posts", () => {
  it("lists a post hidden from its menu, with who, when and the cited rule; unhiding takes it off", async () => {
    const g = await scenario();
    const rules = await admin<{ id: string }[]>`
      INSERT INTO group_rules (group_id, position, title)
      VALUES (${g.id}, 1, 'Vær venlig') RETURNING id`;
    const postId = await createPost({ groupId: g.id, authorId: author.id, bodyRaw: "Skjul mig" });
    await createPost({ groupId: g.id, authorId: author.id, bodyRaw: "Bliv staaende" });

    expect((await hiddenList(g)).data).toEqual([]);

    const hide = await post(`/api/v1/posts/${postId}/hide`, moderator, { ruleId: Number(rules[0]!.id) });
    expect(hide.statusCode).toBe(200);
    expect(await hiddenBy(postId)).toBe(moderator.id);

    const { data } = await hiddenList(g);
    expect(data).toHaveLength(1);
    expect(data[0].id).toBe(postId);
    expect(data[0].reason).toBe("Regel 1: Vær venlig");
    expect(data[0].hiddenBy.id).toBe(moderator.id);
    expect(data[0].hiddenAt).not.toBeNull();
    expect(data[0].group.id).toBe(g.id);
    expect(data[0].content.state).toBe("post");
    expect(data[0].content.post.isHidden).toBe(true);
    expect(data[0].content.post.permalink).toContain(`#skjult-${postId}`);
    expect(data[0].can).toEqual({ unhide: true });

    // `can.unhide: true` is the route's answer.
    expect((await post(`/api/v1/posts/${postId}/unhide`, moderator)).statusCode).toBe(200);
    expect(await hiddenBy(postId)).toBeNull();
    expect((await hiddenList(g)).data).toEqual([]);
  });

  it("lists a post a queue verdict hid, with the verdict's moderator and a readable reason", async () => {
    const g = await scenario();
    const postId = await createPost({ groupId: g.id, authorId: author.id, bodyRaw: "Anmeldt" });
    const flag = await post(`/api/v1/posts/${postId}/flags`, reporter, { reason: "Spam" });
    expect(flag.statusCode).toBe(201);

    const verdict = await post(`/api/v1/flags/${flag.json().data.id}/hide-post`, moderator);
    expect(verdict.statusCode).toBe(200);

    const { data } = await hiddenList(g);
    expect(data.map((row: { id: number }) => row.id)).toEqual([postId]);
    expect(data[0].hiddenBy.id).toBe(moderator.id);
    expect(data[0].reason).toBe("Skjult efter en anmeldelse");
  });

  it("leaves out a post approval mode is holding, until a verdict hides it", async () => {
    const g = await scenario({ approval: true });
    const created = await post(`/api/v1/groups/${g.id}/posts`, author, { bodyMarkdown: "Venter paa godkendelse" });
    expect(created.statusCode).toBe(201);
    const postId = Number(created.json().data.id);
    const held = await admin<{ hidden_reason: string | null }[]>`
      SELECT hidden_reason FROM posts WHERE id = ${postId}`;
    expect(held[0]!.hidden_reason).toBe("Afventer godkendelse");

    expect((await hiddenList(g)).data).toEqual([]);

    const flags = await admin<{ id: string }[]>`
      SELECT id FROM moderation_flags WHERE post_id = ${postId} AND status = 'pending'`;
    expect(flags).toHaveLength(1);
    expect((await post(`/api/v1/flags/${flags[0]!.id}/hide-post`, moderator)).statusCode).toBe(200);

    const { data } = await hiddenList(g);
    expect(data.map((row: { id: number }) => row.id)).toEqual([postId]);
    expect(data[0].hiddenBy.id).toBe(moderator.id);
    expect(data[0].reason).not.toBe("Afventer godkendelse");
  });

  it("lists hidden comments, and leaves out deleted rows and Theta's staff hides", async () => {
    const g = await scenario();
    const rootId = await createPost({ groupId: g.id, authorId: author.id, bodyRaw: "Rod" });
    const commentId = await createPost({
      groupId: g.id,
      authorId: member.id,
      bodyRaw: "Kommentar",
      parentId: rootId,
    });
    expect((await post(`/api/v1/posts/${commentId}/hide`, moderator)).statusCode).toBe(200);

    const deleted = await createPost({ groupId: g.id, authorId: author.id, bodyRaw: "Slettet" });
    expect((await post(`/api/v1/posts/${deleted}/hide`, moderator)).statusCode).toBe(200);
    await admin`UPDATE posts SET deleted_at = now() WHERE id = ${deleted}`;

    const staff = await createPost({ groupId: g.id, authorId: author.id, bodyRaw: "Theta skjulte" });
    await admin`UPDATE posts SET hidden_at = now(), staff_hidden_at = now() WHERE id = ${staff}`;

    const { data } = await hiddenList(g);
    expect(data.map((row: { id: number }) => row.id)).toEqual([commentId]);
    expect(data[0].content.state).toBe("comment");
    expect(data[0].content.comment.rootPostId).toBe(rootId);
    expect(data[0].reason).toBe("Skjult af en moderator");
    expect(data[0].can).toEqual({ unhide: true });

    // A hidden comment goes with its thread when the top post is deleted or
    // Theta's staff hide it: "Vis igen" could never succeed there.
    for (const rootChange of ["deleted_at = now()", "hidden_at = now(), staff_hidden_at = now()"]) {
      const root = await createPost({ groupId: g.id, authorId: author.id, bodyRaw: "Rod 2" });
      const child = await createPost({ groupId: g.id, authorId: member.id, bodyRaw: "Svar", parentId: root });
      expect((await post(`/api/v1/posts/${child}/hide`, moderator)).statusCode).toBe(200);
      await admin.unsafe(`UPDATE posts SET ${rootChange} WHERE id = ${Number(root)}`);
      const ids = (await hiddenList(g)).data.map((row: { id: number }) => row.id);
      expect(ids).not.toContain(child);
    }
  });

  it("pages newest hide first, and lists a hide from before anyone was recorded", async () => {
    const g = await scenario();
    const ids: number[] = [];
    for (const minutesAgo of [3, 2, 1]) {
      const id = await createPost({ groupId: g.id, authorId: author.id, bodyRaw: `Nr ${minutesAgo}` });
      await admin`
        UPDATE posts SET hidden_at = now() - make_interval(mins => ${minutesAgo}),
                         hidden_reason = 'Skjult af en moderator'
         WHERE id = ${id}`;
      ids.push(id);
    }

    const first = await hiddenList(g, "?limit=2");
    expect(first.data.map((row: { id: number }) => row.id)).toEqual([ids[2], ids[1]]);
    expect(first.data[0].hiddenBy).toBeNull();
    const cursor = first.page.nextCursor as string;
    expect(cursor).toBeTruthy();

    const second = await hiddenList(g, `?limit=2&cursor=${encodeURIComponent(cursor)}`);
    expect(second.data.map((row: { id: number }) => row.id)).toEqual([ids[0]]);
    expect(second.page.nextCursor).toBeNull();
  });

  it("answers a plain member with the queue's 404", async () => {
    const g = await scenario();
    const res = await get(`/api/v1/groups/${g.id}/hidden-posts`, member);
    expect(res.statusCode).toBe(404);
  });
});
