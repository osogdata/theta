import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { buildServer } from "../src/server.ts";
import { withViewer } from "../src/db/rls.ts";
import { groupFollowsRepo, withData } from "../src/data/index.ts";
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
 * FØLG — OSO-1524. A public group's posts in the follower's home feed, and
 * nothing else: no notifications, no writing, not its sub-groups, nobody can
 * see who follows. Joining ends it; the group closing removes it.
 */

let app: FastifyInstance;
let groupAdmin: SeededUser;
let member: SeededUser;
let follower: SeededUser;
const cookies: Record<number, string> = {};
const CLIENT = { "x-theta-client": "theta-test/1.0" };

beforeAll(async () => {
  app = await buildServer();
  await app.ready();
  groupAdmin = await createUser({ name: "Gruppe Admin" });
  member = await createUser({ name: "Medlem Mads" });
  follower = await createUser({ name: "Journalist Julie" });
  for (const u of [groupAdmin, member, follower]) cookies[u.id] = await signIn(u.id);
});

afterAll(async () => {
  await app.close();
  await closeFactories();
});

function req(method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", url: string, who: SeededUser | null, body?: unknown) {
  return app.inject({
    method,
    url: `/api/v1${url}`,
    headers: { ...CLIENT, ...(who ? { cookie: cookies[who.id]! } : {}) },
    ...(body === undefined ? {} : { payload: body as object }),
  });
}

const dataOf = (res: { body: string }) => JSON.parse(res.body).data;

async function publicGroup(): Promise<SeededGroup> {
  const g = await createGroup({ privacyLevel: "public_group", slug: uniq("offentlig") });
  await createMembership(groupAdmin.id, g.id, { role: "admin" });
  await createMembership(member.id, g.id);
  return g;
}

async function feedIds(who: SeededUser): Promise<number[]> {
  const res = await req("GET", "/feed?limit=50", who);
  expect(res.statusCode).toBe(200);
  return dataOf(res).map((e: { post: { id: number } }) => e.post.id);
}

describe("following", () => {
  it("refuses somebody signed out", async () => {
    const g = await publicGroup();
    expect((await req("PUT", `/groups/${g.id}/follow`, null)).statusCode).toBe(401);
  });

  it("follows and unfollows a public group, shown only to the follower", async () => {
    const g = await publicGroup();
    expect((await req("PUT", `/groups/${g.id}/follow`, follower)).statusCode).toBe(204);
    // Idempotent.
    expect((await req("PUT", `/groups/${g.id}/follow`, follower)).statusCode).toBe(204);
    expect(dataOf(await req("GET", `/groups/${g.id}`, follower)).isFollowing).toBe(true);
    // It is not a membership.
    expect(dataOf(await req("GET", `/groups/${g.id}`, follower)).viewerMembership).toBeNull();
    const listed = dataOf(await req("GET", "/groups?member=following", follower));
    expect(listed.map((x: { id: number }) => x.id)).toContain(g.id);
    expect(dataOf(await req("GET", "/groups?member=me", follower)).map((x: { id: number }) => x.id)).not.toContain(g.id);

    expect((await req("DELETE", `/groups/${g.id}/follow`, follower)).statusCode).toBe(204);
    expect(dataOf(await req("GET", `/groups/${g.id}`, follower)).isFollowing).toBe(false);
  });

  it("refuses a private group (it cannot be read) and a members-only sub-group", async () => {
    const priv = await createGroup({ privacyLevel: "private_group", slug: uniq("privat") });
    expect((await req("PUT", `/groups/${priv.id}/follow`, follower)).statusCode).toBe(404);

    const parent = await publicGroup();
    await createMembership(follower.id, parent.id);
    const sub = await createGroup({ privacyLevel: "public_group", slug: uniq("kun"), parentId: parent.id, audience: "members_only" });
    expect((await req("PUT", `/groups/${sub.id}/follow`, follower)).statusCode).toBe(422);
  });

  it("refuses a member, who already gets everything", async () => {
    const g = await publicGroup();
    expect((await req("PUT", `/groups/${g.id}/follow`, member)).statusCode).toBe(409);
  });
});

describe("the home feed", () => {
  it("carries the followed group's posts, not its sub-groups', and stops when unfollowed", async () => {
    const g = await publicGroup();
    const sub = await createGroup({ privacyLevel: "public_group", slug: uniq("under"), parentId: g.id });
    const inGroup = await createPost({ groupId: g.id, authorId: member.id, bodyRaw: "Fra gruppen" });
    const inSub = await createPost({ groupId: sub.id, authorId: groupAdmin.id, bodyRaw: "Fra undergruppen" });

    expect(await feedIds(follower)).not.toContain(inGroup);
    await req("PUT", `/groups/${g.id}/follow`, follower);
    const ids = await feedIds(follower);
    expect(ids).toContain(inGroup);
    expect(ids).not.toContain(inSub);

    await req("DELETE", `/groups/${g.id}/follow`, follower);
    expect(await feedIds(follower)).not.toContain(inGroup);
  });

  it("gives a follower nothing to write with: no comment, reaction or post", async () => {
    const g = await publicGroup();
    const postId = await createPost({ groupId: g.id, authorId: member.id, bodyRaw: "Læs med" });
    await req("PUT", `/groups/${g.id}/follow`, follower);
    const card = dataOf(await req("GET", "/feed?limit=50", follower)).find((e: { post: { id: number } }) => e.post.id === postId)?.post;
    expect(card.can).toMatchObject({ comment: false, react: false });
    expect(dataOf(await req("GET", `/groups/${g.id}`, follower)).can).toMatchObject({ createPost: false, comment: false, react: false });
  });
});

