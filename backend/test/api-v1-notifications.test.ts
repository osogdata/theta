import { readFile } from "node:fs/promises";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NOTIFICATION_GROUP_MEMBER_LIMIT } from "../src/data/notifications.ts";
import { notificationsRepo, usersRepo } from "../src/data/index.ts";
import {
  IDEMPOTENCY_KEY_MAX_LENGTH,
  IDEMPOTENCY_KEY_MIN_LENGTH,
} from "../src/http/idempotency.ts";
import { localHour } from "../src/modules/notifications/policy.ts";
import { NOTIFICATION_TYPES } from "../src/modules/notifications/types.ts";
import { jobQueue, QUEUES, RecordingQueue, setJobQueue } from "../src/modules/notifications/queue.ts";
import { MAX_MARK_READ_IDS } from "../src/schemas/notifications.ts";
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
  wireGroup,
} from "./factories.ts";
import { signIn } from "./groups-factories.ts";

/**
 * NOTIFICATIONS AND PUSH — spec §2.12, end to end against a real database
 *
 * Four things are being pinned here beyond the usual per-operation matrix, and
 * they are the four this domain would fail silently at:
 *
 *  1. THE COLLAPSE AND THE CURSOR AGREE. Collapsing in memory over a fixed
 *     window and paging honestly are incompatible, so the collapse moved into
 *     SQL — and the test that matters is a page boundary drawn between two
 *     collapsed groups, with `limit`, `hasMore` and `nextCursor` all telling
 *     the truth about it.
 *  2. THE STATE TOKEN IS COMPLETE (§1.10's mandatory per-element mutation
 *     test). Every element the document renders is mutated in turn and the
 *     token must move. A wrong token is a bell that silently stops updating,
 *     which is the worst failure in the catalogue because it looks like
 *     nothing.
 *  3. THE ANONYMITY RE-CHECK SURVIVED THE RESHAPE (F-4). A post made anonymous
 *     after the notification was written must not name its author, and the
 *     members of one collapsed row point at DIFFERENT posts, so it has to be
 *     resolved per raw row rather than on the aggregate.
 *  4. ONE USER CANNOT SEE ANOTHER'S DEVICE (QN7). `push_subscriptions` and
 *     `expo_push_subscriptions` are the only tables in the domain with no RLS
 *     at all; `test/chokepoint.test.ts` cannot catch a missing predicate and
 *     only a per-principal negative test can.
 */

let app: FastifyInstance;

let ada: SeededUser;
let bo: SeededUser;
let cecilie: SeededUser;
let stranger: SeededUser;

let publicG: SeededGroup;
let privateG: SeededGroup;
let secretG: SeededGroup;
let goneG: SeededGroup;

let rootPost: number;
let commentA: number;
let commentB: number;
let anonPost: number;

const cookies: Record<string, string> = {};
const CLIENT = { "x-theta-client": "theta-test/1.0" };
const MISSING_GROUP = 987_654_321;

beforeAll(async () => {
  app = await buildServer();
  await app.ready();

  ada = await createUser({ name: "Ada Lovelace" });
  bo = await createUser({ name: "Bo Bendtsen" });
  cecilie = await createUser({ name: "Cecilie Clausen" });
  stranger = await createUser({ name: "Fremmed Frank" });

  publicG = await createGroup({ privacyLevel: "public_group", slug: uniq("nabohaven") });
  privateG = await createGroup({ privacyLevel: "private_group", slug: uniq("privat") });
  secretG = await createGroup({ privacyLevel: "secret_group", slug: uniq("hemmelig") });
  /**
   * THE GROUP NOBODY MAY SEE ANY MORE. Until OSO-932 that was the secret
   * group, for a non-member; a Skjult group's shell now opens for anybody, so
   * the only live way for a group to stop being nameable is `deleted_at`.
   */
  goneG = await createGroup({ privacyLevel: "private_group", slug: uniq("borte") });
  await admin`UPDATE groups SET deleted_at = now() WHERE id = ${goneG.id}`;

  for (const user of [ada, bo, cecilie]) {
    await createMembership(user.id, publicG.id, { status: "active" });
  }
  await createMembership(ada.id, privateG.id, { status: "active" });
  await createMembership(ada.id, secretG.id, { status: "active" });

  rootPost = await createPost({
    groupId: publicG.id,
    authorId: ada.id,
    bodyRaw: "Skal vi mødes i haven på lørdag?",
  });
  commentA = await createPost({
    groupId: publicG.id,
    authorId: bo.id,
    bodyRaw: "Ja tak",
    parentId: rootPost,
  });
  commentB = await createPost({
    groupId: publicG.id,
    authorId: cecilie.id,
    bodyRaw: "Også mig",
    parentId: rootPost,
  });
  anonPost = await createPost({
    groupId: publicG.id,
    authorId: bo.id,
    bodyRaw: "Anonymt svar",
    parentId: rootPost,
  });

  for (const user of [ada, bo, cecilie, stranger]) {
    cookies[user.id] = await signIn(user.id);
  }
});

afterAll(async () => {
  await app.close();
  await closeFactories();
});

// Fixtures

interface SeedNotification {
  userId: number;
  type?: number;
  actorId?: number | null;
  groupId?: number | null;
  rootPostId?: number | null;
  postId?: number | null;
  read?: boolean;
  data?: Record<string, unknown>;
  createdAt?: string;
}

async function seedNotification(input: SeedNotification): Promise<number> {
  const rows = await admin<{ id: number }[]>`
    INSERT INTO notifications
      (user_id, notification_type, actor_id, group_id, root_post_id, post_id, read, data, created_at)
    VALUES (
      ${input.userId}, ${input.type ?? NOTIFICATION_TYPES.reaction},
      ${input.actorId ?? null}, ${input.groupId ?? null},
      ${input.rootPostId ?? null}, ${input.postId ?? null},
      ${input.read ?? false}, ${JSON.stringify(input.data ?? {})}::text::jsonb,
      ${input.createdAt ?? new Date().toISOString()}
    )
    RETURNING id`;
  const id = rows[0]?.id;
  if (id == null) throw new Error("notification insert returned no row");
  return Number(id);
}

async function clearNotifications(): Promise<void> {
  await admin`DELETE FROM notifications`;
}

function as(user: SeededUser): Record<string, string> {
  return { cookie: cookies[user.id] ?? "" };
}

function writing(user: SeededUser): Record<string, string> {
  return { ...as(user), ...CLIENT, "content-type": "application/json" };
}

async function bell(
  user: SeededUser,
  query = "",
): Promise<{ status: number; body: Record<string, any> }> {
  const res = await app.inject({
    method: "GET",
    url: `/api/v1/notifications${query}`,
    headers: as(user),
  });
  return { status: res.statusCode, body: res.json() };
}

/**
 * THE TWO CAPS ARE ONE NUMBER, and this is what keeps them one.
 *
 * `groupedIds` is capped at `NOTIFICATION_GROUP_MEMBER_LIMIT`, and it is
 * exactly what a client hands back to `POST /notifications/read`, whose `ids`
 * array is capped at `MAX_MARK_READ_IDS`. If the request cap were the smaller
 * of the two, a collapsed row would be un-clearable in one request and the
 * failure would look like "sometimes marking read does not work".
 */
it("caps a collapsed row at exactly what one mark-read request accepts", () => {
  expect(MAX_MARK_READ_IDS).toBe(NOTIFICATION_GROUP_MEMBER_LIMIT);
});

// GET /notifications — #114

