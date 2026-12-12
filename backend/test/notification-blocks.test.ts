import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildServer } from "../src/server.ts";
import { withData } from "../src/data/context.ts";
import { notificationsRepo } from "../src/data/index.ts";
import { notifyBatch } from "../src/modules/notifications/service.ts";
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
import { seedEvent, seedRsvp } from "./events-fixtures.ts";
import { installMailOutbox, restoreMailOutbox, type MailOutbox } from "./mail-helpers.ts";

/**
 * A BLOCK SILENCES THE BLOCKED, EVERYWHERE — OSO-2231.
 *
 * Alice has blocked Mallory; all three share a group with Carol. Nothing
 * Mallory does in the group reaches Alice as a notification, a digest line or
 * an invitation mail, while the same act by Carol still does, and Mallory's
 * own act still reaches Carol. In a 1:1 thread they already had, Mallory's
 * message lands nowhere, as a new conversation from him would.
 */

let app: FastifyInstance;
let outbox: MailOutbox;
let alice: SeededUser;
let mallory: SeededUser;
let carol: SeededUser;
let group: SeededGroup;
const cookies: Record<number, string> = {};

type Method = "GET" | "PUT" | "PATCH" | "DELETE" | "POST";

const call = (method: Method, url: string, user: SeededUser, payload?: object) =>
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

const ok = async (method: Method, url: string, user: SeededUser, payload?: object) => {
  const res = await call(method, url, user, payload);
  expect(res.statusCode, res.body).toBeLessThan(300);
  return res;
};

const idOf = (res: { json: () => unknown }) => Number((res.json() as { data: { id: number } }).data.id);

/** The notification types `to` has from `from` (null: no actor), oldest first; about `postId` when given. */
const fromTo = async (from: SeededUser | null, to: SeededUser, postId?: number) =>
  (
    await admin<{ notification_type: number }[]>`
      SELECT notification_type FROM notifications
       WHERE user_id = ${to.id}
         AND actor_id IS NOT DISTINCT FROM ${from?.id ?? null}
         AND (${postId ?? null}::bigint IS NULL OR post_id = ${postId ?? null} OR root_post_id = ${postId ?? null})
       ORDER BY created_at, id`
  ).map((r) => r.notification_type);

const signedIn = async (name: string, groupId = group.id, role: "member" | "moderator" | "admin" = "member") => {
  const user = await createUser({ name });
  await createMembership(user.id, groupId, { role });
  cookies[user.id] = await signIn(user.id);
  return user;
};

beforeAll(async () => {
  app = await buildServer();
  await app.ready();
  outbox = installMailOutbox();
  group = await createGroup({ privacyLevel: "public_group", slug: uniq("blok") });
  alice = await signedIn("Alice Blokerer");
  mallory = await signedIn("Mallory Blokeret");
  carol = await signedIn("Carol Tredje");
  await ok("PUT", `/me/blocks/${mallory.id}`, alice);
});

