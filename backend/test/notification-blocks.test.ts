import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildServer } from "../src/server.ts";
import { withData } from "../src/data/context.ts";
import { notify, notifyBatch, type NotifyInput } from "../src/modules/notifications/service.ts";
import { NOTIFICATION_TYPES } from "../src/modules/notifications/types.ts";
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
 * A BLOCK SILENCES THE BLOCKED, EVERYWHERE — OSO-2231.
 *
 * Alice has blocked Mallory; all three share a group with Carol. Nothing
 * Mallory does in the group reaches Alice as a notification, while the same
 * act by Carol still does, and Mallory's own act still reaches Carol. In a
 * 1:1 thread they already had, Mallory's message lands nowhere, as a new
 * conversation from him would.
 */

let app: FastifyInstance;
let alice: SeededUser;
let mallory: SeededUser;
let carol: SeededUser;
let group: SeededGroup;
const cookies: Record<number, string> = {};

const call = (method: "GET" | "PUT" | "DELETE" | "POST", url: string, user: SeededUser, payload?: object) =>
  app.inject({
    method,
    url: `/api/v1${url}`,
    headers: {
      "x-theta-client": "theta-test/1.0",
      cookie: cookies[user.id]!,
      "idempotency-key": randomUUID(),
    },
    ...(payload === undefined ? {} : { payload }),
  });

const ok = async (method: "PUT" | "DELETE" | "POST", url: string, user: SeededUser, payload?: object) => {
  const res = await call(method, url, user, payload);
  expect(res.statusCode, res.body).toBeLessThan(300);
  return res;
};

/** The notification types `to` has from `from`, oldest first. */
const fromTo = async (from: SeededUser, to: SeededUser) =>
  (
    await admin<{ notification_type: number }[]>`
      SELECT notification_type FROM notifications
       WHERE user_id = ${to.id} AND actor_id = ${from.id}
       ORDER BY id`
  ).map((r) => r.notification_type);

const notifyAs = (actor: SeededUser, to: SeededUser, input: Omit<NotifyInput, "userId" | "actorId">) =>
  withData({ id: actor.id, isStaff: false }, (ctx) => notify(ctx, { ...input, userId: to.id, actorId: actor.id }));

beforeAll(async () => {
  app = await buildServer();
  await app.ready();
  alice = await createUser({ name: "Alice Blokerer" });
  mallory = await createUser({ name: "Mallory Blokeret" });
  carol = await createUser({ name: "Carol Tredje" });
  group = await createGroup({ privacyLevel: "public_group", slug: uniq("blok") });
  for (const user of [alice, mallory, carol]) {
    await createMembership(user.id, group.id);
    cookies[user.id] = await signIn(user.id);
  }
  await ok("PUT", `/me/blocks/${mallory.id}`, alice);
});

afterAll(async () => {
  await app.close();
  await closeFactories();
});