describe("GET /api/v1/notifications", () => {
  beforeEach(clearNotifications);

  it("401s an anonymous caller", async () => {
    const res = await app.inject({ method: "GET", url: "/api/v1/notifications" });
    expect(res.statusCode).toBe(401);
    expect(res.json().error.code).toBe("unauthenticated");
  });

  it("renders the sentence, the link and the template server-side (§1.12)", async () => {
    await seedNotification({
      userId: ada.id,
      type: NOTIFICATION_TYPES.reply,
      actorId: bo.id,
      groupId: publicG.id,
      rootPostId: rootPost,
      postId: commentA,
      data: { display_name: "Bo Bendtsen", excerpt: "Ja tak" },
    });

    const { status, body } = await bell(ada);
    expect(status).toBe(200);
    const row = body.data[0];

    // The numeric codes 1001-1017 do not leave the wire (D15).
    expect(row.notificationType).toBe("reply");
    expect(row.text).toBe("Bo Bendtsen kommenterede dit opslag");
    // Built from the LIVE group, and anchored at the comment.
    expect(row.href).toBe(
      `/grupper/${publicG.id}/opslag/${rootPost}#kommentar-${commentA}`,
    );
    expect(row.template.key).toBe("reply");
    // camelCase params, and never the raw snake_case `data` blob.
    expect(row.template.params).toMatchObject({ actorName: "Bo Bendtsen" });
    expect(row.template.params).not.toHaveProperty("display_name");
    expect(row.actor).toMatchObject({ id: bo.id, name: "Bo Bendtsen" });
    expect(row.actor).not.toHaveProperty("username");
    expect(row.group).toEqual(wireGroup(publicG));
    expect(row.excerpt).toBe("Ja tak");
    expect(row.can).toEqual({ markRead: true, delete: true, muteOptions: true });
  });

  /**
   * OSO-445. The excerpt is flattened from `body_raw`, where a mention is
   * `@[42]` and nothing else — the post itself never shows that because the
   * page reads `body_html`. Resolved here, at read time, so the rows already
   * in the table are fixed too rather than only the ones written from now on.
   */
  it("names the people an excerpt's mentions point at", async () => {
    await seedNotification({
      userId: ada.id,
      type: NOTIFICATION_TYPES.reply,
      actorId: bo.id,
      groupId: publicG.id,
      rootPostId: rootPost,
      postId: commentA,
      data: { display_name: "Bo Bendtsen", excerpt: `Enig, @[${ada.id}]` },
    });

    const { body } = await bell(ada);
    expect(body.data[0].excerpt).toBe("Enig, @Ada Lovelace");
  });

  // OSO-1203: the clients quote an excerpt as the author's words; "Delte et billede" is not.
  it("shows no excerpt for a comment that only shared attachments", async () => {
    await seedNotification({
      userId: ada.id,
      type: NOTIFICATION_TYPES.reply,
      actorId: bo.id,
      groupId: publicG.id,
      rootPostId: rootPost,
      postId: commentA,
      data: { display_name: "Bo Bendtsen", excerpt: "", attachments: { image: 1 } },
    });

    const { body } = await bell(ada);
    expect(body.data[0].excerpt).toBeNull();
  });

  it("uses the CURRENT group, not the slug snapshotted at write time", async () => {
    await seedNotification({
      userId: ada.id,
      type: NOTIFICATION_TYPES.reply,
      actorId: bo.id,
      groupId: publicG.id,
      rootPostId: rootPost,
      postId: commentA,
      data: { group_slug: "det-gamle-slug" },
    });

    const { body } = await bell(ada);
    expect(body.data[0].href).toContain(`/grupper/${publicG.id}/`);
    expect(body.data[0].href).not.toContain("det-gamle-slug");
  });

  /**
   * OSO-490 §5. The post is held back until the author acts, and this row is
   * the only thing that tells them so — the composer window may well be closed
   * by the time the transcode gives up. Both halves are asserted because the
   * sentence and the link are built from the SAME discriminator
   * (`conversation_id`) and must not disagree about which of the member's own
   * things is stuck.
   */
  it("tells the author a post's video could not be processed, and links to the post", async () => {
    await seedNotification({
      userId: ada.id,
      type: NOTIFICATION_TYPES.mediaFailed,
      groupId: publicG.id,
      rootPostId: rootPost,
      postId: rootPost,
    });

    const { body } = await bell(ada);
    expect(body.data[0].notificationType).toBe("media_failed");
    expect(body.data[0].text).toBe("Videoen i dit opslag kunne ikke behandles");
    expect(body.data[0].href).toBe(`/grupper/${publicG.id}/opslag/${rootPost}`);
  });

  it("sends the same failure in a DM to the conversation, and says 'besked'", async () => {
    await seedNotification({
      userId: ada.id,
      type: NOTIFICATION_TYPES.mediaFailed,
      data: { conversation_id: 77 },
    });

    const { body } = await bell(ada);
    expect(body.data[0].text).toBe("Videoen i din besked kunne ikke behandles");
    expect(body.data[0].href).toBe("/beskeder/77");
  });

  it("lists BELL types only — a DM is not in the bell, an event reminder is (OSO-991)", async () => {
    await seedNotification({ userId: ada.id, type: NOTIFICATION_TYPES.reaction, actorId: bo.id, rootPostId: rootPost, postId: commentA });
    await seedNotification({ userId: ada.id, type: NOTIFICATION_TYPES.directMessage, actorId: bo.id, data: { conversation_id: 5 } });
    await seedNotification({ userId: ada.id, type: NOTIFICATION_TYPES.eventReminder, data: { event_id: 9, event_title: "Sommerfest" } });

    const { body } = await bell(ada);
    expect(body.data.map((r: any) => r.notificationType).sort()).toEqual(["event_reminder", "reaction"]);
  });

  /**
   * OSO-991: an event's sign-ups have no root post, so they collapse by the
   * event in `data` — one row per event, counted once in the badge.
   */
  it("collapses sign-ups to ONE event into a single row, and keeps two events apart", async () => {
    for (const actor of [bo, cecilie]) {
      await seedNotification({ userId: ada.id, type: NOTIFICATION_TYPES.eventRsvp, actorId: actor.id, data: { event_id: 9, event_title: "Sommerfest" } });
    }
    await seedNotification({ userId: ada.id, type: NOTIFICATION_TYPES.eventRsvp, actorId: bo.id, data: { event_id: 10, event_title: "Loppemarked" } });

    const { body } = await bell(ada);
    expect(body.data).toHaveLength(2);
    const summer = body.data.find((r: any) => r.href.includes("/begivenheder/9"));
    expect(summer.notificationCount).toBe(2);
    expect(summer.uniqueActorCount).toBe(2);
    expect(summer.text).toMatch(/ og .* deltager i «Sommerfest»$/);

    const me = await app.inject({ method: "GET", url: "/api/v1/me", headers: as(ada) });
    expect(me.json().data.badges.unreadNotificationCount).toBe(2);
  });

  // OSO-1271: nobody ties invite signups together but their type.
  it("collapses invite signups into one bell row linking to /inviter", async () => {
    for (const actor of [bo, cecilie, bo]) {
      await seedNotification({ userId: ada.id, type: NOTIFICATION_TYPES.inviteeJoined, actorId: actor.id, data: { user_id: actor.id } });
    }
    const { body } = await bell(ada);
    expect(body.data).toHaveLength(1);
    const row = body.data[0];
    expect(row.notificationCount).toBe(3);
    expect(row.template.key).toBe("invitee_joined_grouped");
    expect(row.text).toMatch(/ og .* kom på Theta via dine invitationer$/);
    expect(row.href).toBe("/inviter");
  });

  it("keeps a single invite signup on its own, linking to the newcomer", async () => {
    await seedNotification({ userId: ada.id, type: NOTIFICATION_TYPES.inviteeJoined, actorId: bo.id, data: { user_id: bo.id } });
    const { body } = await bell(ada);
    expect(body.data).toHaveLength(1);
    expect(body.data[0].template.key).toBe("invitee_joined");
    expect(body.data[0].href).toBe(`/profil/${bo.id}`);
  });

  // Old read signups are not folded into a new one: it names and links the newcomer.
  it("keeps a new invite signup apart from read ones", async () => {
    for (const actor of [bo, cecilie]) {
      await seedNotification({ userId: ada.id, type: NOTIFICATION_TYPES.inviteeJoined, actorId: actor.id, data: { user_id: actor.id }, read: true, createdAt: "2026-10-01T10:00:00Z" });
    }
    await seedNotification({ userId: ada.id, type: NOTIFICATION_TYPES.inviteeJoined, actorId: bo.id, data: { user_id: bo.id } });
    const { body } = await bell(ada);
    expect(body.data).toHaveLength(2);
    const [fresh, old] = body.data;
    expect(fresh.notificationCount).toBe(1);
    expect(fresh.template.key).toBe("invitee_joined");
    expect(fresh.href).toBe(`/profil/${bo.id}`);
    expect(old.notificationCount).toBe(2);
    expect(old.href).toBe("/inviter");
    const me = await app.inject({ method: "GET", url: "/api/v1/me", headers: as(ada) });
    expect(me.json().data.badges.unreadNotificationCount).toBe(1);
  });

  // Group chats became opt-in (drizzle/0194): those whose seat was taken are told, once.
  it("renders the opt-in notice", async () => {
    await seedNotification({ userId: ada.id, type: NOTIFICATION_TYPES.groupChatOptIn, groupId: publicG.id, data: { conversation_id: 4242 } });
    const { body } = await bell(ada);
    expect(body.data).toHaveLength(1);
    const [row] = body.data;
    expect(row.notificationType).toBe("group_chat_opt_in");
    expect(row.template.key).toBe("group_chat_opt_in");
    expect(row.text).toBe(`Chatten i ${publicG.name} er nu frivillig. Deltag igen, når du vil`);
    expect(row.href).toBe(`/grupper/${publicG.id}/chat`);
  });

  // OSO-1495: joins through sub-groups collapse per PARENT group.
  it("collapses joins through sub-groups into one row per parent, linking to its members", async () => {
    const sub = { sub_group_id: 77, sub_group_name: "Strikkeklubben" };
    for (const actor of [bo, cecilie, stranger]) {
      await seedNotification({ userId: ada.id, type: NOTIFICATION_TYPES.joinedViaSubGroup, actorId: actor.id, groupId: publicG.id, data: { group: "Nabohaven", ...sub } });
    }
    await seedNotification({ userId: ada.id, type: NOTIFICATION_TYPES.joinedViaSubGroup, actorId: bo.id, groupId: privateG.id, data: { group: "Privat", ...sub } });

    const { body } = await bell(ada);
    expect(body.data).toHaveLength(2);
    const many = body.data.find((r: any) => r.notificationCount === 3);
    expect(many.template.key).toBe("joined_via_sub_group_grouped");
    expect(many.text).toMatch(new RegExp(` og .* kom ind i ${publicG.name} via undergrupper$`));
    expect(many.href).toBe(`/grupper/${publicG.id}/admin/medlemmer`);
    const one = body.data.find((r: any) => r.notificationCount === 1);
    expect(one.template.key).toBe("joined_via_sub_group");
    expect(one.text).toBe(`Bo Bendtsen kom ind i ${privateG.name} via Strikkeklubben`);
    expect(one.href).toBe(`/grupper/${privateG.id}/admin/medlemmer`);
  });

  it("counts the collapsed invite row once in the badge", async () => {
    for (const actor of [bo, cecilie]) {
      await seedNotification({ userId: ada.id, type: NOTIFICATION_TYPES.inviteeJoined, actorId: actor.id, data: { user_id: actor.id } });
    }
    const { body } = await bell(ada);
    const me = await app.inject({ method: "GET", url: "/api/v1/me", headers: as(ada) });
    expect(me.json().data.badges.unreadNotificationCount).toBe(body.data.length);
    expect(body.data).toHaveLength(1);
  });

  // An edit names nobody: collapsed, its other rows would read as extra people.
  it("keeps edits to one event as separate rows, each in the plain phrasing", async () => {
    for (const actor of [bo, cecilie]) {
      await seedNotification({ userId: ada.id, type: NOTIFICATION_TYPES.eventUpdated, actorId: actor.id, data: { event_id: 9, event_title: "Sommerfest" } });
    }
    const { body } = await bell(ada);
    expect(body.data).toHaveLength(2);
    expect(body.data.map((r: any) => r.template.key)).toEqual(["event_updated", "event_updated"]);
  });

  /**
   * OSO-391 made a new event silent on push AND e-mail. The bell is the only
   * surface left that shows it at the moment it happens, so it is the one
   * event type this list carries — and if this test goes red because
   * `eventCreated` fell back out of `BELL_TYPES`, `notify()` is writing a row
   * no client can render.
   */
  it("lists a new event, because nothing else tells the member about it", async () => {
    await seedNotification({ userId: ada.id, type: NOTIFICATION_TYPES.eventCreated, actorId: bo.id, data: { event_id: 9, event_title: "Sommerfest" } });

    const { body } = await bell(ada);
    expect(body.data).toHaveLength(1);
    expect(body.data[0].notificationType).toBe("event_created");
    expect(body.data[0].href).toContain("/begivenheder/9");
  });

  it("never shows one member another member's notifications", async () => {
    await seedNotification({ userId: bo.id, actorId: ada.id, rootPostId: rootPost, postId: commentA });
    const { body } = await bell(ada);
    expect(body.data).toEqual([]);
  });

  // the collapse rule

  it("collapses many reactions to ONE comment into a single row", async () => {
    const ids: number[] = [];
    for (const actor of [bo, cecilie, bo]) {
      ids.push(
        await seedNotification({
          userId: ada.id,
          type: NOTIFICATION_TYPES.reaction,
          actorId: actor.id,
          groupId: publicG.id,
          rootPostId: rootPost,
          postId: commentA,
          data: { reaction: "❤️" },
        }),
      );
    }

    const { body } = await bell(ada);
    expect(body.data).toHaveLength(1);
    const row = body.data[0];
    expect(row.groupedIds).toHaveLength(3);
    expect(row.notificationCount).toBe(3);
    // Bo reacting twice is ONE person.
    expect(row.uniqueActorCount).toBe(2);
    expect(row.otherActors).toHaveLength(1);
    expect(row.template.key).toBe("reaction_grouped");
    expect(row.text).toContain(" og ");
    // The emoji is dropped from a grouped row: ten reactions are ten emoji.
    expect(row.text).not.toContain("❤️");
  });

  /**
   * OSO-1590: the row says what was reacted with, read live from the post.
   * A person may hold several emojis (OSO-1242), so it is the post's distinct
   * emojis from other people, newest first, three at most.
   */
  it("lists what was reacted with on a reaction row: newest first, three at most, live", async () => {
    const react = (userId: number, emoji: string, minute: number, url: string | null = null) =>
      admin`INSERT INTO reactions (post_id, user_id, emoji, custom_emoji_url, created_at)
            VALUES (${rootPost}, ${userId}, ${emoji}, ${url}, ${`2026-11-24T10:0${minute}:00Z`})`;
    try {
      await react(bo.id, "👍", 1);
      await react(bo.id, "❤️", 2);
      // A group's own emoji, whose upload is gone: the row must still come out.
      await react(cecilie.id, "fest", 3, "/theta/media/987654321");
      // The same emoji again is one entry, at its newest use.
      await react(cecilie.id, "❤️", 4);
      await react(bo.id, "🎉", 5);
      // The viewer's own reaction is not something they are told about.
      await react(ada.id, "😀", 6);
      for (const actor of [bo, cecilie]) {
        await seedNotification({
          userId: ada.id,
          type: NOTIFICATION_TYPES.reaction,
          actorId: actor.id,
          groupId: publicG.id,
          rootPostId: rootPost,
          postId: rootPost,
          data: { reaction: "👍" },
        });
      }
      // Another type on the same post carries no such field.
      await seedNotification({
        userId: ada.id,
        type: NOTIFICATION_TYPES.reply,
        actorId: bo.id,
        groupId: publicG.id,
        rootPostId: rootPost,
        postId: commentA,
      });

      const first = (await bell(ada)).body.data;
      const row = first.find((r: any) => r.notificationType === "reaction");
      expect(row.reactionEmojis.map((e: any) => e.emoji)).toEqual(["🎉", "❤️", "fest"]);
      expect(row.reactionEmojis[0].url).toBeNull();
      expect(row.reactionEmojis[2].url).toMatch(/^\/api\/v1\/media\/987654321\//);
      expect(first.find((r: any) => r.notificationType !== "reaction")).not.toHaveProperty("reactionEmojis");

      // Taken back: gone from the row, and the next one moves up.
      await admin`DELETE FROM reactions WHERE post_id = ${rootPost} AND emoji = '🎉'`;
      const after = (await bell(ada)).body.data.find((r: any) => r.notificationType === "reaction");
      expect(after.reactionEmojis.map((e: any) => e.emoji)).toEqual(["❤️", "fest", "👍"]);
    } finally {
      await admin`DELETE FROM reactions WHERE post_id = ${rootPost}`;
    }
  });

  it("gives each reacted post its own emojis: a post and a comment on one page", async () => {
    const myComment = await createPost({ groupId: publicG.id, authorId: ada.id, bodyRaw: "Jeg tager kaffe med", parentId: rootPost });
    try {
      await admin`INSERT INTO reactions (post_id, user_id, emoji) VALUES (${rootPost}, ${bo.id}, '👍'), (${myComment}, ${cecilie.id}, '☕')`;
      for (const [postId, actor] of [[rootPost, bo], [myComment, cecilie]] as const) {
        await seedNotification({ userId: ada.id, type: NOTIFICATION_TYPES.reaction, actorId: actor.id, groupId: publicG.id, rootPostId: rootPost, postId });
      }
      const { body } = await bell(ada);
      expect(body.data).toHaveLength(2);
      const of = (commentId: number) => body.data.find((r: any) => r.commentId === commentId).reactionEmojis;
      expect(of(rootPost)).toEqual([{ emoji: "👍", url: null }]);
      expect(of(myComment)).toEqual([{ emoji: "☕", url: null }]);
    } finally {
      await admin`DELETE FROM posts WHERE id = ${myComment}`;
      await admin`DELETE FROM reactions WHERE post_id = ${rootPost}`;
    }
  });

  it("lists no emojis for a viewer who can no longer read the post", async () => {
    const hidden = await createPost({ groupId: privateG.id, authorId: ada.id, bodyRaw: "Kun for os" });
    try {
      await admin`INSERT INTO reactions (post_id, user_id, emoji) VALUES (${hidden}, ${bo.id}, '👍')`;
      await seedNotification({ userId: ada.id, type: NOTIFICATION_TYPES.reaction, actorId: bo.id, groupId: privateG.id, rootPostId: hidden, postId: hidden });
      expect((await bell(ada)).body.data[0].reactionEmojis).toEqual([{ emoji: "👍", url: null }]);

      // She left the private group: the row stays, what is on the post does not show.
      await admin`DELETE FROM memberships WHERE user_id = ${ada.id} AND group_id = ${privateG.id}`;
      expect((await bell(ada)).body.data[0].reactionEmojis).toEqual([]);
    } finally {
      await admin`DELETE FROM posts WHERE id = ${hidden}`;
      await admin`DELETE FROM memberships WHERE user_id = ${ada.id} AND group_id = ${privateG.id}`;
      await createMembership(ada.id, privateG.id, { status: "active" });
    }
  });

  it("lists no emojis on a deleted post, nor on one still waiting on its transcode", async () => {
    const gone = await createPost({ groupId: publicG.id, authorId: ada.id, bodyRaw: "Slettet" });
    const waiting = await createPost({ groupId: publicG.id, authorId: bo.id, bodyRaw: "Video på vej" });
    const mine = await createPost({ groupId: publicG.id, authorId: ada.id, bodyRaw: "Min egen video" });
    try {
      await admin`UPDATE posts SET deleted_at = now() WHERE id = ${gone}`;
      await admin`UPDATE posts SET published_at = NULL WHERE id IN (${waiting}, ${mine})`;
      for (const postId of [gone, waiting, mine]) {
        await admin`INSERT INTO reactions (post_id, user_id, emoji) VALUES (${postId}, ${cecilie.id}, '👍')`;
        await seedNotification({ userId: ada.id, type: NOTIFICATION_TYPES.reaction, actorId: cecilie.id, groupId: publicG.id, rootPostId: postId, postId });
      }
      const { body } = await bell(ada);
      const of = (postId: number) => body.data.find((r: any) => r.commentId === postId).reactionEmojis;
      expect(of(gone)).toEqual([]);
      expect(of(waiting)).toEqual([]);
      // Her own waiting post is on her own screen.
      expect(of(mine)).toEqual([{ emoji: "👍", url: null }]);
    } finally {
      await admin`DELETE FROM posts WHERE id IN (${gone}, ${waiting}, ${mine})`;
    }
  });

  it("does NOT collapse reactions to two different comments (OSO-382)", async () => {
    for (const postId of [commentA, commentB]) {
      await seedNotification({
        userId: ada.id,
        type: NOTIFICATION_TYPES.reaction,
        actorId: bo.id,
        groupId: publicG.id,
        rootPostId: rootPost,
        postId,
      });
    }
    const { body } = await bell(ada);
    expect(body.data).toHaveLength(2);
  });

  it("DOES collapse replies to one thread, whose specific posts differ", async () => {
    for (const postId of [commentA, commentB]) {
      await seedNotification({
        userId: ada.id,
        type: NOTIFICATION_TYPES.reply,
        actorId: bo.id,
        groupId: publicG.id,
        rootPostId: rootPost,
        postId,
      });
    }
    const { body } = await bell(ada);
    expect(body.data).toHaveLength(1);
    expect(body.data[0].notificationCount).toBe(2);
  });

  it("never collapses two types together", async () => {
    for (const type of [NOTIFICATION_TYPES.reply, NOTIFICATION_TYPES.coComment]) {
      await seedNotification({
        userId: ada.id,
        type,
        actorId: bo.id,
        groupId: publicG.id,
        rootPostId: rootPost,
        postId: commentA,
      });
    }
    const { body } = await bell(ada);
    expect(body.data).toHaveLength(2);
  });

  it("is read only when EVERY notification under it is read", async () => {
    await seedNotification({ userId: ada.id, type: NOTIFICATION_TYPES.reply, actorId: bo.id, groupId: publicG.id, rootPostId: rootPost, postId: commentA, read: true });
    await seedNotification({ userId: ada.id, type: NOTIFICATION_TYPES.reply, actorId: cecilie.id, groupId: publicG.id, rootPostId: rootPost, postId: commentB, read: false });

    const { body } = await bell(ada);
    expect(body.data).toHaveLength(1);
    expect(body.data[0].isRead).toBe(false);
    expect(body.data[0].can.markRead).toBe(true);
  });

  // pagination

  it("pages honestly ACROSS a collapse boundary (D4)", async () => {
    // Two collapsed groups of two. Paging over the RAW rows would put the
    // boundary inside one of them and report a page of the wrong size.
    const base = Date.parse("2026-06-15T12:00:00.000Z");
    let n = 0;
    for (const postId of [commentA, commentB]) {
      for (const actor of [bo, cecilie]) {
        n += 1;
        await seedNotification({
          userId: ada.id,
          type: NOTIFICATION_TYPES.reaction,
          actorId: actor.id,
          groupId: publicG.id,
          rootPostId: rootPost,
          postId,
          createdAt: new Date(base + n * 1000).toISOString(),
        });
      }
    }

    const first = await bell(ada, "?limit=1");
    expect(first.body.data).toHaveLength(1);
    expect(first.body.page.hasMore).toBe(true);
    expect(first.body.page.limit).toBe(1);
    expect(first.body.data[0].notificationCount).toBe(2);

    const cursor = encodeURIComponent(first.body.page.nextCursor);
    const second = await bell(ada, `?limit=1&cursor=${cursor}`);
    expect(second.body.data).toHaveLength(1);
    expect(second.body.page.hasMore).toBe(false);
    expect(second.body.data[0].notificationCount).toBe(2);
    // No row appears on both pages.
    expect(second.body.data[0].id).not.toBe(first.body.data[0].id);
  });

  it("refuses a cursor minted against a different filter set (§1.3)", async () => {
    await seedNotification({ userId: ada.id, actorId: bo.id, rootPostId: rootPost, postId: commentA });
    await seedNotification({ userId: ada.id, actorId: bo.id, rootPostId: rootPost, postId: commentB });

    const first = await bell(ada, "?limit=1");
    const cursor = encodeURIComponent(first.body.page.nextCursor);
    const mismatched = await bell(ada, `?limit=1&unreadOnly=true&cursor=${cursor}`);
    expect(mismatched.status).toBe(400);
    expect(mismatched.body.error.code).toBe("cursorMismatch");
  });

  it("filters to unread with ?unreadOnly=true, and refuses a mistyped value", async () => {
    await seedNotification({ userId: ada.id, actorId: bo.id, rootPostId: rootPost, postId: commentA, read: true });
    await seedNotification({ userId: ada.id, actorId: bo.id, rootPostId: rootPost, postId: commentB, read: false });

    expect((await bell(ada)).body.data).toHaveLength(2);
    expect((await bell(ada, "?unreadOnly=true")).body.data).toHaveLength(1);
    expect((await bell(ada, "?unreadOnly=false")).body.data).toHaveLength(2);

    // `?unreadOnly=1` must not silently mean one of the two answers (§1.4).
    const bad = await bell(ada, "?unreadOnly=1");
    expect(bad.status).toBe(400);
  });

  it("400s an unknown query parameter (§1.4)", async () => {
    const bad = await bell(ada, "?unreadOnyl=true");
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe("unknownParameter");
  });

  // anonymity

  it("strips the author of a post that has since been made anonymous (F-4)", async () => {
    await seedNotification({
      userId: ada.id,
      type: NOTIFICATION_TYPES.reply,
      actorId: bo.id,
      groupId: publicG.id,
      rootPostId: rootPost,
      postId: anonPost,
      data: { display_name: "Bo Bendtsen" },
    });
    await admin`UPDATE posts SET is_anonymous = true WHERE id = ${anonPost}`;

    try {
      const { body } = await bell(ada);
      const row = body.data[0];
      expect(row.actor).toBeNull();
      // `display_name` was the whole of the stored identity; `data.username`
      // sat beside it until O-22 and is not written any more.
      expect(JSON.stringify(row)).not.toContain("Bo Bendtsen");
      expect(row.text).toContain("Anonym");
    } finally {
      await admin`UPDATE posts SET is_anonymous = false WHERE id = ${anonPost}`;
    }
  });

  it("resolves anonymity PER ROW inside one collapsed group", async () => {
    // Two replies in one thread collapse together; only one of the posts is
    // anonymous, so the aggregate cannot be the unit of resolution.
    await seedNotification({
      userId: ada.id, type: NOTIFICATION_TYPES.reply, actorId: cecilie.id,
      groupId: publicG.id, rootPostId: rootPost, postId: commentB,
      data: { display_name: "Cecilie Clausen" },
      createdAt: "2026-06-15T12:00:00.000Z",
    });
    await seedNotification({
      userId: ada.id, type: NOTIFICATION_TYPES.reply, actorId: bo.id,
      groupId: publicG.id, rootPostId: rootPost, postId: anonPost,
      data: { display_name: "Bo Bendtsen" },
      createdAt: "2026-06-15T12:00:01.000Z",
    });
    await admin`UPDATE posts SET is_anonymous = true WHERE id = ${anonPost}`;

    try {
      const { body } = await bell(ada);
      expect(body.data).toHaveLength(1);
      const row = body.data[0];
      // The newest member is the anonymous one, so the row itself is anonymous.
      expect(row.actor).toBeNull();
      expect(JSON.stringify(row)).not.toContain("Bo Bendtsen");
      // …and Cecilie, whose own post is not anonymous, is still named.
      expect(JSON.stringify(row.otherActors)).toContain("Cecilie Clausen");
    } finally {
      await admin`UPDATE posts SET is_anonymous = false WHERE id = ${anonPost}`;
    }
  });

  // FLIPPED ON PURPOSE BY OSO-932: the vanished group was the secret one,
  // whose shell Bo now may see; it is a deleted group instead.
  it("degrades to a groupless link when the group is no longer visible", async () => {
    await seedNotification({
      userId: bo.id,
      type: NOTIFICATION_TYPES.membershipApproved,
      groupId: goneG.id,
      data: { group: "Hemmelig", group_slug: "hemmelig" },
    });

    // The group is gone, so the page rule hides it.
    const { body } = await bell(bo);
    expect(body.data).toHaveLength(1);
    expect(body.data[0].group).toBeNull();
    expect(body.data[0].href).toBe("/notifikationer");
    expect(JSON.stringify(body.data[0])).not.toContain("Hemmelig");
    expect(JSON.stringify(body.data[0])).not.toContain("hemmelig");
  });

  // §1.10 the state token

  describe("the ?ifChanged= state token", () => {
    async function stateFor(user: SeededUser): Promise<string> {
      const { body } = await bell(user);
      return body.meta.state as string;
    }

    it("answers unchanged, with the token and the cadence hint", async () => {
      await seedNotification({ userId: ada.id, actorId: bo.id, groupId: publicG.id, rootPostId: rootPost, postId: commentA });
      const state = await stateFor(ada);

      const { status, body } = await bell(ada, `?ifChanged=${encodeURIComponent(state)}`);
      expect(status).toBe(200);
      expect(body.data).toBeNull();
      expect(body.meta.unchanged).toBe(true);
      expect(body.meta.state).toBe(state);
      expect(body.meta.pollAfterMs).toBe(5000);
      expect(body.page).toBeUndefined();
    });

    it("a stale or garbage token simply misses", async () => {
      await seedNotification({ userId: ada.id, actorId: bo.id, rootPostId: rootPost, postId: commentA });
      const { status, body } = await bell(ada, "?ifChanged=st_deadbeefdeadbeef");
      expect(status).toBe(200);
      expect(body.data).toHaveLength(1);
    });

    /**
     * §1.10's MANDATORY per-element mutation test, and the reason this read
     * hashes the document instead of `max(id) + unread count`: three of these
     * five mutations move neither of those two numbers.
     */
    it("moves for EVERY element the document renders", async () => {
      const id = await seedNotification({
        userId: ada.id,
        type: NOTIFICATION_TYPES.reply,
        actorId: bo.id,
        groupId: publicG.id,
        rootPostId: rootPost,
        postId: commentA,
        data: { display_name: "Bo Bendtsen" },
      });

      let previous = await stateFor(ada);
      const moved = async (label: string): Promise<void> => {
        const next = await stateFor(ada);
        expect(next, `state did not move after ${label}`).not.toBe(previous);
        previous = next;
      };

      // 1. a new notification — the only one max(id) would catch
      const extra = await seedNotification({
        userId: ada.id, type: NOTIFICATION_TYPES.membershipApproved, groupId: publicG.id,
      });
      await moved("a new notification");

      // 2. read state — the only one the unread count would catch
      await admin`UPDATE notifications SET read = true WHERE id = ${extra}`;
      await moved("marking one read");

      // 3. THE ACTOR IS RENAMED. Rewrites `actor.name` and `text`; moves
      //    neither the max id nor the unread count.
      await admin`UPDATE users SET first_name = 'Bo', last_name = 'Bendtsen-Nielsen' WHERE id = ${bo.id}`;
      await moved("renaming the actor");
      await admin`UPDATE users SET first_name = 'Bo', last_name = 'Bendtsen' WHERE id = ${bo.id}`;

      // 4. THE GROUP IS RENAMED. Rewrites `group.name` (the slug that used to
      //    move here is the id since OSO-883).
      await admin`UPDATE groups SET name = ${uniq("omdoebt")} WHERE id = ${publicG.id}`;
      await moved("renaming the group");
      await admin`UPDATE groups SET name = ${publicG.name} WHERE id = ${publicG.id}`;
      previous = await stateFor(ada);

      // 5. THE SUBJECT POST IS ANONYMISED. Rewrites the actor AND the sentence.
      await admin`UPDATE posts SET is_anonymous = true WHERE id = ${commentA}`;
      try {
        await moved("anonymising the subject post");
      } finally {
        await admin`UPDATE posts SET is_anonymous = false WHERE id = ${commentA}`;
      }
      expect(id).toBeGreaterThan(0);
    });
  });
});

// POST /notifications/read — #115 + #116

/**
 * GET /notifications/{id} — one row, by its own id (OSO-666).
 *
 * It exists because `/afgoerelser/{id}` is reached cold — from a push tap, an
 * e-mail, a new tab — with no page of the bell in hand, and the row it needs
 * may be several pages down. What is pinned here is the OWNERSHIP line and
 * the deliberate absence of collapsing.
 */
describe("GET /api/v1/notifications/{id}", () => {
  beforeEach(clearNotifications);

  const read = (user: SeededUser, id: number) =>
    app.inject({ method: "GET", url: `/api/v1/notifications/${id}`, headers: as(user) });

  it("answers the viewer's own row, rendered exactly as the list renders it", async () => {
    const id = await seedNotification({
      userId: ada.id,
      type: NOTIFICATION_TYPES.postRejected,
      groupId: publicG.id,
      rootPostId: rootPost,
      postId: rootPost,
      data: {
        removal: "deleted",
        rule_position: 2,
        rule_title: "Ingen reklamer",
        excerpt: "kob billige solbriller",
        group: publicG.name,
        group_slug: publicG.slug,
      },
    });

    const res = await read(ada, id);
    expect(res.statusCode).toBe(200);
    const { data } = res.json();
    expect(data.id).toBe(id);
    expect(data.text).toBe(
      "Dit opslag er slettet med henvisning til regel 2 (Ingen reklamer)",
    );
    expect(data.href).toBe(`/afgoerelser/${id}`);
    // The page renders the rule and the note off these, not off the sentence.
    expect(data.template.params.rulePosition).toBe(2);
    expect(data.template.params.ruleTitle).toBe("Ingen reklamer");
    expect(data.template.params.removal).toBe("deleted");
    expect(data.excerpt).toBe("kob billige solbriller");
    expect(data.group.slug).toBe(String(publicG.id));
  });

  it("is a 404 for somebody else's notification — the same answer as one that never existed", async () => {
    const id = await seedNotification({
      userId: ada.id,
      type: NOTIFICATION_TYPES.postRejected,
      data: { removal: "hidden" },
    });

    expect((await read(bo, id)).statusCode).toBe(404);
    expect((await read(ada, 987_654_321)).statusCode).toBe(404);
    expect(
      (await app.inject({ method: "GET", url: `/api/v1/notifications/${id}` })).statusCode,
    ).toBe(401);
  });

  /**
   * The list folds two removals in one thread into one row; a decision page
   * must not, or it would show one rule for two decisions. Same two rows,
   * read both ways.
   */
  it("never collapses, even where the list would", async () => {
    const first = await seedNotification({
      userId: ada.id,
      type: NOTIFICATION_TYPES.postRejected,
      groupId: publicG.id,
      rootPostId: rootPost,
      postId: rootPost,
      data: { removal: "hidden", rule_position: 1, rule_title: "Vaer venlig", group_slug: publicG.slug },
    });
    const second = await seedNotification({
      userId: ada.id,
      type: NOTIFICATION_TYPES.postRejected,
      groupId: publicG.id,
      rootPostId: rootPost,
      postId: commentA,
      data: { removal: "deleted", rule_position: 2, rule_title: "Ingen reklamer", group_slug: publicG.slug },
    });

    for (const [id, expected] of [
      [first, "Dit opslag er skjult med henvisning til regel 1 (Vaer venlig)"],
      [second, "Din kommentar er slettet med henvisning til regel 2 (Ingen reklamer)"],
    ] as const) {
      const res = await read(ada, id);
      expect(res.statusCode).toBe(200);
      expect(res.json().data.text).toBe(expected);
      expect(res.json().data.notificationCount).toBe(1);
    }
  });
});

describe("POST /api/v1/notifications/read", () => {
  beforeEach(clearNotifications);

  async function markRead(
    user: SeededUser,
    payload: Record<string, unknown>,
  ): Promise<{ status: number; body: Record<string, any> }> {
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/notifications/read",
      headers: writing(user),
      payload,
    });
    return { status: res.statusCode, body: res.json() };
  }

  it("401s an anonymous caller", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/notifications/read",
      headers: { ...CLIENT, "content-type": "application/json" },
      payload: { all: true },
    });
    expect(res.statusCode).toBe(401);
  });

  /**
   * THETA-APP-6Y/7G: opening a post (`{postId}`) and the bell (`{ids}`,
   * `{all}`) marked overlapping rows at the same moment and deadlocked. They
   * now take one lock per member, so every call answers 200 and each row is
   * marked by exactly one of them.
   */
  it("marks overlapping rows from concurrent calls without a deadlock", async () => {
    const ids: number[] = [];
    for (let i = 0; i < 30; i++) {
      ids.push(
        await seedNotification({
          userId: ada.id,
          actorId: bo.id,
          groupId: publicG.id,
          rootPostId: rootPost,
          postId: i % 2 ? commentA : commentB,
        }),
      );
    }
    const calls = [
      markRead(ada, { postId: rootPost }),
      markRead(ada, { ids: [...ids].reverse() }),
      markRead(ada, { all: true }),
      markRead(ada, { ids }),
      markRead(ada, { postId: rootPost }),
    ];
    const answers = await Promise.all(calls);
    expect(answers.map((a) => a.status)).toEqual([200, 200, 200, 200, 200]);
    const marked = answers.flatMap((a) =>
      (a.body.data.results as { id: number; status: string }[])
        .filter((r) => r.status === "marked")
        .map((r) => r.id),
    );
    expect([...marked].sort((a, b) => a - b)).toEqual([...ids].sort((a, b) => a - b));
  });

  /** OSO-1442: a read on the web puts the iPhone's icon right; a read that moved nothing sends nothing. */
  it("asks for the iPhone badge push only when a row moved", async () => {
    const before = jobQueue();
    const queue = new RecordingQueue();
    setJobQueue(queue);
    try {
      const unread = await seedNotification({ userId: ada.id, actorId: bo.id, rootPostId: rootPost, postId: commentA });
      await markRead(ada, { ids: [unread] });
      expect(queue.for(QUEUES.badgeSync)).toEqual([{ userId: ada.id }]);

      await markRead(ada, { ids: [unread] });
      await markRead(ada, { postId: rootPost });
      expect(queue.for(QUEUES.badgeSync)).toHaveLength(1);
    } finally {
      setJobQueue(before);
    }
  });

  it("reports marked / already_read / not_found per item, never a 404", async () => {
    const unread = await seedNotification({ userId: ada.id, actorId: bo.id, rootPostId: rootPost, postId: commentA });
    const alreadyRead = await seedNotification({ userId: ada.id, actorId: bo.id, rootPostId: rootPost, postId: commentB, read: true });
    const somebodyElses = await seedNotification({ userId: bo.id, actorId: ada.id, rootPostId: rootPost, postId: commentA });
    const missing = 987_654_321;

    const { status, body } = await markRead(ada, {
      ids: [unread, alreadyRead, somebodyElses, missing],
    });

    expect(status).toBe(200);
    expect(body.data.results).toEqual([
      { id: unread, status: "marked" },
      { id: alreadyRead, status: "already_read" },
      // D7: a foreign id and a nonexistent one are byte-identical.
      { id: somebodyElses, status: "not_found" },
      { id: missing, status: "not_found" },
    ]);
    expect(body.data.okCount).toBe(2);
    expect(body.data.failedCount).toBe(2);

    // …and the foreign row was NOT touched.
    const [row] = await admin<{ read: boolean }[]>`
      SELECT read FROM notifications WHERE id = ${somebodyElses}`;
    expect(row!.read).toBe(false);
  });

  it("D11 in BOTH directions: can.markRead decides the item's status", async () => {
    await seedNotification({ userId: ada.id, type: NOTIFICATION_TYPES.reply, actorId: bo.id, groupId: publicG.id, rootPostId: rootPost, postId: commentA });

    const before = await bell(ada);
    const row = before.body.data[0];
    expect(row.can.markRead).toBe(true);

    // true  => the operation succeeds for its ids
    const first = await markRead(ada, { ids: row.groupedIds });
    expect(first.body.data.results.every((r: any) => r.status === "marked")).toBe(true);

    const after = await bell(ada);
    expect(after.body.data[0].can.markRead).toBe(false);

    // false => the operation refuses to mark them, and does not error
    const second = await markRead(ada, { ids: after.body.data[0].groupedIds });
    expect(second.status).toBe(200);
    expect(second.body.data.results.every((r: any) => r.status === "already_read")).toBe(true);
  });

  /**
   * OSO-586 — the badge counts ROWS, so it is countable from the screen.
   *
   * Three unread reactions to one comment are ONE row of the list, and the
   * badge says one. It used to say three (OSO-524 published `unreadCount` so
   * the two at least reconciled arithmetically); a member counting what they
   * could see still read that as "the number is wrong", so the number moved to
   * the thing they count.
   *
   * The read member is what makes this a real assertion. It forces
   * `notificationCount` (3), `unreadCount` (2) and the badge (1) to be three
   * DIFFERENT numbers, so nothing here passes by publishing one of them twice
   * — and it pins the rule that a partly-read row still counts, once.
   */
  it("counts a collapsed row ONCE in the badge (OSO-586)", async () => {
    const seeded: number[] = [];
    for (const actor of [bo, cecilie, bo]) {
      seeded.push(
        await seedNotification({
          userId: ada.id,
          type: NOTIFICATION_TYPES.reaction,
          actorId: actor.id,
          groupId: publicG.id,
          rootPostId: rootPost,
          postId: commentA,
        }),
      );
    }

    // One of the three read: the row stays unread, and the two numbers part.
    await markRead(ada, { ids: [seeded[0]] });

    const { body } = await bell(ada);
    expect(body.data).toHaveLength(1);
    const row = body.data[0];
    expect(row.isRead).toBe(false);
    expect(row.notificationCount).toBe(3);
    expect(row.unreadCount).toBe(2);

    const me = await app.inject({ method: "GET", url: "/api/v1/me", headers: as(ada) });
    const badge = me.json().data.badges.unreadNotificationCount;
    // One row with something unread in it. Not three, and not two.
    expect(badge).toBe(1);
    const unreadRows = body.data.filter((r: any) => !r.isRead).length;
    expect(badge).toBe(unreadRows);
  });

  /** A fully-read row reports zero, so `unreadCount > 0` and `!isRead` agree. */
  it("reports unreadCount 0 once every member is read (OSO-524)", async () => {
    for (const actor of [bo, cecilie]) {
      await seedNotification({
        userId: ada.id, type: NOTIFICATION_TYPES.reaction, actorId: actor.id,
        groupId: publicG.id, rootPostId: rootPost, postId: commentA,
      });
    }
    const { body } = await bell(ada);
    expect(body.data[0].unreadCount).toBe(2);

    await markRead(ada, { ids: body.data[0].groupedIds });
    const after = await bell(ada);
    expect(after.body.data[0].isRead).toBe(true);
    expect(after.body.data[0].unreadCount).toBe(0);
  });

  it("clears a whole collapsed row in ONE request", async () => {
    for (const actor of [bo, cecilie]) {
      await seedNotification({
        userId: ada.id, type: NOTIFICATION_TYPES.reaction, actorId: actor.id,
        groupId: publicG.id, rootPostId: rootPost, postId: commentA,
      });
    }
    const { body } = await bell(ada);
    expect(body.data[0].groupedIds).toHaveLength(2);

    await markRead(ada, { ids: body.data[0].groupedIds });
    const after = await bell(ada);
    expect(after.body.data[0].isRead).toBe(true);
  });

  it("{all:true} is BELL-SCOPED and leaves a direct message alone", async () => {
    await seedNotification({ userId: ada.id, type: NOTIFICATION_TYPES.reaction, actorId: bo.id, rootPostId: rootPost, postId: commentA });
    const dm = await seedNotification({ userId: ada.id, type: NOTIFICATION_TYPES.directMessage, actorId: bo.id });

    const { body } = await markRead(ada, { all: true });
    expect(body.data.okCount).toBe(1);
    expect(body.data.failedCount).toBe(0);

    const [row] = await admin<{ read: boolean }[]>`
      SELECT read FROM notifications WHERE id = ${dm}`;
    // The bell cannot list it and the bell's "mark all" must not claim it —
    // otherwise the DM badge is cleared from a screen that never showed it.
    expect(row!.read).toBe(false);
  });

  /**
   * OSO-1051: opening the post clears every row about it — the reactions, the
   * comments and the replies, three bell rows — and nothing else: not another
   * post, not somebody else's, and not a moderation notice about this one.
   */
  it("{postId} reads every notification about the post except a moderation notice", async () => {
    const otherPost = await createPost({ groupId: publicG.id, authorId: ada.id, bodyRaw: "Et andet opslag" });
    const about = { userId: ada.id, actorId: bo.id, groupId: publicG.id, rootPostId: rootPost };
    const reaction = await seedNotification({ ...about, type: NOTIFICATION_TYPES.reaction, postId: rootPost });
    const comment = await seedNotification({ ...about, type: NOTIFICATION_TYPES.groupComment, postId: commentA });
    const reply = await seedNotification({ ...about, type: NOTIFICATION_TYPES.reply, postId: commentB });
    const rejected = await seedNotification({ ...about, actorId: null, type: NOTIFICATION_TYPES.postRejected, postId: commentB });
    const flagged = await seedNotification({ ...about, actorId: null, type: NOTIFICATION_TYPES.contentFlagged, postId: commentA });
    const elsewhere = await seedNotification({ ...about, rootPostId: otherPost, postId: otherPost });
    const bos = await seedNotification({ ...about, userId: bo.id, actorId: ada.id, type: NOTIFICATION_TYPES.reply, postId: commentA });

    const badge = async () =>
      (await app.inject({ method: "GET", url: "/api/v1/me", headers: as(ada) })).json().data.badges
        .unreadNotificationCount;
    expect(await badge()).toBe(6);

    const { status, body } = await markRead(ada, { postId: rootPost });
    expect(status).toBe(200);
    expect(body.data.results.map((r: any) => r.id).sort()).toEqual([reaction, comment, reply].sort());
    expect(body.data.results.every((r: any) => r.status === "marked")).toBe(true);
    expect(body.data.okCount).toBe(3);
    expect(body.data.failedCount).toBe(0);

    const unread = await admin<{ id: number }[]>`
      SELECT id FROM notifications WHERE NOT read ORDER BY id`;
    expect(unread.map((r) => Number(r.id)).sort()).toEqual([rejected, flagged, elsewhere, bos].sort());
    // The two moderation notices and the other post are still rows of their own.
    expect(await badge()).toBe(3);

    // Again: nothing left to mark, and still not an error.
    const again = await markRead(ada, { postId: rootPost });
    expect(again.status).toBe(200);
    expect(again.body.data.okCount).toBe(0);
  });

  it("{eventId} reads the rows about the event, not its discussion posts", async () => {
    const eventId = 4_242_424;
    const signUp = await seedNotification({ userId: ada.id, actorId: bo.id, type: NOTIFICATION_TYPES.eventRsvp, data: { event_id: eventId } });
    const moved = await seedNotification({ userId: ada.id, type: NOTIFICATION_TYPES.eventUpdated, data: { event_id: eventId } });
    // A comment in the event's discussion carries the event too — and its post.
    const discussion = await seedNotification({ userId: ada.id, actorId: bo.id, type: NOTIFICATION_TYPES.reply, rootPostId: rootPost, postId: commentA, data: { event_id: eventId } });
    const otherEvent = await seedNotification({ userId: ada.id, type: NOTIFICATION_TYPES.eventUpdated, data: { event_id: eventId + 1 } });
    const bos = await seedNotification({ userId: bo.id, type: NOTIFICATION_TYPES.eventUpdated, data: { event_id: eventId } });

    const { body } = await markRead(ada, { eventId });
    expect(body.data.results.map((r: any) => r.id).sort()).toEqual([signUp, moved].sort());

    const unread = await admin<{ id: number }[]>`SELECT id FROM notifications WHERE NOT read`;
    expect(unread.map((r) => Number(r.id)).sort()).toEqual([discussion, otherEvent, bos].sort());
  });

  it("refuses a body that is neither shape, and one that is both", async () => {
    expect((await markRead(ada, {})).status).toBe(422);
    expect((await markRead(ada, { ids: [1], all: true })).status).toBe(422);
    expect((await markRead(ada, { postId: rootPost, all: true })).status).toBe(422);
    expect((await markRead(ada, { postId: rootPost, eventId: 1 })).status).toBe(422);
    expect((await markRead(ada, { ids: [] })).status).toBe(422);
    expect((await markRead(ada, { all: false })).status).toBe(422);
  });

  it("refuses a cookie mutation with no X-Theta-Client (D6)", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/notifications/read",
      headers: { ...as(ada), "content-type": "application/json" },
      payload: { all: true },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe("clientHeaderRequired");
  });
});

