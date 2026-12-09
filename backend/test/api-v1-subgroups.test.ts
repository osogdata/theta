import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fromCheckViolation, toProblem } from "../src/http/problems.ts";
import { QUEUES, RecordingQueue, jobQueue, setJobQueue } from "../src/modules/notifications/queue.ts";
import { buildServer } from "../src/server.ts";
import {
  admin,
  closeFactories,
  createGroup,
  createMembership,
  createPost,
  createUser,
  uniq,
  type Privacy,
  type SeededGroup,
} from "./factories.ts";
import { seedEvent } from "./events-fixtures.ts";
import { createDmReport, signIn } from "./groups-factories.ts";

/**
 * SUB-GROUPS ON THE WIRE — OSO-1452 (audience), OSO-1375 (depth 3),
 * OSO-1361 (detach / attach). The database half is test/subgroups-tree.test.ts.
 *
 * Access control first: an outsider of a members-only sub-group gets the
 * same 404 as for a group that does not exist, everywhere (D4); a parent
 * member gets what Offentlig / Privat / Skjult give "everyone"; staff get the
 * shell and never the content (P8). Then the writes that move the tree and
 * the previews that say what they will do.
 */

let app: FastifyInstance;
const CLIENT = { "x-theta-client": "theta-test/1.0" };

beforeAll(async () => {
  app = await buildServer();
});

afterAll(async () => {
  await app.close();
  await closeFactories();
});

interface Actor {
  id: number;
  cookie: string;
}

async function actor(opts: { admin?: boolean; name?: string } = {}): Promise<Actor> {
  const user = await createUser({ name: opts.name ?? uniq("Person"), ...(opts.admin ? { admin: true } : {}) });
  return { id: user.id, cookie: await signIn(user.id) };
}

function get(url: string, who?: Actor | null) {
  return app.inject({ method: "GET", url, ...(who ? { headers: { cookie: who.cookie } } : {}) });
}

function write(method: "POST" | "PUT" | "PATCH" | "DELETE", url: string, who: Actor | null, body?: unknown, extra: Record<string, string> = {}) {
  return app.inject({
    method,
    url,
    headers: { ...CLIENT, ...extra, ...(who ? { cookie: who.cookie } : {}) },
    ...(body === undefined ? {} : { payload: body as object }),
  });
}

const data = <T = Record<string, unknown>>(res: { body: string }) => JSON.parse(res.body).data as T;
const error = (res: { body: string }) => JSON.parse(res.body).error as { code: string; message: string; fields: { path: string; code: string }[] | null };

/** A (root) > C > G; C and G members-only unless said otherwise. */
async function tree(opts: {
  privacy?: { a?: Privacy; c?: Privacy; g?: Privacy };
  audience?: { c?: "open" | "members_only"; g?: "open" | "members_only" };
} = {}) {
  const a = await createGroup({ name: uniq("Rod"), privacyLevel: opts.privacy?.a ?? "public_group" });
  const c = await createGroup({
    name: uniq("Barn"),
    privacyLevel: opts.privacy?.c ?? "public_group",
    parentId: a.id,
    audience: opts.audience?.c ?? "members_only",
  });
  const g = await createGroup({
    name: uniq("Barnebarn"),
    privacyLevel: opts.privacy?.g ?? "public_group",
    parentId: c.id,
    audience: opts.audience?.g ?? "members_only",
  });
  return { a, c, g };
}

async function join(who: Actor, ...groups: SeededGroup[]) {
  for (const group of groups) await createMembership(who.id, group.id);
}

async function rowStatus(userId: number, groupId: number): Promise<string | null> {
  const [row] = await admin<{ status: string }[]>`
    SELECT status FROM memberships WHERE user_id = ${userId} AND group_id = ${groupId}`;
  return row?.status ?? null;
}

describe("Group on the wire: depth, audience, ancestors (D12)", () => {
  it("gives a parent member the whole path, root first, each with its depth", async () => {
    const t = await tree();
    const insider = await actor();
    await join(insider, t.a, t.c, t.g);
    const res = await get(`/api/v1/groups/${t.g.id}`, insider);
    expect(res.statusCode).toBe(200);
    const group = data(res);
    expect(group).toMatchObject({
      depth: 3,
      audience: "members_only",
      ancestors: [
        { id: t.a.id, slug: String(t.a.id), name: t.a.name, depth: 1 },
        { id: t.c.id, slug: String(t.c.id), name: t.c.name, depth: 2 },
      ],
      parentGroup: { id: t.c.id, name: t.c.name },
    });
    const top = data(await get(`/api/v1/groups/${t.a.id}`, insider));
    expect(top).toMatchObject({ depth: 1, audience: null, ancestors: [] });
  });

  it("leaves out an ancestor the viewer may not list, and never names it", async () => {
    const t = await tree({ privacy: { c: "secret_group" }, audience: { c: "open", g: "open" } });
    const outsider = await actor();
    const res = await get(`/api/v1/groups/${t.g.id}`, outsider);
    expect(res.statusCode).toBe(200);
    const group = data<{ depth: number; ancestors: { id: number }[]; parentGroup: unknown }>(res);
    expect(group.depth).toBe(3);
    expect(group.ancestors.map((a) => a.id)).toEqual([t.a.id]);
    expect(group.parentGroup).toBeNull();
    expect(res.body).not.toContain(t.c.name);
  });

  it("publishes maxGroupDepth 3", async () => {
    const res = await get("/api/v1/meta");
    expect(data<{ policy: { maxGroupDepth: number } }>(res).policy.maxGroupDepth).toBe(3);
  });
});

