import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hashToken, mintToken } from "../src/auth/tokens.ts";
import { groupInviteLinkTokenFor, shortInviteToken } from "../src/modules/auth/tokens.ts";
import { NOTIFICATION_TYPES } from "../src/modules/notifications/types.ts";
import { buildServer } from "../src/server.ts";
import {
  admin,
  closeFactories,
  createGroup,
  createMembership,
  createUser,
  uniq,
  type Privacy,
  type SeededGroup,
} from "./factories.ts";
import { signIn } from "./groups-factories.ts";
import { installMailOutbox, restoreMailOutbox, type MailOutbox } from "./mail-helpers.ts";

/**
 * D9 REVISED — OSO-1495: an invitation into a members-only sub-group, by named
 * invite, open link or signup through either, also joins the parents it
 * requires. Each surface names those parents before, and the accept names the
 * ones it joined. The helper itself is test/parent-chain.test.ts; the guard,
 * the sweep and the SQL chain are test/subgroups-tree.test.ts.
 */

let app: FastifyInstance;
let outbox: MailOutbox;
const CLIENT = { "x-theta-client": "theta-test/1.0" };

beforeAll(async () => {
  app = await buildServer();
  await app.ready();
  outbox = installMailOutbox();
});

afterAll(async () => {
  restoreMailOutbox();
  await app.close();
  await closeFactories();
});

interface Actor {
  id: number;
  email: string;
  cookie: string;
}

async function actor(): Promise<Actor> {
  const user = await createUser({ name: uniq("Person") });
  return { id: user.id, email: user.email, cookie: await signIn(user.id) };
}

function get(url: string, who?: Actor | null) {
  return app.inject({ method: "GET", url: `/api/v1${url}`, ...(who ? { headers: { cookie: who.cookie } } : {}) });
}

function post(url: string, who: Actor | null, body?: unknown) {
  return app.inject({
    method: "POST",
    url: `/api/v1${url}`,
    headers: { ...CLIENT, "idempotency-key": uniq("key-0000000000"), ...(who ? { cookie: who.cookie } : {}) },
    ...(body === undefined ? {} : { payload: body as object }),
  });
}

const data = <T = Record<string, any>>(res: { body: string }) => JSON.parse(res.body).data as T;
const ref = (g: SeededGroup) => ({ id: g.id, slug: String(g.id), name: g.name });

/** A (root) > C > G, C and G members-only. */
async function tree(privacy: { a?: Privacy } = {}) {
  const a = await createGroup({ name: uniq("Horne Land"), privacyLevel: privacy.a ?? "private_group" });
  const c = await createGroup({ name: uniq("Nordbyen"), privacyLevel: "private_group", parentId: a.id, audience: "members_only" });
  const g = await createGroup({ name: uniq("Strikkeklubben"), privacyLevel: "secret_group", parentId: c.id, audience: "members_only" });
  return { a, c, g };
}

async function rows(userId: number) {
  const found = await admin<{ group_id: string; status: string; via_group_id: string | null; invited_by_id: string | null }[]>`
    SELECT group_id, status, via_group_id, invited_by_id FROM memberships WHERE user_id = ${userId}`;
  return new Map(
    found.map((r) => [
      Number(r.group_id),
      { status: r.status, via: r.via_group_id == null ? null : Number(r.via_group_id), by: r.invited_by_id == null ? null : Number(r.invited_by_id) },
    ]),
  );
}

async function linkInto(groupId: number, createdById: number): Promise<string> {
  const token = mintToken();
  await admin`INSERT INTO group_invite_links (group_id, token_hash, created_by_id) VALUES (${groupId}, ${hashToken(token)}, ${createdById})`;
  return token;
}

const bellRows = (userId: number) =>
  admin<{ group_id: string }[]>`
    SELECT group_id FROM notifications WHERE user_id = ${userId} AND notification_type = ${NOTIFICATION_TYPES.joinedViaSubGroup}`;

