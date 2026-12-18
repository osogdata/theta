import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { withData } from "../src/data/context.ts";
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
import { installMailOutbox, restoreMailOutbox, type MailOutbox } from "./mail-helpers.ts";

/**
 * THETA'S STAFF OPEN A PRIVATE OR SKJULT GROUP, READ-ONLY, AND DELETE A GROUP
 * (drizzle/0220).
 *
 * Without a peek a staff member is a stranger in a private group (OSO-517:
 * test/acl-rls-backstop.test.ts keeps asserting that). With one, they read
 * the group as a member does for two hours and can write nothing, neither
 * through the API nor at the table. Every peek and every deletion is logged
 * with its reason; a deletion tells the group's admins and moderators.
 */

let app: FastifyInstance;
let outbox: MailOutbox;
let siteAdmin: SeededUser;
let siteModerator: SeededUser;
let stranger: SeededUser;
let groupAdmin: SeededUser;
let groupModerator: SeededUser;
let member: SeededUser;
const cookies: Record<number, string> = {};
const CLIENT = { "x-theta-client": "theta-test/1.0" };

beforeAll(async () => {
  app = await buildServer();
  await app.ready();
  outbox = installMailOutbox();
  siteAdmin = await createUser({ name: "Staff Sigrid", admin: true });
  siteModerator = await createUser({ name: "Staff Mads" });
  await admin`UPDATE users SET moderator = true WHERE id = ${siteModerator.id}`;
  stranger = await createUser({ name: "Fremmed Frida" });
  groupAdmin = await createUser({ name: "Gruppe Admin" });
  groupModerator = await createUser({ name: "Gruppe Moderator" });
  member = await createUser({ name: "Medlem Mette" });
  for (const u of [siteAdmin, siteModerator, stranger, groupAdmin, groupModerator, member]) {
    cookies[u.id] = await signIn(u.id);
  }
});

beforeEach(() => {
  outbox.clear();
});

afterAll(async () => {
  restoreMailOutbox();
  await app.close();
  await closeFactories();
});

function req(method: "GET" | "POST" | "PUT" | "DELETE", url: string, who: SeededUser, body?: unknown) {
  return app.inject({
    method,
    url: `/api/v1${url}`,
    headers: { ...CLIENT, cookie: cookies[who.id]!, "idempotency-key": randomUUID() },
    ...(body === undefined ? {} : { payload: body as object }),
  });
}

const dataOf = (res: { body: string }) => JSON.parse(res.body).data;

async function privateGroup(
  privacyLevel: "private_group" | "secret_group" = "private_group",
): Promise<{ group: SeededGroup; postId: number; body: string }> {
  const name = uniq("Lukket");
  const group = await createGroup({ privacyLevel, slug: uniq("lukket"), name });
  await createMembership(groupAdmin.id, group.id, { role: "admin" });
  await createMembership(groupModerator.id, group.id, { role: "moderator" });
  await createMembership(member.id, group.id);
  const body = uniq("zqpeekpost");
  const postId = await createPost({ groupId: group.id, authorId: member.id, bodyRaw: body });
  return { group, postId, body };
}

const peek = (group: SeededGroup, who: SeededUser, reason = "Anmeldt for spam") =>
  req("POST", `/admin/groups/${group.id}/peek`, who, { reason });

describe("before a peek", () => {
  it("staff read neither the posts nor the posts' page, and are offered the peek", async () => {
    const { group, postId } = await privateGroup();
    expect((await req("GET", `/groups/${group.id}/posts`, siteAdmin)).statusCode).toBe(404);
    expect((await req("GET", `/posts/${postId}`, siteAdmin)).statusCode).toBe(404);
    const shell = dataOf(await req("GET", `/groups/${group.id}`, siteAdmin));
    expect(shell.can.readContent).toBe(false);
    expect(shell.staff).toEqual({ canPeek: true, peekingUntil: null, canDelete: true });
  });

  it("is refused to anybody who is not staff, and the shell says nothing about staff", async () => {
    const { group } = await privateGroup();
    expect((await peek(group, stranger)).statusCode).toBe(403);
    expect((await peek(group, member)).statusCode).toBe(403);
    expect(dataOf(await req("GET", `/groups/${group.id}`, stranger)).staff).toBeNull();
  });

  it("needs a reason", async () => {
    const { group } = await privateGroup();
    expect((await req("POST", `/admin/groups/${group.id}/peek`, siteAdmin, { reason: "  " })).statusCode).toBe(422);
  });

  it("is a 404 for a group that does not exist", async () => {
    expect((await req("POST", "/admin/groups/999999999999999/peek", siteAdmin, { reason: "x" })).statusCode).toBe(404);
  });
});