describe("D4: who may open, read and join a members-only sub-group", () => {
  it("is a 404 for an outsider and anonymous on the shell and everything beneath", async () => {
    const t = await tree();
    const outsider = await actor();
    const grandparentOnly = await actor();
    await join(grandparentOnly, t.a);
    for (const who of [null, outsider]) {
      // (Anonymous gets a 401 on the member list before any group is resolved: it lists people.)
      const urls = [`/api/v1/groups/${t.c.id}`, `/api/v1/groups/${t.c.id}/posts`, ...(who ? [`/api/v1/groups/${t.c.id}/members`] : [])];
      for (const url of urls) {
        expect((await get(url, who)).statusCode, `${url} as ${who ? "outsider" : "anonymous"}`).toBe(404);
      }
    }
    expect((await write("PUT", `/api/v1/groups/${t.c.id}/membership`, outsider, {})).statusCode).toBe(404);
    expect(await rowStatus(outsider.id, t.c.id)).toBeNull();
    // N3: a member of the grandparent only is an outsider to the grandchild.
    expect((await get(`/api/v1/groups/${t.g.id}`, grandparentOnly)).statusCode).toBe(404);
  });

  it("lets a parent member read an Offentlig one and join it, and only apply to a Privat one", async () => {
    const t = await tree({ privacy: { g: "private_group" } });
    const parentMember = await actor();
    await join(parentMember, t.a);

    const shell = await get(`/api/v1/groups/${t.c.id}`, parentMember);
    expect(shell.statusCode).toBe(200);
    expect(data<{ can: { readContent: boolean; join: boolean } }>(shell).can).toMatchObject({ readContent: true, join: true });
    expect((await get(`/api/v1/groups/${t.c.id}/posts`, parentMember)).statusCode).toBe(200);
    const joined = await write("PUT", `/api/v1/groups/${t.c.id}/membership`, parentMember, {});
    expect(joined.statusCode).toBeLessThan(300);
    expect(await rowStatus(parentMember.id, t.c.id)).toBe("active");

    // G is Privat under C, which they are now in: the shell opens, the content does not.
    const privateShell = await get(`/api/v1/groups/${t.g.id}`, parentMember);
    expect(privateShell.statusCode).toBe(200);
    expect(data<{ can: { readContent: boolean } }>(privateShell).can.readContent).toBe(false);
    expect((await get(`/api/v1/groups/${t.g.id}/posts`, parentMember)).statusCode).toBe(404);
  });

  it("gives staff the shell and the move, never the content or the join (P8)", async () => {
    const t = await tree({ privacy: { c: "private_group" } });
    const staff = await actor({ admin: true });
    const shell = await get(`/api/v1/groups/${t.c.id}`, staff);
    expect(shell.statusCode).toBe(200);
    expect(data<{ can: Record<string, boolean> }>(shell).can).toMatchObject({ readContent: false, join: false, move: true, administer: false });
    expect((await get(`/api/v1/groups/${t.c.id}/posts`, staff)).statusCode).toBe(404);
    const refused = await write("PUT", `/api/v1/groups/${t.c.id}/membership`, staff, {});
    expect(refused.statusCode).toBe(403);
    expect(error(refused).code).toBe("parentMembershipRequired");
  });

  it("makes an ancestor's admin an admin of the whole subtree (D6), a moderator nothing (N4)", async () => {
    const t = await tree({ privacy: { c: "private_group", g: "private_group" } });
    const rootAdmin = await actor();
    await createMembership(rootAdmin.id, t.a.id, { role: "admin" });
    const rootModerator = await actor();
    await createMembership(rootModerator.id, t.a.id, { role: "moderator" });

    const asAdmin = await get(`/api/v1/groups/${t.g.id}`, rootAdmin);
    expect(asAdmin.statusCode).toBe(200);
    expect(data<{ can: Record<string, boolean> }>(asAdmin).can).toMatchObject({ administer: true, moderate: true, readContent: true, createSubGroup: false, move: true });
    expect(data<{ can: Record<string, boolean> }>(await get(`/api/v1/groups/${t.c.id}`, rootAdmin)).can.createSubGroup).toBe(true);

    const asModerator = await get(`/api/v1/groups/${t.c.id}`, rootModerator);
    expect(asModerator.statusCode).toBe(200);
    expect(data<{ can: Record<string, boolean> }>(asModerator).can).toMatchObject({ moderate: false, administer: false, readContent: false });
  });

  it("keeps members-only sub-groups out of every listing for outsiders, and in for parent members (D11)", async () => {
    const tag = uniq("Lytter");
    const a = await createGroup({ name: `${tag} rod` });
    const c = await createGroup({ name: `${tag} kun medlemmer`, parentId: a.id, audience: "members_only" });
    const open = await createGroup({ name: `${tag} for alle`, parentId: a.id, audience: "open" });
    const outsider = await actor();
    const parentMember = await actor();
    await join(parentMember, a);

    const ids = async (url: string, who: Actor | null) =>
      data<{ id: number }[]>(await get(url, who)).map((g) => g.id);
    const q = encodeURIComponent(tag);
    for (const who of [null, outsider]) {
      expect(await ids(`/api/v1/groups?q=${q}`, who)).not.toContain(c.id);
      expect(await ids(`/api/v1/groups?q=${q}`, who)).toContain(open.id);
      expect(await ids(`/api/v1/groups?parent=${a.id}`, who)).toEqual([open.id]);
      const count = data<{ total: number }>(await get(`/api/v1/group-count?q=${q}`, who));
      expect(count.total).toBe(2);
      expect(data<{ subGroupCount: number }>(await get(`/api/v1/groups/${a.id}`, who)).subGroupCount).toBe(1);
    }
    expect(await ids(`/api/v1/groups?q=${q}`, parentMember)).toContain(c.id);
    expect(new Set(await ids(`/api/v1/groups?parent=${a.id}`, parentMember))).toEqual(new Set([c.id, open.id]));
    expect(data<{ total: number }>(await get(`/api/v1/group-count?q=${q}`, parentMember)).total).toBe(3);
    expect(data<{ subGroupCount: number }>(await get(`/api/v1/groups/${a.id}`, parentMember)).subGroupCount).toBe(2);
    // Anbefalet lists it for them too, unpenalised as a sub-group of theirs.
    expect(await ids(`/api/v1/groups?q=${q}&sort=recommended`, parentMember)).toContain(c.id);
  });

  it("N8: a public post in a members-only sub-group is not readable at its address by an outsider", async () => {
    const t = await tree({ privacy: { c: "private_group" } });
    const author = await actor();
    await join(author, t.a, t.c);
    const postId = await createPost({ groupId: t.c.id, authorId: author.id, bodyRaw: "Kun for os" });
    await admin`UPDATE posts SET is_public = true WHERE id = ${postId}`;
    expect((await get(`/api/v1/posts/${postId}`, null)).statusCode).toBe(404);
    expect((await get(`/api/v1/posts/${postId}`, await actor())).statusCode).toBe(404);
    expect((await get(`/api/v1/posts/${postId}`, author)).statusCode).toBe(200);
  });
});

describe("D4 and N8 for events in a members-only sub-group", () => {
  it("hides plain, public and private events from outsiders, and the private one from parent members too", async () => {
    const t = await tree();
    const author = await actor();
    await join(author, t.a, t.c);
    const plain = await seedEvent({ authorId: author.id, groupIds: [t.c.id] });
    const flagged = await seedEvent({ authorId: author.id, groupIds: [t.c.id] });
    // N8: the public flag does not apply in a members-only sub-group (P9).
    await admin`UPDATE events SET is_public = true WHERE id = ${flagged.id}`;
    const secret = await seedEvent({ authorId: author.id, groupIds: [t.c.id], isPrivate: true });
    const parentMember = await actor();
    await join(parentMember, t.a);

    for (const who of [null, await actor()]) {
      for (const e of [plain, flagged, secret]) {
        expect((await get(`/api/v1/events/${e.id}`, who)).statusCode, `${e.title} as ${who ? "outsider" : "anonymous"}`).toBe(404);
      }
    }
    const asParent = await get(`/api/v1/events/${flagged.id}`, parentMember);
    expect(asParent.statusCode).toBe(200);
    expect(data<{ isPubliclyVisible: boolean; groups: { id: number }[] }>(asParent)).toMatchObject({
      isPubliclyVisible: false,
      groups: [{ id: t.c.id }],
    });
    expect((await get(`/api/v1/events/${plain.id}`, parentMember)).statusCode).toBe(200);
    expect((await get(`/api/v1/events/${secret.id}`, parentMember)).statusCode).toBe(404);
    expect((await get(`/api/v1/events/${secret.id}`, author)).statusCode).toBe(200);
  });

  it("never names the members-only host to somebody who sees the event through another group", async () => {
    const t = await tree();
    const elsewhere = await createGroup({ name: uniq("Andetsteds"), privacyLevel: "public_group" });
    const author = await actor();
    await join(author, t.a, t.c, elsewhere);
    const shared = await seedEvent({ authorId: author.id, groupIds: [t.c.id, elsewhere.id] });

    const outsider = await actor();
    const res = await get(`/api/v1/events/${shared.id}`, outsider);
    expect(res.statusCode).toBe(200);
    expect(data<{ groups: { id: number }[] }>(res).groups.map((g) => g.id)).toEqual([elsewhere.id]);
    expect(res.body).not.toContain(t.c.name);

    const parentMember = await actor();
    await join(parentMember, t.a);
    const named = data<{ groups: { id: number }[] }>(await get(`/api/v1/events/${shared.id}`, parentMember));
    expect(new Set(named.groups.map((g) => g.id))).toEqual(new Set([t.c.id, elsewhere.id]));
  });
});

