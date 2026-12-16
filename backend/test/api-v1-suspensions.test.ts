import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildServer } from "../src/server.ts";
import { NOTIFICATION_TYPES } from "../src/modules/notifications/types.ts";
import { runExpireTempBansJob } from "../src/modules/notifications/jobs.ts";
import { formatSuspensionEnd } from "../src/modules/groups/suspension.ts";
import {
  admin,
  closeFactories,
  createGroup,
  createMembership,
  createPost,
  createUser,
  joinAs,
  uniq,
  type SeededGroup,
  type SeededUser,
} from "./factories.ts";
import { signIn } from "./groups-factories.ts";

/**
 * OSO-1105 — A SUSPENDED MEMBER IS STILL A MEMBER.
 *
 * A suspension used to be a ban with an end date, so the member lost the
 * group from their side menu and the member list, lost sight of a private
 * group's posts, and was told "Du skal være medlem af gruppen". Now the row
 * stays `active` and the suspension withdraws taking part — nothing else.
 *
 * The group is PRIVATE on purpose: that is where "treated as a non-member"
 * cost the most, because a non-member reads nothing in it.
 */

let app: FastifyInstance;
let owner: SeededUser;
let moderator: SeededUser;
let member: SeededUser;
let victim: SeededUser;
let group: SeededGroup;
let postId: number;

const cookies: Record<string, string> = {};
const CLIENT = { "x-theta-client": "theta-test/1.0" };

beforeAll(async () => {
  app = await buildServer();
  await app.ready();

  owner = await createUser({ name: "Ejer" });
  moderator = await createUser({ name: "Moderator" });
  member = await createUser({ name: "Medlem" });
  victim = await createUser({ name: "Offer" });
  for (const [name, user] of Object.entries({ owner, moderator, member, victim })) {
    cookies[name] = await signIn(user.id);
  }

  group = await createGroup({ privacyLevel: "private_group", slug: uniq("fugl") });
  await createMembership(owner.id, group.id, { role: "admin" });
  await createMembership(moderator.id, group.id, { role: "moderator" });
  await createMembership(member.id, group.id);
  await createMembership(victim.id, group.id);
  await admin`UPDATE memberships SET joined_at = now() - interval '1 day' WHERE group_id = ${group.id}`;
  postId = await createPost({ groupId: group.id, authorId: member.id, bodyRaw: "Dagens fugl" });
});

beforeEach(async () => {
  await admin`
    INSERT INTO memberships (user_id, group_id, role, status, joined_at)
    VALUES (${victim.id}, ${group.id}, 'member', 'active', now() - interval '1 day')
    ON CONFLICT (user_id, group_id) DO UPDATE
      SET status = 'active', role = 'member', banned_until = NULL, ban_reason = NULL,
          suspended_until = NULL, suspension_reason = NULL`;
  await admin`DELETE FROM notifications WHERE user_id = ${victim.id}`;
});

afterAll(async () => {
  await app.close();
  await closeFactories();
});

function get(url: string, who: string) {
  return app.inject({ method: "GET", url, headers: { cookie: cookies[who]! } });
}

function write(
  method: "POST" | "PUT" | "PATCH" | "DELETE",
  url: string,
  who: string,
  body?: unknown,
  extra: Record<string, string> = {},
) {
  return app.inject({
    method,
    url,
    headers: { ...CLIENT, cookie: cookies[who]!, ...extra },
    ...(body === undefined ? {} : { payload: body as object }),
  });
}

function suspend(who: string, target: SeededUser, untilDays = 3) {
  return write("POST", `/api/v1/groups/${group.id}/members/${target.id}/ban`, who, {
    reason: "Gentagne personangreb",
    untilDays,
  });
}

async function rowOf(userId: number) {
  const rows = await admin<
    {
      status: string;
      banned_until: Date | null;
      suspended_until: Date | null;
      suspension_reason: string | null;
    }[]
  >`SELECT status, banned_until, suspended_until, suspension_reason
      FROM memberships WHERE group_id = ${group.id} AND user_id = ${userId}`;
  return rows[0] ?? null;
}

async function notificationTypes(userId: number): Promise<number[]> {
  const rows = await admin<{ notification_type: number }[]>`
    SELECT notification_type FROM notifications WHERE user_id = ${userId}`;
  return rows.map((r) => Number(r.notification_type)).sort();
}

const errorCode = (res: { json: <T>() => T }) => res.json<{ error: { code: string } }>().error.code;