afterAll(async () => {
  restoreMailOutbox();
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

  it("still tells her of an ANONYMOUS post that names her: it has no actor to filter by", async () => {
    await admin`UPDATE groups SET allow_anonymous_posts = true WHERE id = ${group.id}`;
    const res = await ok("POST", `/groups/${group.slug}/posts`, mallory, {
      bodyMarkdown: `Anonymt til @[${alice.id}]`,
      isAnonymous: true,
    });
    expect(await fromTo(null, alice, idOf(res))).toEqual([NOTIFICATION_TYPES.groupMention]);
  });

  it("drops a comment on her post; an unblocked member's still arrives", async () => {
    const post = await createPost({ groupId: group.id, authorId: alice.id, bodyRaw: "Mit opslag" });
    await ok("POST", `/posts/${post}/comments`, mallory, { bodyMarkdown: uniq("kommentar") });
    expect(await fromTo(mallory, alice)).toEqual([]);
    const theirs = await ok("POST", `/posts/${post}/comments`, carol, { bodyMarkdown: uniq("kommentar") });
    expect((await fromTo(carol, alice, idOf(theirs))).length).toBeGreaterThan(0);
  });

  it("drops a reply to her comment; an unblocked member's still arrives", async () => {
    const dave = await signedIn("Dave Opslag");
    const other = await createPost({ groupId: group.id, authorId: dave.id, bodyRaw: "Daves opslag" });
    const hers = await createPost({ groupId: group.id, authorId: alice.id, bodyRaw: "min", parentId: other });
    await ok("POST", `/posts/${hers}/comments`, mallory, { bodyMarkdown: uniq("svar") });
    expect(await fromTo(mallory, alice)).toEqual([]);
    const reply = await ok("POST", `/posts/${hers}/comments`, carol, { bodyMarkdown: uniq("svar") });
    expect((await fromTo(carol, alice, idOf(reply))).length).toBeGreaterThan(0);
  });

  it("drops a reaction to her post; an unblocked member's still arrives", async () => {
    const post = await createPost({ groupId: group.id, authorId: alice.id, bodyRaw: "Reager" });
    await ok("PUT", `/posts/${post}/reaction`, mallory, { emoji: "👍" });
    expect(await fromTo(mallory, alice)).toEqual([]);
    await ok("PUT", `/posts/${post}/reaction`, carol, { emoji: "👍" });
    expect(await fromTo(carol, alice, post)).toContain(NOTIFICATION_TYPES.reaction);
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

  it("still delivers his decisions about her: her post removed, her membership approved", async () => {
    const modGroup = await createGroup({ privacyLevel: "private_group", slug: uniq("moderation") });
    await createMembership(alice.id, modGroup.id);
    await createMembership(mallory.id, modGroup.id, { role: "admin" });
    const post = await createPost({ groupId: modGroup.id, authorId: alice.id, bodyRaw: "Fjernes" });
    await ok("DELETE", `/posts/${post}`, mallory);
    // A removal names no moderator, so there is no actor to filter by.
    expect(await fromTo(null, alice, post)).toEqual([NOTIFICATION_TYPES.postRejected]);

    // An approval does name him, and is exempt: it answers her own request.
    await admin`UPDATE memberships SET status = 'pending', joined_at = NULL
                 WHERE group_id = ${modGroup.id} AND user_id = ${alice.id}`;
    await ok("POST", `/groups/${modGroup.slug}/members/${alice.id}/approve`, mallory);
    expect(await fromTo(mallory, alice)).toEqual([NOTIFICATION_TYPES.membershipApproved]);
    await admin`DELETE FROM notifications WHERE user_id = ${alice.id} AND actor_id = ${mallory.id}`;
  });

  it("tells her an event of his moved or was called off, never that he renamed it", async () => {
    const event = await seedEvent({ authorId: mallory.id, groupIds: [group.id] });
    await seedRsvp(event.id, alice.id, "going");
    await seedRsvp(event.id, carol.id, "going");

    await ok("PATCH", `/events/${event.id}`, mallory, { title: uniq("nyt navn") });
    expect(await fromTo(mallory, alice)).toEqual([]);
    expect(await fromTo(mallory, carol)).toContain(NOTIFICATION_TYPES.eventUpdated);

    await ok("PATCH", `/events/${event.id}`, mallory, { location: uniq("nyt sted") });
    expect(await fromTo(mallory, alice)).toEqual([NOTIFICATION_TYPES.eventUpdated]);

    await ok("DELETE", `/events/${event.id}`, mallory);
    expect(await fromTo(mallory, alice)).toEqual([NOTIFICATION_TYPES.eventUpdated, NOTIFICATION_TYPES.eventCancelled]);
    await admin`DELETE FROM notifications WHERE user_id = ${alice.id} AND actor_id = ${mallory.id}`;
  });

  it("tells the blocked person nothing, and an unblock lets them through again", async () => {
    const bea = await signedIn("Bea Fortryder");
    const ole = await signedIn("Ole Igen");
    await ok("PUT", `/me/blocks/${ole.id}`, bea);
    expect(await fromTo(bea, ole)).toEqual([]);

    await ok("DELETE", `/me/blocks/${ole.id}`, bea);
    await ok("POST", `/groups/${group.slug}/posts`, ole, { bodyMarkdown: `Hej @[${bea.id}]` });
    expect(await fromTo(ole, bea)).toEqual([NOTIFICATION_TYPES.groupMention]);
  });
});

describe("the digest of somebody who blocked", () => {
  it("leaves out his posts, comments and events, and keeps everyone else's and an anonymous post", async () => {
    const since = new Date(Date.now() - 60_000);
    const his = await createPost({ groupId: group.id, authorId: mallory.id, bodyRaw: "Hans" });
    const anonymous = await createPost({ groupId: group.id, authorId: mallory.id, bodyRaw: "Anonym" });
    await admin`UPDATE posts SET is_anonymous = true WHERE id = ${anonymous}`;
    const hers = await createPost({ groupId: group.id, authorId: carol.id, bodyRaw: "Hendes" });
    const hisComment = await createPost({ groupId: group.id, authorId: mallory.id, bodyRaw: "k1", parentId: hers });
    const herComment = await createPost({ groupId: group.id, authorId: carol.id, bodyRaw: "k2", parentId: hers });
    const hisEvent = await seedEvent({ authorId: mallory.id, groupIds: [group.id] });
    const herEvent = await seedEvent({ authorId: carol.id, groupIds: [group.id] });

    const { postIds, commentIds, eventIds } = await withData({ id: alice.id, isStaff: false }, async (ctx) => {
      const found = await notificationsRepo.digestPostsFor(ctx, { since, limit: 500, excludedGroupIds: [] });
      const comments = await notificationsRepo.digestClusterCommentsFor(ctx, { rootIds: [hers], since, perRoot: 10 });
      const events = await notificationsRepo.digestEventsFor(ctx, {
        since,
        now: new Date(),
        until: new Date(Date.now() + 30 * 86_400_000),
        limit: 500,
        excludedGroupIds: [],
      });
      return {
        postIds: found.map((p) => p.id),
        commentIds: comments.map((c) => c.id),
        eventIds: [...events.created, ...events.upcoming].map((e) => e.id),
      };
    });

    expect(postIds).toEqual(expect.arrayContaining([hers, herComment, anonymous]));
    expect(postIds).not.toContain(his);
    expect(postIds).not.toContain(hisComment);
    expect(commentIds).toEqual([herComment]);
    expect(eventIds).toContain(herEvent.id);
    expect(eventIds).not.toContain(hisEvent.id);
  });

  it("does not show his older post as the context of a new comment by someone else, so the digest drops that cluster", async () => {
    const his = await createPost({ groupId: group.id, authorId: mallory.id, bodyRaw: "Gammelt hans" });
    const hers = await createPost({ groupId: group.id, authorId: carol.id, bodyRaw: "Gammelt hendes" });
    await admin`UPDATE posts SET created_at = now() - interval '3 days' WHERE id IN (${his}, ${hers})`;
    await createPost({ groupId: group.id, authorId: carol.id, bodyRaw: "ny", parentId: his });
    await createPost({ groupId: group.id, authorId: carol.id, bodyRaw: "ny", parentId: hers });

    // `runDigestForUser` keeps no cluster whose root this read does not return.
    const roots = await withData({ id: alice.id, isStaff: false }, (ctx) =>
      notificationsRepo.digestRootPostsFor(ctx, [his, hers]),
    );
    expect(roots.map((r) => r.id)).toEqual([hers]);
  });
});

describe("an invitation by address from someone you blocked", () => {
  it("is not mailed, on the first send or a resend; the answer is the same and so is the mail to anyone else", async () => {
    const owned = await createGroup({ privacyLevel: "public_group", slug: uniq("hans-gruppe") });
    await createMembership(mallory.id, owned.id, { role: "admin" });
    outbox.clear();

    const made = await call("POST", `/groups/${owned.slug}/invites`, mallory, { email: alice.email });
    expect(made.statusCode, made.body).toBe(201);
    const control = await call("POST", `/groups/${owned.slug}/invites`, mallory, { email: carol.email });
    expect(control.statusCode, control.body).toBe(201);
    expect(outbox.to(alice.email)).toHaveLength(0);
    expect(outbox.to(carol.email)).toHaveLength(1);

    await admin`UPDATE invites SET updated_at = now() - interval '2 minutes' WHERE id = ${idOf(made)}`;
    const resent = await call("POST", `/invites/${idOf(made)}/resend`, mallory);
    expect(resent.statusCode, resent.body).toBe(202);
    expect(outbox.to(alice.email)).toHaveLength(0);
    // The invitation itself stands, as for anyone: only the telling stops.
    expect(await admin`SELECT 1 FROM invites WHERE id = ${idOf(made)}`).toHaveLength(1);
    expect(await fromTo(mallory, alice)).toEqual([]);
  });

  it("is not mailed when only the admin RESENDING it is blocked, by the resend or by its notification", async () => {
    const owned = await createGroup({ privacyLevel: "public_group", slug: uniq("delt-gruppe") });
    const dave = await signedIn("Dave Inviterer", owned.id, "admin");
    await createMembership(mallory.id, owned.id, { role: "admin" });
    outbox.clear();

    const made = await call("POST", `/groups/${owned.slug}/invites`, dave, { email: alice.email });
    expect(made.statusCode, made.body).toBe(201);
    // Dave is not blocked: his invitation is mailed.
    expect(outbox.to(alice.email)).toHaveLength(1);

    await admin`UPDATE invites SET updated_at = now() - interval '2 minutes' WHERE id = ${idOf(made)}`;
    // She mails group notifications, so a notification left to mail would queue one.
    await admin`INSERT INTO notification_preferences (user_id, email_groups) VALUES (${alice.id}, true)
                ON CONFLICT (user_id) DO UPDATE SET email_groups = true`;
    const queued = async () =>
      (await admin`SELECT 1 FROM pending_notification_emails WHERE user_id = ${alice.id}`).length;
    const before = await queued();
    const resent = await call("POST", `/invites/${idOf(made)}/resend`, mallory);
    expect(resent.statusCode, resent.body).toBe(202);
    expect(outbox.to(alice.email)).toHaveLength(1);
    expect(await queued()).toBe(before);
  });
});

describe("an existing 1:1 thread with someone you blocked", () => {
  it("takes their message silently and lands it nowhere, as a new conversation from them would", async () => {
    const rows = await admin<{ id: number }[]>`INSERT INTO conversations DEFAULT VALUES RETURNING id`;
    const conversationId = Number(rows[0]!.id);
    const otherAlice = await signedIn("Alice Traad");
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