describe("PATCH audience and its preview (D5, P16)", () => {
  async function flippable() {
    const t = await tree({ audience: { c: "open", g: "members_only" } });
    const cAdmin = await actor({ name: uniq("Admin") });
    await join(cAdmin, t.a);
    await createMembership(cAdmin.id, t.c.id, { role: "admin" });
    const insider = await actor();
    await join(insider, t.a, t.c, t.g);
    const outsider = await actor({ name: uniq("Udenfor") });
    await join(outsider, t.c);
    const applicant = await actor();
    await createMembership(applicant.id, t.c.id, { status: "pending" });
    return { t, cAdmin, insider, outsider, applicant };
  }

  it("previews who would go, refuses the switch with 409 without confirmRemovals, and removes them with it", async () => {
    const { t, cAdmin, insider, outsider, applicant } = await flippable();

    const preview = await get(`/api/v1/groups/${t.c.id}/audience-preview?audience=members_only`, cAdmin);
    expect(preview.statusCode).toBe(200);
    const p = data<{ removed: { user: { id: number }; status: string }[]; removedCount: number; descendantRemovedCount: number; actorRemoved: boolean }>(preview);
    expect(new Set(p.removed.map((r) => `${r.user.id}:${r.status}`))).toEqual(
      new Set([`${outsider.id}:active`, `${applicant.id}:pending`]),
    );
    expect(p).toMatchObject({ removedCount: 2, descendantRemovedCount: 0, actorRemoved: false });
    expect((await get(`/api/v1/groups/${t.c.id}/audience-preview?audience=open`, cAdmin)).statusCode).toBe(200);

    const refused = await write("PATCH", `/api/v1/groups/${t.c.id}`, cAdmin, { audience: "members_only" });
    expect(refused.statusCode).toBe(409);
    expect(error(refused).code).toBe("audienceChangeRemovesMembers");
    expect(await rowStatus(outsider.id, t.c.id)).toBe("active");
    const [still] = await admin<{ audience: string }[]>`SELECT audience FROM groups WHERE id = ${t.c.id}`;
    expect(still!.audience).toBe("open");

    const done = await write("PATCH", `/api/v1/groups/${t.c.id}`, cAdmin, { audience: "members_only", confirmRemovals: true });
    expect(done.statusCode).toBe(200);
    expect(data(done)).toMatchObject({ audience: "members_only" });
    expect(await rowStatus(outsider.id, t.c.id)).toBeNull();
    expect(await rowStatus(applicant.id, t.c.id)).toBeNull();
    expect(await rowStatus(insider.id, t.c.id)).toBe("active");

    // Back to open removes nobody and needs no confirmation.
    const back = await write("PATCH", `/api/v1/groups/${t.c.id}`, cAdmin, { audience: "open" });
    expect(back.statusCode).toBe(200);
    expect(await rowStatus(insider.id, t.c.id)).toBe("active");
  });

  it("counts the cascade below, and switches without confirmation when nobody would go", async () => {
    const t = await tree({ audience: { c: "open", g: "members_only" } });
    const cAdmin = await actor();
    await join(cAdmin, t.a);
    await createMembership(cAdmin.id, t.c.id, { role: "admin" });
    const outsider = await actor();
    await join(outsider, t.c, t.g);
    const p = data<{ removedCount: number; descendantRemovedCount: number }>(
      await get(`/api/v1/groups/${t.c.id}/audience-preview?audience=members_only`, cAdmin),
    );
    expect(p).toMatchObject({ removedCount: 1, descendantRemovedCount: 1 });

    const clean = await tree({ audience: { c: "open" } });
    const cleanAdmin = await actor();
    await join(cleanAdmin, clean.a);
    await createMembership(cleanAdmin.id, clean.c.id, { role: "admin" });
    const res = await write("PATCH", `/api/v1/groups/${clean.c.id}`, cleanAdmin, { audience: "members_only" });
    expect(res.statusCode).toBe(200);
  });

  // OSO-1495 (D9 revised): accepting such an invitation now joins the parent, so it is kept.
  it("keeps open email invitations to people outside the parent", async () => {
    const t = await tree({ audience: { c: "open" } });
    const cAdmin = await actor();
    await join(cAdmin, t.a);
    await createMembership(cAdmin.id, t.c.id, { role: "admin" });
    const outsider = await createUser();
    const insider = await createUser();
    await createMembership(insider.id, t.a.id);
    const key = () => ({ "idempotency-key": uniq("invite-key-0000") });
    const nobody = `${uniq("ingen")}@example.test`;
    for (const email of [nobody, outsider.email, insider.email]) {
      expect((await write("POST", `/api/v1/groups/${t.c.id}/invites`, cAdmin, { email }, key())).statusCode).toBe(201);
    }

    const p = data<{ removed: unknown[]; removedCount: number; withdrawnInviteCount: number }>(
      await get(`/api/v1/groups/${t.c.id}/audience-preview?audience=members_only`, cAdmin),
    );
    expect(p).toMatchObject({ removed: [], removedCount: 0, withdrawnInviteCount: 0 });

    const open = async () =>
      (await admin<{ email: string }[]>`
        SELECT email FROM invites WHERE group_id = ${t.c.id} AND accepted_at IS NULL AND declined_at IS NULL`).map((r) => r.email).sort();
    expect((await write("PATCH", `/api/v1/groups/${t.c.id}`, cAdmin, { audience: "members_only" })).statusCode).toBe(200);
    expect(await open()).toEqual([nobody, outsider.email, insider.email].sort());
    expect(await rowStatus(outsider.id, t.c.id)).toBe("invited");
  });

  it("does not count the invitation of somebody `removed` already names by an active row", async () => {
    const t = await tree({ audience: { c: "open" } });
    const cAdmin = await actor();
    await join(cAdmin, t.a);
    await createMembership(cAdmin.id, t.c.id, { role: "admin" });
    const outsider = await createUser();
    expect(
      (await write("POST", `/api/v1/groups/${t.c.id}/invites`, cAdmin, { email: outsider.email }, { "idempotency-key": uniq("invite-key-0000") })).statusCode,
    ).toBe(201);
    // They joined the open group directly; the invitation stays unaccepted.
    await admin`UPDATE memberships SET status = 'active' WHERE user_id = ${outsider.id} AND group_id = ${t.c.id}`;
    const p = data<{ removed: { user: { id: number }; status: string }[]; removedCount: number; withdrawnInviteCount: number }>(
      await get(`/api/v1/groups/${t.c.id}/audience-preview?audience=members_only`, cAdmin),
    );
    expect(p.removed.map((r) => `${r.user.id}:${r.status}`)).toEqual([`${outsider.id}:active`]);
    expect(p).toMatchObject({ removedCount: 1, withdrawnInviteCount: 0 });
  });

  it("refuses an admin who is not a parent member (P16), before writing, never with a 500", async () => {
    const t = await tree({ audience: { c: "open" } });
    const cAdmin = await actor();
    await createMembership(cAdmin.id, t.c.id, { role: "admin" });

    const preview = data<{ actorRemoved: boolean }>(await get(`/api/v1/groups/${t.c.id}/audience-preview?audience=members_only`, cAdmin));
    expect(preview.actorRemoved).toBe(true);

    for (const body of [{ audience: "members_only" }, { audience: "members_only", confirmRemovals: true }]) {
      const res = await write("PATCH", `/api/v1/groups/${t.c.id}`, cAdmin, body);
      expect(res.statusCode).toBe(403);
      expect(error(res).code).toBe("parentMembershipRequired");
      expect(error(res).message).toContain(t.a.name);
    }
    expect(await rowStatus(cAdmin.id, t.c.id)).toBe("active");
  });

  it("is 422 on a top-level group, 403 for a member, 404 preview for a member", async () => {
    const t = await tree({ audience: { c: "open" } });
    const aAdmin = await actor();
    await createMembership(aAdmin.id, t.a.id, { role: "admin" });
    const topLevel = await write("PATCH", `/api/v1/groups/${t.a.id}`, aAdmin, { audience: "open" });
    expect(topLevel.statusCode).toBe(422);
    expect(error(topLevel).fields?.map((f) => f.path)).toEqual(["audience"]);
    expect((await get(`/api/v1/groups/${t.a.id}/audience-preview?audience=members_only`, aAdmin)).statusCode).toBe(422);

    const plain = await actor();
    await join(plain, t.a, t.c);
    expect((await write("PATCH", `/api/v1/groups/${t.c.id}`, plain, { audience: "members_only" })).statusCode).toBe(403);
    expect((await get(`/api/v1/groups/${t.c.id}/audience-preview?audience=members_only`, plain)).statusCode).toBe(404);
  });

  it("D7: lets a sub-group be made more open than its parent (no longer a 500)", async () => {
    const t = await tree({ privacy: { a: "secret_group", c: "secret_group" }, audience: { c: "open" } });
    const aAdmin = await actor();
    await createMembership(aAdmin.id, t.a.id, { role: "admin" });
    const res = await write("PATCH", `/api/v1/groups/${t.c.id}`, aAdmin, { privacyLevel: "public_group" });
    expect(res.statusCode).toBe(200);
    expect(data(res)).toMatchObject({ privacyLevel: "public_group" });
  });

  it("refuses depth and ancestors by name", async () => {
    const t = await tree({ audience: { c: "open" } });
    const aAdmin = await actor();
    await createMembership(aAdmin.id, t.a.id, { role: "admin" });
    const res = await write("PATCH", `/api/v1/groups/${t.c.id}`, aAdmin, { depth: 1, ancestors: [] });
    expect(res.statusCode).toBe(400);
    expect(error(res).fields?.map((f) => f.path).sort()).toEqual(["ancestors", "depth"]);
  });
});