describe("a peek", () => {
  for (const level of ["private_group", "secret_group"] as const) {
    it(`opens a ${level} to a site admin and a site moderator: posts, the post, the members and the admins`, async () => {
      const { group, postId, body } = await privateGroup(level);
      for (const staff of [siteAdmin, siteModerator]) {
        const opened = await peek(group, staff);
        expect(opened.statusCode).toBe(200);
        const until = new Date(dataOf(opened).peekingUntil).getTime();
        expect(until).toBeGreaterThan(Date.now() + 110 * 60_000);
        expect(until).toBeLessThan(Date.now() + 121 * 60_000);

        const posts = await req("GET", `/groups/${group.id}/posts`, staff);
        expect(posts.statusCode).toBe(200);
        expect(posts.body).toContain(body);
        expect((await req("GET", `/posts/${postId}`, staff)).statusCode).toBe(200);

        const admins = dataOf(await req("GET", `/groups/${group.id}/members?role=admin`, staff)) as {
          user: { id: number };
        }[];
        expect(admins.map((m) => Number(m.user.id))).toEqual([groupAdmin.id]);

        const shell = dataOf(await req("GET", `/groups/${group.id}`, staff));
        expect(shell.can.readContent).toBe(true);
        expect(shell.staff.peekingUntil).not.toBeNull();
      }
    });
  }

  it("grants no write: no post, comment, reaction or join, and no capability says otherwise", async () => {
    const { group, postId } = await privateGroup();
    await peek(group, siteAdmin);
    const shell = dataOf(await req("GET", `/groups/${group.id}`, siteAdmin));
    expect(shell.can).toMatchObject({ createPost: false, comment: false, react: false, moderate: false, administer: false });

    const writes = [
      await req("POST", `/groups/${group.id}/posts`, siteAdmin, { bodyMarkdown: "Hej fra Theta" }),
      await req("POST", `/posts/${postId}/comments`, siteAdmin, { bodyMarkdown: "Hej fra Theta" }),
      await req("PUT", `/posts/${postId}/reaction`, siteAdmin, { emoji: "👍" }),
      await req("PUT", `/posts/${postId}/bookmark`, siteAdmin),
      await req("PUT", `/posts/${postId}/mute`, siteAdmin),
    ];
    for (const res of writes) expect(res.statusCode).toBeGreaterThanOrEqual(400);
    const own = await admin`
      SELECT 1 FROM bookmarks WHERE user_id = ${siteAdmin.id} AND post_id = ${postId}
      UNION ALL SELECT 1 FROM post_mutes WHERE user_id = ${siteAdmin.id} AND post_id = ${postId}`;
    expect(own).toHaveLength(0);

    const counted = await admin<{ n: number }[]>`
      SELECT (SELECT count(*) FROM posts WHERE group_id = ${group.id})::int
           + (SELECT count(*) FROM reactions WHERE post_id = ${postId})::int AS n`;
    expect(counted[0]?.n).toBe(1);
  });

  it("is read-only at the table too: RLS admits the post and refuses the reaction", async () => {
    const { group, postId } = await privateGroup();
    await peek(group, siteAdmin);
    const viewer = { id: siteAdmin.id, isStaff: true };
    const seen = await withData(viewer, async (ctx) =>
      ctx.tx.execute(sql`SELECT id FROM posts WHERE id = ${postId}`),
    );
    expect([...seen]).toHaveLength(1);
    await expect(
      withData(viewer, async (ctx) =>
        ctx.tx.execute(sql`INSERT INTO reactions (post_id, user_id, emoji) VALUES (${postId}, ${siteAdmin.id}, '👍')`),
      ),
    ).rejects.toThrow();
  });

  it("opens only the group it names, only for the staff member who asked", async () => {
    const a = await privateGroup();
    const b = await privateGroup();
    await peek(a.group, siteAdmin);
    expect((await req("GET", `/groups/${b.group.id}/posts`, siteAdmin)).statusCode).toBe(404);
    expect((await req("GET", `/groups/${a.group.id}/posts`, siteModerator)).statusCode).toBe(404);
  });

  it("ends when it expires", async () => {
    const { group } = await privateGroup();
    await peek(group, siteAdmin);
    await admin`UPDATE staff_group_peeks SET expires_at = now() - interval '1 second' WHERE group_id = ${group.id}`;
    expect((await req("GET", `/groups/${group.id}/posts`, siteAdmin)).statusCode).toBe(404);
    expect(dataOf(await req("GET", `/groups/${group.id}`, siteAdmin)).staff.peekingUntil).toBeNull();
  });

  it("ends when the staff member stops being staff", async () => {
    const { group } = await privateGroup();
    const former = await createUser({ name: "Tidligere Tove", admin: true });
    cookies[former.id] = await signIn(former.id);
    await peek(group, former);
    await admin`UPDATE users SET admin = false WHERE id = ${former.id}`;
    expect((await req("GET", `/groups/${group.id}/posts`, former)).statusCode).toBe(404);
  });

  it("leaves no read marks: the feed's read flush is not stored for a peeked post", async () => {
    const { group, postId } = await privateGroup();
    await peek(group, siteAdmin);
    const res = await req("POST", "/posts/read", siteAdmin, { marks: [{ id: postId, seenAt: new Date().toISOString() }] });
    expect(res.statusCode).toBeLessThan(500);
    const rows = await admin`SELECT 1 FROM post_reads WHERE user_id = ${siteAdmin.id} AND post_id = ${postId}`;
    expect(rows).toHaveLength(0);
  });

  it("is logged with who, which group and why, and tells nobody in the group", async () => {
    const { group } = await privateGroup();
    const before = await admin<{ n: number }[]>`SELECT count(*)::int AS n FROM notifications WHERE user_id = ${groupAdmin.id}`;
    await peek(group, siteModerator, "Anmeldt: chikane");
    const rows = await admin<{ user_id: string; group_name: string; reason: string }[]>`
      SELECT user_id, group_name, reason FROM staff_group_peeks WHERE group_id = ${group.id}`;
    expect(rows).toEqual([{ user_id: String(siteModerator.id), group_name: group.name, reason: "Anmeldt: chikane" }]);
    const after = await admin<{ n: number }[]>`SELECT count(*)::int AS n FROM notifications WHERE user_id = ${groupAdmin.id}`;
    expect(after[0]!.n).toBe(before[0]!.n);
    expect(outbox.all).toHaveLength(0);
  });
});

