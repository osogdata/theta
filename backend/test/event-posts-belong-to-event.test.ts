import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildServer } from "../src/server.ts";
import {
  admin,
  closeFactories,
  createGroup,
  createMembership,
  createUser,
  uniq,
  type SeededGroup,
  type SeededUser,
} from "./factories.ts";
import { signIn } from "./groups-factories.ts";
import { NOTIFICATION_TYPES } from "../src/modules/notifications/types.ts";
import { seedEvent, seedEventComment } from "./events-fixtures.ts";

/**
 * EVENT POSTS BELONG TO THEIR EVENT (2026-10-07)
 *
 * An event is shared in several groups; their members are invited. A post in
 * the event's discussion is the event's, not the one group it is filed under:
 *
 *   · everyone who can attend can write (a member of any of the groups)
 *   · the strictest rule among the groups applies (approval, word list,
 *     anonymity)
 *   · the moderators of all the groups are one team — a report shows in every
 *     group's queue, and one verdict settles it for all
 *   · notifications reach the members of every group, by each person's own
 *     settings in their groups
 *   · the pictures stay on the event, not in any group's gallery
 *
 * `shared` is shared in `open` (public — its posts are filed there) and
 * `closed` (private). `inOpen` is a member of `open` only, `inClosed` of
 * `closed` only.
 */

let app: FastifyInstance;
let host: SeededUser;
let inOpen: SeededUser;
let inClosed: SeededUser;
let openMod: SeededUser;
let closedMod: SeededUser;
let outsider: SeededUser;
let open: SeededGroup;
let closed: SeededGroup;
const cookies: Record<string, string> = {};

const get = (url: string, user?: SeededUser) =>
  app.inject({ method: "GET", url, ...(user ? { headers: { cookie: cookies[user.id]! } } : {}) });

const send = (method: "POST" | "PUT" | "PATCH", url: string, user: SeededUser, payload?: Record<string, unknown>) =>
  app.inject({
    method,
    url,
    headers: { "x-theta-client": "theta-test/1.0", cookie: cookies[user.id]!, "idempotency-key": randomUUID() },
    ...(payload === undefined ? {} : { payload }),
  });

beforeAll(async () => {
  app = await buildServer();
  await app.ready();
  host = await createUser({ name: "Vært" });
  inOpen = await createUser({ name: "I den åbne" });
  inClosed = await createUser({ name: "I den lukkede" });
  openMod = await createUser({ name: "Moderator åben" });
  closedMod = await createUser({ name: "Moderator lukket" });
  outsider = await createUser({ name: "Udenfor" });
  open = await createGroup({ privacyLevel: "public_group", slug: uniq("aaben") });
  closed = await createGroup({ privacyLevel: "private_group", slug: uniq("lukket") });
  await createMembership(host.id, open.id, { role: "member" });
  await createMembership(host.id, closed.id, { role: "member" });
  await createMembership(inOpen.id, open.id, { role: "member" });
  await createMembership(inClosed.id, closed.id, { role: "member" });
  await createMembership(openMod.id, open.id, { role: "moderator" });
  await createMembership(closedMod.id, closed.id, { role: "moderator" });
  for (const u of [host, inOpen, inClosed, openMod, closedMod, outsider]) {
    cookies[u.id] = await signIn(u.id);
  }
});

afterAll(async () => {
  await app.close();
  await closeFactories();
});

async function sharedEvent(isPrivate = false) {
  return seedEvent({ authorId: host.id, groupIds: [open.id, closed.id], isPrivate });
}

describe("who can write", () => {
  it("a member of either group posts, comments and reacts; someone in neither cannot", async () => {
    const ev = await sharedEvent(true);
    const post = await send("POST", `/api/v1/events/${ev.id}/posts`, inClosed, { bodyMarkdown: "Fra den lukkede" });
    expect(post.statusCode).toBe(201);
    const postId = post.json().data.id;

    expect((await send("POST", `/api/v1/posts/${postId}/comments`, inOpen, { bodyMarkdown: "Fra den åbne" })).statusCode).toBe(201);
    expect((await send("PUT", `/api/v1/posts/${postId}/reaction`, inOpen, { emoji: "❤️" })).statusCode).toBe(200);

    // A private event is invisible to someone in neither group, and so is its discussion.
    expect((await send("POST", `/api/v1/events/${ev.id}/posts`, outsider, { bodyMarkdown: "Hej" })).statusCode).toBe(404);
    expect((await get(`/api/v1/posts/${postId}/comments`, outsider)).statusCode).toBe(404);
  });
});