describe("POST /groups/{ref}/move and its preview and targets (D13)", () => {
  it("detaches with the privacy asked for, and needs one", async () => {
    const t = await tree({ privacy: { c: "private_group" }, audience: { c: "open", g: "open" } });
    const rootAdmin = await actor();
    await createMembership(rootAdmin.id, t.a.id, { role: "admin" });

    const missing = await write("POST", `/api/v1/groups/${t.c.id}/move`, rootAdmin, { parentGroupId: null });
    expect(missing.statusCode).toBe(422);
    expect(error(missing).fields?.map((f) => f.path)).toEqual(["privacyLevel"]);

    const preview = await get(`/api/v1/groups/${t.c.id}/move-preview?parentGroupId=&privacyLevel=public_group`, rootAdmin);
    expect(preview.statusCode).toBe(200);
    expect(data(preview)).toEqual({ audience: null, removedCount: 0, actorRemoved: false });

    // The ancestor's admin detaches it: 200, though they no longer administer it.
    const res = await write("POST", `/api/v1/groups/${t.c.id}/move`, rootAdmin, { parentGroupId: null, privacyLevel: "public_group" });
    expect(res.statusCode).toBe(200);
    expect(data(res)).toMatchObject({ depth: 1, audience: null, ancestors: [], privacyLevel: "public_group", can: { administer: false } });
    const [row] = await admin<{ parent_id: number | null; activity_pub_enabled: boolean }[]>`
      SELECT parent_id, activity_pub_enabled FROM groups WHERE id = ${t.c.id}`;
    expect(row).toEqual({ parent_id: null, activity_pub_enabled: false });
    // Its own sub-group came with it.
    const [g] = await admin<{ d: number }[]>`SELECT app_group_depth(${t.g.id}) AS d`;
    expect(g!.d).toBe(2);
  });

  it("attaches for an admin of both, 403 for an admin of one, and lets staff do both", async () => {
    const x = await createGroup({ name: uniq("X") });
    const y = await createGroup({ name: uniq("Y") });
    const xAdmin = await actor();
    await createMembership(xAdmin.id, x.id, { role: "admin" });

    const forbidden = await write("POST", `/api/v1/groups/${x.id}/move`, xAdmin, { parentGroupId: y.id });
    expect(forbidden.statusCode).toBe(403);
    expect(error(forbidden).message).toContain("begge");
    expect((await get(`/api/v1/groups/${x.id}/move-preview?parentGroupId=${y.id}`, xAdmin)).statusCode).toBe(403);

    // Somebody who administers neither cannot even preview.
    expect((await get(`/api/v1/groups/${x.id}/move-preview?parentGroupId=${y.id}`, await actor())).statusCode).toBe(404);
    expect((await write("POST", `/api/v1/groups/${x.id}/move`, await actor(), { parentGroupId: y.id })).statusCode).toBe(403);

    await createMembership(xAdmin.id, y.id, { role: "admin" });
    const preview = data<{ audience: string }>(await get(`/api/v1/groups/${x.id}/move-preview?parentGroupId=${y.id}`, xAdmin));
    const moved = await write("POST", `/api/v1/groups/${x.id}/move`, xAdmin, { parentGroupId: y.id });
    expect(moved.statusCode).toBe(200);
    // D13 mirrors D5: everybody in X (the admin) is a member of Y.
    expect(preview.audience).toBe("members_only");
    expect(data(moved)).toMatchObject({ depth: 2, audience: "members_only", parentGroup: { id: y.id } });

    // Moving to the current parent writes nothing.
    expect((await write("POST", `/api/v1/groups/${x.id}/move`, xAdmin, { parentGroupId: y.id })).statusCode).toBe(200);

    const staff = await actor({ admin: true });
    const back = await write("POST", `/api/v1/groups/${x.id}/move`, staff, { parentGroupId: null, privacyLevel: "secret_group" });
    expect(back.statusCode).toBe(200);
    expect(data(back)).toMatchObject({ depth: 1, privacyLevel: "secret_group" });
  });

  it("attach stays open when somebody in it is not in the new parent, and removes nobody", async () => {
    const x = await createGroup({ name: uniq("X") });
    const y = await createGroup({ name: uniq("Y") });
    const both = await actor();
    await createMembership(both.id, x.id, { role: "admin" });
    await createMembership(both.id, y.id, { role: "admin" });
    const stranger = await actor();
    await join(stranger, x);
    const preview = data<{ audience: string; removedCount: number }>(await get(`/api/v1/groups/${x.id}/move-preview?parentGroupId=${y.id}`, both));
    expect(preview).toMatchObject({ audience: "open", removedCount: 0 });
    const moved = await write("POST", `/api/v1/groups/${x.id}/move`, both, { parentGroupId: y.id });
    expect(data(moved)).toMatchObject({ audience: "open" });
    expect(await rowStatus(stranger.id, x.id)).toBe("active");
  });

  it("attach stays open while an email invitation to somebody outside the new parent is open", async () => {
    const x = await createGroup({ name: uniq("X") });
    const y = await createGroup({ name: uniq("Y") });
    const both = await actor();
    await createMembership(both.id, x.id, { role: "admin" });
    await createMembership(both.id, y.id, { role: "admin" });
    const invited = await write("POST", `/api/v1/groups/${x.id}/invites`, both, { email: `${uniq("ingen")}@example.test` }, { "idempotency-key": uniq("invite-key-0000") });
    expect(invited.statusCode).toBe(201);
    const preview = data<{ audience: string }>(await get(`/api/v1/groups/${x.id}/move-preview?parentGroupId=${y.id}`, both));
    expect(preview.audience).toBe("open");
    const moved = await write("POST", `/api/v1/groups/${x.id}/move`, both, { parentGroupId: y.id });
    expect(data(moved)).toMatchObject({ audience: "open" });
  });

  it("attach stays open while the group hosts a public post or a public event (0137's (b), P9)", async () => {
    const y = await createGroup({ name: uniq("Y") });
    const both = await actor();
    await createMembership(both.id, y.id, { role: "admin" });
    const withPost = await createGroup({ name: uniq("Opslag") });
    const withEvent = await createGroup({ name: uniq("Begivenhed") });
    for (const x of [withPost, withEvent]) await createMembership(both.id, x.id, { role: "admin" });
    const postId = await createPost({ groupId: withPost.id, authorId: both.id, bodyRaw: "For alle" });
    await admin`UPDATE posts SET is_public = true WHERE id = ${postId}`;
    const event = await seedEvent({ authorId: both.id, groupIds: [withEvent.id] });
    await admin`UPDATE events SET is_public = true WHERE id = ${event.id}`;

    for (const x of [withPost, withEvent]) {
      const preview = data<{ audience: string }>(await get(`/api/v1/groups/${x.id}/move-preview?parentGroupId=${y.id}`, both));
      expect(preview.audience).toBe("open");
      const moved = await write("POST", `/api/v1/groups/${x.id}/move`, both, { parentGroupId: y.id });
      expect(data(moved)).toMatchObject({ audience: "open" });
    }
    // Still public: nothing was un-published by the move.
    expect((await get(`/api/v1/posts/${postId}`, null)).statusCode).toBe(200);

    // The same group with no public content left becomes members-only (control).
    const plain = await createGroup({ name: uniq("Ren") });
    await createMembership(both.id, plain.id, { role: "admin" });
    await createPost({ groupId: plain.id, authorId: both.id, bodyRaw: "Kun for os" });
    const moved = await write("POST", `/api/v1/groups/${plain.id}/move`, both, { parentGroupId: y.id });
    expect(data(moved)).toMatchObject({ audience: "members_only" });
  });

  it("a members-only sub-group with an old public flag stays members-only when attached elsewhere", async () => {
    // P9 hides a flag in a members-only group but never clears it; the move
    // must not count such dormant content as public and re-open the group.
    const t = await tree({ audience: { c: "open" } });
    const y = await createGroup({ name: uniq("Y") });
    const both = await actor();
    for (const g of [t.a, t.c, y]) await createMembership(both.id, g.id, { role: "admin" });
    const postId = await createPost({ groupId: t.c.id, authorId: both.id, bodyRaw: "For alle" });
    await admin`UPDATE posts SET is_public = true WHERE id = ${postId}`;
    const event = await seedEvent({ authorId: both.id, groupIds: [t.c.id] });
    await admin`UPDATE events SET is_public = true WHERE id = ${event.id}`;
    expect((await get(`/api/v1/posts/${postId}`, null)).statusCode).toBe(200);

    const flipped = await write("PATCH", `/api/v1/groups/${t.c.id}`, both, { audience: "members_only" });
    expect(data(flipped)).toMatchObject({ audience: "members_only" });
    expect((await get(`/api/v1/posts/${postId}`, null)).statusCode).not.toBe(200);

    const preview = data<{ audience: string }>(await get(`/api/v1/groups/${t.c.id}/move-preview?parentGroupId=${y.id}`, both));
    expect(preview.audience).toBe("members_only");
    const moved = await write("POST", `/api/v1/groups/${t.c.id}/move`, both, { parentGroupId: y.id });
    expect(data(moved)).toMatchObject({ audience: "members_only", parentGroup: { id: y.id } });
    expect((await get(`/api/v1/posts/${postId}`, null)).statusCode).not.toBe(200);
    const [ev] = await admin<{ pub: boolean }[]>`SELECT app_event_is_public(${event.id}) AS pub`;
    expect(ev!.pub).toBe(false);
  });

  it("refuses a cycle, a too-deep tree and a deleted target with named 422s", async () => {
    const t = await tree({ audience: { c: "open", g: "open" } });
    const staff = await actor({ admin: true });
    const cycle = await write("POST", `/api/v1/groups/${t.a.id}/move`, staff, { parentGroupId: t.g.id });
    expect(cycle.statusCode).toBe(422);
    expect(error(cycle).code).toBe("groupCycle");
    const self = await write("POST", `/api/v1/groups/${t.a.id}/move`, staff, { parentGroupId: t.a.id });
    expect(error(self).code).toBe("groupCycle");

    const x = await createGroup();
    await createGroup({ parentId: x.id });
    const deep = await write("POST", `/api/v1/groups/${x.id}/move`, staff, { parentGroupId: t.c.id });
    expect(deep.statusCode).toBe(422);
    expect(error(deep).code).toBe("groupTooDeep");
    expect((await get(`/api/v1/groups/${x.id}/move-preview?parentGroupId=${t.c.id}`, staff)).statusCode).toBe(422);

    const gone = await createGroup();
    await admin`UPDATE groups SET deleted_at = now() WHERE id = ${gone.id}`;
    const deleted = await write("POST", `/api/v1/groups/${x.id}/move`, staff, { parentGroupId: gone.id });
    expect(deleted.statusCode).toBe(422);
    expect(error(deleted).fields).toEqual([expect.objectContaining({ path: "parentGroupId", code: "notFound" })]);
  });

  it("previews exactly the rows the move then removes, the actor's own included", async () => {
    const t = await tree();
    const rootAdmin = await actor();
    await createMembership(rootAdmin.id, t.a.id, { role: "admin" });
    // A G row standing on A's admin role (C membership by inheritance).
    await createMembership(rootAdmin.id, t.g.id);
    const preview = data<{ removedCount: number; actorRemoved: boolean }>(
      await get(`/api/v1/groups/${t.c.id}/move-preview?privacyLevel=public_group`, rootAdmin),
    );
    expect(preview).toEqual({ audience: null, removedCount: 1, actorRemoved: true });
    expect(await rowStatus(rootAdmin.id, t.g.id)).toBe("active");
    await write("POST", `/api/v1/groups/${t.c.id}/move`, rootAdmin, { parentGroupId: null, privacyLevel: "public_group" });
    expect(await rowStatus(rootAdmin.id, t.g.id)).toBeNull();
  });

  it("re-syncs event cards when a detach changes the privacy (OSO-1209 parity)", async () => {
    const t = await tree({ privacy: { c: "private_group" }, audience: { c: "open", g: "open" } });
    const rootAdmin = await actor();
    await createMembership(rootAdmin.id, t.a.id, { role: "admin" });
    const res = await write("POST", `/api/v1/groups/${t.c.id}/move`, rootAdmin, { parentGroupId: null, privacyLevel: "public_group" });
    expect(res.statusCode).toBe(200);
    const [row] = await admin<{ privacy_level: string; requires_approval: boolean }[]>`
      SELECT privacy_level, requires_approval FROM groups WHERE id = ${t.c.id}`;
    expect(row!.privacy_level).toBe("public_group");
  });

  it("lists the targets the actor administers, a too-deep one greyed out; staff only their own too", async () => {
    const tag = uniq("Mål");
    const t = await tree({ audience: { c: "open", g: "open" } });
    const actorAdmin = await actor();
    await createMembership(actorAdmin.id, t.a.id, { role: "admin" });
    const sibling = await createGroup({ name: `${tag} søskende` });
    await createMembership(actorAdmin.id, sibling.id, { role: "admin" });
    const notMine = await createGroup({ name: `${tag} fremmed` });
    const deepOther = await createGroup({ name: `${tag} dyb` });
    await createMembership(actorAdmin.id, deepOther.id, { role: "admin" });
    const deepChild = await createGroup({ name: `${tag} dyb barn`, parentId: deepOther.id, audience: "open" });

    // C has a child, so C may sit at most at depth 2: under a top-level group.
    const listed = data<{ id: number; unavailableReason: string | null }[]>(await get(`/api/v1/groups/${t.c.id}/move-targets`, actorAdmin));
    const reasons = new Map(listed.map((g) => [g.id, g.unavailableReason]));
    expect(reasons.get(sibling.id)).toBeNull();
    expect(reasons.get(deepOther.id)).toBeNull();
    expect(reasons.has(t.c.id)).toBe(false); // itself
    expect(reasons.has(t.g.id)).toBe(false); // its own subtree
    expect(reasons.has(t.a.id)).toBe(false); // its current parent
    expect(reasons.get(deepChild.id)).toBe("tooDeep"); // shown, but too deep for the moved tree (OSO-1572)
    expect(reasons.has(notMine.id)).toBe(false); // not theirs, not in the tree
    // Pickable first, so the cap never pushes one out for a greyed-out row.
    expect(listed.at(-1)!.id).toBe(deepChild.id);
    // The move refuses what the list greys out.
    const deep = await write("POST", `/api/v1/groups/${t.c.id}/move`, actorAdmin, { parentGroupId: deepChild.id });
    expect(deep.statusCode).toBe(422);
    expect(error(deep).code).toBe("groupTooDeep");

    // Platform staff get no list of every group (Niels 2026-11-24): only the
    // ones they administer, with or without a search.
    const staff = await actor({ admin: true });
    await createMembership(staff.id, sibling.id, { role: "admin" });
    const staffListed = data<{ id: number }[]>(await get(`/api/v1/groups/${t.c.id}/move-targets`, staff)).map((g) => g.id);
    expect(staffListed).toEqual([sibling.id]);
    const found = data<{ id: number }[]>(await get(`/api/v1/groups/${t.c.id}/move-targets?q=${encodeURIComponent(tag)}`, staff)).map((g) => g.id);
    expect(found).toEqual([sibling.id]);
    // The move's own rules are unchanged: staff may still move it under a group they do not administer.
    expect((await get(`/api/v1/groups/${t.c.id}/move-preview?parentGroupId=${notMine.id}`, staff)).statusCode).toBe(200);
    expect((await get(`/api/v1/groups/${t.c.id}/move-targets`, await actor())).statusCode).toBe(404);
  });

  it("lists only the groups the actor administers, inherited too; a sibling they do not is left out and the move refuses it (OSO-1572)", async () => {
    // Faaborg-Midtfyn (L) under DN (A), its admin a member of DN but no DN admin.
    const t = await tree({ audience: { c: "open", g: "open" } });
    const leaf = await createGroup({ name: uniq("Blad"), parentId: t.a.id, audience: "open" });
    const sibling = await createGroup({ name: uniq("Afdelinger"), parentId: t.a.id });
    const leafAdmin = await actor();
    await join(leafAdmin, t.a);
    await createMembership(leafAdmin.id, leaf.id, { role: "admin" });

    const listed = data<{ id: number }[]>(await get(`/api/v1/groups/${leaf.id}/move-targets`, leafAdmin)).map((g) => g.id);
    expect(listed).not.toContain(sibling.id);
    expect(listed).not.toContain(t.c.id);
    expect(listed).not.toContain(t.a.id);

    const refused = await write("POST", `/api/v1/groups/${leaf.id}/move`, leafAdmin, { parentGroupId: sibling.id });
    expect(refused.statusCode).toBe(403);
    expect(error(refused).message).toContain("begge");
    const [row] = await admin<{ parent_id: string }[]>`SELECT parent_id FROM groups WHERE id = ${leaf.id}`;
    expect(Number(row!.parent_id)).toBe(t.a.id);

    // DN's admin administers every group under DN by inheritance: those are listed.
    const rootAdmin = await actor();
    await createMembership(rootAdmin.id, t.a.id, { role: "admin" });
    const reasons = new Map(
      data<{ id: number; unavailableReason: string | null }[]>(await get(`/api/v1/groups/${leaf.id}/move-targets`, rootAdmin)).map((g) => [g.id, g.unavailableReason]),
    );
    expect(reasons.get(sibling.id)).toBeNull();
    expect(reasons.get(t.c.id)).toBeNull();
    expect(reasons.get(t.g.id)).toBe("tooDeep"); // depth 3 + 1
    expect(reasons.has(t.a.id)).toBe(false); // its current parent
  });
});