describe("suspending a member", () => {
  it("keeps them ACTIVE, records the end and the reason, and tells them", async () => {
    const res = await suspend("moderator", victim);
    expect(res.statusCode).toBe(200);
    const data = res.json<{ data: { status: string; suspendedUntil: string | null } }>().data;
    expect(data.status).toBe("active");
    expect(data.suspendedUntil).not.toBeNull();

    const row = (await rowOf(victim.id))!;
    expect(row.status).toBe("active");
    expect(row.banned_until).toBeNull();
    expect(row.suspension_reason).toBe("Gentagne personangreb");
    const days = (row.suspended_until!.getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(2.9);
    expect(days).toBeLessThan(3.1);

    expect(await notificationTypes(victim.id)).toEqual([NOTIFICATION_TYPES.membershipSuspended]);
    const bell = await get("/api/v1/notifications", "victim");
    const item = bell.json<{ data: { notificationType: string; text: string; href: string }[] }>().data[0]!;
    expect(item.notificationType).toBe("membership_suspended");
    expect(item.text).toContain("Begrundelse: Gentagne personangreb");
    expect(item.href).toBe(`/grupper/${group.id}`);
  });

  it("shows the group's picture in the bell, never the moderator's (OSO-1152)", async () => {
    const rows = await admin<{ id: number }[]>`
      INSERT INTO uploads (user_id, sha1, original_filename, url, extension, filesize)
      VALUES (${owner.id}, ${uniq("sha")}, 'forside.png', '/uploads/forside.png', 'png', 4242)
      RETURNING id`;
    const cover = Number(rows[0]!.id);
    await admin`UPDATE groups SET cover_image_id = ${cover} WHERE id = ${group.id}`;
    try {
      expect((await suspend("moderator", victim)).statusCode).toBe(200);
      const item = (await get("/api/v1/notifications", "victim")).json<{
        data: { actor: unknown; otherActors: unknown[]; group: { id: number } | null; groupCoverImageUrl: string | null }[];
      }>().data[0]!;
      expect(item.actor).toBeNull();
      expect(item.otherActors).toEqual([]);
      expect(item.group?.id).toBe(group.id);
      // A group cover is public tier, so the URL is unsigned.
      expect(item.groupCoverImageUrl).toBe(`/api/v1/media/${cover}/sq192`);

      await admin`UPDATE groups SET cover_image_id = NULL WHERE id = ${group.id}`;
      const bare = (await get("/api/v1/notifications", "victim")).json<{
        data: { groupCoverImageUrl: string | null }[];
      }>().data[0]!;
      expect(bare.groupCoverImageUrl).toBeNull();
    } finally {
      await admin`UPDATE groups SET cover_image_id = NULL WHERE id = ${group.id}`;
    }
  });

  it("refuses a moderator with 422 — change the role first", async () => {
    const res = await suspend("owner", moderator);
    expect(res.statusCode).toBe(422);
    expect(res.json<{ error: { message: string } }>().error.message).toContain("Fjern rollen");
    expect((await rowOf(moderator.id))!.suspended_until).toBeNull();
  });

  it("refuses somebody who is not an active member with 422", async () => {
    await admin`UPDATE memberships SET status = 'pending' WHERE group_id = ${group.id} AND user_id = ${victim.id}`;
    expect((await suspend("owner", victim)).statusCode).toBe(422);
  });

  it("advertises it in `can`, to the people who may do it", async () => {
    const list = await get(`/api/v1/groups/${group.id}/members`, "moderator");
    const rows = list.json<{ data: { user: { id: number }; can: { suspend: boolean } }[] }>().data;
    expect(rows.find((r) => r.user.id === victim.id)?.can.suspend).toBe(true);
    expect(rows.find((r) => r.user.id === owner.id)?.can.suspend).toBe(false);
  });
});

describe("a suspended member", () => {
  beforeEach(async () => {
    expect((await suspend("moderator", victim)).statusCode).toBe(200);
  });

  it("still reads the private group, and is told until when — but may not take part", async () => {
    const res = await get(`/api/v1/groups/${group.id}`, "victim");
    expect(res.statusCode).toBe(200);
    const g = res.json<{
      data: {
        viewerMembership: { status: string; suspendedUntil: string | null; suspensionReason: string | null };
        can: Record<string, boolean>;
      };
    }>().data;
    expect(g.viewerMembership.status).toBe("active");
    expect(g.viewerMembership.suspendedUntil).not.toBeNull();
    expect(g.viewerMembership.suspensionReason).toBe("Gentagne personangreb");
    expect(g.can).toMatchObject({
      readContent: true,
      leave: true,
      createPost: false,
      comment: false,
      react: false,
    });

    const feed = await get(`/api/v1/groups/${group.id}/posts`, "victim");
    expect(feed.statusCode).toBe(200);
    const card = feed
      .json<{ data: { id: number; can: { comment: boolean; react: boolean; flag: boolean } }[] }>()
      .data.find((p) => p.id === postId);
    expect(card?.can).toMatchObject({ comment: false, react: false, flag: true });
  });

  it("keeps the group in their side menu", async () => {
    const mine = await get("/api/v1/groups?member=me", "victim");
    expect(mine.json<{ data: { id: number }[] }>().data.map((g) => g.id)).toContain(group.id);
  });

  it("is in the member list — marked for moderators, unmarked for everybody else", async () => {
    type Row = { user: { id: number }; suspendedUntil: string | null };
    const asMember = (await get(`/api/v1/groups/${group.id}/members`, "member")).json<{ data: Row[] }>().data;
    const asModerator = (await get(`/api/v1/groups/${group.id}/members`, "moderator")).json<{ data: Row[] }>().data;
    expect(asMember.find((r) => r.user.id === victim.id)).toMatchObject({ suspendedUntil: null });
    expect(asModerator.find((r) => r.user.id === victim.id)?.suspendedUntil).not.toBeNull();
  });

  it("is refused a post, a comment and a reaction, told until when — not to become a member", async () => {
    const post = await write(
      "POST",
      `/api/v1/groups/${group.id}/posts`,
      "victim",
      { bodyMarkdown: "Hej" },
      { "idempotency-key": `k-${Date.now()}` },
    );
    const comment = await write("POST", `/api/v1/posts/${postId}/comments`, "victim", { bodyMarkdown: "Hej" });
    const reaction = await write("PUT", `/api/v1/posts/${postId}/reaction`, "victim", { emoji: "👍" });
    for (const res of [post, comment, reaction]) {
      expect(res.statusCode).toBe(403);
      expect(errorCode(res)).toBe("forbidden");
      expect(res.json<{ error: { message: string } }>().error.message).toMatch(/indtil \d+\./);
    }
  });

  it("may still report a post", async () => {
    const res = await write("POST", `/api/v1/posts/${postId}/flags`, "victim", { reason: "spam" }, {
      "idempotency-key": `flag-${Date.now()}`,
    });
    expect(res.statusCode).toBe(201);
  });

  it("may not rewrite an old post of their own, and is told so in `can.edit`", async () => {
    const own = await createPost({ groupId: group.id, authorId: victim.id, bodyRaw: "Før" });
    const res = await write("PATCH", `/api/v1/posts/${own}`, "victim", { bodyMarkdown: "Efter" });
    expect(res.statusCode).toBe(403);
    expect(errorCode(res)).toBe("forbidden");
    const card = (await get(`/api/v1/posts/${own}`, "victim")).json<{ data: { can: { edit: boolean; delete: boolean } } }>().data;
    expect(card.can).toMatchObject({ edit: false, delete: true });
  });

  it("may still take back their own reaction", async () => {
    const res = await write("DELETE", `/api/v1/posts/${postId}/reaction`, "victim");
    expect(res.statusCode).toBe(200);
  });

  it("takes part again the second it ends — before the sweep has run", async () => {
    await admin`
      UPDATE memberships SET suspended_until = now() - interval '1 minute'
       WHERE group_id = ${group.id} AND user_id = ${victim.id}`;
    const comment = await write("POST", `/api/v1/posts/${postId}/comments`, "victim", { bodyMarkdown: "Tilbage" });
    expect(comment.statusCode).toBe(201);
  });

  it("is cleared and told by the sweep once it has run out", async () => {
    await admin`
      UPDATE memberships SET suspended_until = now() - interval '1 minute'
       WHERE group_id = ${group.id} AND user_id = ${victim.id}`;
    const result = await runExpireTempBansJob();
    expect(result.ended).toBeGreaterThanOrEqual(1);
    expect((await rowOf(victim.id))!).toMatchObject({ status: "active", suspended_until: null, suspension_reason: null });
    expect(await notificationTypes(victim.id)).toEqual([
      NOTIFICATION_TYPES.membershipSuspended,
      NOTIFICATION_TYPES.membershipSuspensionEnded,
    ]);
  });

  it("cannot be promoted while suspended (422)", async () => {
    const res = await write("PATCH", `/api/v1/groups/${group.id}/members/${victim.id}`, "owner", {
      role: "moderator",
    });
    expect(res.statusCode).toBe(422);
  });
});

describe("DELETE /groups/{ref}/members/{userId}/suspension", () => {
  it("lifts it early, and tells the member", async () => {
    await suspend("owner", victim);
    const res = await write("DELETE", `/api/v1/groups/${group.id}/members/${victim.id}/suspension`, "moderator");
    expect(res.statusCode).toBe(204);
    expect((await rowOf(victim.id))!.suspended_until).toBeNull();
    expect(await notificationTypes(victim.id)).toEqual([
      NOTIFICATION_TYPES.membershipSuspended,
      NOTIFICATION_TYPES.membershipSuspensionEnded,
    ]);
    const comment = await write("POST", `/api/v1/posts/${postId}/comments`, "victim", { bodyMarkdown: "Tak" });
    expect(comment.statusCode).toBe(201);
  });

  it("is 409 when there is nothing to lift, and 403 for a plain member", async () => {
    const none = await write("DELETE", `/api/v1/groups/${group.id}/members/${victim.id}/suspension`, "owner");
    expect(none.statusCode).toBe(409);
    await suspend("owner", victim);
    const plain = await write("DELETE", `/api/v1/groups/${group.id}/members/${victim.id}/suspension`, "member");
    expect(plain.statusCode).toBe(403);
  });
});

describe("leaving", () => {
  it("while suspended keeps the suspension: no rejoining until it ends", async () => {
    await suspend("owner", victim);
    expect((await write("DELETE", `/api/v1/groups/${group.id}/membership`, "victim")).statusCode).toBe(204);

    const row = (await rowOf(victim.id))!;
    expect(row.status).toBe("banned");
    expect(row.banned_until).not.toBeNull();
    expect((await get("/api/v1/groups?member=me", "victim")).json<{ data: { id: number }[] }>().data.map((g) => g.id))
      .not.toContain(group.id);

    const rejoin = await write("PUT", `/api/v1/groups/${group.id}/membership`, "victim", {});
    expect(rejoin.statusCode).toBe(403);
    expect(rejoin.json<{ error: { message: string } }>().error.message).toContain("Du kan blive medlem igen");
  });

  it("after it ends, the row goes and they join like anybody who left — through approval", async () => {
    await suspend("owner", victim);
    await write("DELETE", `/api/v1/groups/${group.id}/membership`, "victim");
    await admin`
      UPDATE memberships SET suspended_until = now() - interval '1 minute', banned_until = now() - interval '1 minute'
       WHERE group_id = ${group.id} AND user_id = ${victim.id}`;

    const rejoin = await write("PUT", `/api/v1/groups/${group.id}/membership`, "victim", {});
    expect(rejoin.statusCode).toBe(201);
    // A private group: back in the queue, not straight back in.
    expect(rejoin.json<{ data: { status: string } }>().data.status).toBe("pending");
  });

  it("the sweep deletes a departed member's row rather than restoring it", async () => {
    await suspend("owner", victim);
    await write("DELETE", `/api/v1/groups/${group.id}/membership`, "victim");
    await admin`
      UPDATE memberships SET suspended_until = now() - interval '1 minute', banned_until = now() - interval '1 minute'
       WHERE group_id = ${group.id} AND user_id = ${victim.id}`;
    const result = await runExpireTempBansJob();
    expect(result.released).toBeGreaterThanOrEqual(1);
    expect(await rowOf(victim.id)).toBeNull();
  });

  it("a moderator lifting it on a departed member's row frees them to join now", async () => {
    await suspend("owner", victim);
    await write("DELETE", `/api/v1/groups/${group.id}/membership`, "victim");
    const res = await write("DELETE", `/api/v1/groups/${group.id}/members/${victim.id}/suspension`, "owner");
    expect(res.statusCode).toBe(204);
    expect(await rowOf(victim.id)).toBeNull();
    expect(await notificationTypes(victim.id)).toContain(NOTIFICATION_TYPES.membershipSuspensionEnded);
  });

  it("is refused to a BANNED member — deleting the row was a way back in", async () => {
    await admin`UPDATE memberships SET status = 'banned' WHERE group_id = ${group.id} AND user_id = ${victim.id}`;
    expect((await write("DELETE", `/api/v1/groups/${group.id}/membership`, "victim")).statusCode).toBe(403);
    expect((await rowOf(victim.id))!.status).toBe("banned");
  });
});

describe("a stronger sanction replaces the suspension", () => {
  it("a permanent ban clears it", async () => {
    await suspend("owner", victim);
    await write("POST", `/api/v1/groups/${group.id}/members/${victim.id}/ban`, "owner", { reason: "Nu er det nok" });
    expect((await rowOf(victim.id))!).toMatchObject({ status: "banned", suspended_until: null, banned_until: null });
  });
});

describe("the paths beside the feed", () => {
  beforeEach(async () => {
    expect((await suspend("owner", victim)).statusCode).toBe(200);
  });

  it("an event of the group: may not discuss or react there, and still signs up", async () => {
    const created = await write(
      "POST",
      "/api/v1/events",
      "owner",
      { title: "Fugletur", startsAt: new Date(Date.now() + 7 * 86_400_000).toISOString(), groupIds: [group.id] },
      { "idempotency-key": `ev-${Date.now()}` },
    );
    expect(created.statusCode).toBe(201);
    const eventId = created.json<{ data: { id: number } }>().data.id;

    const ev = (await get(`/api/v1/events/${eventId}`, "victim")).json<{ data: { can: { comment: boolean; rsvp: boolean } } }>().data;
    expect(ev.can).toMatchObject({ comment: false, rsvp: true });

    const comment = await write("POST", `/api/v1/events/${eventId}/posts`, "victim", { bodyMarkdown: "Jeg kommer" }, {
      "idempotency-key": `evp-${Date.now()}`,
    });
    expect(comment.statusCode).toBe(403);
    expect(comment.json<{ error: { message: string } }>().error.message).toContain("suspenderet");

    const rsvp = await write("PUT", `/api/v1/events/${eventId}/rsvp`, "victim", { status: "going" });
    expect(rsvp.statusCode).toBe(200);

    // A discussion post somebody else wrote: no reaction from the suspended member.
    const other = await write("POST", `/api/v1/events/${eventId}/posts`, "member", { bodyMarkdown: "Medbring kikkert" }, {
      "idempotency-key": `evp2-${Date.now()}`,
    });
    expect(other.statusCode).toBe(201);
    const otherId = other.json<{ data: { id: number } }>().data.id;
    const react = await write("PUT", `/api/v1/posts/${otherId}/reaction`, "victim", { emoji: "👍" });
    expect(react.statusCode).toBe(403);
  });

  it("may not create an event in the group", async () => {
    const res = await write(
      "POST",
      "/api/v1/events",
      "victim",
      { title: "Min tur", startsAt: new Date(Date.now() + 7 * 86_400_000).toISOString(), groupIds: [group.id] },
      { "idempotency-key": `ev2-${Date.now()}` },
    );
    expect(res.statusCode).toBe(403);
    expect(res.json<{ error: { message: string } }>().error.message).toContain("suspenderet");
  });

  it("suspended in two of the named groups: is told about the first one named", async () => {
    const others = [await createGroup({ slug: uniq("ugle") }), await createGroup({ slug: uniq("spurv") })];
    for (const [i, g] of others.entries()) {
      await createMembership(victim.id, g.id);
      // Months apart: "5. december" is also the tail of "15. december".
      await admin`
        UPDATE memberships
           SET suspended_until = now() + ${`${10 + i * 100} days`}::interval, suspension_reason = 'x'
         WHERE user_id = ${victim.id} AND group_id = ${g.id}`;
    }
    const until = async (groupId: number) =>
      (await admin<{ suspended_until: Date }[]>`
        SELECT suspended_until FROM memberships WHERE user_id = ${victim.id} AND group_id = ${groupId}`)[0]!
        .suspended_until;

    // Both orders: whichever way the database returns the rows, one of them disagrees with it.
    for (const [n, ids] of [[others[0]!.id, others[1]!.id], [others[1]!.id, others[0]!.id]].entries()) {
      const res = await write(
        "POST",
        "/api/v1/events",
        "victim",
        { title: "Min tur", startsAt: new Date(Date.now() + 7 * 86_400_000).toISOString(), groupIds: ids },
        { "idempotency-key": `ev3-${n}-${Date.now()}` },
      );
      expect(res.statusCode).toBe(403);
      expect(res.json<{ error: { message: string } }>().error.message).toContain(
        formatSuspensionEnd(await until(ids[0]!)),
      );
    }
  });

  it("the group's own chat: may join, reads, and is not offered or allowed a reply", async () => {
    const chat = await write("PUT", `/api/v1/groups/${group.id}/chat`, "owner");
    expect(chat.statusCode).toBe(200);
    const conversationId = chat.json<{ data: { conversationId: number } }>().data.conversationId;
    // Seats are opt-in (drizzle/0193), and a suspended member may still join.
    await joinAs(victim, conversationId);

    const conv = await get(`/api/v1/conversations/${conversationId}`, "victim");
    expect(conv.statusCode).toBe(200);
    expect(conv.json<{ data: { can: { reply: boolean } } }>().data.can.reply).toBe(false);

    const send = await write(
      "POST",
      `/api/v1/conversations/${conversationId}/messages`,
      "victim",
      { bodyMarkdown: "Hej" },
      { "idempotency-key": `msg-${Date.now()}` },
    );
    expect(send.statusCode).toBe(403);
  });
});