describe("one post at its own address", () => {
  it("GET /posts/{id} serves an event's post to whoever may see the event, and 404s the rest", async () => {
    const ev = await sharedEvent(true);
    const post = await send("POST", `/api/v1/events/${ev.id}/posts`, inClosed, { bodyMarkdown: "Ses vi?" });
    const postId = post.json().data.id;
    // A comment, written as the app writes it, and the post read back as the app reads it.
    expect((await send("POST", `/api/v1/posts/${postId}/comments`, inOpen, { bodyMarkdown: "Ja!" })).statusCode).toBe(201);

    const read = await get(`/api/v1/posts/${postId}`, inOpen);
    expect(read.statusCode).toBe(200);
    expect(read.json().data.id).toBe(postId);
    expect(read.json().data.permalink).toBe(`/begivenheder/${ev.id}/opslag/${postId}`);
    expect((await get(`/api/v1/posts/${postId}`, outsider)).statusCode).toBe(404);
  });

  it("counts the discussion's posts apart from their comments (postCount)", async () => {
    const ev = await sharedEvent(true);
    const post = await send("POST", `/api/v1/events/${ev.id}/posts`, inClosed, { bodyMarkdown: "Et opslag" });
    await send("POST", `/api/v1/posts/${post.json().data.id}/comments`, inOpen, { bodyMarkdown: "En kommentar" });

    const event = (await get(`/api/v1/events/${ev.id}`, inOpen)).json().data;
    expect(event.postCount).toBe(1);
    expect(event.commentCount).toBe(2);
  });
});