describe("GET /groups?ancestor= (D14)", () => {
  it("is the whole subtree in pre-order, siblings by createdAt, in one page", async () => {
    const root = await createGroup({ name: uniq("Rod") });
    const second = await createGroup({ name: uniq("Anden"), parentId: root.id, audience: "open" });
    const first = await createGroup({ name: uniq("Første"), parentId: root.id, audience: "open" });
    // created_at decides, not the random ids: make `first` the older one.
    await admin`UPDATE groups SET created_at = now() - interval '2 days' WHERE id = ${first.id}`;
    await admin`UPDATE groups SET created_at = now() - interval '1 day' WHERE id = ${second.id}`;
    const firstChild = await createGroup({ name: uniq("Barn"), parentId: first.id, audience: "open" });

    const res = await get(`/api/v1/groups?ancestor=${root.id}&limit=1&cursor=nonsense`);
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body) as { data: { id: number; depth: number }[]; page: { hasMore: boolean; nextCursor: string | null } };
    expect(body.data.map((g) => g.id)).toEqual([first.id, firstChild.id, second.id]);
    expect(body.data.map((g) => g.depth)).toEqual([2, 3, 2]);
    expect(body.page).toMatchObject({ hasMore: false, nextCursor: null });
    expect((await get(`/api/v1/groups?ancestor=${root.id}&parent=${root.id}`)).statusCode).toBe(400);
    const bad = await get(`/api/v1/groups?ancestor=0`);
    expect(bad.statusCode).toBe(422);
    expect(error(bad).fields?.[0]?.path).toBe("ancestor");
  });
});