describe("no notifications of any kind", () => {
  it("tells a member who asked for new posts, and never the follower", async () => {
    const g = await publicGroup();
    await admin`INSERT INTO group_notification_overrides (user_id, group_id, posts_override) VALUES (${member.id}, ${g.id}, true)`;
    await req("PUT", `/groups/${g.id}/follow`, follower);
    const res = await app.inject({
      method: "POST",
      url: `/api/v1/groups/${g.id}/posts`,
      headers: { ...CLIENT, cookie: cookies[groupAdmin.id]!, "idempotency-key": uniq("k") },
      payload: { bodyMarkdown: "Nyt fra gruppen" },
    });
    expect(res.statusCode).toBe(201);

    const count = async (who: SeededUser) =>
      (await admin<{ n: number }[]>`SELECT count(*)::int AS n FROM notifications WHERE user_id = ${who.id} AND group_id = ${g.id}`)[0]?.n;
    expect(await count(member)).toBe(1);
    expect(await count(follower)).toBe(0);
  });
});

describe("unread under Følger", () => {
  it("counts the follower's own unread from the follow, and a visit clears it", async () => {
    const g = await publicGroup();
    await req("PUT", `/groups/${g.id}/follow`, follower);
    await admin`UPDATE group_follows SET created_at = now() - interval '1 hour' WHERE group_id = ${g.id}`;
    await createPost({ groupId: g.id, authorId: member.id, bodyRaw: "Ulæst" });
    expect(dataOf(await req("GET", `/groups/${g.id}`, follower)).unreadCount).toBe(1);

    expect((await req("PATCH", `/groups/${g.id}/follow`, follower, { hasVisited: true })).statusCode).toBe(204);
    expect(dataOf(await req("GET", `/groups/${g.id}`, follower)).unreadCount).toBe(0);
    // No follow, nothing to stamp.
    expect((await req("PATCH", `/groups/${g.id}/follow`, member, { hasVisited: true })).statusCode).toBe(404);
  });
});

describe("a follow ends", () => {
  it("when the follower joins, and does not come back when they leave", async () => {
    const g = await publicGroup();
    await req("PUT", `/groups/${g.id}/follow`, follower);
    expect((await req("PUT", `/groups/${g.id}/membership`, follower, {})).statusCode).toBeLessThan(300);
    expect(dataOf(await req("GET", `/groups/${g.id}`, follower)).isFollowing).toBe(false);
    expect((await req("DELETE", `/groups/${g.id}/membership`, follower)).statusCode).toBe(204);
    expect(dataOf(await req("GET", `/groups/${g.id}`, follower)).isFollowing).toBe(false);
  });

  it("for everybody, silently, when the group turns private", async () => {
    const g = await publicGroup();
    await req("PUT", `/groups/${g.id}/follow`, follower);
    const res = await req("PATCH", `/groups/${g.id}`, groupAdmin, { privacyLevel: "private_group" });
    expect(res.statusCode).toBe(200);
    const [row] = await admin<{ n: number }[]>`SELECT count(*)::int AS n FROM group_follows WHERE group_id = ${g.id}`;
    expect(row?.n).toBe(0);
    const [notes] = await admin<{ n: number }[]>`SELECT count(*)::int AS n FROM notifications WHERE user_id = ${follower.id} AND group_id = ${g.id}`;
    expect(notes?.n).toBe(0);
  });
});

// Review round 1: the rule is in the write itself, so a check that went stale between the
// route's access read and the insert (a join, a privacy change) still writes nothing.
describe("the follow write carries its own rule", () => {
  it("writes nothing for a member or a group that is no longer public, whatever was checked before", async () => {
    const g = await publicGroup();
    const asMember = await withData({ id: member.id, isStaff: false }, (ctx) => groupFollowsRepo.follow(ctx, g.id, member.id));
    expect(asMember).toBe("member");
    await admin`UPDATE groups SET privacy_level = 'private_group' WHERE id = ${g.id}`;
    const closed = await withData({ id: follower.id, isStaff: false }, (ctx) => groupFollowsRepo.follow(ctx, g.id, follower.id));
    expect(closed).toBe("notPublic");
    const [row] = await admin<{ n: number }[]>`SELECT count(*)::int AS n FROM group_follows WHERE group_id = ${g.id}`;
    expect(row?.n).toBe(0);
  });
});