describe("an open link into a members-only sub-group", () => {
  it("names the parents to anybody, and joining makes an outsider a member of A, C and G", async () => {
    const t = await tree();
    const maker = await actor();
    const token = await linkInto(t.g.id, maker.id);
    const outsider = await actor();

    for (const who of [null, outsider]) {
      const read = await get(`/invite-links/token/${token}`, who);
      expect(read.statusCode).toBe(200);
      expect(data(read)).toMatchObject({ alsoJoins: [ref(t.a), ref(t.c)], parentRequired: null });
    }

    const joined = await post(`/invite-links/token/${token}/join`, outsider);
    expect(joined.statusCode).toBe(200);
    expect(data(joined).alsoJoined).toEqual([ref(t.a), ref(t.c)]);
    const mine = await rows(outsider.id);
    expect(mine.get(t.a.id)).toEqual({ status: "active", via: t.g.id, by: maker.id });
    expect(mine.get(t.c.id)).toEqual({ status: "active", via: t.g.id, by: maker.id });
    expect(mine.get(t.g.id)?.status).toBe("active");
  });

  it("records the link's creator on the parent rows when joined through the SHORT token (OSO-1558)", async () => {
    const t = await tree();
    const maker = await actor();
    const id = (
      await admin<{ id: string }[]>`
        INSERT INTO group_invite_links (group_id, token_hash, created_by_id)
        VALUES (${t.g.id}, ${uniq("pending-link")}, ${maker.id}) RETURNING id`
    )[0]!.id;
    const long = groupInviteLinkTokenFor(Number(id));
    await admin`UPDATE group_invite_links SET token_hash = ${hashToken(long)} WHERE id = ${id}`;
    const outsider = await actor();

    const joined = await post(`/invite-links/token/${shortInviteToken(Number(id), long)}/join`, outsider);
    expect(joined.statusCode).toBe(200);
    const mine = await rows(outsider.id);
    expect(mine.get(t.a.id)).toEqual({ status: "active", via: t.g.id, by: maker.id });
    expect(mine.get(t.c.id)).toEqual({ status: "active", via: t.g.id, by: maker.id });
  });

  it("names only what is still missing for somebody already in A", async () => {
    const t = await tree();
    const token = await linkInto(t.g.id, (await actor()).id);
    const halfway = await actor();
    await createMembership(halfway.id, t.a.id);
    expect(data(await get(`/invite-links/token/${token}`, halfway)).alsoJoins).toEqual([ref(t.c)]);
  });

  it("names a Skjult parent to anonymous with only id, slug and name", async () => {
    const t = await tree({ a: "secret_group" });
    const token = await linkInto(t.c.id, (await actor()).id);
    const alsoJoins = data(await get(`/invite-links/token/${token}`, null)).alsoJoins;
    expect(alsoJoins).toEqual([ref(t.a)]);
    expect(Object.keys(alsoJoins[0]).sort()).toEqual(["id", "name", "slug"]);
  });

  it("signs a newcomer up, and activation makes them a member of A, C and G", async () => {
    const t = await tree();
    const aAdmin = await actor();
    await createMembership(aAdmin.id, t.a.id, { role: "admin" });
    const maker = await actor();
    const token = await linkInto(t.g.id, maker.id);
    const email = `${uniq("ny")}@example.test`;

    const signup = await post(`/invite-links/token/${token}/registrations`, null, { email, firstName: "Ny", lastName: "Person" });
    expect(signup.statusCode).toBe(202);
    const activation = outbox.to(email)[0]!.text.match(/\/login\/opret-konto\/([\w.]+)/)![1];
    const activated = await post("/registrations/activate", null, { token: activation, password: "et-langt-nok-kodeord" });
    expect(activated.statusCode).toBe(200);

    const userId = Number((await admin<{ id: string }[]>`SELECT id FROM users WHERE email = ${email}`)[0]!.id);
    const mine = await rows(userId);
    expect([mine.get(t.a.id), mine.get(t.c.id)]).toEqual([
      { status: "active", via: t.g.id, by: maker.id },
      { status: "active", via: t.g.id, by: maker.id },
    ]);
    expect(mine.get(t.g.id)?.status).toBe("active");
    expect((await bellRows(aAdmin.id)).map((r) => Number(r.group_id))).toEqual([t.a.id]);
  });

  it("the admin's link document says which parents it opens", async () => {
    const t = await tree();
    const cAdmin = await actor();
    await createMembership(cAdmin.id, t.a.id);
    await createMembership(cAdmin.id, t.c.id, { role: "admin" });
    expect((await post(`/groups/${t.c.id}/invite-link`, cAdmin)).statusCode).toBe(201);
    expect(data(await get(`/groups/${t.c.id}/invite-link`, cAdmin)).alsoJoins).toEqual([ref(t.a)]);
  });
});