// POST /notifications/unread — OSO-519

describe("POST /api/v1/notifications/unread", () => {
  beforeEach(clearNotifications);

  async function markUnread(
    user: SeededUser,
    payload: Record<string, unknown>,
  ): Promise<{ status: number; body: Record<string, any> }> {
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/notifications/unread",
      headers: writing(user),
      payload,
    });
    return { status: res.statusCode, body: res.json() };
  }

  it("401s an anonymous caller", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/notifications/unread",
      headers: { ...CLIENT, "content-type": "application/json" },
      payload: { ids: [1] },
    });
    expect(res.statusCode).toBe(401);
  });

  it("reports marked / already_unread / not_found per item, never a 404", async () => {
    const read = await seedNotification({ userId: ada.id, actorId: bo.id, rootPostId: rootPost, postId: commentA, read: true });
    const alreadyUnread = await seedNotification({ userId: ada.id, actorId: bo.id, rootPostId: rootPost, postId: commentB });
    const somebodyElses = await seedNotification({ userId: bo.id, actorId: ada.id, rootPostId: rootPost, postId: commentA, read: true });
    const missing = 987_654_321;

    const { status, body } = await markUnread(ada, {
      ids: [read, alreadyUnread, somebodyElses, missing],
    });

    expect(status).toBe(200);
    expect(body.data.results).toEqual([
      { id: read, status: "marked" },
      { id: alreadyUnread, status: "already_unread" },
      // D7 again: a foreign id and a nonexistent one are byte-identical.
      { id: somebodyElses, status: "not_found" },
      { id: missing, status: "not_found" },
    ]);
    expect(body.data.okCount).toBe(2);
    expect(body.data.failedCount).toBe(2);

    // Somebody else's read notification stayed read — this direction CREATES
    // unread state, so a leak here would put rows in a stranger's bell.
    const [row] = await admin<{ read: boolean }[]>`
      SELECT read FROM notifications WHERE id = ${somebodyElses}`;
    expect(row!.read).toBe(true);
  });

  /**
   * The round trip is the whole feature: a row the member read comes back
   * exactly as it was, and the badge with it.
   *
   * The badge counts ROWS (OSO-586), so it is 1 for this two-member row —
   * which on its own would also pass against an implementation that un-read
   * the primary member only. `unreadCount` is what rules that out: it is 2
   * again afterwards, over the same row the badge counts once.
   */
  it("puts a whole collapsed row back, badge included (OSO-519)", async () => {
    for (const actor of [bo, cecilie]) {
      await seedNotification({
        userId: ada.id, type: NOTIFICATION_TYPES.reaction, actorId: actor.id,
        groupId: publicG.id, rootPostId: rootPost, postId: commentA,
      });
    }

    const badge = async () => {
      const res = await app.inject({ method: "GET", url: "/api/v1/me", headers: as(ada) });
      return res.json().data.badges.unreadNotificationCount;
    };
    expect(await badge()).toBe(1);

    const before = await bell(ada);
    const ids = before.body.data[0].groupedIds;
    expect(ids).toHaveLength(2);
    expect(before.body.data[0].unreadCount).toBe(2);

    await app.inject({
      method: "POST", url: "/api/v1/notifications/read",
      headers: writing(ada), payload: { ids },
    });
    expect((await bell(ada)).body.data[0].isRead).toBe(true);
    expect(await badge()).toBe(0);

    const { body } = await markUnread(ada, { ids });
    expect(body.data.results.every((r: any) => r.status === "marked")).toBe(true);
    const back = await bell(ada);
    expect(back.body.data[0].isRead).toBe(false);
    expect(back.body.data[0].unreadCount).toBe(2);
    expect(await badge()).toBe(1);
  });

  it("refuses a direct message, so its delayed e-mail is not re-armed", async () => {
    const dm = await seedNotification({
      userId: ada.id, type: NOTIFICATION_TYPES.directMessage, actorId: bo.id, read: true,
    });

    const { body } = await markUnread(ada, { ids: [dm] });
    // Ada's own row, and still `not_found`: the bell does not list it, so this
    // endpoint does not reach it. OSO-444 is what would come back otherwise.
    expect(body.data.results).toEqual([{ id: dm, status: "not_found" }]);

    const [row] = await admin<{ read: boolean }[]>`
      SELECT read FROM notifications WHERE id = ${dm}`;
    expect(row!.read).toBe(true);
  });

  it("has no {all:true} branch, and still refuses an empty list", async () => {
    expect((await markUnread(ada, { all: true })).status).toBe(422);
    expect((await markUnread(ada, { ids: [] })).status).toBe(422);
    expect((await markUnread(ada, {})).status).toBe(422);
  });

  it("refuses a cookie mutation with no X-Theta-Client (D6)", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/notifications/unread",
      headers: { ...as(ada), "content-type": "application/json" },
      payload: { ids: [1] },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe("clientHeaderRequired");
  });
});

