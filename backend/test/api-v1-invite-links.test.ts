import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildServer } from "../src/server.ts";
import { hashToken } from "../src/auth/tokens.ts";
import { groupInviteLinkTokenFor } from "../src/modules/auth/tokens.ts";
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
import { installMailOutbox, restoreMailOutbox, type MailOutbox } from "./mail-helpers.ts";

/**
 * The open invitation link — OSO-409.
 *
 * The four properties this file exists for. Each is something the feature is
 * WRONG without, and each is invisible from the email-invitation suite:
 *
 *  1. THE TOKEN NEVER RIDES ON A READ (A9), same as an invitation's — and it
 *     matters MORE here, because this token is not spent by being used. A copy
 *     in a log is a standing door into the group.
 *  2. REVOKING ACTUALLY CLOSES THE DOOR, for every token route at once, and
 *     leaves the people who already joined where they are.
 *  3. SIGNUP THROUGH A LINK CANNOT SIGN YOU IN. The account is inactive and
 *     its membership is `invited` until the activation mail is answered —
 *     because a link anybody may hold proves no address.
 *  4. A TAKEN ADDRESS IS NOT AN ORACLE. New and taken answer with the same
 *     202 and the same empty body; the difference is mailed.
 */

let app: FastifyInstance;
let outbox: MailOutbox;

let owner: SeededUser;
let moderator: SeededUser;
let member: SeededUser;
let outsider: SeededUser;
let expelled: SeededUser;

let group: SeededGroup;
let secretG: SeededGroup;

const cookies: Record<string, string> = {};
const CLIENT = { "x-theta-client": "theta-test/1.0" };

beforeAll(async () => {
  app = await buildServer();
  await app.ready();
  outbox = installMailOutbox();

  owner = await createUser({ name: "Ejer Ejersen" });
  moderator = await createUser({ name: "Mod Erator" });
  member = await createUser({ name: "Med Lem" });
  outsider = await createUser({ name: "Uden For" });
  expelled = await createUser({ name: "Smidt Ud" });

  for (const [name, user] of Object.entries({
    owner,
    moderator,
    member,
    outsider,
    expelled,
  })) {
    cookies[name] = await signIn(user.id);
  }

  group = await createGroup({ privacyLevel: "private_group", slug: uniq("link-gruppe") });
  secretG = await createGroup({ privacyLevel: "secret_group", slug: uniq("link-hemmelig") });
  await admin`UPDATE groups SET description = ${"Kun for indbudte. "} WHERE id = ${secretG.id}`;

  await createMembership(owner.id, group.id, { role: "admin" });
  await createMembership(moderator.id, group.id, { role: "moderator" });
  await createMembership(member.id, group.id);
  await createMembership(expelled.id, group.id, { status: "expelled" });
  await createMembership(owner.id, secretG.id, { role: "admin" });
});

afterAll(async () => {
  restoreMailOutbox();
  await app.close();
  await closeFactories();
});

function get(url: string, who?: string) {
  return app.inject({
    method: "GET",
    url,
    ...(who ? { headers: { cookie: cookies[who]! } } : {}),
  });
}

function write(
  method: "POST" | "DELETE",
  url: string,
  who: string | null,
  body?: unknown,
) {
  return app.inject({
    method,
    url,
    headers: { ...CLIENT, ...(who ? { cookie: cookies[who]! } : {}) },
    ...(body === undefined ? {} : { payload: body as object }),
  });
}

const dataOf = (res: { body: string }) => JSON.parse(res.body).data;

/** The request id is per-request; everything else must match byte for byte. */
const strip = (b: string) => b.replace(/"requestId":"[^"]*"/, '"requestId":"*"');