describe("a named invitation into a members-only sub-group", () => {
  async function cAdminOf(t: { a: SeededGroup; c: SeededGroup }) {
    const cAdmin = await actor();
    await createMembership(cAdmin.id, t.a.id);
    await createMembership(cAdmin.id, t.c.id, { role: "admin" });
    return cAdmin;
  }

  it("is sent to an outsider, says it also joins A, and accepting joins A and C", async () => {
    const t = await tree();
    const cAdmin = await cAdminOf(t);
    const aAdmin = await actor();
    await createMembership(aAdmin.id, t.a.id, { role: "admin" });
    const outsider = await actor();

    const sent = await post(`/groups/${t.c.id}/invites`, cAdmin, { email: outsider.email });
    expect(sent.statusCode).toBe(201);
    expect(data(sent).alsoJoins).toEqual([ref(t.a)]);
    expect((await rows(outsider.id)).get(t.c.id)?.status).toBe("invited");

    const link = data<{ url: string }>(await post(`/invites/${data(sent).id}/link`, cAdmin)).url;
    const token = link.split("/").pop()!;
    expect(data(await get(`/invites/token/${token}`, outsider)).alsoJoins).toEqual([ref(t.a)]);

    const accepted = await post(`/invites/token/${token}/accept`, outsider);
    expect(accepted.statusCode).toBe(200);
    expect(data(accepted).alsoJoined).toEqual([ref(t.a)]);
    const mine = await rows(outsider.id);
    expect(mine.get(t.a.id)).toEqual({ status: "active", via: t.c.id, by: cAdmin.id });
    expect(mine.get(t.c.id)?.status).toBe("active");
    expect((await bellRows(aAdmin.id)).map((r) => Number(r.group_id))).toEqual([t.a.id]);
  });

  it("mails an address with no account the parents, and its signup lands in A and C", async () => {
    const t = await tree();
    const cAdmin = await cAdminOf(t);
    const email = `${uniq("ingen")}@example.test`;

    const sent = await post(`/groups/${t.c.id}/invites`, cAdmin, { email });
    expect(sent.statusCode).toBe(201);
    expect(data(sent).alsoJoins).toEqual([ref(t.a)]);
    const mail = outbox.to(email)[0]!;
    expect(mail.text).toContain(`Du bliver også medlem af ${t.a.name}.`);

    const inviteToken = mail.text.match(/\/invitationer\/([\w.-]+)/)![1];
    const signedUp = await post("/registrations", null, {
      email,
      firstName: "Ny",
      lastName: "Person",
      password: "et-langt-nok-kodeord",
      inviteToken,
    });
    expect(signedUp.statusCode).toBe(201);
    expect(data(signedUp)).not.toHaveProperty("parentJoins");
    const mine = await rows(data(signedUp).user.id);
    expect(mine.get(t.a.id)).toEqual({ status: "active", via: t.c.id, by: cAdmin.id });
    expect(mine.get(t.c.id)?.status).toBe("active");
  });

  it("refuses a person banned in A at accept, and writes nothing", async () => {
    const t = await tree();
    const cAdmin = await cAdminOf(t);
    const banned = await actor();
    await createMembership(banned.id, t.a.id, { status: "banned" });

    const sent = await post(`/groups/${t.c.id}/invites`, cAdmin, { email: banned.email });
    expect(sent.statusCode).toBe(201);
    const token = data<{ url: string }>(await post(`/invites/${data(sent).id}/link`, cAdmin)).url.split("/").pop()!;
    const refused = await post(`/invites/token/${token}/accept`, banned);
    expect(refused.statusCode).toBe(403);
    const mine = await rows(banned.id);
    expect(mine.get(t.a.id)?.status).toBe("banned");
    expect(mine.get(t.c.id)?.status).toBe("invited");
  });

  it("says nothing extra for an invitee already in the parent", async () => {
    const t = await tree();
    const cAdmin = await cAdminOf(t);
    const insider = await actor();
    await createMembership(insider.id, t.a.id);
    const sent = await post(`/groups/${t.c.id}/invites`, cAdmin, { email: insider.email });
    expect(data(sent).alsoJoins).toEqual([]);
  });

});

describe("the parent's member list (joinedVia)", () => {
  it("tells a parent admin which sub-group and inviter brought somebody in; a plain member sees nothing", async () => {
    const t = await tree();
    const aAdmin = await actor();
    await createMembership(aAdmin.id, t.a.id, { role: "admin" });
    const plain = await actor();
    await createMembership(plain.id, t.a.id);
    const maker = await actor();
    const token = await linkInto(t.g.id, maker.id);
    const outsider = await actor();
    expect((await post(`/invite-links/token/${token}/join`, outsider)).statusCode).toBe(200);

    const rowFor = async (who: Actor) =>
      data<Array<{ user: { id: number }; joinedVia: unknown }>>(await get(`/groups/${t.a.id}/members?limit=100`, who)).find(
        (m) => m.user.id === outsider.id,
      );
    expect((await rowFor(aAdmin))!.joinedVia).toEqual({
      group: ref(t.g),
      invitedBy: { id: maker.id, name: expect.any(String) },
    });
    expect((await rowFor(plain))!.joinedVia).toBeNull();
    // An ordinary join carries none.
    expect(
      data<Array<{ user: { id: number }; joinedVia: unknown }>>(await get(`/groups/${t.a.id}/members?limit=100`, aAdmin)).find(
        (m) => m.user.id === plain.id,
      )!.joinedVia,
    ).toBeNull();
  });
});