/**
 * OSO-822 — the app's long-press "Slet notifikation". The same shape as the
 * read and unread endpoints, `{ids}` with a per-item answer, because the unit
 * is the same: a collapsed row is deleted by sending its `groupedIds`.
 */
describe("POST /api/v1/notifications/delete", () => {
  beforeEach(clearNotifications);

  async function del(
    user: SeededUser,
    payload: Record<string, unknown>,
  ): Promise<{ status: number; body: Record<string, any> }> {
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/notifications/delete",
      headers: writing(user),
      payload,
    });
    return { status: res.statusCode, body: res.json() };
  }

  it("401s an anonymous caller", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/notifications/delete",
      headers: { ...CLIENT, "content-type": "application/json" },
      payload: { ids: [1] },
    });
    expect(res.statusCode).toBe(401);
  });

  it("deletes the viewer's own rows and reports a foreign or missing id as not_found", async () => {
    const mine = await seedNotification({ userId: ada.id, actorId: bo.id, rootPostId: rootPost, postId: commentA });
    const somebodyElses = await seedNotification({ userId: bo.id, actorId: ada.id, rootPostId: rootPost, postId: commentA });
    const missing = 987_654_321;

    const { status, body } = await del(ada, { ids: [mine, somebodyElses, missing] });

    expect(status).toBe(200);
    expect(body.data.results).toEqual([
      { id: mine, status: "deleted" },
      // D7: a foreign id and a nonexistent one answer the same.
      { id: somebodyElses, status: "not_found" },
      { id: missing, status: "not_found" },
    ]);
    expect(body.data.okCount).toBe(1);
    expect(body.data.failedCount).toBe(2);

    const rows = await admin<{ id: number }[]>`
      SELECT id FROM notifications WHERE id IN (${mine}, ${somebodyElses})`;
    expect(rows.map((r) => Number(r.id))).toEqual([somebodyElses]);
  });

  it("takes a whole collapsed row, and the badge goes with it", async () => {
    for (const actor of [bo, cecilie]) {
      await seedNotification({
        userId: ada.id, type: NOTIFICATION_TYPES.reaction, actorId: actor.id,
        groupId: publicG.id, rootPostId: rootPost, postId: commentA,
      });
    }
    const before = await bell(ada);
    expect(before.body.data[0].can.delete).toBe(true);

    const { body } = await del(ada, { ids: before.body.data[0].groupedIds });
    expect(body.data.okCount).toBe(2);
    expect((await bell(ada)).body.data).toEqual([]);
    const me = await app.inject({ method: "GET", url: "/api/v1/me", headers: as(ada) });
    expect(me.json().data.badges.unreadNotificationCount).toBe(0);
  });

  it("leaves a direct message alone: the bell does not list it", async () => {
    const dm = await seedNotification({ userId: ada.id, type: NOTIFICATION_TYPES.directMessage, actorId: bo.id });

    const { body } = await del(ada, { ids: [dm] });
    expect(body.data.results).toEqual([{ id: dm, status: "not_found" }]);
    const [row] = await admin<{ id: number }[]>`SELECT id FROM notifications WHERE id = ${dm}`;
    expect(row).toBeDefined();
  });

  it("refuses an empty list", async () => {
    expect((await del(ada, { ids: [] })).status).toBe(422);
    expect((await del(ada, {})).status).toBe(422);
  });
});