describe("leaving and removing cascade (D8) and the previews say so", () => {
  it("lists the members-only sub-groups the viewer also leaves, then leaves them", async () => {
    const t = await tree();
    const open = await createGroup({ name: uniq("Åben"), parentId: t.a.id, audience: "open" });
    const asked = await createGroup({ name: uniq("Anmodet"), parentId: t.a.id, audience: "members_only", privacyLevel: "private_group" });
    const u = await actor();
    await join(u, t.a, t.c, t.g, open);
    // A pending request is withdrawn by the cascade but is not a group they leave.
    await createMembership(u.id, asked.id, { status: "pending" });

    const preview = await get(`/api/v1/groups/${t.a.id}/membership/leave-preview`, u);
    expect(preview.statusCode).toBe(200);
    expect(data<{ alsoLeaves: { id: number }[] }>(preview).alsoLeaves.map((g) => g.id)).toEqual([t.c.id, t.g.id]);
    // A dry run: nothing changed.
    expect(await rowStatus(u.id, t.c.id)).toBe("active");

    expect((await write("DELETE", `/api/v1/groups/${t.a.id}/membership`, u)).statusCode).toBe(204);
    expect(await rowStatus(u.id, t.c.id)).toBeNull();
    expect(await rowStatus(u.id, t.g.id)).toBeNull();
    expect(await rowStatus(u.id, open.id)).toBe("active");
    expect(await rowStatus(u.id, asked.id)).toBeNull();
    expect((await get(`/api/v1/groups/${t.a.id}/membership/leave-preview`, u)).statusCode).toBe(404);
  });

  it("lets a parent moderator see a Privat child in the removal preview and not a Skjult one", async () => {
    const a = await createGroup({ name: uniq("Rod") });
    const privat = await createGroup({ name: uniq("Privat"), parentId: a.id, audience: "members_only", privacyLevel: "private_group" });
    const asked = await createGroup({ name: uniq("Anmodet"), parentId: a.id, audience: "members_only", privacyLevel: "private_group" });
    const skjult = await createGroup({ name: uniq("Skjult"), parentId: a.id, audience: "members_only", privacyLevel: "secret_group" });
    const moderator = await actor();
    await createMembership(moderator.id, a.id, { role: "moderator" });
    const target = await actor();
    await join(target, a, privat, skjult);
    // Only asked to join: the cascade withdraws it, but it is not a group they lose.
    await createMembership(target.id, asked.id, { status: "pending" });

    const res = await get(`/api/v1/groups/${a.id}/members/${target.id}/removal-preview`, moderator);
    expect(res.statusCode).toBe(200);
    const names = data<{ alsoLeaves: { id: number; name: string }[] }>(res).alsoLeaves.map((g) => g.id);
    expect(names).toEqual([privat.id]);
    expect(res.body).not.toContain(skjult.name);
    expect(await rowStatus(target.id, privat.id)).toBe("active");

    const plain = await actor();
    await join(plain, a);
    expect((await get(`/api/v1/groups/${a.id}/members/${target.id}/removal-preview`, plain)).statusCode).toBe(404);
  });

  it("D15: a cascade by leave, expel, ban, flip or move writes no notification and queues no mail", async () => {
    const t = await tree({ audience: { c: "members_only", g: "members_only" } });
    const open = await createGroup({ name: uniq("Åben"), parentId: t.a.id, audience: "open" });
    const aAdmin = await actor();
    await createMembership(aAdmin.id, t.a.id, { role: "admin" });
    // A G row standing on A's admin role, which the detach of C takes (D13).
    await createMembership(aAdmin.id, t.g.id);
    const leaver = await actor();
    const expelled = await actor();
    const banned = await actor();
    for (const who of [leaver, expelled, banned]) await join(who, t.a, t.c, t.g);
    const outsider = await actor();
    await join(outsider, open);
    const people = [leaver, expelled, banned, outsider].map((p) => p.id);
    const subtree = [t.c.id, t.g.id, open.id];
    const before = await admin<{ n: number }[]>`SELECT count(*)::int AS n FROM notifications`;
    const previous = jobQueue();
    const queue = new RecordingQueue();
    setJobQueue(queue);
    try {
      expect((await write("DELETE", `/api/v1/groups/${t.a.id}/membership`, leaver)).statusCode).toBe(204);
      expect((await write("POST", `/api/v1/groups/${t.a.id}/members/${expelled.id}/expel`, aAdmin, { reason: "Ud" })).statusCode).toBe(200);
      expect((await write("POST", `/api/v1/groups/${t.a.id}/members/${banned.id}/ban`, aAdmin, { reason: "Ud" })).statusCode).toBe(200);
      const flipped = await write("PATCH", `/api/v1/groups/${open.id}`, aAdmin, { audience: "members_only", confirmRemovals: true });
      expect(flipped.statusCode).toBe(200);
      expect((await write("POST", `/api/v1/groups/${t.c.id}/move`, aAdmin, { parentGroupId: null, privacyLevel: "private_group" })).statusCode).toBe(200);
    } finally {
      setJobQueue(previous);
    }
    // No push, no mail of any kind was enqueued by any of it.
    const delivery: string[] = [QUEUES.push, QUEUES.pushSummary, QUEUES.emailFlush, QUEUES.email, QUEUES.mail, QUEUES.digest];
    expect(queue.jobs.filter((j) => delivery.includes(j.queue))).toEqual([]);

    // Everybody went from the sub-groups: the cascade ran.
    for (const id of [leaver.id, expelled.id, banned.id]) {
      expect(await rowStatus(id, t.c.id)).toBeNull();
      expect(await rowStatus(id, t.g.id)).toBeNull();
    }
    expect(await rowStatus(outsider.id, open.id)).toBeNull();
    expect(await rowStatus(aAdmin.id, t.g.id)).toBeNull();
    // No bell for the removed people, none about the sub-groups, no mail queued.
    const theirs = await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM notifications
       WHERE user_id = ANY(${people}::bigint[]) OR group_id = ANY(${subtree}::bigint[])`;
    expect(theirs[0]!.n).toBe(0);
    const mails = await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM pending_notification_emails WHERE user_id = ANY(${people}::bigint[])`;
    expect(mails[0]!.n).toBe(0);
    const after = await admin<{ n: number }[]>`SELECT count(*)::int AS n FROM notifications`;
    expect(after[0]!.n).toBe(before[0]!.n);
  });
});