describe("notifications from someone you blocked", () => {
  it("drops an @-mention in a group post, and still tells the others named", async () => {
    await ok("POST", `/groups/${group.slug}/posts`, mallory, {
      bodyMarkdown: `Hej @[${alice.id}] og @[${carol.id}]`,
    });
    expect(await fromTo(mallory, alice)).toEqual([]);
    expect(await fromTo(mallory, carol)).toEqual([NOTIFICATION_TYPES.groupMention]);
  });

  it("drops a comment on her post and a reply to her comment; an unblocked member's still arrive", async () => {
    const post = await createPost({ groupId: group.id, authorId: alice.id, bodyRaw: "Mit opslag" });
    const other = await createPost({ groupId: group.id, authorId: carol.id, bodyRaw: "Carols opslag" });
    const hers = await createPost({ groupId: group.id, authorId: alice.id, bodyRaw: "min", parentId: other });

    await ok("POST", `/posts/${post}/comments`, mallory, { bodyMarkdown: uniq("kommentar") });
    await ok("POST", `/posts/${hers}/comments`, mallory, { bodyMarkdown: uniq("svar") });
    expect(await fromTo(mallory, alice)).toEqual([]);

    await ok("POST", `/posts/${post}/comments`, carol, { bodyMarkdown: uniq("kommentar") });
    expect((await fromTo(carol, alice)).length).toBeGreaterThan(0);
  });

  it("drops a reaction to her post; an unblocked member's still arrives", async () => {
    const post = await createPost({ groupId: group.id, authorId: alice.id, bodyRaw: "Reager" });
    await ok("PUT", `/posts/${post}/reaction`, mallory, { emoji: "👍" });
    expect(await fromTo(mallory, alice)).toEqual([]);
    await ok("PUT", `/posts/${post}/reaction`, carol, { emoji: "👍" });
    expect(await fromTo(carol, alice)).toContain(NOTIFICATION_TYPES.reaction);
  });

  it("drops her from a fan-out by the blocked actor and keeps everyone else", async () => {
    const post = await createPost({ groupId: group.id, authorId: mallory.id, bodyRaw: "Til alle" });
    const written = await withData({ id: mallory.id, isStaff: false }, (ctx) =>
      notifyBatch(
        ctx,
        [alice, carol].map((user) => ({
          userId: user.id,
          actorId: mallory.id,
          notificationType: NOTIFICATION_TYPES.groupMention,
          groupId: group.id,
          rootPostId: post,
          postId: post,
        })),
      ),
    );
    expect(written).toBe(1);
    expect(await fromTo(mallory, alice)).toEqual([]);
  });

  it("still delivers a moderation decision about her", async () => {
    const post = await createPost({ groupId: group.id, authorId: alice.id, bodyRaw: "Afvist" });
    const row = await notifyAs(mallory, alice, {
      notificationType: NOTIFICATION_TYPES.postRejected,
      groupId: group.id,
      rootPostId: post,
      postId: post,
    });
    expect(row).not.toBeNull();
    await admin`DELETE FROM notifications WHERE user_id = ${alice.id} AND actor_id = ${mallory.id}`;
  });

  it("tells the blocked person nothing, and an unblock lets them through again", async () => {
    const bea = await createUser({ name: "Bea Fortryder" });
    const ole = await createUser({ name: "Ole Igen" });
    for (const user of [bea, ole]) {
      await createMembership(user.id, group.id);
      cookies[user.id] = await signIn(user.id);
    }
    await ok("PUT", `/me/blocks/${ole.id}`, bea);
    expect(await fromTo(bea, ole)).toEqual([]);

    await ok("DELETE", `/me/blocks/${ole.id}`, bea);
    await ok("POST", `/groups/${group.slug}/posts`, ole, { bodyMarkdown: `Hej @[${bea.id}]` });
    expect(await fromTo(ole, bea)).toEqual([NOTIFICATION_TYPES.groupMention]);
  });
});

describe("an existing 1:1 thread with someone you blocked", () => {
  it("takes their message silently and lands it nowhere, as a new conversation from them would", async () => {
    const rows = await admin<{ id: number }[]>`INSERT INTO conversations DEFAULT VALUES RETURNING id`;
    const conversationId = Number(rows[0]!.id);
    const otherAlice = await createUser({ name: "Alice Traad" });
    cookies[otherAlice.id] = await signIn(otherAlice.id);
    for (const userId of [otherAlice.id, mallory.id]) {
      await admin`
        INSERT INTO conversation_participants (conversation_id, user_id, state)
        VALUES (${conversationId}, ${userId}, 'accepted')`;
    }
    await ok("PUT", `/me/blocks/${mallory.id}`, otherAlice);

    const sent = await call("POST", `/conversations/${conversationId}/messages`, mallory, { bodyMarkdown: "Hallo?" });
    // The same 201 as to anyone: nothing says "blocked".
    expect(sent.statusCode, sent.body).toBe(201);
    expect(sent.body.toLowerCase()).not.toContain("blocked");

    const [seat] = await admin<{ state: string }[]>`
      SELECT state FROM conversation_participants
       WHERE conversation_id = ${conversationId} AND user_id = ${otherAlice.id}`;
    expect(seat!.state).toBe("declined");
    expect(await fromTo(mallory, otherAlice)).toEqual([]);
    const inbox = await call("GET", "/conversations", otherAlice);
    expect(inbox.statusCode, inbox.body).toBe(200);
    expect((inbox.json().data as { id: number }[]).map((c) => c.id)).not.toContain(conversationId);
  });
});