// /me/notification-preferences — #117

describe("/api/v1/me/notification-preferences", () => {
  beforeEach(async () => {
    await admin`DELETE FROM notification_preferences`;
    await admin`DELETE FROM group_notification_overrides`;
  });

  async function get(user: SeededUser) {
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/me/notification-preferences",
      headers: as(user),
    });
    return { status: res.statusCode, body: res.json() };
  }

  async function patch(user: SeededUser, payload: Record<string, unknown>) {
    const res = await app.inject({
      method: "PATCH",
      url: "/api/v1/me/notification-preferences",
      headers: writing(user),
      payload,
    });
    return { status: res.statusCode, body: res.json() };
  }

  it("401s an anonymous caller", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/me/notification-preferences",
    });
    expect(res.statusCode).toBe(401);
  });

  it("answers the DEFAULTS for a member who has never saved, and creates no row", async () => {
    const { status, body } = await get(cecilie);
    expect(status).toBe(200);
    expect(body.data).toMatchObject({
      pushActivity: true,
      emailMessages: true,
      dailyDigest: false,
      digestHour: 8,
      quietHoursStart: null,
      quietHoursEnd: null,
      timezone: "Europe/Copenhagen",
      groupOverrides: [],
      can: { update: true },
    });

    // §1.6: no GET has side effects.
    const rows = await admin`
      SELECT 1 FROM notification_preferences WHERE user_id = ${cecilie.id}`;
    expect(rows).toHaveLength(0);
  });

  // OSO-1298: "I appen", the bell's own switch per category.
  it("saves the in-app switch, defaulting as push, and drizzle/0144 copied push into it", async () => {
    expect((await get(cecilie)).body.data).toMatchObject({ inAppReactions: true, inAppPosts: false });
    expect((await patch(cecilie, { inAppReactions: false })).body.data).toMatchObject({
      inAppReactions: false,
      pushReactions: true,
    });

    // A member who had switched push off for reactions did not see them in the bell; still does not.
    await admin`INSERT INTO notification_preferences (user_id, push_reactions, push_posts) VALUES (${ada.id}, false, true)`;
    const file = new URL("../drizzle/0144_notification_preferences_in_app.sql", import.meta.url);
    for (const statement of (await readFile(file, "utf8")).split("--> statement-breakpoint")) {
      await admin.unsafe(statement);
    }
    expect((await get(ada)).body.data).toMatchObject({ inAppReactions: false, inAppPosts: true, inAppMentions: true });
  });

  // "Nyheder om Theta på e-mail": consent, so off by default and stored as when.
  it("keeps the news opt-in off until ticked, and records when it was ticked", async () => {
    expect((await get(cecilie)).body.data.emailNews).toBe(false);
    const optedInAt = async () =>
      (await admin<{ at: Date | null }[]>`
        SELECT news_email_opt_in_at AS at FROM notification_preferences WHERE user_id = ${cecilie.id}`)[0]?.at;

    // A row made by another switch does not opt in.
    await patch(cecilie, { emailPosts: true });
    expect(await optedInAt()).toBeNull();

    expect((await patch(cecilie, { emailNews: true })).body.data.emailNews).toBe(true);
    expect(await optedInAt()).toBeInstanceOf(Date);

    // Ticking it again keeps the first consent's time.
    await admin`UPDATE notification_preferences SET news_email_opt_in_at = now() - interval '1 day' WHERE user_id = ${cecilie.id}`;
    const backdated = await optedInAt();
    await patch(cecilie, { emailNews: true });
    expect(await optedInAt()).toEqual(backdated);

    expect((await patch(cecilie, { emailNews: false })).body.data.emailNews).toBe(false);
    expect(await optedInAt()).toBeNull();

    // On a first save, the row is born opted in.
    expect((await patch(ada, { emailNews: true })).body.data.emailNews).toBe(true);
  });

  const QUIET_EMAIL = {
    emailActivity: false,
    emailReactions: false,
    emailMentions: false,
    emailGroups: false,
    emailEvents: false,
    emailModeration: false,
    emailPosts: false,
    emailMessages: true,
    dailyDigest: false,
  };

  it("emails a new member only messages, saved or not (OSO-925; the digest is opt-in since 0191)", async () => {
    expect((await get(cecilie)).body.data).toMatchObject(QUIET_EMAIL);
    // The first save creates the row from the COLUMN defaults.
    expect((await patch(cecilie, { digestHour: 9 })).body.data).toMatchObject(QUIET_EMAIL);
  });

  it("drizzle/0079 leaves every existing member's emails as they were", async () => {
    const columns = ["email_activity", "email_mentions", "email_groups", "email_events", "email_moderation"];
    const setDefaults = async (value: boolean) => {
      for (const c of columns) {
        await admin.unsafe(`ALTER TABLE notification_preferences ALTER COLUMN ${c} SET DEFAULT ${value}`);
      }
    };
    // An account the digest never reached, still holding a membership.
    const gone = await createUser({ name: "Inaktiv Ib", active: false });
    await createMembership(gone.id, publicG.id, { status: "active" });
    try {
      // The database as it stood before 0079: those five defaulted to true.
      await setDefaults(true);
      // Ada once saved, and turned mentions off; Bo never saved anything.
      await admin`INSERT INTO notification_preferences (user_id, email_mentions) VALUES (${ada.id}, false)`;

      const file = new URL("../drizzle/0079_quieter_email_defaults.sql", import.meta.url);
      for (const statement of (await readFile(file, "utf8")).split("--> statement-breakpoint")) {
        await admin.unsafe(statement);
      }

      const loud = { emailActivity: true, emailGroups: true, emailEvents: true, emailModeration: true, emailMessages: true };
      expect((await get(bo)).body.data).toMatchObject({ ...loud, emailMentions: true });
      expect((await get(ada)).body.data).toMatchObject({ ...loud, emailMentions: false });
      const defaults = await admin<{ d: string }[]>`
        SELECT column_default AS d FROM information_schema.columns
         WHERE table_name = 'notification_preferences' AND column_name IN ${admin(columns)}`;
      expect(defaults.map((r) => r.d)).toEqual(columns.map(() => "false"));

      // No row for the inactive account — and a row would not bring it a digest.
      expect(await admin`SELECT 1 FROM notification_preferences WHERE user_id = ${gone.id}`).toHaveLength(0);
      // Both opted in (the digest is opt-in since 0191): only the active one is due.
      await admin`INSERT INTO notification_preferences (user_id, daily_digest) VALUES (${gone.id}, true)`;
      await admin`UPDATE notification_preferences SET daily_digest = true WHERE user_id = ${bo.id}`;
      const due = await notificationsRepo.withSystemData((ctx) =>
        notificationsRepo.usersDueForDigestForJob(ctx, {
          now: new Date("2026-06-15T06:00:00Z"), // 08:00 in Copenhagen
          defaultHourNow: 8,
          defaultHour: 8,
          defaultDigestOn: true,
          fallbackZone: "Europe/Copenhagen",
        }),
      );
      expect(due).toContain(bo.id);
      expect(due).not.toContain(gone.id);
    } finally {
      await setDefaults(false);
    }
  });

  it("drizzle/0191 switches the digest off for everybody, and a re-run keeps a later opt-in", async () => {
    const file = new URL("../drizzle/0191_daily_digest_opt_in.sql", import.meta.url);
    const run = async () => {
      for (const statement of (await readFile(file, "utf8")).split("--> statement-breakpoint")) {
        await admin.unsafe(statement);
      }
    };
    const digestOf = async (userId: number) =>
      (await admin<{ d: boolean }[]>`SELECT daily_digest AS d FROM notification_preferences WHERE user_id = ${userId}`)[0]?.d;
    try {
      // The database as it stood before 0191: on by default, Ada's row on.
      await admin.unsafe("ALTER TABLE notification_preferences ALTER COLUMN daily_digest SET DEFAULT true");
      await admin`
        INSERT INTO notification_preferences (user_id, daily_digest) VALUES (${ada.id}, true)
        ON CONFLICT (user_id) DO UPDATE SET daily_digest = true`;
      await run();
      expect(await digestOf(ada.id)).toBe(false);
      const [col] = await admin<{ d: string }[]>`
        SELECT column_default AS d FROM information_schema.columns
         WHERE table_name = 'notification_preferences' AND column_name = 'daily_digest'`;
      expect(col!.d).toBe("false");

      // Ada opts back in; running the file again leaves her choice alone.
      expect((await patch(ada, { dailyDigest: true })).body.data.dailyDigest).toBe(true);
      await run();
      expect(await digestOf(ada.id)).toBe(true);
    } finally {
      await admin.unsafe("ALTER TABLE notification_preferences ALTER COLUMN daily_digest SET DEFAULT false");
    }
  });

  it("PATCHes one field and leaves the rest alone (§1.7)", async () => {
    const first = await patch(ada, { digestHour: 21 });
    expect(first.status).toBe(200);
    expect(first.body.data.digestHour).toBe(21);
    expect(first.body.data.pushActivity).toBe(true);

    const second = await patch(ada, { pushActivity: false });
    expect(second.body.data.pushActivity).toBe(false);
    // Untouched, not rewritten with its default.
    expect(second.body.data.digestHour).toBe(21);
  });

  it("clears quiet hours with an explicit null", async () => {
    await patch(ada, { quietHoursStart: 22, quietHoursEnd: 7 });
    const cleared = await patch(ada, { quietHoursStart: null, quietHoursEnd: null });
    expect(cleared.body.data.quietHoursStart).toBeNull();
    expect(cleared.body.data.quietHoursEnd).toBeNull();
  });

  it("accepts an IANA timezone and refuses anything else (§1.13/QN3)", async () => {
    const ok = await patch(ada, { timezone: "Europe/Lisbon" });
    expect(ok.status).toBe(200);
    expect(ok.body.data.timezone).toBe("Europe/Lisbon");

    const bad = await patch(ada, { timezone: "Mars/Olympus_Mons" });
    expect(bad.status).toBe(422);
    expect(bad.body.error.fields[0].path).toBe("timezone");
    // …and the bad value did not land.
    expect((await get(ada)).body.data.timezone).toBe("Europe/Lisbon");
  });

  it("400s a server-owned field by NAME rather than ignoring it (§1.7)", async () => {
    const res = await patch(ada, { lastDigestAt: "2026-01-01T00:00:00Z" });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("readOnlyField");
    expect(res.body.error.fields[0].path).toBe("lastDigestAt");
  });

  it("refuses an out-of-range hour and an unknown field", async () => {
    expect((await patch(ada, { digestHour: 24 })).status).toBe(422);
    expect((await patch(ada, { digestHourr: 8 })).status).toBe(422);
  });

  it("embeds the group overrides with can.update from the membership", async () => {
    await admin`
      INSERT INTO group_notification_overrides (user_id, group_id, muted)
      VALUES (${ada.id}, ${publicG.id}, true), (${ada.id}, ${privateG.id}, false)`;

    const { body } = await get(ada);
    const overrides = body.data.groupOverrides;
    expect(overrides).toHaveLength(2);
    for (const o of overrides) {
      expect(o.group).not.toBeNull();
      expect(o.can).toEqual({ update: true, remove: true });
    }
  });

  // FLIPPED ON PURPOSE BY OSO-932: a deleted group, not the secret one.
  it("keeps listing an override whose group has become invisible, with a null group", async () => {
    await admin`
      INSERT INTO group_notification_overrides (user_id, group_id, muted)
      VALUES (${bo.id}, ${goneG.id}, true)`;

    const { body } = await get(bo);
    expect(body.data.groupOverrides).toHaveLength(1);
    const override = body.data.groupOverrides[0];
    expect(override.groupId).toBe(goneG.id);
    // Nothing about the group leaks…
    expect(override.group).toBeNull();
    // …and it stays removable, which is the whole reason it is still listed.
    expect(override.can).toEqual({ update: false, remove: true });
  });
});

// /me/notification-preferences/groups/{ref} — #118