describe("D10: the home feed stays direct membership only", () => {
  it("leaves a members-only sub-group's posts out for a parent member and an ancestor admin who can read them", async () => {
    const t = await tree();
    const parentMember = await actor();
    await join(parentMember, t.a);
    const rootAdmin = await actor();
    await createMembership(rootAdmin.id, t.a.id, { role: "admin" });
    const direct = await actor();
    await join(direct, t.a, t.c);
    const postId = await createPost({ groupId: t.c.id, authorId: direct.id, bodyRaw: "Kun for undergruppen" });

    // They may read it (D4, D6) ...
    expect((await get(`/api/v1/posts/${postId}`, parentMember)).statusCode).toBe(200);
    expect((await get(`/api/v1/posts/${postId}`, rootAdmin)).statusCode).toBe(200);
    // ... but read access is not a subscription.
    const feedIds = async (who: Actor) => {
      const res = await get("/api/v1/feed", who);
      expect(res.statusCode).toBe(200);
      return data<{ post: { id: number } }[]>(res).map((e) => e.post.id);
    };
    expect(await feedIds(parentMember)).not.toContain(postId);
    expect(await feedIds(rootAdmin)).not.toContain(postId);
    expect(await feedIds(direct)).toContain(postId);
  });
});

describe("D4/D11 on the map", () => {
  it("pins a members-only sub-group for parent members only, and counts it for them only", async () => {
    const tag = uniq("Kortet");
    const a = await createGroup({ name: `${tag} rod` });
    const c = await createGroup({ name: `${tag} kun medlemmer`, parentId: a.id, audience: "members_only" });
    const open = await createGroup({ name: `${tag} for alle`, parentId: a.id, audience: "open" });
    const area = "kommune:0461";
    await admin`UPDATE groups SET base_location = ${area}, location_lat = 55.4, location_lng = 10.39
                 WHERE id = ANY(${[c.id, open.id]}::bigint[])`;
    const outsider = await actor();
    const parentMember = await actor();
    await join(parentMember, a);
    const q = encodeURIComponent(tag);

    const pins = async (who: Actor | null) =>
      data<{ id: number }[]>(await get(`/api/v1/group-points?q=${q}&limit=100`, who)).map((g) => g.id);
    const counted = async (who: Actor | null) =>
      data<{ location: string; groupCount: number }[]>(await get(`/api/v1/group-locations?q=${q}&limit=100`, who))
        .find((r) => r.location === area)?.groupCount ?? 0;

    for (const who of [null, outsider]) {
      expect(await pins(who)).toEqual([open.id]);
      expect(await counted(who)).toBe(1);
    }
    expect(new Set(await pins(parentMember))).toEqual(new Set([c.id, open.id]));
    expect(await counted(parentMember)).toBe(2);
  });
});