/** Create the group's link as an admin and return `{id, url}`. */
async function mintLink(slug: string, who = "owner") {
  const created = await write("POST", `/api/v1/groups/${slug}/invite-link`, who);
  expect(created.statusCode).toBe(201);
  const id = dataOf(created).id as number;
  const link = await write("POST", `/api/v1/invite-links/${id}/link`, who);
  expect(link.statusCode).toBe(200);
  return { id, url: dataOf(link).url as string };
}

const tokenOf = (url: string) => url.split("/").pop()!;

describe("the admin side", () => {
  it("is null before there is a link, and never carries a token afterwards", async () => {
    const before = await get(`/api/v1/groups/${group.slug}/invite-link`, "owner");
    expect(before.statusCode).toBe(200);
    expect(dataOf(before)).toBeNull();

    const { id, url } = await mintLink(group.slug);
    const token = tokenOf(url);

    const after = await get(`/api/v1/groups/${group.slug}/invite-link`, "owner");
    expect(dataOf(after).id).toBe(id);
    expect(dataOf(after).createdBy.name).toBe("Ejer Ejersen");
    expect(dataOf(after).joinCount).toBe(0);

    /**
     * SCANNED, not key-checked — the same assertion the invitation list gets.
     * A token that reached the payload under any key name, or a hash of it,
     * fails here.
     */
    expect(after.body).not.toContain(token);
    expect(after.body).not.toContain(hashToken(token));
    expect(after.body).not.toContain("/invitationer/link/");
  });

  it("gives one live link per group, however many times it is asked", async () => {
    const g = await createGroup({ privacyLevel: "public_group", slug: uniq("een") });
    await createMembership(owner.id, g.id, { role: "admin" });

    const first = await write("POST", `/api/v1/groups/${g.slug}/invite-link`, "owner");
    const second = await write("POST", `/api/v1/groups/${g.slug}/invite-link`, "owner");

    expect(first.statusCode).toBe(201);
    expect(second.statusCode).toBe(201);
    // The partial unique index picked a winner; the loser was told about it.
    expect(dataOf(second).id).toBe(dataOf(first).id);

    const rows = await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM group_invite_links
      WHERE group_id = ${g.id} AND revoked_at IS NULL`;
    expect(rows[0]!.n).toBe(1);
  });

  it("is admin-only, and below the gate it is a 404 rather than a 403", async () => {
    for (const who of ["moderator", "member"]) {
      const read = await get(`/api/v1/groups/${group.slug}/invite-link`, who);
      expect(read.statusCode).toBe(404);
    }
    // A moderator can SEE the group, so the create refuses with 403 — the
    // read/write split §1.5 asks for. An outsider cannot see it at all.
    expect(
      (await write("POST", `/api/v1/groups/${group.slug}/invite-link`, "moderator"))
        .statusCode,
    ).toBe(403);
    expect(
      (await get(`/api/v1/groups/${group.slug}/invite-link`, "outsider")).statusCode,
    ).toBe(404);
  });

  it("refuses to mint or revoke somebody else's link, with a 404", async () => {
    const { id } = await mintLink(secretG.slug);
    expect((await write("POST", `/api/v1/invite-links/${id}/link`, "member")).statusCode)
      .toBe(404);
    expect((await write("DELETE", `/api/v1/invite-links/${id}`, "member")).statusCode)
      .toBe(404);
  });
});

/**
 * drizzle/0177: whoever the group lets invite may make the open link and copy
 * it. Deleting it stays with the admins.
 */
describe("an inviter who is not an admin", () => {
  it("makes and copies the link, but cannot delete it", async () => {
    const g = await createGroup({ privacyLevel: "private_group", slug: uniq("link-alle") });
    await createMembership(owner.id, g.id, { role: "admin" });
    await createMembership(member.id, g.id);
    await admin`UPDATE groups SET who_can_invite = 'members' WHERE id = ${g.id}`;

    const { id, url } = await mintLink(g.slug, "member");
    expect(url).toContain("/invitationer/");
    const read = await get(`/api/v1/groups/${g.slug}/invite-link`, "member");
    expect(read.statusCode).toBe(200);
    expect(dataOf(read).id).toBe(id);
    expect((await write("DELETE", `/api/v1/invite-links/${id}`, "member")).statusCode).toBe(404);

    // Back to admins only: the member loses the link with the right.
    await admin`UPDATE groups SET who_can_invite = 'admins' WHERE id = ${g.id}`;
    expect((await get(`/api/v1/groups/${g.slug}/invite-link`, "member")).statusCode).toBe(404);
    expect((await write("POST", `/api/v1/invite-links/${id}/link`, "member")).statusCode).toBe(404);
  });
});

describe("the token, and revoking it", () => {
  it("resolves anonymously into a SECRET group, and stops the moment it is revoked", async () => {
    const { id, url } = await mintLink(secretG.slug);
    const token = tokenOf(url);

    /**
     * A10, the property no other test in this file can see: the reader is
     * anonymous and the group is one RLS hides from everybody but its members.
     * If the lookup ever stops going through
     * `app_group_invite_link_by_token_hash`, this is what catches it.
     */
    const anon = await get(`/api/v1/invite-links/token/${token}`);
    expect(anon.statusCode).toBe(200);
    expect(dataOf(anon)).toEqual({
      groupName: secretG.name,
      groupSlug: String(secretG.id),
      // OSO-1556: the card a pasted link unfurls into, Skjult or not.
      groupId: secretG.id,
      groupPrivacyLevel: "secret_group",
      groupCoverImageUrl: null,
      // OSO-1233: what its page shows anybody holding that id.
      groupDescriptionHtml: "<p>Kun for indbudte.</p>",
      inviter: { name: "Ejer Ejersen", avatar: expect.objectContaining({ large: expect.any(String) }) },
      // OSO-1452: a top-level group needs no parent membership.
      alsoJoins: [],
      parentRequired: null,
    });

    const revoked = await write("DELETE", `/api/v1/invite-links/${id}`, "owner");
    expect(revoked.statusCode).toBe(204);

    // Every token route at once, because they share one lookup.
    expect((await get(`/api/v1/invite-links/token/${token}`)).statusCode).toBe(404);
    expect(
      (await write("POST", `/api/v1/invite-links/token/${token}/join`, "outsider"))
        .statusCode,
    ).toBe(404);
    expect(
      (await write("POST", `/api/v1/invite-links/token/${token}/registrations`, null, {
        email: uniq("revoked") + "@example.com",
        firstName: "Efter",
        lastName: "Lukketid",
      })).statusCode,
    ).toBe(404);

    // And it stays revoked rather than being revocable twice.
    expect((await write("DELETE", `/api/v1/invite-links/${id}`, "owner")).statusCode)
      .toBe(404);
  });

  it("is not the same token space as an emailed invitation", async () => {
    /**
     * The two derivations differ ONLY by their domain string. Without it,
     * invite 42's token would equal link 42's — a single-use invitation URL
     * would silently also be an unlimited open link into another group.
     */
    const { id } = await mintLink(group.slug, "owner");
    const { inviteTokenFor } = await import("../src/modules/auth/tokens.ts");
    expect(groupInviteLinkTokenFor(id)).not.toBe(inviteTokenFor(id));
  });

  it("is a 404 for a token that names nothing, malformed or not", async () => {
    expect((await get("/api/v1/invite-links/token/nonsense")).statusCode).toBe(404);
    expect((await get(`/api/v1/invite-links/token/${"a".repeat(64)}`)).statusCode).toBe(404);
  });
});

describe("the link preview (OSO-1556)", () => {
  async function coverUpload(userId: number): Promise<number> {
    const name = `${uniq("cover")}.jpg`;
    const rows = await admin<{ id: number }[]>`
      INSERT INTO uploads (sha1, original_filename, url, extension, content_type,
                           filesize, width, height, user_id)
      VALUES (${uniq("sha")}, ${name}, ${`/uploads/${name}`}, 'jpg', 'image/jpeg',
              1234, 800, 600, ${userId})
      RETURNING id`;
    return Number(rows[0]!.id);
  }

  it("gives an anonymous holder a members-only sub-group's cover square and privacy level", async () => {
    const parent = await createGroup({ privacyLevel: "secret_group" });
    const sub = await createGroup({ privacyLevel: "private_group", parentId: parent.id, audience: "members_only" });
    await createMembership(owner.id, parent.id, { role: "admin" });
    await createMembership(owner.id, sub.id, { role: "admin" });
    const cover = await coverUpload(owner.id);
    await admin`UPDATE groups SET cover_image_id = ${cover} WHERE id = ${sub.id}`;
    const { url } = await mintLink(String(sub.id));

    const data = dataOf(await get(`/api/v1/invite-links/token/${tokenOf(url)}`));

    // RLS hides this group's row from the reader; the 0151 definer does not.
    expect(data.groupPrivacyLevel).toBe("private_group");
    expect(data.groupCoverImageUrl).toContain(`/media/${cover}/sq192`);
    expect(data.groupDescriptionHtml).toBeNull();
  });

  it("names the link's creator by name and face only, and nobody once the account is deleted", async () => {
    const creator = await createUser({ name: "Inge Inviter" });
    cookies.creator = await signIn(creator.id);
    const g = await createGroup({ privacyLevel: "public_group" });
    await createMembership(creator.id, g.id, { role: "admin" });
    const { url } = await mintLink(String(g.id), "creator");
    const read = () => get(`/api/v1/invite-links/token/${tokenOf(url)}`);

    const res = await read();
    expect(dataOf(res).inviter.name).toBe("Inge Inviter");
    expect(Object.keys(dataOf(res).inviter).sort()).toEqual(["avatar", "name"]);
    expect(res.body).not.toContain(creator.email);

    await admin`UPDATE users SET deleted_at = now() WHERE id = ${creator.id}`;
    const after = await read();
    expect(after.statusCode).toBe(200);
    expect(dataOf(after).inviter).toBeNull();
  });
});

describe("joining with an account", () => {
  it("puts the follower in the group, counts them, and is idempotent", async () => {
    const { id, url } = await mintLink(group.slug);
    const token = tokenOf(url);

    const joined = await write("POST", `/api/v1/invite-links/token/${token}/join`, "outsider");
    expect(joined.statusCode).toBe(200);
    expect(dataOf(joined).group.slug).toBe(String(group.id));

    const rows = await admin<{ status: string }[]>`
      SELECT status FROM memberships
      WHERE user_id = ${outsider.id} AND group_id = ${group.id}`;
    expect(rows[0]!.status).toBe("active");

    // A double-tap, or the link followed twice: the group, not an error.
    const again = await write("POST", `/api/v1/invite-links/token/${token}/join`, "outsider");
    expect(again.statusCode).toBe(200);

    const seen = await get(`/api/v1/groups/${group.slug}/invite-link`, "owner");
    expect(dataOf(seen).id).toBe(id);
    expect(dataOf(seen).joinCount).toBe(1);
  });

  it("answers a double tap sent at once with two 200s and one membership", async () => {
    const racer = await createUser({ name: "Dob Belt" });
    cookies.racer = await signIn(racer.id);
    const { url } = await mintLink(group.slug);
    const join = () =>
      write("POST", `/api/v1/invite-links/token/${tokenOf(url)}/join`, "racer");

    const answers = await Promise.all([join(), join()]);
    expect(answers.map((r) => r.statusCode)).toEqual([200, 200]);
    const rows = await admin`
      SELECT 1 FROM memberships WHERE user_id = ${racer.id} AND group_id = ${group.id}`;
    expect(rows).toHaveLength(1);
  });

  it("answers a double click on the join button with two 201s and one membership", async () => {
    const open = await createGroup({ privacyLevel: "public_group", slug: uniq("link-aaben") });
    const racer = await createUser({ name: "Dob Belt Klik" });
    cookies.clicker = await signIn(racer.id);
    const join = () =>
      app.inject({
        method: "PUT",
        url: `/api/v1/groups/${open.slug}/membership`,
        headers: { ...CLIENT, cookie: cookies.clicker! },
        payload: {},
      });

    const answers = await Promise.all([join(), join()]);
    expect(answers.map((r) => r.statusCode)).toEqual([201, 201]);
    const rows = await admin`
      SELECT 1 FROM memberships WHERE user_id = ${racer.id} AND group_id = ${open.id}`;
    expect(rows).toHaveLength(1);
  });

  it("is not a way back in for somebody who was expelled", async () => {
    const { url } = await mintLink(group.slug);
    const res = await write(
      "POST",
      `/api/v1/invite-links/token/${tokenOf(url)}/join`,
      "expelled",
    );
    expect(res.statusCode).toBe(403);
  });

  it("is not a way back in after the expelled person 'leaves' first (OSO-1194)", async () => {
    const leaver = await createUser({ name: "Gaar Selv" });
    cookies.leaver = await signIn(leaver.id);
    // A rejected application is an `expelled` row that still holds the answers.
    await createMembership(leaver.id, group.id, { status: "expelled" });
    await admin`
      UPDATE memberships SET application_answers = ${JSON.stringify({ Hvorfor: "Fordi" })}::jsonb,
                             ban_reason = 'Ikke nu'
       WHERE group_id = ${group.id} AND user_id = ${leaver.id}`;

    // Nothing to leave: 204, and the expulsion stays on the row. Their answers
    // go; the moderators' reason stays.
    expect((await write("DELETE", `/api/v1/groups/${group.slug}/membership`, "leaver")).statusCode)
      .toBe(204);
    const rows = await admin<
      { status: string; application_answers: unknown; ban_reason: string | null }[]
    >`
      SELECT status, application_answers, ban_reason FROM memberships
       WHERE group_id = ${group.id} AND user_id = ${leaver.id}`;
    expect(rows).toEqual([{ status: "expelled", application_answers: null, ban_reason: "Ikke nu" }]);

    const { url } = await mintLink(group.slug);
    expect((await write("POST", `/api/v1/invite-links/token/${tokenOf(url)}/join`, "leaver")).statusCode)
      .toBe(403);
  });

  it("refuses an anonymous caller with 401, not with a join", async () => {
    const { url } = await mintLink(group.slug);
    const res = await write("POST", `/api/v1/invite-links/token/${tokenOf(url)}/join`, null);
    expect(res.statusCode).toBe(401);
  });
});

describe("signing up through the link", () => {
  it("creates an INACTIVE account with an `invited` membership, and mails the proof", async () => {
    const { url } = await mintLink(group.slug);
    const token = tokenOf(url);
    const email = `${uniq("ny")}@example.com`;
    outbox.clear();

    const res = await write("POST", `/api/v1/invite-links/token/${token}/registrations`, null, {
      email,
      firstName: "Anne Kathrine",
      lastName: "Nabo",
    });
    expect(res.statusCode).toBe(202);
    expect(JSON.parse(res.body).data).toBeNull();

    const users = await admin<{ id: number; active: boolean }[]>`
      SELECT id, active FROM users WHERE email = ${email}`;
    expect(users[0]!.active).toBe(false);

    /**
     * `invited`, and this is the assertion that matters: `active` here would
     * put an unproven stranger in the member list of a private group the
     * instant they submitted a form.
     */
    const memberships = await admin<{ status: string }[]>`
      SELECT status FROM memberships
      WHERE user_id = ${users[0]!.id} AND group_id = ${group.id}`;
    expect(memberships[0]!.status).toBe("invited");

    const mail = outbox.to(email);
    expect(mail).toHaveLength(1);
    expect(mail[0]!.kind).toBe("group_link_activation");
    expect(mail[0]!.subject).toContain(group.name);

    /**
     * NO CREDENTIAL AT ALL YET, which is the pre-hijack guard: nothing the
     * form's submitter typed can be signed in with, because they typed no
     * password. The row carries neither a hash nor an algorithm.
     */
    const credentials = await admin<{ hash: string | null; algo: string | null }[]>`
      SELECT password_hash AS hash, password_algorithm AS algo
        FROM users WHERE email = ${email}`;
    expect(credentials[0]!.hash).toBeNull();
    expect(credentials[0]!.algo).toBeNull();

    const login = await app.inject({
      method: "POST",
      url: "/api/v1/sessions",
      headers: CLIENT,
      payload: { login: email, password: "et-langt-nok-kodeord" },
    });
    expect(login.statusCode).toBe(401);
  });

  it("activates the membership when the mailed token is spent", async () => {
    const { url } = await mintLink(group.slug);
    const email = `${uniq("aktiver")}@example.com`;
    outbox.clear();

    await write("POST", `/api/v1/invite-links/token/${tokenOf(url)}/registrations`, null, {
      email,
      firstName: "Skal",
      lastName: "Aktiveres",
    });

    const activationLink = outbox.to(email)[0]!.text.match(/\/login\/opret-konto\/([\w.]+)/);
    expect(activationLink).not.toBeNull();

    const activated = await app.inject({
      method: "POST",
      url: "/api/v1/registrations/activate",
      headers: CLIENT,
      payload: { token: activationLink![1], password: "et-langt-nok-kodeord" },
    });
    expect(activated.statusCode).toBe(200);

    const rows = await admin<{ status: string; active: boolean }[]>`
      SELECT m.status, u.active FROM memberships m
        JOIN users u ON u.id = m.user_id
       WHERE u.email = ${email} AND m.group_id = ${group.id}`;
    expect(rows[0]!.status).toBe("active");
    expect(rows[0]!.active).toBe(true);
  });

  it("names a nameless unfinished account at activation (an abandoned event sign-up, OSO-785)", async () => {
    const { url } = await mintLink(group.slug);
    const email = `${uniq("navnloes")}@example.com`;
    // What an unconfirmed event sign-up leaves: inactive, no password, no name.
    await admin`INSERT INTO users (email, active) VALUES (${email}, false)`;
    outbox.clear();

    await write("POST", `/api/v1/invite-links/token/${tokenOf(url)}/registrations`, null, {
      email,
      firstName: "Endelig",
      lastName: "Navngivet",
    });
    const activationLink = outbox.to(email)[0]!.text.match(/\/login\/opret-konto\/([\w.]+)/);
    // Not before the address is proved.
    expect((await admin<{ first_name: string | null }[]>`SELECT first_name FROM users WHERE email = ${email}`)[0]!.first_name).toBeNull();

    const activated = await app.inject({
      method: "POST",
      url: "/api/v1/registrations/activate",
      headers: CLIENT,
      payload: { token: activationLink![1], password: "et-langt-nok-kodeord" },
    });
    expect(activated.statusCode).toBe(200);
    const [row] = await admin<{ active: boolean; first_name: string; last_name: string }[]>`
      SELECT active, first_name, last_name FROM users WHERE email = ${email}`;
    expect(row).toEqual({ active: true, first_name: "Endelig", last_name: "Navngivet" });
  });

  it("refuses to activate a credential-less account without a password — and does not burn the link", async () => {
    const { url } = await mintLink(group.slug);
    const email = `${uniq("uden-kode")}@example.com`;
    outbox.clear();

    await write("POST", `/api/v1/invite-links/token/${tokenOf(url)}/registrations`, null, {
      email,
      firstName: "Mangler",
      lastName: "Kode",
    });
    const token = outbox.to(email)[0]!.text.match(/\/login\/opret-konto\/([\w.]+)/)![1];

    const refused = await app.inject({
      method: "POST",
      url: "/api/v1/registrations/activate",
      headers: CLIENT,
      payload: { token },
    });
    expect(refused.statusCode).toBe(422);

    /**
     * THE LINK IS STILL GOOD. The check happens before `confirmEmailToken`,
     * which is single-use — refusing after it would spend the one link this
     * person has and strand the account for good, which is the failure the
     * whole branch exists to prevent.
     */
    const second = await app.inject({
      method: "POST",
      url: "/api/v1/registrations/activate",
      headers: CLIENT,
      payload: { token, password: "et-langt-nok-kodeord" },
    });
    expect(second.statusCode).toBe(200);

    // And now the password they chose is the one that works.
    const login = await app.inject({
      method: "POST",
      url: "/api/v1/sessions",
      headers: CLIENT,
      payload: { login: email, password: "et-langt-nok-kodeord" },
    });
    expect(login.statusCode).toBe(201);
  });

  it("does NOT accept an unrelated emailed invitation on the way through", async () => {
    /**
     * The activation flip is scoped to the links the person actually followed.
     * A pending EMAIL invitation into another group is somebody else's offer
     * and must still be theirs to accept or decline.
     */
    const other = await createGroup({ privacyLevel: "private_group", slug: uniq("uvedk") });
    await createMembership(owner.id, other.id, { role: "admin" });

    const { url } = await mintLink(group.slug);
    const email = `${uniq("dobbelt")}@example.com`;
    outbox.clear();

    await write("POST", `/api/v1/invite-links/token/${tokenOf(url)}/registrations`, null, {
      email,
      firstName: "To",
      lastName: "Grupper",
    });

    const created = await admin<{ id: number }[]>`
      SELECT id FROM users WHERE email = ${email}`;
    const userId = created[0]!.id;
    // An invitation into `other` that this person has never answered.
    await createMembership(userId, other.id, { status: "invited" });

    const token = outbox.to(email)[0]!.text.match(/\/login\/opret-konto\/([\w.]+)/)![1];
    await app.inject({
      method: "POST",
      url: "/api/v1/registrations/activate",
      headers: CLIENT,
      payload: { token, password: "et-langt-nok-kodeord" },
    });

    const rows = await admin<{ group_id: number; status: string }[]>`
      SELECT group_id, status FROM memberships WHERE user_id = ${userId}
       ORDER BY group_id`;
    const byGroup = new Map(rows.map((r) => [Number(r.group_id), r.status]));
    expect(byGroup.get(group.id)).toBe("active");
    expect(byGroup.get(other.id)).toBe("invited");
  });

  it("resends activation for an account that never finished signing up", async () => {
    /**
     * The dead end this catches: told "log ind" instead, that person is
     * stranded for good — sign-in refuses an inactive account, password reset
     * says nothing for one, and this route is the ONLY place a `signup` token
     * is minted, so there is no resend anywhere else in the service.
     */
    const { url } = await mintLink(group.slug);
    const token = tokenOf(url);
    const email = `${uniq("halvvejs")}@example.com`;

    await write("POST", `/api/v1/invite-links/token/${token}/registrations`, null, {
      email,
      firstName: "Aldrig",
      lastName: "Aktiveret",
    });
    outbox.clear();

    const again = await write("POST", `/api/v1/invite-links/token/${token}/registrations`, null, {
      email,
      firstName: "Aldrig",
      lastName: "Aktiveret",
    });
    expect(again.statusCode).toBe(202);

    const mail = outbox.to(email);
    expect(mail).toHaveLength(1);
    // The activation mail again — NOT "you already have an account".
    expect(mail[0]!.kind).toBe("group_link_activation");

    // And the second token works, which is the whole point of resending.
    const activationToken = mail[0]!.text.match(/\/login\/opret-konto\/([\w.]+)/)![1];
    const activated = await app.inject({
      method: "POST",
      url: "/api/v1/registrations/activate",
      headers: CLIENT,
      payload: { token: activationToken, password: "et-langt-nok-kodeord" },
    });
    expect(activated.statusCode).toBe(200);
  });

  it("does not let a REVOKED link admit a signup that was already queued", async () => {
    /**
     * The window is up to 48 hours wide — the activation mail's own lifetime —
     * and the admin was told the link "holder op med at virke med det samme".
     * The ACCOUNT still activates (the address is proven, which is a fact
     * about the person); what the revoke takes away is the membership.
     */
    const { id, url } = await mintLink(group.slug);
    const email = `${uniq("for-sent")}@example.com`;
    outbox.clear();

    await write("POST", `/api/v1/invite-links/token/${tokenOf(url)}/registrations`, null, {
      email,
      firstName: "Kom For",
      lastName: "Sent",
    });
    const activationToken = outbox.to(email)[0]!.text.match(/\/login\/opret-konto\/([\w.]+)/)![1];

    expect((await write("DELETE", `/api/v1/invite-links/${id}`, "owner")).statusCode).toBe(204);

    const activated = await app.inject({
      method: "POST",
      url: "/api/v1/registrations/activate",
      headers: CLIENT,
      payload: { token: activationToken, password: "et-langt-nok-kodeord" },
    });
    expect(activated.statusCode).toBe(200);

    const rows = await admin<{ status: string; active: boolean }[]>`
      SELECT m.status, u.active FROM memberships m
        JOIN users u ON u.id = m.user_id
       WHERE u.email = ${email} AND m.group_id = ${group.id}`;
    expect(rows[0]!.active).toBe(true);
    expect(rows[0]!.status).toBe("invited");
  });

  it("counts activated people in joinCount, not abandoned forms", async () => {
    const g = await createGroup({ privacyLevel: "public_group", slug: uniq("taeller") });
    await createMembership(owner.id, g.id, { role: "admin" });
    const { url } = await mintLink(g.slug);

    await write("POST", `/api/v1/invite-links/token/${tokenOf(url)}/registrations`, null, {
      email: `${uniq("droppet")}@example.com`,
      firstName: "Droppet",
      lastName: "Ud",
    });

    // A submitted form is not somebody the link brought in.
    const seen = await get(`/api/v1/groups/${g.slug}/invite-link`, "owner");
    expect(dataOf(seen).joinCount).toBe(0);
  });

  it("answers a TAKEN address exactly as it answers a free one", async () => {
    const { url } = await mintLink(group.slug);
    const token = tokenOf(url);
    outbox.clear();

    const taken = await write("POST", `/api/v1/invite-links/token/${token}/registrations`, null, {
      email: member.email,
      firstName: "Nogen",
      lastName: "Andens",
    });
    const free = await write("POST", `/api/v1/invite-links/token/${token}/registrations`, null, {
      email: `${uniq("fri")}@example.com`,
      firstName: "Helt",
      lastName: "Ny",
    });

    /**
     * BYTE-IDENTICAL, not merely both-2xx. The 409 `POST /registrations` is
     * allowed to answer here would be an oracle for "does this address have a
     * Theta account", answerable by anybody holding a link.
     */
    expect(taken.statusCode).toBe(free.statusCode);
    expect(strip(taken.body)).toBe(strip(free.body));

    // Nothing was created for the taken address, and nothing was changed.
    const memberships = await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM memberships
       WHERE user_id = ${member.id} AND group_id = ${group.id} AND status <> 'active'`;
    expect(memberships[0]!.n).toBe(0);

    // The difference went to the inbox instead.
    const mail = outbox.to(member.email);
    expect(mail).toHaveLength(1);
    expect(mail[0]!.kind).toBe("group_link_existing_user");
  });
});