describe("/api/v1/me/notification-preferences/groups/{ref}", () => {
  beforeEach(async () => {
    await admin`DELETE FROM group_notification_overrides`;
  });

  async function put(user: SeededUser, ref: string | number, payload: Record<string, unknown>) {
    const res = await app.inject({
      method: "PUT",
      url: `/api/v1/me/notification-preferences/groups/${ref}`,
      headers: writing(user),
      payload,
    });
    return { status: res.statusCode, body: res.json() };
  }

  async function del(user: SeededUser, ref: string | number) {
    return app.inject({
      method: "DELETE",
      url: `/api/v1/me/notification-preferences/groups/${ref}`,
      headers: { ...as(user), ...CLIENT },
    });
  }

  it("upserts for an active member, addressed by slug or by id (D8)", async () => {
    const bySlug = await put(ada, publicG.slug, { muted: true });
    expect(bySlug.status).toBe(200);
    expect(bySlug.body.data).toMatchObject({
      groupId: publicG.id,
      muted: true,
      pushOverride: null,
      emailOverride: null,
      can: { update: true, remove: true },
    });
    expect(bySlug.body.data.group).toEqual(wireGroup(publicG));

    const byId = await put(ada, publicG.id, { muted: false });
    expect(byId.status).toBe(200);
    expect(byId.body.data.muted).toBe(false);
  });

  it("is a WHOLE-ROW upsert: an absent channel override is CLEARED", async () => {
    await put(ada, publicG.id, { muted: false, pushOverride: true, emailOverride: false });
    // "Mute the group" sends {muted:true} alone and must wipe the custom
    // per-channel choice underneath it.
    const muted = await put(ada, publicG.id, { muted: true });
    expect(muted.body.data).toMatchObject({
      muted: true,
      pushOverride: null,
      emailOverride: null,
    });
  });

  it("keeps 'Når det angår mig' when an older client leaves the key out", async () => {
    await put(ada, publicG.id, { aboutMeOverride: false });
    // An app from before the field sends the whole row it knows.
    const old = await put(ada, publicG.id, { muted: false, postsOverride: true });
    expect(old.body.data).toMatchObject({ postsOverride: true, aboutMeOverride: false });
    // A client that knows the field clears it by sending null.
    const cleared = await put(ada, publicG.id, { aboutMeOverride: null });
    expect(cleared.body.data.aboutMeOverride).toBeNull();
  });

  it("403s a signed-in non-member of a group they can already see (§1.5)", async () => {
    const res = await put(stranger, publicG.id, { muted: true });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("membershipRequired");
  });

  it("403s a PENDING member — pending is not membership", async () => {
    const pending = await createUser({ name: "Ventende" });
    await createMembership(pending.id, publicG.id, { status: "pending" });
    const cookie = await signIn(pending.id);

    const res = await app.inject({
      method: "PUT",
      url: `/api/v1/me/notification-preferences/groups/${publicG.id}`,
      headers: { cookie, ...CLIENT, "content-type": "application/json" },
      payload: { muted: true },
    });
    expect(res.statusCode).toBe(403);
  });

  /**
   * FLIPPED ON PURPOSE BY OSO-932: a secret group was a 404 byte-identical to
   * a missing one. A Skjult group's shell opens by id like a private group's,
   * so a stranger muting it is refused as a non-member — the 403 — and only a
   * group that does not exist is the 404.
   */
  it("403s a stranger on a Skjult group like a private one, and 404s a missing group (D7)", async () => {
    const secret = await put(stranger, secretG.id, { muted: true });
    const missing = await put(stranger, MISSING_GROUP, { muted: true });

    expect(secret.status).toBe(403);
    expect(missing.status).toBe(404);
  });

  it("401s an anonymous caller", async () => {
    const res = await app.inject({
      method: "PUT",
      url: `/api/v1/me/notification-preferences/groups/${publicG.id}`,
      headers: { ...CLIENT, "content-type": "application/json" },
      payload: { muted: true },
    });
    expect(res.statusCode).toBe(401);
  });

  it("deletes, idempotently, and does not care whether a row was there", async () => {
    await put(ada, publicG.id, { muted: true });
    expect((await del(ada, publicG.id)).statusCode).toBe(204);
    // Again, with nothing to delete.
    expect((await del(ada, publicG.id)).statusCode).toBe(204);
    // A group that does not exist at all.
    expect((await del(ada, MISSING_GROUP)).statusCode).toBe(204);

    const rows = await admin`
      SELECT 1 FROM group_notification_overrides
      WHERE user_id = ${ada.id} AND group_id = ${publicG.id}`;
    expect(rows).toHaveLength(0);
  });

  /**
   * THE REASON THE DELETE IS NOT GROUP-SCOPED WHILE THE PUT IS. A group the
   * viewer may no longer see keeps being listed so it can be cleared; a
   * `group:exists` guard here would 404 and strand the override forever.
   * (That group was a secret one until OSO-932; it is a deleted one now.)
   */
  it("clears an override on a group the viewer may no longer see", async () => {
    await admin`
      INSERT INTO group_notification_overrides (user_id, group_id, muted)
      VALUES (${bo.id}, ${goneG.id}, true)`;

    // The PUT on this same path refuses it, correctly.
    expect((await put(bo, goneG.id, { muted: true })).status).toBe(404);
    // The DELETE clears it.
    expect((await del(bo, goneG.id)).statusCode).toBe(204);
    const rows = await admin`
      SELECT 1 FROM group_notification_overrides
      WHERE user_id = ${bo.id} AND group_id = ${goneG.id}`;
    expect(rows).toHaveLength(0);
  });

  it("does not let one member delete another member's override", async () => {
    await admin`
      INSERT INTO group_notification_overrides (user_id, group_id, muted)
      VALUES (${bo.id}, ${publicG.id}, true)`;

    expect((await del(ada, publicG.id)).statusCode).toBe(204);
    const rows = await admin`
      SELECT 1 FROM group_notification_overrides
      WHERE user_id = ${bo.id} AND group_id = ${publicG.id}`;
    expect(rows).toHaveLength(1);
  });
});

// /me/push-subscriptions — #119

describe("/api/v1/me/push-subscriptions", () => {
  beforeEach(async () => {
    await admin`DELETE FROM push_subscriptions`;
    await admin`DELETE FROM expo_push_subscriptions`;
  });

  async function list(user: SeededUser, query = "") {
    const res = await app.inject({
      method: "GET",
      url: `/api/v1/me/push-subscriptions${query}`,
      headers: as(user),
    });
    return { status: res.statusCode, body: res.json() };
  }

  async function subscribe(user: SeededUser, payload: Record<string, unknown>, key?: string) {
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/me/push-subscriptions",
      headers: {
        ...writing(user),
        "user-agent": "Mozilla/5.0 (Testing)",
        ...(key ? { "idempotency-key": key } : {}),
      },
      payload,
    });
    return { status: res.statusCode, body: res.json(), headers: res.headers };
  }

  const web = (endpoint: string) => ({
    kind: "web" as const,
    endpoint,
    keys: { p256dh: "p256dh-value", auth: "auth-value" },
  });

  it("401s an anonymous caller on every verb", async () => {
    expect(
      (await app.inject({ method: "GET", url: "/api/v1/me/push-subscriptions" }))
        .statusCode,
    ).toBe(401);
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/v1/me/push-subscriptions",
          headers: { ...CLIENT, "content-type": "application/json" },
          payload: web("https://fcm.googleapis.com/fcm/send/anon"),
        })
      ).statusCode,
    ).toBe(401);
    expect(
      (
        await app.inject({
          method: "DELETE",
          url: "/api/v1/me/push-subscriptions/web_1",
          headers: CLIENT,
        })
      ).statusCode,
    ).toBe(401);
  });

  it("registers a web device: 201, Location, and the row read back", async () => {
    const created = await subscribe(ada, web("https://fcm.googleapis.com/fcm/send/ada-1"));
    expect(created.status).toBe(201);
    expect(created.body.data).toMatchObject({
      kind: "web",
      endpoint: "https://fcm.googleapis.com/fcm/send/ada-1",
      deviceToken: null,
      userAgent: "Other / Other", // summarised on write (auth/user-agent.ts)
      platform: null,
      errorCount: 0,
      can: { delete: true },
    });
    expect(created.body.data.id).toMatch(/^web_[1-9][0-9]*$/);
    expect(created.headers.location).toBe(
      `/api/v1/me/push-subscriptions/${created.body.data.id}`,
    );

    const listed = await list(ada);
    expect(listed.body.data).toHaveLength(1);
    expect(listed.body.data[0].id).toBe(created.body.data.id);
  });

  it("registers an Expo device, and stores an unknown platform as NULL (QN2)", async () => {
    const created = await subscribe(ada, {
      kind: "expo",
      deviceToken: "ExponentPushToken[abc]",
      // `Platform.OS` can be "web" inside the shell. Refusing it would make
      // the install silently never register.
      platform: "web",
    });
    expect(created.status).toBe(201);
    expect(created.body.data).toMatchObject({
      kind: "expo",
      deviceToken: "ExponentPushToken[abc]",
      endpoint: null,
      platform: null,
    });
    expect(created.body.data.id).toMatch(/^expo_[1-9][0-9]*$/);
  });

  it("stores what the build can draw, and what a later registration of the token says (OSO-1028)", async () => {
    const stored = async () =>
      (await admin<{ capabilities: string[] }[]>`
        SELECT capabilities FROM expo_push_subscriptions WHERE expo_token = 'ExponentPushToken[caps]'`)[0]!.capabilities;

    await subscribe(ada, { kind: "expo", deviceToken: "ExponentPushToken[caps]", platform: "android" });
    expect(await stored()).toEqual([]);
    const created = await subscribe(ada, {
      kind: "expo",
      deviceToken: "ExponentPushToken[caps]",
      platform: "android",
      // A word this server does not know is stored, never a 422.
      capabilities: ["activity-push", "from-the-future"],
    });
    expect(created.status).toBe(201);
    expect(await stored()).toEqual(["activity-push", "from-the-future"]);

    // Too many, empty or over-long words still register the token: the bad
    // words are dropped and the first 16 kept, never a 422 (the app swallows it).
    const words = Array.from({ length: 20 }, (_, i) => `w${i}`);
    const oversized = await subscribe(ada, {
      kind: "expo",
      deviceToken: "ExponentPushToken[caps]",
      platform: "android",
      capabilities: ["", "x".repeat(40), ...words],
    });
    expect(oversized.status).toBe(201);
    expect(await stored()).toEqual(words.slice(0, 16));
  });

  it("serves both transports as ONE collection, and filters by kind", async () => {
    await subscribe(ada, web("https://fcm.googleapis.com/fcm/send/ada-2"));
    await subscribe(ada, { kind: "expo", deviceToken: "ExponentPushToken[xyz]", platform: "ios" });

    expect((await list(ada)).body.data).toHaveLength(2);
    expect((await list(ada, "?kind=web")).body.data).toHaveLength(1);
    const expo = await list(ada, "?kind=expo");
    expect(expo.body.data).toHaveLength(1);
    expect(expo.body.data[0].platform).toBe("ios");
  });

  it("replaces `…/check` with a filter that returns the row, not a boolean", async () => {
    await subscribe(ada, web("https://fcm.googleapis.com/fcm/send/ada-3"));
    await subscribe(ada, { kind: "expo", deviceToken: "ExponentPushToken[dev]" });

    const hit = await list(ada, "?endpoint=https%3A%2F%2Ffcm.googleapis.com%2Ffcm%2Fsend%2Fada-3");
    expect(hit.body.data).toHaveLength(1);
    expect(hit.body.data[0].endpoint).toBe("https://fcm.googleapis.com/fcm/send/ada-3");

    const miss = await list(ada, "?endpoint=https%3A%2F%2Ffcm.googleapis.com%2Ffcm%2Fsend%2Fnope");
    expect(miss.body.data).toHaveLength(0);

    const token = await list(ada, "?deviceToken=ExponentPushToken%5Bdev%5D");
    expect(token.body.data).toHaveLength(1);
    expect(token.body.data[0].kind).toBe("expo");
  });

  it("pages the union across both tables", async () => {
    await subscribe(ada, web("https://fcm.googleapis.com/fcm/send/p1"));
    await subscribe(ada, { kind: "expo", deviceToken: "ExponentPushToken[p2]" });
    await subscribe(ada, web("https://fcm.googleapis.com/fcm/send/p3"));

    const first = await list(ada, "?limit=2");
    expect(first.body.data).toHaveLength(2);
    expect(first.body.page.hasMore).toBe(true);

    const second = await list(
      ada,
      `?limit=2&cursor=${encodeURIComponent(first.body.page.nextCursor)}`,
    );
    expect(second.body.data).toHaveLength(1);
    expect(second.body.page.hasMore).toBe(false);

    const seen = [...first.body.data, ...second.body.data].map((r: any) => r.id);
    expect(new Set(seen).size).toBe(3);
  });

  /**
   * QN7. These two tables have NO row-level security, by design: claiming an
   * endpoint means writing a row the writer may not read. The `user_id =
   * viewer` predicate in the repository is the ONLY thing enforcing ownership,
   * and this is the test that would catch its removal.
   */
  it("does not tell one user about another user's device", async () => {
    const created = await subscribe(bo, web("https://fcm.googleapis.com/fcm/send/bos-phone"));
    expect(created.status).toBe(201);

    expect((await list(ada)).body.data).toHaveLength(0);
    // Not even by asking for it exactly.
    expect(
      (await list(ada, "?endpoint=https%3A%2F%2Ffcm.googleapis.com%2Ffcm%2Fsend%2Fbos-phone")).body.data,
    ).toHaveLength(0);
  });

  it("moves a device to whoever signs in on it, and resets the counters", async () => {
    const first = await subscribe(bo, web("https://fcm.googleapis.com/fcm/send/shared"));
    await admin`UPDATE push_subscriptions SET error_count = 4 WHERE endpoint = 'https://fcm.googleapis.com/fcm/send/shared'`;

    const second = await subscribe(ada, web("https://fcm.googleapis.com/fcm/send/shared"));
    expect(second.status).toBe(201);
    // The same physical row, claimed.
    expect(second.body.data.id).toBe(first.body.data.id);
    expect(second.body.data.errorCount).toBe(0);

    expect((await list(bo)).body.data).toHaveLength(0);
    expect((await list(ada)).body.data).toHaveLength(1);
  });

  it("honours an Idempotency-Key when one is sent, and does not require one", async () => {
    const key = "notif-push-key-0001";
    const first = await subscribe(ada, web("https://fcm.googleapis.com/fcm/send/idem"), key);
    expect(first.status).toBe(201);
    expect(first.body.meta.idempotentReplay).toBeUndefined();

    const replay = await subscribe(ada, web("https://fcm.googleapis.com/fcm/send/idem"), key);
    expect(replay.status).toBe(201);
    expect(replay.body.meta.idempotentReplay).toBe(true);
    expect(replay.body.data.id).toBe(first.body.data.id);

    // The same key for a DIFFERENT body is a 409, not the first answer again.
    const reused = await subscribe(ada, web("https://fcm.googleapis.com/fcm/send/other"), key);
    expect(reused.status).toBe(409);
    expect(reused.body.error.code).toBe("idempotencyKeyReused");
  });

  it("refuses a web endpoint that is not a known push service", async () => {
    const refused = [
      "http://169.254.169.254/latest/meta-data",
      "http://theta-backend.theta.svc/health/live",
      "https://fcm.googleapis.com.example.org/fcm/send/x",
    ];
    for (const endpoint of refused) {
      expect((await subscribe(ada, web(endpoint))).status).toBe(422);
    }
    const stored = (await list(ada)).body.data.map((s: { endpoint: string | null }) => s.endpoint);
    for (const endpoint of refused) expect(stored).not.toContain(endpoint);
  });

  it("refuses a body that is not one of the two shapes", async () => {
    // The legacy contract told the transports apart by which field happened to
    // be present; here the shape IS the discriminator.
    expect((await subscribe(ada, { endpoint: "https://fcm.googleapis.com/fcm/send/x" })).status).toBe(422);
    expect((await subscribe(ada, { kind: "web", endpoint: "https://fcm.googleapis.com/fcm/send/x" })).status).toBe(422);
    expect(
      (await subscribe(ada, { kind: "expo", deviceToken: "t", endpoint: "e" })).status,
    ).toBe(422);
  });

  it("deletes by id, and answers 204 for a device that is not the caller's", async () => {
    const mine = await subscribe(ada, web("https://fcm.googleapis.com/fcm/send/mine"));
    const theirs = await subscribe(bo, web("https://fcm.googleapis.com/fcm/send/theirs"));

    const removed = await app.inject({
      method: "DELETE",
      url: `/api/v1/me/push-subscriptions/${mine.body.data.id}`,
      headers: { ...as(ada), ...CLIENT },
    });
    expect(removed.statusCode).toBe(204);
    expect((await list(ada)).body.data).toHaveLength(0);

    // Somebody else's, and one that does not exist: the same 204, so the
    // route is not an oracle over two walkable id spaces.
    const foreign = await app.inject({
      method: "DELETE",
      url: `/api/v1/me/push-subscriptions/${theirs.body.data.id}`,
      headers: { ...as(ada), ...CLIENT },
    });
    const absent = await app.inject({
      method: "DELETE",
      url: "/api/v1/me/push-subscriptions/web_987654321",
      headers: { ...as(ada), ...CLIENT },
    });
    expect(foreign.statusCode).toBe(204);
    expect(absent.statusCode).toBe(204);
    expect(foreign.body).toBe(absent.body);

    // …and Bo still has his phone.
    expect((await list(bo)).body.data).toHaveLength(1);
  });

  it("400s a malformed subscription id — malformed is not the same as absent", async () => {
    const res = await app.inject({
      method: "DELETE",
      url: "/api/v1/me/push-subscriptions/nonsense",
      headers: { ...as(ada), ...CLIENT },
    });
    expect(res.statusCode).toBe(400);
  });
});

