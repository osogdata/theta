import { sql, type SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import postgres from "postgres";
import { afterAll, describe, expect, it } from "vitest";
import { groupExists, groupListed, groupVisible } from "../src/db/visibility.ts";
import { runExpireTempBansJob } from "../src/modules/notifications/jobs.ts";
import { MAX_GROUP_DEPTH } from "../src/modules/groups/tree.ts";
import {
  admin,
  closeFactories,
  createGroup,
  createMembership,
  createPost,
  createUser,
  joinAs,
  type Privacy,
} from "./factories.ts";

/**
 * THE GROUP TREE IN THE DATABASE — OSO-1452 / OSO-1375 / OSO-1361
 *
 * Everything drizzle/0135-0137 promise, asserted against a real database:
 * the depth trigger (D2, D7), every ancestor's admin in
 * effective_memberships (D6), the members-only guard (D9 backstop), the
 * cascade (D8, with the leave convention), the move (D13), the shell
 * policy narrowed to the TS rule (P10), the D4 arms in the RLS helpers and
 * the temp-ban sweep (P5). The API suite (api-v1-subgroups.test.ts) covers
 * the routes on top.
 */

const APP_URL =
  process.env.DATABASE_URL ??
  "postgres://theta_app:theta_app@127.0.0.1:5432/theta_stage";
const app = postgres(APP_URL, { max: 1, prepare: false });
const dialect = new PgDialect();

afterAll(async () => {
  await app.end();
  await closeFactories();
});

/** Run on the UNPRIVILEGED connection with the RLS viewer pinned. */
async function asViewer<T>(
  viewerId: number | null,
  fn: (tx: postgres.TransactionSql) => Promise<T>,
): Promise<T> {
  return app.begin(async (tx) => {
    await tx`select set_config('app.user_id', ${viewerId == null ? "" : String(viewerId)}, true)`;
    return fn(tx);
  }) as Promise<T>;
}

/** The SQLSTATE and constraint a failed statement raised. */
async function refusal(run: () => Promise<unknown>): Promise<{ code: string; constraint: string | null }> {
  try {
    await run();
  } catch (err) {
    const e = err as { code?: string; constraint_name?: string };
    return { code: String(e.code), constraint: e.constraint_name ?? null };
  }
  throw new Error("expected the statement to be refused");
}

async function expectNoDrift(): Promise<void> {
  const rows = await admin<{ side: string }[]>`
    SELECT 'table-only' AS side FROM (
      SELECT * FROM effective_memberships EXCEPT SELECT * FROM effective_memberships_source) a
    UNION ALL
    SELECT 'view-only' AS side FROM (
      SELECT * FROM effective_memberships_source EXCEPT SELECT * FROM effective_memberships) b`;
  expect(rows, "effective_memberships drifted from its view").toEqual([]);
}

async function rowStatus(userId: number, groupId: number): Promise<string | null> {
  const [row] = await admin<{ status: string }[]>`
    SELECT status FROM memberships WHERE user_id = ${userId} AND group_id = ${groupId}`;
  return row?.status ?? null;
}

async function inherited(userId: number, groupId: number): Promise<{ is_inherited: boolean; effective_role: string | null } | null> {
  const [row] = await admin<{ is_inherited: boolean; effective_role: string | null }[]>`
    SELECT is_inherited, effective_role FROM effective_memberships
     WHERE user_id = ${userId} AND group_id = ${groupId}`;
  return row ?? null;
}

/**
 * A (root) > C (child) > G (grandchild). C and G members-only unless said
 * otherwise; every level public unless said otherwise.
 */
async function tree(opts: {
  privacy?: { a?: Privacy; c?: Privacy; g?: Privacy };
  audience?: { c?: "open" | "members_only"; g?: "open" | "members_only" };
} = {}) {
  const a = await createGroup({ privacyLevel: opts.privacy?.a ?? "public_group" });
  const c = await createGroup({
    privacyLevel: opts.privacy?.c ?? "public_group",
    parentId: a.id,
    audience: opts.audience?.c ?? "members_only",
  });
  const g = await createGroup({
    privacyLevel: opts.privacy?.g ?? "public_group",
    parentId: c.id,
    audience: opts.audience?.g ?? "members_only",
  });
  return { a, c, g };
}

/** Render a TS predicate and evaluate it as `viewerId`, under RLS. */
async function tsPredicate(viewerId: number | null, groupId: number, rule: (id: SQL, viewer: number | null) => SQL): Promise<boolean> {
  const q = dialect.sqlToQuery(sql`SELECT (${rule(sql`${groupId}::bigint`, viewerId)}) AS ok`);
  return asViewer(viewerId, async (tx) => {
    const rows = await tx.unsafe(q.sql, q.params as never[]);
    return Boolean((rows[0] as unknown as { ok: boolean }).ok);
  });
}

describe("the cap", () => {
  it("is one number, in TS and in the database", async () => {
    const [row] = await admin<{ n: number }[]>`SELECT app_max_group_depth() AS n`;
    expect(row!.n).toBe(MAX_GROUP_DEPTH);
    expect(MAX_GROUP_DEPTH).toBe(3);
  });
});

describe("groups_enforce_depth (D2, D7)", () => {
  it("allows three levels and refuses a fourth with groups_max_depth", async () => {
    const { g } = await tree({ audience: { c: "open", g: "open" } });
    const [depth] = await admin<{ d: number }[]>`SELECT app_group_depth(${g.id}) AS d`;
    expect(depth!.d).toBe(3);
    const err = await refusal(() => createGroup({ parentId: g.id }));
    expect(err).toEqual({ code: "23514", constraint: "groups_max_depth" });
  });

  it("refuses moving a group with children under a second-level group", async () => {
    const { c } = await tree({ audience: { c: "open", g: "open" } });
    const x = await createGroup();
    await createGroup({ parentId: x.id });
    const err = await refusal(() => admin`UPDATE groups SET parent_id = ${c.id} WHERE id = ${x.id}`);
    expect(err).toEqual({ code: "23514", constraint: "groups_max_depth" });
  });

  it("refuses a group under its own grandchild with groups_no_cycle", async () => {
    const { a, g } = await tree({ audience: { c: "open", g: "open" } });
    const err = await refusal(() => admin`UPDATE groups SET parent_id = ${g.id} WHERE id = ${a.id}`);
    expect(err).toEqual({ code: "23514", constraint: "groups_no_cycle" });
  });

  it("D7: a sub-group may be more open than its parent, on insert and on update", async () => {
    const parent = await createGroup({ privacyLevel: "secret_group" });
    const child = await createGroup({ privacyLevel: "public_group", parentId: parent.id });
    await admin`UPDATE groups SET privacy_level = 'private_group' WHERE id = ${child.id}`;
    await admin`UPDATE groups SET privacy_level = 'public_group' WHERE id = ${child.id}`;
    const [row] = await admin<{ privacy_level: string }[]>`SELECT privacy_level FROM groups WHERE id = ${child.id}`;
    expect(row!.privacy_level).toBe("public_group");
  });

  it("no longer listens to privacy changes", async () => {
    const [row] = await admin<{ def: string }[]>`
      SELECT pg_get_triggerdef(t.oid) AS def FROM pg_trigger t
       WHERE t.tgname = 'groups_enforce_depth_trg'`;
    expect(row!.def).toContain("UPDATE OF parent_id ON");
    expect(row!.def).not.toContain("privacy_level");
  });
});

describe("effective_memberships from every ancestor (D6)", () => {
  it("gives a root admin and a middle admin the inherited row, and a root moderator nothing", async () => {
    const { a, c, g } = await tree({ audience: { c: "open", g: "open" } });
    const rootAdmin = await createUser();
    const middleAdmin = await createUser();
    const rootModerator = await createUser();
    await createMembership(rootAdmin.id, a.id, { role: "admin" });
    await createMembership(middleAdmin.id, c.id, { role: "admin" });
    await createMembership(rootModerator.id, a.id, { role: "moderator" });

    expect(await inherited(rootAdmin.id, c.id)).toEqual({ is_inherited: true, effective_role: "admin" });
    expect(await inherited(rootAdmin.id, g.id)).toEqual({ is_inherited: true, effective_role: "admin" });
    expect(await inherited(middleAdmin.id, g.id)).toEqual({ is_inherited: true, effective_role: "admin" });
    expect(await inherited(middleAdmin.id, a.id)).toBeNull();
    expect(await inherited(rootModerator.id, c.id)).toBeNull();
    expect(await inherited(rootModerator.id, g.id)).toBeNull();
    await expectNoDrift();
  });

  it("produces one row for an admin of both the root and the middle group", async () => {
    const { a, c, g } = await tree({ audience: { c: "open", g: "open" } });
    const both = await createUser();
    await createMembership(both.id, a.id, { role: "admin" });
    await createMembership(both.id, c.id, { role: "admin" });
    const rows = await admin`SELECT 1 FROM effective_memberships WHERE user_id = ${both.id} AND group_id = ${g.id}`;
    expect(rows).toHaveLength(1);
    await expectNoDrift();
  });

  it("moves the admins with the subtree when a group moves to another root", async () => {
    const { a, c, g } = await tree({ audience: { c: "open", g: "open" } });
    const b = await createGroup();
    const aAdmin = await createUser();
    const bAdmin = await createUser();
    await createMembership(aAdmin.id, a.id, { role: "admin" });
    await createMembership(bAdmin.id, b.id, { role: "admin" });

    await admin`UPDATE groups SET parent_id = ${b.id} WHERE id = ${c.id}`;
    for (const id of [c.id, g.id]) {
      expect(await inherited(aAdmin.id, id)).toBeNull();
      expect(await inherited(bAdmin.id, id)).toEqual({ is_inherited: true, effective_role: "admin" });
    }
    await expectNoDrift();
  });

  it("lets a root admin read a private grandchild's posts through RLS", async () => {
    const { a, g } = await tree({ privacy: { g: "private_group" }, audience: { c: "open", g: "open" } });
    const rootAdmin = await createUser();
    const stranger = await createUser();
    await createMembership(rootAdmin.id, a.id, { role: "admin" });
    const author = await createUser();
    await createMembership(author.id, g.id);
    const postId = await createPost({ groupId: g.id, authorId: author.id, bodyRaw: "barnebarn" });
    const seen = await asViewer(rootAdmin.id, (tx) => tx`SELECT id FROM posts WHERE id = ${postId}`);
    expect(seen).toHaveLength(1);
    const notSeen = await asViewer(stranger.id, (tx) => tx`SELECT id FROM posts WHERE id = ${postId}`);
    expect(notSeen).toHaveLength(0);
  });
});

describe("the members-only guard (D9 backstop)", () => {
  it("refuses an outsider's active and pending row", async () => {
    const { c } = await tree();
    for (const status of ["active", "pending"] as const) {
      const outsider = await createUser();
      const err = await refusal(() => createMembership(outsider.id, c.id, { status }));
      expect(err).toEqual({ code: "23514", constraint: "memberships_parent_required" });
    }
  });

  // OSO-1495: an invitation grants nothing, and accepting it joins the parents first.
  it("admits an outsider's invited row", async () => {
    const { g } = await tree();
    const outsider = await createUser();
    await createMembership(outsider.id, g.id, { status: "invited" });
    expect(await rowStatus(outsider.id, g.id)).toBe("invited");
  });

  it("the parent sweep leaves an invited row in place", async () => {
    const { a, g } = await tree();
    const outsider = await createUser();
    await createMembership(outsider.id, g.id, { status: "invited" });
    await createMembership(outsider.id, a.id, { status: "pending" });
    await admin`DELETE FROM memberships WHERE user_id = ${outsider.id} AND group_id = ${a.id}`;
    expect(await rowStatus(outsider.id, g.id)).toBe("invited");
  });

  it("admits a parent member, a bot, and an ancestor's admin with no parent row", async () => {
    const { a, c, g } = await tree();
    const member = await createUser();
    await createMembership(member.id, a.id);
    await createMembership(member.id, c.id);

    const bot = await createUser({ isBot: true });
    await createMembership(bot.id, g.id);

    const rootAdmin = await createUser();
    await createMembership(rootAdmin.id, a.id, { role: "admin" });
    // Effective member of C through inheritance, with no C row.
    await createMembership(rootAdmin.id, g.id);
    expect(await rowStatus(rootAdmin.id, g.id)).toBe("active");
  });

  it("leaves an open sub-group alone, and banned or expelled rows anywhere", async () => {
    const { c } = await tree({ audience: { c: "open" } });
    const outsider = await createUser();
    await createMembership(outsider.id, c.id);

    const closed = await tree();
    const banned = await createUser();
    await createMembership(banned.id, closed.c.id, { status: "banned" });
    await createMembership(banned.id, closed.g.id, { status: "expelled" });
  });

  it("does not re-check a role change on an existing row", async () => {
    const { a, c } = await tree();
    const member = await createUser();
    await createMembership(member.id, a.id);
    await createMembership(member.id, c.id);
    // Break the invariant behind the guard's back, then change only the role.
    await admin`ALTER TABLE memberships DISABLE TRIGGER memberships_sync_effective_trg`;
    try {
      await admin`DELETE FROM memberships WHERE user_id = ${member.id} AND group_id = ${a.id}`;
    } finally {
      await admin`ALTER TABLE memberships ENABLE TRIGGER memberships_sync_effective_trg`;
    }
    await admin`SELECT app_rebuild_effective_memberships()`;
    await admin`UPDATE memberships SET role = 'moderator' WHERE user_id = ${member.id} AND group_id = ${c.id}`;
    const [row] = await admin<{ role: string }[]>`SELECT role FROM memberships WHERE user_id = ${member.id} AND group_id = ${c.id}`;
    expect(row!.role).toBe("moderator");
  });
});

describe("the cascade (D8)", () => {
  async function member(t: { a: { id: number }; c: { id: number }; g: { id: number } }) {
    const u = await createUser();
    await createMembership(u.id, t.a.id);
    await createMembership(u.id, t.c.id);
    await createMembership(u.id, t.g.id);
    return u;
  }

  it("leaving the root leaves the members-only child and grandchild, and keeps an open one", async () => {
    const t = await tree();
    const open = await createGroup({ parentId: t.a.id, audience: "open" });
    const u = await member(t);
    await createMembership(u.id, open.id);

    await admin`DELETE FROM memberships WHERE user_id = ${u.id} AND group_id = ${t.a.id}`;
    expect(await rowStatus(u.id, t.c.id)).toBeNull();
    expect(await rowStatus(u.id, t.g.id)).toBeNull();
    expect(await rowStatus(u.id, open.id)).toBe("active");
    await expectNoDrift();
  });

  it("an open middle level keeps its grandchild for its own members", async () => {
    const t = await tree({ audience: { c: "open", g: "members_only" } });
    const u = await member(t);
    await admin`DELETE FROM memberships WHERE user_id = ${u.id} AND group_id = ${t.a.id}`;
    // C is open: not touched. G stands on C, which they are still in.
    expect(await rowStatus(u.id, t.c.id)).toBe("active");
    expect(await rowStatus(u.id, t.g.id)).toBe("active");
  });

  it("a ban and an expulsion in the root cascade too", async () => {
    for (const status of ["banned", "expelled"] as const) {
      const t = await tree();
      const u = await member(t);
      await admin`UPDATE memberships SET status = ${status} WHERE user_id = ${u.id} AND group_id = ${t.a.id}`;
      expect(await rowStatus(u.id, t.c.id)).toBeNull();
      expect(await rowStatus(u.id, t.g.id)).toBeNull();
    }
  });

  it("keeps a suspension: a suspended member of the child is left banned until it would end", async () => {
    const t = await tree();
    const u = await member(t);
    await admin`UPDATE memberships SET suspended_until = now() + interval '3 days', suspension_reason = 'ro'
                 WHERE user_id = ${u.id} AND group_id = ${t.c.id}`;
    await admin`DELETE FROM memberships WHERE user_id = ${u.id} AND group_id = ${t.a.id}`;
    const [row] = await admin<{ status: string; banned_until: Date | null; suspended_until: Date | null; ban_reason: string | null }[]>`
      SELECT status, banned_until, suspended_until, ban_reason FROM memberships
       WHERE user_id = ${u.id} AND group_id = ${t.c.id}`;
    expect(row!.status).toBe("banned");
    expect(row!.banned_until).not.toBeNull();
    expect(row!.suspended_until).not.toBeNull();
    expect(row!.ban_reason).toBe("ro");
    // The grandchild row went: its parent standing is gone.
    expect(await rowStatus(u.id, t.g.id)).toBeNull();
  });

  it("leaves banned and expelled rows in the child alone", async () => {
    const t = await tree();
    const banned = await createUser();
    await createMembership(banned.id, t.a.id);
    await createMembership(banned.id, t.c.id, { status: "banned" });
    const expelled = await createUser();
    await createMembership(expelled.id, t.a.id);
    await createMembership(expelled.id, t.c.id, { status: "expelled" });
    await admin`DELETE FROM memberships WHERE user_id IN (${banned.id}, ${expelled.id}) AND group_id = ${t.a.id}`;
    expect(await rowStatus(banned.id, t.c.id)).toBe("banned");
    expect(await rowStatus(expelled.id, t.c.id)).toBe("expelled");
  });

  it("demoting the root admin removes a grandchild row that stood on inheritance alone", async () => {
    const t = await tree();
    const rootAdmin = await createUser();
    await createMembership(rootAdmin.id, t.a.id, { role: "admin" });
    await createMembership(rootAdmin.id, t.g.id);
    await admin`UPDATE memberships SET role = 'member' WHERE user_id = ${rootAdmin.id} AND group_id = ${t.a.id}`;
    // Still in A, but not in C and no longer its admin: G is closed to them.
    expect(await rowStatus(rootAdmin.id, t.g.id)).toBeNull();
    await expectNoDrift();
  });

  it("switching a sub-group to members-only removes outsiders and their rows below", async () => {
    const t = await tree({ audience: { c: "open", g: "members_only" } });
    const insider = await member(t);
    const outsider = await createUser();
    await createMembership(outsider.id, t.c.id);
    await createMembership(outsider.id, t.g.id);
    const applicant = await createUser();
    await createMembership(applicant.id, t.c.id, { status: "pending" });

    await admin`UPDATE groups SET audience = 'members_only' WHERE id = ${t.c.id}`;
    expect(await rowStatus(outsider.id, t.c.id)).toBeNull();
    expect(await rowStatus(outsider.id, t.g.id)).toBeNull();
    expect(await rowStatus(applicant.id, t.c.id)).toBeNull();
    expect(await rowStatus(insider.id, t.c.id)).toBe("active");
    expect(await rowStatus(insider.id, t.g.id)).toBe("active");
    await expectNoDrift();
  });

  it("takes the group-chat seat with the membership", async () => {
    const t = await tree();
    const u = await member(t);
    const cAdmin = await createUser();
    await createMembership(cAdmin.id, t.a.id);
    await createMembership(cAdmin.id, t.c.id, { role: "admin" });
    const [chat] = await asViewer(cAdmin.id, (tx) => tx<{ id: string }[]>`SELECT app_create_group_chat(${t.c.id}) AS id`);
    const seatOf = () =>
      admin`SELECT 1 FROM conversation_participants WHERE conversation_id = ${chat!.id} AND user_id = ${u.id}`;
    // Seats are opt-in (drizzle/0193): the creation seats its creator only.
    expect(await seatOf()).toHaveLength(0);
    await joinAs(u, Number(chat!.id));
    expect(await seatOf()).toHaveLength(1);
    await admin`DELETE FROM memberships WHERE user_id = ${u.id} AND group_id = ${t.a.id}`;
    expect(await seatOf()).toHaveLength(0);
    // Back in, but not back in the chat: that is theirs to choose again.
    await createMembership(u.id, t.a.id);
    await createMembership(u.id, t.c.id);
    expect(await seatOf()).toHaveLength(0);
  });
});

describe("app_move_group (D13)", () => {
  async function asMover<T>(viewerId: number, fn: (tx: postgres.TransactionSql) => Promise<T>): Promise<T> {
    return asViewer(viewerId, fn);
  }

  it("detaches as an effective admin of the group, and removes rows that stood on the old ancestors", async () => {
    const t = await tree();
    const rootAdmin = await createUser();
    await createMembership(rootAdmin.id, t.a.id, { role: "admin" });
    // A direct G row whose parent standing (C) came from A's admin role.
    await createMembership(rootAdmin.id, t.g.id);

    await asMover(rootAdmin.id, (tx) => tx`SELECT app_move_group(${t.c.id}, NULL, 'private_group')`);
    const [row] = await admin<{ parent_id: number | null; audience: string; privacy_level: string; requires_approval: boolean }[]>`
      SELECT parent_id, audience, privacy_level, requires_approval FROM groups WHERE id = ${t.c.id}`;
    expect(row).toEqual({ parent_id: null, audience: "open", privacy_level: "private_group", requires_approval: true });
    // A's admin no longer administers C, so their G row lost its footing.
    expect(await inherited(rootAdmin.id, t.c.id)).toBeNull();
    expect(await rowStatus(rootAdmin.id, t.g.id)).toBeNull();
    await expectNoDrift();
  });

  it("attaches only for an admin of both groups, or staff", async () => {
    const x = await createGroup();
    const y = await createGroup();
    const xAdmin = await createUser();
    await createMembership(xAdmin.id, x.id, { role: "admin" });
    const err = await refusal(() => asMover(xAdmin.id, (tx) => tx`SELECT app_move_group(${x.id}, ${y.id}, NULL)`));
    expect(err.code).toBe("42501");

    await createMembership(xAdmin.id, y.id, { role: "admin" });
    await asMover(xAdmin.id, (tx) => tx`SELECT app_move_group(${x.id}, ${y.id}, NULL)`);
    const [moved] = await admin<{ parent_id: number }[]>`SELECT parent_id FROM groups WHERE id = ${x.id}`;
    expect(Number(moved!.parent_id)).toBe(y.id);

    const staff = await createUser({ admin: true });
    await asMover(staff.id, (tx) => tx`SELECT app_move_group(${x.id}, NULL, 'public_group')`);
    const [detached] = await admin<{ parent_id: number | null }[]>`SELECT parent_id FROM groups WHERE id = ${x.id}`;
    expect(detached!.parent_id).toBeNull();
  });

  it("attach mirrors D5: members-only only when everybody is a member of the new parent", async () => {
    const y = await createGroup();
    const yAdmin = await createUser();
    await createMembership(yAdmin.id, y.id, { role: "admin" });

    const clean = await createGroup();
    await createMembership(yAdmin.id, clean.id, { role: "admin" });
    await asMover(yAdmin.id, (tx) => tx`SELECT app_move_group(${clean.id}, ${y.id}, NULL)`);

    const dirty = await createGroup();
    await createMembership(yAdmin.id, dirty.id, { role: "admin" });
    const stranger = await createUser();
    await createMembership(stranger.id, dirty.id);
    await asMover(yAdmin.id, (tx) => tx`SELECT app_move_group(${dirty.id}, ${y.id}, NULL)`);

    const rows = await admin<{ id: number; audience: string }[]>`
      SELECT id, audience FROM groups WHERE id IN (${clean.id}, ${dirty.id})`;
    const byId = new Map(rows.map((r) => [Number(r.id), r.audience]));
    expect(byId.get(clean.id)).toBe("members_only");
    expect(byId.get(dirty.id)).toBe("open");
    // Nobody was removed from the open one.
    expect(await rowStatus(stranger.id, dirty.id)).toBe("active");
  });

  it("refuses a deleted parent with groups_parent_live, and moves the subtree with the group", async () => {
    const t = await tree({ audience: { c: "open", g: "open" } });
    const gone = await createGroup();
    await admin`UPDATE groups SET deleted_at = now() WHERE id = ${gone.id}`;
    const staff = await createUser({ admin: true });
    const err = await refusal(() => asMover(staff.id, (tx) => tx`SELECT app_move_group(${t.c.id}, ${gone.id}, NULL)`));
    expect(err).toEqual({ code: "23514", constraint: "groups_parent_live" });

    const b = await createGroup();
    await asMover(staff.id, (tx) => tx`SELECT app_move_group(${t.c.id}, ${b.id}, NULL)`);
    const [g] = await admin<{ parent_id: number }[]>`SELECT parent_id FROM groups WHERE id = ${t.g.id}`;
    expect(Number(g!.parent_id)).toBe(t.c.id);
    const [d] = await admin<{ d: number }[]>`SELECT app_group_depth(${t.g.id}) AS d`;
    expect(d!.d).toBe(3);
  });
});

describe("the shell rule: groups_select (P10) and its TS twin", () => {
  it("hides a members-only sub-group's row from outsiders and shows it to everybody entitled", async () => {
    const t = await tree({ audience: { c: "members_only", g: "members_only" } });
    const outsider = await createUser();
    const rootMember = await createUser();
    await createMembership(rootMember.id, t.a.id);
    const cMember = await createUser();
    await createMembership(cMember.id, t.a.id);
    await createMembership(cMember.id, t.c.id);
    const rootAdmin = await createUser();
    await createMembership(rootAdmin.id, t.a.id, { role: "admin" });
    const staff = await createUser({ admin: true });

    const sees = async (viewer: number | null, id: number) =>
      (await asViewer(viewer, (tx) => tx`SELECT id FROM groups WHERE id = ${id}`)).length === 1;

    // C: a parent member opens it; an outsider and anonymous do not.
    expect(await sees(null, t.c.id)).toBe(false);
    expect(await sees(outsider.id, t.c.id)).toBe(false);
    expect(await sees(rootMember.id, t.c.id)).toBe(true);
    // G (N3): the grandparent's plain member is not the parent's member.
    expect(await sees(rootMember.id, t.g.id)).toBe(false);
    expect(await sees(cMember.id, t.g.id)).toBe(true);
    expect(await sees(rootAdmin.id, t.g.id)).toBe(true);
    // N5: staff get the shell.
    expect(await sees(staff.id, t.g.id)).toBe(true);
    expect(await sees(outsider.id, t.a.id)).toBe(true);

    // The TS rule says the same, viewer by viewer.
    for (const viewer of [null, outsider.id, rootMember.id, cMember.id, rootAdmin.id, staff.id]) {
      for (const id of [t.a.id, t.c.id, t.g.id]) {
        expect(await tsPredicate(viewer, id, groupExists), `groupExists(${id}) for ${viewer}`).toBe(await sees(viewer, id));
      }
    }
  });

  it("agrees with the SQL helpers on content and listing, across the matrix (N1-N5)", async () => {
    const privacies: Privacy[] = ["public_group", "private_group", "secret_group"];
    for (const privacy of privacies) {
      const t = await tree({ privacy: { c: privacy, g: privacy } });
      const outsider = await createUser();
      const rootMember = await createUser();
      await createMembership(rootMember.id, t.a.id);
      const rootModerator = await createUser();
      await createMembership(rootModerator.id, t.a.id, { role: "moderator" });
      const cMember = await createUser();
      await createMembership(cMember.id, t.a.id);
      await createMembership(cMember.id, t.c.id);
      const staff = await createUser({ admin: true });

      for (const viewer of [null, outsider.id, rootMember.id, rootModerator.id, cMember.id, staff.id]) {
        for (const id of [t.c.id, t.g.id]) {
          const [sqlContent] = await asViewer(viewer, (tx) => tx<{ ok: boolean }[]>`SELECT app_can_see_group_content(${id}) AS ok`);
          expect(await tsPredicate(viewer, id, groupVisible), `groupVisible ${privacy} ${id} ${viewer}`).toBe(sqlContent!.ok);
        }
      }

      // The expectations themselves, for the Offentlig/Privat/Skjult child:
      const content = async (viewer: number | null, id: number) => tsPredicate(viewer, id, groupVisible);
      const listed = async (viewer: number | null, id: number) => tsPredicate(viewer, id, groupListed);
      expect(await content(null, t.c.id)).toBe(false); // N1
      expect(await content(outsider.id, t.c.id)).toBe(false); // N2
      expect(await listed(outsider.id, t.c.id)).toBe(false);
      expect(await content(rootMember.id, t.c.id)).toBe(privacy === "public_group"); // D4
      expect(await listed(rootMember.id, t.c.id)).toBe(privacy !== "secret_group");
      expect(await content(rootModerator.id, t.c.id)).toBe(privacy === "public_group"); // N4
      expect(await content(rootMember.id, t.g.id)).toBe(false); // N3
      expect(await listed(rootMember.id, t.g.id)).toBe(false);
      expect(await content(cMember.id, t.g.id)).toBe(privacy === "public_group");
      expect(await content(staff.id, t.c.id)).toBe(false); // N5: no content arm
    }
  });

  it("lets a moderator of the root read nothing a plain member could not (N4)", async () => {
    const t = await tree({ privacy: { c: "private_group" } });
    const rootModerator = await createUser();
    await createMembership(rootModerator.id, t.a.id, { role: "moderator" });
    const author = await createUser();
    await createMembership(author.id, t.a.id);
    await createMembership(author.id, t.c.id);
    const postId = await createPost({ groupId: t.c.id, authorId: author.id, bodyRaw: "privat barn" });
    const seen = await asViewer(rootModerator.id, (tx) => tx`SELECT id FROM posts WHERE id = ${postId}`);
    expect(seen).toHaveLength(0);
  });

  it("N8: a public post in a members-only sub-group is not public", async () => {
    const t = await tree({ privacy: { c: "private_group" } });
    const author = await createUser();
    await createMembership(author.id, t.a.id);
    await createMembership(author.id, t.c.id);
    const postId = await createPost({ groupId: t.c.id, authorId: author.id, bodyRaw: "offentlig?" });
    await admin`UPDATE posts SET is_public = true WHERE id = ${postId}`;
    const [ok] = await admin<{ ok: boolean }[]>`SELECT app_is_public_post(${postId}) AS ok`;
    expect(ok!.ok).toBe(false);
    const anon = await asViewer(null, (tx) => tx`SELECT id FROM posts WHERE id = ${postId}`);
    expect(anon).toHaveLength(0);

    // The same post in an OPEN sub-group is public, as before.
    await admin`UPDATE groups SET audience = 'open' WHERE id = ${t.c.id}`;
    const [open] = await admin<{ ok: boolean }[]>`SELECT app_is_public_post(${postId}) AS ok`;
    expect(open!.ok).toBe(true);
  });

  it("the membership chip arm reaches a grandchild's viewer (root admins legible)", async () => {
    const t = await tree({ privacy: { a: "private_group", c: "private_group" }, audience: { c: "open", g: "open" } });
    const rootAdmin = await createUser();
    await createMembership(rootAdmin.id, t.a.id, { role: "admin" });
    const reader = await createUser();
    // G is public and open: a stranger reads it, and its inherited admins.
    const [ok] = await asViewer(reader.id, (tx) => tx<{ ok: boolean }[]>`SELECT app_can_see_memberships(${t.a.id}) AS ok`);
    expect(ok!.ok).toBe(true);
  });
});

describe("the temp-ban sweep (P5)", () => {
  it("releases an expired ban in a members-only child held by a non-member of the root, and still restores others", async () => {
    const t = await tree();
    const gone = await createUser();
    await createMembership(gone.id, t.c.id, { status: "banned" });
    await admin`UPDATE memberships SET banned_until = now() - interval '1 minute'
                 WHERE user_id = ${gone.id} AND group_id = ${t.c.id}`;

    const elsewhere = await createGroup();
    const ordinary = await createUser();
    await createMembership(ordinary.id, elsewhere.id, { status: "banned" });
    await admin`UPDATE memberships SET banned_until = now() - interval '1 minute', joined_at = now() - interval '1 year'
                 WHERE user_id = ${ordinary.id} AND group_id = ${elsewhere.id}`;

    await runExpireTempBansJob(new Date());
    expect(await rowStatus(gone.id, t.c.id)).toBeNull();
    expect(await rowStatus(ordinary.id, elsewhere.id)).toBe("active");
  });
});

describe("the stats scope and the DM-report keys (D14, D6)", () => {
  it("a root's stats scope is its whole live subtree", async () => {
    const t = await tree({ audience: { c: "open", g: "open" } });
    const [row] = await admin<{ ids: string[] }[]>`SELECT app_group_stat_scope(${t.a.id}) AS ids`;
    expect(new Set(row!.ids.map(Number))).toEqual(new Set([t.c.id, t.g.id]));
    const [mid] = await admin<{ ids: string[] }[]>`SELECT app_group_stat_scope(${t.c.id}) AS ids`;
    expect(mid!.ids.map(Number)).toEqual([t.c.id]);
  });
});

describe("app_invite_parent_chain (OSO-1495)", () => {
  async function chain(groupId: number) {
    const rows = await admin<{ group_id: string; name: string; distance: number }[]>`
      SELECT group_id, name, distance FROM app_invite_parent_chain(${groupId})`;
    return rows.map((r) => ({ id: Number(r.group_id), distance: r.distance }));
  }

  it("walks up while the level is members-only, root first", async () => {
    const { a, c, g } = await tree();
    expect(await chain(g.id)).toEqual([{ id: a.id, distance: 2 }, { id: c.id, distance: 1 }]);
  });

  it("stops at the first open level", async () => {
    const { c, g } = await tree({ audience: { c: "open" } });
    expect(await chain(g.id)).toEqual([{ id: c.id, distance: 1 }]);
  });

  it("is empty for a top-level group and an open sub-group", async () => {
    const { a } = await tree();
    expect(await chain(a.id)).toEqual([]);
    const open = await tree({ audience: { c: "open", g: "open" } });
    expect(await chain(open.c.id)).toEqual([]);
  });

  // Review fix: a DEFINER function that names Skjult groups is the app's alone.
  it("is not executable by PUBLIC", async () => {
    for (const fn of ["app_invite_parent_chain(bigint)", "app_join_link_parent_chains(bigint)", "app_group_invite_link_creator_by_token_hash(text)"]) {
      const [r] = await admin<{ ok: boolean }[]>`SELECT has_function_privilege('public', ${fn}, 'execute') AS ok`;
      expect(r!.ok, fn).toBe(false);
    }
  });

  it("names the group", async () => {
    const { a, g } = await tree();
    const [row] = await admin<{ name: string }[]>`
      SELECT name FROM app_invite_parent_chain(${g.id}) WHERE group_id = ${a.id}`;
    expect(row).toEqual({ name: a.name });
  });
});