// D9 (invitations into a members-only sub-group join its parents): test/api-v1-invite-parents.test.ts (OSO-1495).

describe("personal invite links never recommend a members-only sub-group", () => {
  it("refuses it in groupIds", async () => {
    const t = await tree();
    const u = await actor();
    await join(u, t.a, t.c);
    const res = await write("POST", "/api/v1/me/invite-links", u, { groupIds: [t.c.id] });
    expect(res.statusCode).toBe(422);
    expect(error(res).fields?.map((f) => f.path)).toEqual(["groupIds"]);
  });
});

describe("massepost and stats over the whole subtree (D14)", () => {
  it("reaches a grandchild, drops a target outside the tree, and refuses a second-level group", async () => {
    const t = await tree({ audience: { c: "open", g: "open" } });
    const rootAdmin = await actor();
    await createMembership(rootAdmin.id, t.a.id, { role: "admin" });
    const elsewhere = await createGroup();
    const res = await write(
      "POST",
      `/api/v1/groups/${t.a.id}/broadcasts`,
      rootAdmin,
      { bodyMarkdown: "Til alle", targetGroupIds: [t.c.id, t.g.id, elsewhere.id] },
      { "idempotency-key": uniq("broadcast-key-0000") },
    );
    expect(res.statusCode).toBe(202);
    expect(data<{ targetCount: number }>(res).targetCount).toBe(2);

    const cAdmin = await actor();
    await createMembership(cAdmin.id, t.c.id, { role: "admin" });
    const second = await write(
      "POST",
      `/api/v1/groups/${t.c.id}/broadcasts`,
      cAdmin,
      { bodyMarkdown: "Kun ned", targetGroupIds: [t.g.id] },
      { "idempotency-key": uniq("broadcast-key-0000") },
    );
    expect(second.statusCode).toBe(403);

    const stats = data<{ subGroups: { group: { id: number } }[]; groupCount: number }>(await get(`/api/v1/groups/${t.a.id}/stats`, rootAdmin));
    expect(new Set(stats.subGroups.map((s) => s.group.id))).toEqual(new Set([t.c.id, t.g.id]));
  });
});

describe("inherited admins and the DM-report queue (D6)", () => {
  it("lists every ancestor's admin with the group they administer, and null for one the viewer may not list", async () => {
    const t = await tree({ privacy: { c: "secret_group" }, audience: { c: "open", g: "open" } });
    const rootAdmin = await actor({ name: uniq("Rodadmin") });
    await createMembership(rootAdmin.id, t.a.id, { role: "admin" });
    const middleAdmin = await actor({ name: uniq("Mellemadmin") });
    await createMembership(middleAdmin.id, t.c.id, { role: "admin" });
    const reader = await actor();
    await join(reader, t.g);

    const res = await get(`/api/v1/groups/${t.g.id}/members?includeInherited=true`, reader);
    expect(res.statusCode).toBe(200);
    const rows = data<{ user: { id: number }; isInherited: boolean; inheritedFrom: { id: number } | null }[]>(res).filter((m) => m.isInherited);
    const byUser = new Map(rows.map((m) => [m.user.id, m.inheritedFrom]));
    expect(byUser.get(rootAdmin.id)).toMatchObject({ id: t.a.id });
    // C is Skjult and the reader is not in it: the admin is shown, the group is not named.
    expect(byUser.has(middleAdmin.id)).toBe(true);
    expect(byUser.get(middleAdmin.id)).toBeNull();
  });

  it("still lists the admin of a members-only ancestor whose shell the viewer cannot open", async () => {
    // A > C (members-only) > G (open). The reader is in G only, so C is a 404 to them.
    const t = await tree({ audience: { c: "members_only", g: "open" } });
    const rootAdmin = await actor({ name: uniq("Rodadmin") });
    await createMembership(rootAdmin.id, t.a.id, { role: "admin" });
    const middleAdmin = await actor({ name: uniq("Mellemadmin") });
    await join(middleAdmin, t.a);
    await createMembership(middleAdmin.id, t.c.id, { role: "admin" });
    const reader = await actor();
    await join(reader, t.g);
    expect((await get(`/api/v1/groups/${t.c.id}`, reader)).statusCode).toBe(404);

    const res = await get(`/api/v1/groups/${t.g.id}/members?includeInherited=true`, reader);
    expect(res.statusCode).toBe(200);
    const rows = data<{ user: { id: number }; isInherited: boolean; inheritedFrom: { id: number } | null }[]>(res).filter((m) => m.isInherited);
    const byUser = new Map(rows.map((m) => [m.user.id, m.inheritedFrom]));
    expect(byUser.get(rootAdmin.id)).toMatchObject({ id: t.a.id });
    expect(byUser.has(middleAdmin.id)).toBe(true);
    expect(byUser.get(middleAdmin.id)).toBeNull();
    expect(res.body).not.toContain(t.c.name);
  });

  it("lets a root admin work a grandchild's DM reports, and not a root moderator", async () => {
    const t = await tree({ audience: { c: "open", g: "open" } });
    const rootAdmin = await actor();
    await createMembership(rootAdmin.id, t.a.id, { role: "admin" });
    const rootModerator = await actor();
    await createMembership(rootModerator.id, t.a.id, { role: "moderator" });
    const reported = await createUser();
    const reporter = await createUser();
    await createDmReport({ groupId: t.g.id, reportedUserId: reported.id, reportedById: reporter.id });
    expect((await get(`/api/v1/groups/${t.g.id}/dm-reports`, rootAdmin)).statusCode).toBe(200);
    expect((await get(`/api/v1/groups/${t.g.id}/dm-reports`, rootModerator)).statusCode).not.toBe(200);
  });

  it("an ancestor's admin makes you not the sole admin of a sub-group (account deletion)", async () => {
    const t = await tree({ audience: { c: "open", g: "open" } });
    const gAdmin = await actor();
    await createMembership(gAdmin.id, t.g.id, { role: "admin" });
    const lonely = data<{ soleAdminGroups: { id: number }[] }>(await get("/api/v1/me/deletion-preview", gAdmin));
    expect(lonely.soleAdminGroups.map((g) => g.id)).toContain(t.g.id);
    const rootAdmin = await createUser();
    await createMembership(rootAdmin.id, t.a.id, { role: "admin" });
    const covered = data<{ soleAdminGroups: { id: number }[] }>(await get("/api/v1/me/deletion-preview", gAdmin));
    expect(covered.soleAdminGroups.map((g) => g.id)).not.toContain(t.g.id);
  });
});

describe("23514 is a 422, never a 500 (D7)", () => {
  it("maps each named constraint, and a bare one", () => {
    const pg = (constraint_name?: string) => ({ cause: { code: "23514", ...(constraint_name ? { constraint_name } : {}) } });
    expect(toProblem(pg("groups_max_depth"))).toMatchObject({ code: "groupTooDeep", statusCode: 422 });
    expect(toProblem(pg("groups_no_cycle"))).toMatchObject({ code: "groupCycle", statusCode: 422 });
    expect(toProblem(pg("memberships_parent_required"))).toMatchObject({ code: "parentMembershipRequired", statusCode: 403 });
    expect(toProblem(pg("groups_parent_live"))).toMatchObject({ code: "validationFailed", statusCode: 422 });
    expect(toProblem(pg())).toMatchObject({ code: "validationFailed", statusCode: 422 });
    expect(fromCheckViolation("something_else").message).not.toContain("something_else");
  });
});