// REGRESSIONS — one `timezone` value, two consumers, one meaning

/**
 * THE ZONE HAS TO BE ONE POSTGRES WILL ACCEPT — not one `Intl` will accept
 *
 * Two defects, one column, and they are the same defect seen from two sides.
 *
 *  1. `Intl`'s zone set is STRICTLY LARGER than this deployment's Postgres
 *     zone set (487 names in `pg_timezone_names` here; `Intl` resolves every
 *     backward link on top of that). Any name in the difference stored on the
 *     column makes `EXTRACT(hour FROM … AT TIME ZONE <that name>)` RAISE, and
 *     that expression is evaluated over EVERY row of the hourly digest sweep.
 *     One member's saved settings, and nobody on the platform gets a digest.
 *
 *  2. For OFFSET-STYLE names the two engines read the SAME string with
 *     OPPOSITE SIGNS: Postgres' `AT TIME ZONE '+05:30'` is POSIX (UTC−5:30),
 *     `Intl`'s is ISO (UTC+5:30). The digest query is the first, the
 *     quiet-hours predicate is the second, so one column would mean two things
 *     eleven hours apart with no error anywhere.
 *
 * BOTH ARE CLOSED AT THE BOUNDARY, by validating against what the database
 * will actually accept. The names in `pg_timezone_names` that `Intl` also
 * resolves agree with `Intl` on the hour for every one of them (verified for
 * all 487 against this deployment's Postgres), and offset-style forms are not
 * in `pg_timezone_names` at all — so the intersection is exactly the set on
 * which the two consumers cannot disagree.
 */
describe("notification_preferences.timezone (§1.13/QN3)", () => {
  beforeEach(async () => {
    await admin`DELETE FROM notification_preferences`;
  });

  async function patchTz(user: SeededUser, timezone: unknown) {
    const res = await app.inject({
      method: "PATCH",
      url: "/api/v1/me/notification-preferences",
      headers: writing(user),
      payload: { timezone },
    });
    return { status: res.statusCode, body: res.json() as Record<string, any> };
  }

  /** The digest sweep, exactly as `runDigestJob` runs it. */
  async function dueForDigest(now: Date): Promise<number[]> {
    return notificationsRepo.withSystemData((ctx) =>
      notificationsRepo.usersDueForDigestForJob(ctx, {
        now,
        defaultHourNow: -1,
        defaultHour: 8,
        defaultDigestOn: false,
        fallbackZone: "Europe/Copenhagen",
      }),
    );
  }

  /**
   * Names `Intl` accepts and this deployment's Postgres cannot evaluate under
   * ANY spelling — `AT TIME ZONE` raises on every one of them, and neither
   * they nor what `Intl` canonicalises them to is in `pg_timezone_names`.
   * These are the values that used to be storable and used to take the sweep
   * down. `Asia/Calcutta` is the one real phones still report.
   */
  const REFUSED = ["Asia/Calcutta", "+0530", "-0800", "+05:30", "Mars/Olympus_Mons"];

  it.each(REFUSED)("refuses %s, which this Postgres cannot evaluate", async (zone) => {
    const res = await patchTz(ada, zone);
    expect(res.status).toBe(422);
    expect(res.body.error.fields[0].path).toBe("timezone");

    // The row was not written — a 422 that stored the value would be the bug
    // wearing a status code.
    const rows = await admin`
      SELECT 1 FROM notification_preferences WHERE user_id = ${ada.id}`;
    expect(rows).toHaveLength(0);
  });

  /**
   * Legacy aliases a real device may still report. These are ACCEPTED and come
   * back as the name the database knows, because refusing them would be a 422
   * a client cannot act on — but what LANDS on the column is always a name
   * `pg_timezone_names` contains, which is the whole rule.
   */
  const NORMALISED = [
    "Japan",
    "PRC",
    "ROK",
    "Egypt",
    "Iran",
    "W-SU",
    "Universal",
    "Greenwich",
    "Mexico/BajaSur",
    "europe/copenhagen",
  ];

  it.each(NORMALISED)("accepts %s and stores a name Postgres knows", async (zone) => {
    const res = await patchTz(ada, zone);
    expect(res.status).toBe(200);

    const stored = res.body.data.timezone as string;
    const known = await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM pg_timezone_names WHERE name = ${stored}`;
    expect(Number(known[0]?.n)).toBe(1);

    // …and the sweep can evaluate it, which is the thing that used to break.
    await expect(dueForDigest(new Date("2026-08-20T06:00:00Z"))).resolves.toBeInstanceOf(
      Array,
    );
  });

  it("refuses an offset-style zone, whose SIGN the two consumers disagree about", async () => {
    const res = await patchTz(ada, "+05:30");
    expect(res.status).toBe(422);

    // The disagreement itself, against the real database — so this test still
    // means something if somebody decides to allow the form again.
    const [pgRow] = await admin<{ h: number }[]>`
      SELECT EXTRACT(hour FROM TIMESTAMPTZ '2026-08-20 12:00:00+00' AT TIME ZONE '+05:30')::int AS h`;
    const intlHour = Number(
      new Intl.DateTimeFormat("en-GB", {
        timeZone: "+05:30",
        hour: "numeric",
        hour12: false,
      }).format(new Date("2026-08-20T12:00:00Z")),
    );
    expect(Number(pgRow?.h)).toBe(6); // POSIX: UTC−5:30
    expect(intlHour).toBe(17); // ISO: UTC+5:30
  });

  it("CRITICAL: one member's saved zone cannot stop everybody else's digest", async () => {
    // Ada tries the value her phone reported.
    const attempt = await patchTz(ada, "Asia/Calcutta");
    expect(attempt.status).toBe(422);

    // Bo has a perfectly ordinary row and it is 08:00 on his clock.
    await admin`
      INSERT INTO notification_preferences (user_id, daily_digest, digest_hour, timezone)
      VALUES (${bo.id}, true, 8, 'Europe/Copenhagen')`;

    const due = await dueForDigest(new Date("2026-08-20T06:00:00Z"));
    expect(due).toContain(bo.id);
  });

  it("DEFENCE IN DEPTH: a zone that got in anyway is skipped, not fatal", async () => {
    // Written straight to the column, past the API — a row from before the
    // check existed, or one left by a tzdata downgrade under a running server.
    await admin`
      INSERT INTO notification_preferences (user_id, daily_digest, digest_hour, timezone)
      VALUES (${ada.id}, true, 8, 'Asia/Calcutta')`;
    await admin`
      INSERT INTO notification_preferences (user_id, daily_digest, digest_hour, timezone)
      VALUES (${bo.id}, true, 8, 'Europe/Copenhagen')`;

    const due = await dueForDigest(new Date("2026-08-20T06:00:00Z"));
    expect(due).toContain(bo.id);
  });

  it("the digest fires at the hour the member's OWN clock shows, and quiet hours agree", async () => {
    const saved = await patchTz(ada, "Asia/Kolkata");
    expect(saved.status).toBe(200);
    expect(saved.body.data.timezone).toBe("Asia/Kolkata");

    await admin`
      UPDATE notification_preferences
         SET daily_digest = true, digest_hour = 8
       WHERE user_id = ${ada.id}`;

    // 02:30 UTC is 08:00 in Kolkata.
    const at0800 = new Date("2026-08-20T02:30:00Z");
    expect(localHour(at0800, "Asia/Kolkata")).toBe(8);
    expect(await dueForDigest(at0800)).toContain(ada.id);

    // …and one hour later it is not their hour any more, on either side.
    const at0900 = new Date("2026-08-20T03:30:00Z");
    expect(localHour(at0900, "Asia/Kolkata")).toBe(9);
    expect(await dueForDigest(at0900)).not.toContain(ada.id);
  });

  it("normalises the case a client sends to the name the database canonicalises to", async () => {
    const res = await patchTz(ada, "europe/lisbon");
    expect(res.status).toBe(200);
    expect(res.body.data.timezone).toBe("Europe/Lisbon");
  });
});

// REGRESSION — the bell badge is the badge the bell can clear

/**
 * `GET /me`'s `unreadNotificationCount` must count the SAME set that
 * `GET /notifications` lists and `POST /notifications/read {all:true}` clears.
 * A `directMessage` (1016) is in none of those and has its own badge, so an
 * unscoped count is a number the user is shown and given no way to discharge.
 */
describe("GET /api/v1/me — the notification badge is BELL-scoped", () => {
  beforeEach(clearNotifications);

  async function me(user: SeededUser) {
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/me",
      headers: as(user),
    });
    return { status: res.statusCode, body: res.json() as Record<string, any> };
  }

  it("does not count a DM in the notification badge", async () => {
    await seedNotification({
      userId: ada.id,
      type: NOTIFICATION_TYPES.directMessage,
      actorId: bo.id,
    });

    // The bell cannot list it…
    expect((await bell(ada)).body.data).toHaveLength(0);

    // …and `{all:true}` deliberately does not clear it…
    const cleared = await app.inject({
      method: "POST",
      url: "/api/v1/notifications/read",
      headers: writing(ada),
      payload: { all: true },
    });
    expect(cleared.json().data.okCount).toBe(0);

    // …so it must not be in the badge either.
    const badges = (await me(ada)).body.data.badges;
    expect(badges.unreadNotificationCount).toBe(0);
  });

  /**
   * THE IDENTITY THE BADGE PROMISES (OSO-586): it IS the number of rows
   * `?unreadOnly=true` returns.
   *
   * Two reactions on one comment, two on another, and one uncollapsible row —
   * five notifications, three rows, a badge of three. The rule this replaced
   * would have said five, over a screen showing three lines.
   */
  it("counts ROWS of the list, not raw notifications", async () => {
    for (const postId of [commentA, commentA, commentB, commentB]) {
      await seedNotification({
        userId: ada.id,
        type: NOTIFICATION_TYPES.reaction,
        actorId: bo.id,
        groupId: publicG.id,
        rootPostId: rootPost,
        postId,
      });
    }
    await seedNotification({
      userId: ada.id,
      type: NOTIFICATION_TYPES.membershipApproved,
      actorId: cecilie.id,
      groupId: publicG.id,
    });

    const unreadList = await bell(ada, "?unreadOnly=true");
    expect(unreadList.body.data).toHaveLength(3);
    expect((await me(ada)).body.data.badges.unreadNotificationCount).toBe(3);
  });

  it("still counts what the bell CAN show", async () => {
    await seedNotification({
      userId: ada.id,
      type: NOTIFICATION_TYPES.reply,
      actorId: bo.id,
      rootPostId: rootPost,
      postId: commentA,
    });
    expect((await me(ada)).body.data.badges.unreadNotificationCount).toBe(1);
  });
});

// REGRESSION — the deploy that silences a new event leaves nothing behind

/**
 * OSO-391 ships two one-off statements (drizzle/0030) and no code path can
 * cover them, so they are run here against the tables they run on. Both exist
 * because the same commit CHANGES WHAT ROWS ALREADY IN THE DATABASE MEAN:
 *
 *  · `event_created` becomes a bell type, so every such row ever written — a
 *    type that was never renderable, since `GET /notifications` filters on the
 *    same list — would start counting towards `unreadNotificationCount` on
 *    deploy day. A badge over an empty bell, from nothing that happened.
 *  · `push_override = true` stops meaning "this member asked this group for
 *    push". It is also what the old "Tilpasset" dialog wrote for somebody who
 *    opened it to change e-mail, and an explicit override is read BEFORE the
 *    opt-in rule — so those members would keep getting pushed every new event.
 */
describe("drizzle/0091 — event rows join the bell without a badge jump (OSO-991)", () => {
  it("reads old event rows, but not today's news nor one whose mail is still queued", async () => {
    await clearNotifications();
    const day = 24 * 60 * 60 * 1000;
    const old = new Date(Date.now() - 3 * day).toISOString();
    const stale = await seedNotification({ userId: ada.id, type: NOTIFICATION_TYPES.eventReminder, data: { event_id: 9, event_title: "Sommerfest" }, createdAt: old });
    const queued = await seedNotification({ userId: ada.id, type: NOTIFICATION_TYPES.eventCancelled, data: { event_id: 10, event_title: "Loppemarked" }, createdAt: old });
    await admin`INSERT INTO pending_notification_emails (user_id, notification_id, created_at) VALUES (${ada.id}, ${queued}, ${old})`;
    const fresh = await seedNotification({ userId: ada.id, type: NOTIFICATION_TYPES.eventCancelled, data: { event_id: 11, event_title: "Generalforsamling" } });
    const reply = await seedNotification({ userId: ada.id, type: NOTIFICATION_TYPES.reply, actorId: bo.id, rootPostId: rootPost, postId: commentA, createdAt: old });

    const file = new URL("../drizzle/0091_event_bell_backfill_read.sql", import.meta.url);
    await admin.unsafe(await readFile(file, "utf8"));

    const rows = await admin<{ id: number; read: boolean }[]>`SELECT id, read FROM notifications WHERE user_id = ${ada.id}`;
    const read = new Map(rows.map((r) => [Number(r.id), r.read]));
    expect(read.get(stale)).toBe(true);
    expect(read.get(queued)).toBe(false);
    expect(read.get(fresh)).toBe(false);
    // Not an event type: untouched.
    expect(read.get(reply)).toBe(false);
    await admin`DELETE FROM pending_notification_emails`;
  });
});

describe("drizzle/0030 — the two backfills a silenced event needs", () => {
  async function runBackfill(): Promise<void> {
    const file = new URL("../drizzle/0030_new_event_silent_backfill.sql", import.meta.url);
    for (const statement of (await readFile(file, "utf8")).split("--> statement-breakpoint")) {
      await admin.unsafe(statement);
    }
  }

  async function badge(user: SeededUser): Promise<number> {
    const res = await app.inject({ method: "GET", url: "/api/v1/me", headers: as(user) });
    return (res.json() as Record<string, any>).data.badges.unreadNotificationCount;
  }

  it("discharges the unread event rows nothing was ever able to show", async () => {
    await clearNotifications();
    await seedNotification({
      userId: ada.id,
      type: NOTIFICATION_TYPES.eventCreated,
      actorId: bo.id,
      data: { event_id: 9 },
    });
    await seedNotification({
      userId: ada.id,
      type: NOTIFICATION_TYPES.reply,
      actorId: bo.id,
      rootPostId: rootPost,
      postId: commentA,
    });
    // Deploy day without the backfill: two unread, one of which is news from
    // an unknown date about an event that may be long over.
    expect(await badge(ada)).toBe(2);

    await runBackfill();

    expect(await badge(ada)).toBe(1);
    // Marked read, NOT deleted — the row is still in the bell for anybody who
    // scrolls, it just does not demand attention.
    expect((await bell(ada)).body.data).toHaveLength(2);
  });

  it("clears a push override the dialog wrote, and only that", async () => {
    await admin`DELETE FROM group_notification_overrides`;
    await admin`
      INSERT INTO group_notification_overrides (user_id, group_id, muted, push_override, email_override)
      VALUES (${ada.id}, ${publicG.id}, false, true, false),
             (${bo.id}, ${publicG.id}, false, false, true)`;

    await runBackfill();

    const rows = await admin<
      { userId: number; pushOverride: boolean | null; emailOverride: boolean | null }[]
    >`SELECT user_id AS "userId",
             push_override AS "pushOverride",
             email_override AS "emailOverride"
        FROM group_notification_overrides`;
    const byUser = new Map(rows.map((r) => [Number(r.userId), r]));

    // `true` is indistinguishable from the dialog's seed, and clearing it can
    // only ever mean less push: `null` falls through to the account-wide
    // switch, which is either on already or deliberately off.
    expect(byUser.get(ada.id)?.pushOverride).toBeNull();
    // The other three values are choices somebody made against a default.
    expect(byUser.get(ada.id)?.emailOverride).toBe(false);
    expect(byUser.get(bo.id)?.pushOverride).toBe(false);
    expect(byUser.get(bo.id)?.emailOverride).toBe(true);

    await admin`DELETE FROM group_notification_overrides`;
  });
});

// REGRESSION — an anonymised member is still a person

/**
 * `uniqueActorCount` counts PEOPLE, not resolvable actor ids: the primary
 * counts as one even when its author is now anonymous. The same rule has to
 * apply to the other members, or a three-person thread reports two the moment
 * one of the three uses the five-minute anonymity window.
 */
describe("a collapsed row counts an anonymised member as a person", () => {
  beforeEach(async () => {
    await clearNotifications();
    await admin`UPDATE posts SET is_anonymous = false WHERE id = ${anonPost}`;
  });

  it("keeps uniqueActorCount honest when a NON-primary member is anonymised", async () => {
    // Three replies in Ada's thread, oldest first, all collapsing into one row.
    await seedNotification({
      userId: ada.id,
      type: NOTIFICATION_TYPES.reply,
      actorId: bo.id,
      rootPostId: rootPost,
      postId: anonPost,
      createdAt: "2026-08-20T10:00:00Z",
    });
    await seedNotification({
      userId: ada.id,
      type: NOTIFICATION_TYPES.reply,
      actorId: bo.id,
      rootPostId: rootPost,
      postId: commentA,
      createdAt: "2026-08-20T10:01:00Z",
    });
    await seedNotification({
      userId: ada.id,
      type: NOTIFICATION_TYPES.reply,
      actorId: cecilie.id,
      rootPostId: rootPost,
      postId: commentB,
      createdAt: "2026-08-20T10:02:00Z",
    });

    const before = (await bell(ada)).body.data[0];
    expect(before.notificationCount).toBe(3);
    expect(before.uniqueActorCount).toBe(2); // Bo twice, Cecilie once

    // The OLDEST member's post goes anonymous. Its actor is stripped, and the
    // row is still one more person than the two who are named.
    await admin`UPDATE posts SET is_anonymous = true WHERE id = ${anonPost}`;

    const after = (await bell(ada)).body.data[0];
    expect(after.notificationCount).toBe(3);
    expect(after.uniqueActorCount).toBe(3);
    expect(after.otherActors.map((u: any) => u.name)).toEqual(["Bo Bendtsen"]);
    expect(after.text).toContain("1 anden");
  });

  /**
   * Past `NOTIFICATION_GROUP_MEMBER_LIMIT` the fold sees only the newest
   * members, so a busy post read "Christine, Eva, Winnie og 97 andre" however
   * many reacted. The row is counted over EVERY member instead — and an
   * anonymised member is still its own person there, never merged with a
   * named one by its hidden author.
   */
  it("counts every person in a row bigger than the member cap", async () => {
    const at = (s: number) => new Date(Date.UTC(2026, 7, 20, 9, 0, s)).toISOString();
    // The two OLDEST members fall outside the newest-104 window.
    await seedNotification({
      userId: ada.id, type: NOTIFICATION_TYPES.reply, actorId: stranger.id,
      rootPostId: rootPost, postId: commentA, createdAt: at(0),
    });
    await seedNotification({
      userId: ada.id, type: NOTIFICATION_TYPES.reply, actorId: bo.id,
      rootPostId: rootPost, postId: anonPost, createdAt: at(1),
    });
    await admin`UPDATE posts SET is_anonymous = true WHERE id = ${anonPost}`;
    const newer = NOTIFICATION_GROUP_MEMBER_LIMIT + 1;
    for (let i = 0; i < newer; i += 1) {
      await seedNotification({
        userId: ada.id, type: NOTIFICATION_TYPES.reply,
        actorId: i % 2 === 0 ? bo.id : cecilie.id,
        rootPostId: rootPost, postId: commentB, createdAt: at(2 + i),
      });
    }

    const row = (await bell(ada)).body.data[0];
    expect(row.notificationCount).toBe(newer + 2);
    expect(row.groupedIds).toHaveLength(NOTIFICATION_GROUP_MEMBER_LIMIT);
    // Bo, Cecilie and the stranger by name, and the anonymous reply as a fourth.
    expect(row.uniqueActorCount).toBe(4);
    // Bo (newest) and Cecilie are named; the stranger and the anonymous reply
    // are the rest.
    expect(row.text).toContain("Bo, Cecilie og 2 andre");
  });
});

/**
 * OSO-646 — a collapsed row says everything it stands for, in one sentence,
 * and links to every comment in it (highlighted; the newest scrolled to).
 */
describe("a collapsed reply row names all of its members", () => {
  beforeEach(async () => {
    await clearNotifications();
    await admin`UPDATE posts SET is_anonymous = false WHERE id = ${anonPost}`;
  });

  async function seedThree() {
    const reply = (postId: number, onComment: boolean, at: string) =>
      seedNotification({
        userId: ada.id,
        type: NOTIFICATION_TYPES.reply,
        actorId: bo.id,
        rootPostId: rootPost,
        postId,
        data: { is_reply_to_comment: onComment },
        createdAt: at,
      });
    await reply(anonPost, true, "2026-08-21T10:00:00Z");
    await reply(commentA, true, "2026-08-21T10:01:00Z");
    await reply(commentB, false, "2026-08-21T10:02:00Z");
  }

  it("counts the comments on the post and the replies to the viewer apart", async () => {
    await seedThree();
    const row = (await bell(ada)).body.data[0];
    expect(row.text).toBe("Bo Bendtsen kommenterede dit opslag og svarede på dine kommentarer");
  });

  it("says \"din kommentar\" when only one of them was a reply", async () => {
    for (const [postId, onComment, at] of [
      [commentA, true, "2026-08-21T10:00:00Z"],
      [commentB, false, "2026-08-21T10:01:00Z"],
    ] as const) {
      await seedNotification({
        userId: ada.id,
        type: NOTIFICATION_TYPES.reply,
        actorId: bo.id,
        rootPostId: rootPost,
        postId,
        data: { is_reply_to_comment: onComment },
        createdAt: at,
      });
    }
    const row = (await bell(ada)).body.data[0];
    expect(row.text).toBe("Bo Bendtsen kommenterede dit opslag og svarede på din kommentar");
  });

  it("says \"dine kommentarer\", with no count, when they were all replies", async () => {
    for (const [postId, at] of [[commentA, "2026-08-21T10:00:00Z"], [commentB, "2026-08-21T10:01:00Z"]] as const) {
      await seedNotification({
        userId: ada.id,
        type: NOTIFICATION_TYPES.reply,
        actorId: bo.id,
        rootPostId: rootPost,
        postId,
        data: { is_reply_to_comment: true },
        createdAt: at,
      });
    }
    const row = (await bell(ada)).body.data[0];
    expect(row.text).toBe("Bo Bendtsen svarede på dine kommentarer");
  });

  it("links to every member's comment, newest first", async () => {
    await seedThree();
    const row = (await bell(ada)).body.data[0];
    expect(row.href).toMatch(new RegExp(`#kommentar-${commentB},${commentA},${anonPost}$`));
  });

  it("covers only what is new — already-read members stay out of it", async () => {
    await seedNotification({
      userId: ada.id,
      type: NOTIFICATION_TYPES.reply,
      actorId: bo.id,
      rootPostId: rootPost,
      postId: commentA,
      data: { is_reply_to_comment: true },
      read: true,
      createdAt: "2026-08-21T09:00:00Z",
    });
    for (const [postId, at] of [[anonPost, "2026-08-21T10:00:00Z"], [commentB, "2026-08-21T10:01:00Z"]] as const) {
      await seedNotification({
        userId: ada.id,
        type: NOTIFICATION_TYPES.reply,
        actorId: bo.id,
        rootPostId: rootPost,
        postId,
        createdAt: at,
      });
    }
    const row = (await bell(ada)).body.data[0];
    expect(row.text).toBe("Bo Bendtsen kommenterede dit opslag");
    expect(row.href).toMatch(new RegExp(`#kommentar-${commentB},${anonPost}$`));
  });

  it("reads exactly as before when there is only one", async () => {
    await seedNotification({
      userId: ada.id,
      type: NOTIFICATION_TYPES.reply,
      actorId: bo.id,
      rootPostId: rootPost,
      postId: commentA,
      data: { is_reply_to_comment: true },
    });
    const row = (await bell(ada)).body.data[0];
    expect(row.text).toBe("Bo Bendtsen svarede på din kommentar");
    expect(row.href).toMatch(new RegExp(`#kommentar-${commentA}$`));
  });
});