describe("Slet gruppen", () => {
  it("deletes the group, logs it and tells its admins and moderators (bell and email), not its members", async () => {
    const { group } = await privateGroup();
    const res = await req("DELETE", `/admin/groups/${group.id}`, siteModerator, { reason: "Ulovligt indhold" });
    expect(res.statusCode).toBe(204);

    expect((await req("GET", `/groups/${group.id}`, groupAdmin)).statusCode).toBe(404);
    const [logged] = await admin<{ actor_id: string; group_name: string; reason: string; admin_ids: string[] }[]>`
      SELECT actor_id, group_name, reason, admin_ids FROM staff_group_deletions WHERE group_id = ${group.id}`;
    expect(logged).toMatchObject({ actor_id: String(siteModerator.id), group_name: group.name, reason: "Ulovligt indhold" });
    expect(logged!.admin_ids.map(Number).sort()).toEqual([groupAdmin.id, groupModerator.id].sort());

    for (const told of [groupAdmin, groupModerator]) {
      const [bell] = await admin<{ data: { text: string; href: string } }[]>`
        SELECT data FROM notifications WHERE user_id = ${told.id} AND notification_type = 1038
         ORDER BY created_at DESC LIMIT 1`;
      expect(bell!.data.text).toContain(group.name);
      expect(bell!.data.text).toContain("Ulovligt indhold");
      expect(outbox.to(told.email).map((m) => m.subject).join(" ")).toContain(group.name);
    }
    expect(outbox.to(member.email)).toHaveLength(0);
  });

  it("tells whoever reported the group, without the reason, and keeps a copy of the report", async () => {
    const { group } = await privateGroup();
    const reporter = await createUser({ name: "Anmelder Anna" });
    await admin`
      INSERT INTO group_reports (group_id, reported_by_id, reason, body)
      VALUES (${group.id}, ${reporter.id}, 'other', 'Ulovligt')`;
    const res = await req("DELETE", `/admin/groups/${group.id}`, siteAdmin, { reason: "Hemmelig begrundelse" });
    expect(res.statusCode).toBe(204);

    const [bell] = await admin<{ data: { text: string } }[]>`
      SELECT data FROM notifications WHERE user_id = ${reporter.id} AND notification_type = 1038`;
    expect(bell!.data.text).toContain(group.name);
    expect(bell!.data.text).not.toContain("Hemmelig begrundelse");
    expect(outbox.to(reporter.email)).toHaveLength(0);

    const [logged] = await admin<{ reports: { reported_by_id: number; body: string; status: string }[] }[]>`
      SELECT reports FROM staff_group_deletions WHERE group_id = ${group.id}`;
    expect(logged!.reports).toEqual([
      expect.objectContaining({ reported_by_id: reporter.id, body: "Ulovligt", status: "pending" }),
    ]);
  });

  it("is refused while the group has sub-groups, and nobody is told", async () => {
    const { group } = await privateGroup();
    await createGroup({ privacyLevel: "private_group", slug: uniq("under"), name: uniq("Under"), parentId: group.id });
    const res = await req("DELETE", `/admin/groups/${group.id}`, siteAdmin, { reason: "Spam" });
    expect(res.statusCode).toBe(422);
    expect((await req("GET", `/groups/${group.id}`, groupAdmin)).statusCode).toBe(200);
    expect(outbox.all).toHaveLength(0);
  });

  it("is refused to anybody who is not staff, a group admin included, and needs a reason", async () => {
    const { group } = await privateGroup();
    expect((await req("DELETE", `/admin/groups/${group.id}`, groupAdmin, { reason: "x" })).statusCode).toBe(403);
    expect((await req("DELETE", `/admin/groups/${group.id}`, siteAdmin, { reason: "" })).statusCode).toBe(422);
    expect((await req("GET", `/groups/${group.id}`, groupAdmin)).statusCode).toBe(200);
  });
});