describe("the strictest rule among the groups", () => {
  it("holds a post for approval when ANY group asks for it", async () => {
    const ev = await sharedEvent();
    await admin`UPDATE groups SET moderation_mode = 'approval_mode' WHERE id = ${closed.id}`;
    try {
      const res = await send("POST", `/api/v1/events/${ev.id}/posts`, inOpen, { bodyMarkdown: "Vent på mig" });
      expect(res.statusCode).toBe(201);
      expect(res.json().data.isHidden).toBe(true);
    } finally {
      await admin`UPDATE groups SET moderation_mode = 'flag_mode' WHERE id = ${closed.id}`;
    }
  });

  it("matches every group's word list, also one the writer cannot see", async () => {
    const ev = await sharedEvent();
    const word = uniq("forbudt");
    await admin`INSERT INTO moderation_words (group_id, word) VALUES (${closed.id}, ${word})`;
    const res = await send("POST", `/api/v1/events/${ev.id}/posts`, inOpen, { bodyMarkdown: `Her står ${word}` });
    expect(res.statusCode).toBe(201);
    const flags = await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM moderation_flags WHERE post_id = ${res.json().data.id} AND is_automatic`;
    expect(flags[0]!.n).toBe(1);
  });

  it("allows anonymous posts only when EVERY group does", async () => {
    const ev = await sharedEvent();
    await admin`UPDATE groups SET allow_anonymous_posts = true WHERE id = ${open.id}`;
    try {
      const refused = await send("POST", `/api/v1/events/${ev.id}/posts`, inOpen, {
        bodyMarkdown: "Anonymt",
        isAnonymous: true,
      });
      expect(refused.statusCode).toBe(422);
      await admin`UPDATE groups SET allow_anonymous_posts = true WHERE id = ${closed.id}`;
      const allowed = await send("POST", `/api/v1/events/${ev.id}/posts`, inOpen, {
        bodyMarkdown: "Anonymt",
        isAnonymous: true,
      });
      expect(allowed.statusCode).toBe(201);
    } finally {
      await admin`UPDATE groups SET allow_anonymous_posts = false WHERE id IN (${open.id}, ${closed.id})`;
    }
  });
});

describe("the moderators are one team", () => {
  it("a report shows in every group's queue, and one verdict settles it for all", async () => {
    const ev = await sharedEvent();
    const postId = await seedEventComment({ eventId: ev.id, groupId: open.id, authorId: inOpen.id, body: "Anmeld mig" });
    const reported = await send("POST", `/api/v1/posts/${postId}/flags`, inClosed, { reason: "Upassende" });
    expect(reported.statusCode).toBe(201);
    const flagId = reported.json().data.id;

    const queueOf = async (mod: SeededUser, group: SeededGroup) =>
      (await get(`/api/v1/groups/${group.id}/flags?status=pending&limit=50`, mod)).json().data.map((f: { id: number }) => f.id);
    expect(await queueOf(openMod, open)).toContain(flagId);
    expect(await queueOf(closedMod, closed)).toContain(flagId);

    // The CLOSED group's moderator settles a post filed under the OPEN group.
    expect((await send("POST", `/api/v1/flags/${flagId}/dismiss`, closedMod, {})).statusCode).toBe(200);
    expect(await queueOf(openMod, open)).not.toContain(flagId);
    expect(await queueOf(closedMod, closed)).not.toContain(flagId);
  });
});

describe("editing and moderating", () => {
  it("the author edits their own post and comment; nobody else does", async () => {
    const ev = await sharedEvent(true);
    const postId = (await send("POST", `/api/v1/events/${ev.id}/posts`, inClosed, { bodyMarkdown: "Først" })).json().data.id;
    const commentId = (await send("POST", `/api/v1/posts/${postId}/comments`, inOpen, { bodyMarkdown: "Svar" })).json().data.id;

    const [card] = (await get(`/api/v1/events/${ev.id}/posts`, inClosed)).json().data;
    expect(card.can.edit).toBe(true);
    expect(card.comments[0].can.edit).toBe(false);

    const post = await send("PATCH", `/api/v1/posts/${postId}`, inClosed, { bodyMarkdown: "Rettet" });
    expect(post.statusCode).toBe(200);
    expect(post.json().data.bodyMarkdown).toBe("Rettet");
    expect(post.json().data.editedAt).not.toBeNull();

    const comment = await send("PATCH", `/api/v1/posts/${commentId}`, inOpen, { bodyMarkdown: "Rettet svar" });
    expect(comment.statusCode).toBe(200);
    expect(comment.json().data.bodyMarkdown).toBe("Rettet svar");
    expect(comment.json().data.permalink).toBe(`/begivenheder/${ev.id}/opslag/${postId}`);

    expect((await send("PATCH", `/api/v1/posts/${postId}`, inOpen, { bodyMarkdown: "Mit nu" })).statusCode).toBe(403);
    expect((await send("PATCH", `/api/v1/posts/${commentId}`, openMod, { bodyMarkdown: "Mit nu" })).statusCode).toBe(403);
    expect((await send("PATCH", `/api/v1/posts/${postId}`, outsider, { bodyMarkdown: "Mit nu" })).statusCode).toBe(404);
  });

  it("a moderator of EITHER group hides and unhides a post and a comment", async () => {
    const ev = await sharedEvent();
    const postId = await seedEventComment({ eventId: ev.id, groupId: open.id, authorId: inOpen.id, body: "Skjul mig" });
    const commentId = (await send("POST", `/api/v1/posts/${postId}/comments`, inClosed, { bodyMarkdown: "Og mig" })).json().data.id;

    const [card] = (await get(`/api/v1/events/${ev.id}/posts`, closedMod)).json().data;
    expect(card.can.hide).toBe(true);
    expect(card.comments[0].can.hide).toBe(true);

    // The post is filed under `open`; the CLOSED group's moderator hides it and reads it back.
    const hidden = await send("POST", `/api/v1/posts/${postId}/hide`, closedMod, {});
    expect(hidden.statusCode).toBe(200);
    expect(hidden.json().data.isHidden).toBe(true);
    expect(hidden.json().data.can.unhide).toBe(true);
    expect((await get(`/api/v1/posts/${postId}`, inClosed)).statusCode).toBe(404);
    expect((await get(`/api/v1/posts/${postId}`, inOpen)).statusCode).toBe(200);
    // Still on the hiding moderator's discussion and post page, marked, so they can undo it.
    const [heldCard] = (await get(`/api/v1/events/${ev.id}/posts`, closedMod)).json().data;
    expect(heldCard).toMatchObject({ id: postId, isHidden: true });
    expect((await get(`/api/v1/events/${ev.id}/posts/${postId}`, closedMod)).statusCode).toBe(200);
    expect((await get(`/api/v1/events/${ev.id}/posts`, inClosed)).json().data).toHaveLength(0);

    const shown = await send("POST", `/api/v1/posts/${postId}/unhide`, closedMod, {});
    expect(shown.statusCode).toBe(200);
    expect(shown.json().data.isHidden).toBe(false);

    const hiddenComment = await send("POST", `/api/v1/posts/${commentId}/hide`, openMod, {});
    expect(hiddenComment.statusCode).toBe(200);
    expect(hiddenComment.json().data.isHidden).toBe(true);
    const [withHeldComment] = (await get(`/api/v1/events/${ev.id}/posts`, closedMod)).json().data;
    expect(withHeldComment.comments[0]).toMatchObject({ id: commentId, isHidden: true });
    expect((await send("POST", `/api/v1/posts/${commentId}/unhide`, openMod, {})).statusCode).toBe(200);

    expect((await send("POST", `/api/v1/posts/${postId}/hide`, inClosed, {})).statusCode).toBe(403);
  });
});

describe("notifications", () => {
  it("link to the event's page from a row written before it stored its event", async () => {
    const ev = await sharedEvent(true);
    const postId = (await send("POST", `/api/v1/events/${ev.id}/posts`, inOpen, { bodyMarkdown: "Hvem kører?" })).json().data.id;
    const commentId = (await send("POST", `/api/v1/posts/${postId}/comments`, inClosed, { bodyMarkdown: "Mig" })).json().data.id;
    const add = async (subject: number | null) =>
      Number((await admin<{ id: number }[]>`
        INSERT INTO notifications (user_id, notification_type, actor_id, root_post_id, post_id, data)
        VALUES (${inOpen.id}, ${NOTIFICATION_TYPES.reaction}, ${inClosed.id}, ${postId}, ${subject}, '{}') RETURNING id`)[0]!.id);
    await admin`DELETE FROM notifications WHERE user_id = ${inOpen.id}`;
    // About the post, about a comment under it, and one that names only the root.
    for (const id of [await add(postId), await add(commentId), await add(null)]) {
      const row = (await get("/api/v1/notifications", inOpen)).json().data.find((r: any) => r.id === id);
      expect(row.eventId).toBe(ev.id);
      expect(row.href).toContain(`/begivenheder/${ev.id}/opslag/${postId}`);
    }
    await admin`DELETE FROM notifications WHERE user_id = ${inOpen.id}`;
  });

  it("reach a member of the other group, by their own settings in their groups", async () => {
    const ev = await sharedEvent(true);
    const postId = await seedEventComment({ eventId: ev.id, groupId: open.id, authorId: inOpen.id, body: "Spørgsmål" });
    // `inClosed` mutes nothing and wants every new comment in their group.
    await admin`
      INSERT INTO group_notification_overrides (user_id, group_id, comments_override)
      VALUES (${inClosed.id}, ${closed.id}, true)
      ON CONFLICT (user_id, group_id) DO UPDATE SET comments_override = true`;
    const res = await send("POST", `/api/v1/posts/${postId}/comments`, host, { bodyMarkdown: "Svar fra værten" });
    expect(res.statusCode).toBe(201);
    const rows = await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM notifications WHERE user_id = ${inClosed.id} AND post_id = ${res.json().data.id}`;
    expect(rows[0]!.n).toBe(1);
  });
});

describe("pictures", () => {
  it("an event post's picture is not in any group's gallery", async () => {
    const ev = await sharedEvent();
    const postId = await seedEventComment({ eventId: ev.id, groupId: open.id, authorId: inOpen.id, body: "Billede" });
    const name = uniq("billede");
    const [upload] = await admin<{ id: number }[]>`
      INSERT INTO uploads (user_id, sha1, original_filename, url, extension, content_type, filesize)
      VALUES (${inOpen.id}, ${uniq("sha")}, ${`${name}.jpg`}, ${`/uploads/${name}.jpg`}, 'jpg', 'image/jpeg', 1234)
      RETURNING id`;
    await admin`INSERT INTO post_attachments (post_id, upload_id, kind, position) VALUES (${postId}, ${upload!.id}, 'image', 0)`;
    const gallery = await get(`/api/v1/groups/${open.id}/attachments?limit=50`, inOpen);
    expect(gallery.statusCode).toBe(200);
    expect(gallery.json().data.map((a: { postId: number }) => a.postId)).not.toContain(postId);
  });
});