// REGRESSION — one Idempotency-Key length rule, one place

/**
 * `POST /me/push-subscriptions` accepts the header without requiring it, so it
 * cannot call `requireIdempotencyKey`. It must still enforce the SAME bounds:
 * a key length D13's creating POSTs reject and this one stores is a client
 * that gets 400 on five routes and a replayed 201 on the sixth.
 */
describe("the optional Idempotency-Key uses the shared bounds", () => {
  it("rejects exactly what requireIdempotencyKey rejects", async () => {
    const short = "x".repeat(IDEMPOTENCY_KEY_MIN_LENGTH - 1);
    const long = "x".repeat(IDEMPOTENCY_KEY_MAX_LENGTH + 1);
    const okKey = "x".repeat(IDEMPOTENCY_KEY_MIN_LENGTH);

    const body = {
      kind: "web",
      endpoint: "https://fcm.googleapis.com/fcm/send/bounds",
      keys: { p256dh: "p256dh-value", auth: "auth-value" },
    };

    for (const key of [short, long]) {
      const res = await app.inject({
        method: "POST",
        url: "/api/v1/me/push-subscriptions",
        headers: { ...writing(cecilie), "idempotency-key": key },
        payload: body,
      });
      expect(res.statusCode).toBe(400);
    }

    const accepted = await app.inject({
      method: "POST",
      url: "/api/v1/me/push-subscriptions",
      headers: { ...writing(cecilie), "idempotency-key": okKey },
      payload: body,
    });
    expect(accepted.statusCode).toBe(201);
  });
});

// REGRESSION — a page of the bell costs the PAGE, not the collapse

/**
 * A collapsed row names up to `NOTIFICATION_GROUP_MEMBER_LIMIT` members, so
 * `?limit=100` describes a page of a hundred rows and used to READ ten
 * thousand — as full notification rows joined to `users` and `posts`, followed
 * by an up-to-ten-thousand-id `IN` list of user summaries — to render a
 * hundred sentences and two hundred faces. On a response that advertises
 * `pollAfterMs: 5000`, and `?ifChanged=` cannot save any of it, because the
 * token is the hash of the document the reads produce.
 *
 * The wire is unchanged; only what is fetched to build it is. This test is
 * white-box on purpose: the defect is invisible in the response body, which is
 * exactly why it shipped.
 */
describe("the cost of one page of the bell", () => {
  beforeEach(clearNotifications);

  it("reads full rows for the PRIMARIES and one column for everybody else", async () => {
    const actors = [bo.id, cecilie.id, stranger.id];
    let tick = 0;
    for (const postId of [commentA, commentB, anonPost]) {
      for (let i = 0; i < 12; i += 1) {
        tick += 1;
        await seedNotification({
          userId: ada.id,
          type: NOTIFICATION_TYPES.reaction,
          actorId: actors[i % actors.length] ?? bo.id,
          rootPostId: rootPost,
          postId,
          data: { reaction: "heart" },
          createdAt: new Date(Date.UTC(2026, 7, 20, 10, 0, tick)).toISOString(),
        });
      }
    }

    const fullRows = vi.spyOn(notificationsRepo, "notificationsByIds");
    const memberActors = vi.spyOn(notificationsRepo, "notificationMemberActorsByIds");
    const summaries = vi.spyOn(usersRepo, "userSummariesByIds");

    try {
      const { status, body } = await bell(ada);
      expect(status).toBe(200);

      // Three collapsed rows over thirty-six notifications, unchanged.
      expect(body.data).toHaveLength(3);
      expect(body.data.map((r: any) => r.notificationCount)).toEqual([12, 12, 12]);
      expect(body.data[0].groupedIds).toHaveLength(12);
      expect(body.data[0].uniqueActorCount).toBe(3);

      // The wide read is the three primaries, not the thirty-six members.
      expect(fullRows).toHaveBeenCalledTimes(1);
      expect(fullRows.mock.calls[0]?.[1]).toHaveLength(3);

      // All thirty-six are read a few scalars wide.
      expect(memberActors).toHaveBeenCalledTimes(1);
      expect(memberActors.mock.calls[0]?.[1]).toHaveLength(36);

      // And names are looked up for the actors that can be RENDERED — the
      // three primaries plus the head of each row's other-actor list — never
      // for one id per member.
      expect(summaries).toHaveBeenCalledTimes(1);
      const asked = summaries.mock.calls[0]?.[1] ?? [];
      expect(asked.length).toBeLessThanOrEqual(3 + 3 * 8);
      expect(new Set(asked)).toEqual(new Set(actors));
    } finally {
      fullRows.mockRestore();
      memberActors.mockRestore();
      summaries.mockRestore();
    }
  });
});