// Review round 2: a row a race left behind is invisible to every read.
describe("a stale follow", () => {
  it("of a member, or of a group no longer public, is no follow anywhere", async () => {
    const g = await publicGroup();
    // As if a join had committed while the follow was being written.
    await admin`INSERT INTO group_follows (user_id, group_id) VALUES (${member.id}, ${g.id})`;
    expect(dataOf(await req("GET", `/groups/${g.id}`, member)).isFollowing).toBe(false);
    expect(dataOf(await req("GET", "/groups?member=following", member)).map((x: { id: number }) => x.id)).not.toContain(g.id);

    const closed = await createGroup({ privacyLevel: "private_group", slug: uniq("stale") });
    await admin`INSERT INTO group_follows (user_id, group_id) VALUES (${follower.id}, ${closed.id})`;
    expect(dataOf(await req("GET", "/groups?member=following", follower)).map((x: { id: number }) => x.id)).not.toContain(closed.id);
    const post = await createPost({ groupId: closed.id, authorId: groupAdmin.id, bodyRaw: "Lukket" });
    expect(await feedIds(follower)).not.toContain(post);
  });

  it("can be followed again after an unfollow", async () => {
    const g = await publicGroup();
    expect((await req("PUT", `/groups/${g.id}/follow`, follower)).statusCode).toBe(204);
    expect((await req("DELETE", `/groups/${g.id}/follow`, follower)).statusCode).toBe(204);
    expect((await req("PUT", `/groups/${g.id}/follow`, follower)).statusCode).toBe(204);
    expect(dataOf(await req("GET", `/groups/${g.id}`, follower)).isFollowing).toBe(true);
  });
});

// Review round 1: the trigger paths where the writer is not the follower (SECURITY DEFINER).
describe("a follow ends when somebody else acts", () => {
  const follows = async (groupId: number) =>
    (await admin<{ n: number }[]>`SELECT count(*)::int AS n FROM group_follows WHERE group_id = ${groupId}`)[0]?.n;

  it("when an admin approves the follower's application", async () => {
    const g = await publicGroup();
    await admin`UPDATE groups SET requires_approval = true WHERE id = ${g.id}`;
    await req("PUT", `/groups/${g.id}/follow`, follower);
    expect((await req("PUT", `/groups/${g.id}/membership`, follower, {})).statusCode).toBeLessThan(300);
    // Pending is not a membership yet: still following.
    expect(await follows(g.id)).toBe(1);
    const approved = await app.inject({
      method: "POST",
      url: `/api/v1/groups/${g.id}/members/${follower.id}/approve`,
      headers: { ...CLIENT, cookie: cookies[groupAdmin.id]! },
    });
    expect(approved.statusCode).toBeLessThan(300);
    expect(await follows(g.id)).toBe(0);
  });

  it("when an admin makes an open sub-group members-only", async () => {
    const parent = await publicGroup();
    const sub = await createGroup({ privacyLevel: "public_group", slug: uniq("aaben"), parentId: parent.id, audience: "open" });
    await createMembership(groupAdmin.id, sub.id, { role: "admin" });
    expect((await req("PUT", `/groups/${sub.id}/follow`, follower)).statusCode).toBe(204);
    const res = await req("PATCH", `/groups/${sub.id}`, groupAdmin, { audience: "members_only", confirmRemovals: true });
    expect(res.statusCode).toBe(200);
    expect(await follows(sub.id)).toBe(0);
  });

  it("when the group is deleted outright, and not while Theta's team has it closed", async () => {
    // Closed (OSO-1722, `deleted_at`): the follow stays for a reopening, and
    // every reader of a follow skips a closed group meanwhile.
    const soft = await publicGroup();
    await req("PUT", `/groups/${soft.id}/follow`, follower);
    await admin`UPDATE groups SET deleted_at = now() WHERE id = ${soft.id}`;
    expect(await follows(soft.id)).toBe(1);

    const hard = await publicGroup();
    await req("PUT", `/groups/${hard.id}/follow`, follower);
    const del = await app.inject({ method: "DELETE", url: `/api/v1/groups/${hard.id}`, headers: { ...CLIENT, cookie: cookies[groupAdmin.id]! } });
    expect(del.statusCode).toBe(204);
    expect(await follows(hard.id)).toBe(0);
  });
});

describe("nobody can see who follows", () => {
  it("not the group's admin: no row through RLS, no count on the group, not in the member list", async () => {
    const g = await publicGroup();
    await req("PUT", `/groups/${g.id}/follow`, follower);

    const seen = await withViewer(groupAdmin.id, (tx) =>
      tx.execute(sql`SELECT count(*)::int AS n FROM group_follows WHERE group_id = ${g.id}`),
    );
    expect(Number((seen as unknown as Array<{ n: number }>)[0]?.n)).toBe(0);

    const doc = dataOf(await req("GET", `/groups/${g.id}`, groupAdmin));
    expect(doc.isFollowing).toBe(false);
    expect(doc.memberCount).toBe(2);
    expect(JSON.stringify(doc)).not.toMatch(/follower/i);
    const members = dataOf(await req("GET", `/groups/${g.id}/members?limit=50`, groupAdmin));
    expect(members.map((m: { user: { id: number } }) => m.user.id)).not.toContain(follower.id);
  });
});
