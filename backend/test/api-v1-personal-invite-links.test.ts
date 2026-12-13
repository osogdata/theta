import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildServer } from "../src/server.ts";
import { resetConfig } from "../src/config.ts";
import { resetAuthRateLimits } from "../src/auth/rate-limit.ts";
import { hashToken } from "../src/auth/tokens.ts";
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
 * Personal invitation links — OSO-454, spec 2026-10-09 §3.
 *
 * One `describe` per property the PR promises, each something the feature is
 * wrong without:
 *
 *  1. ONLY THE CREATOR manages a link, and the public read says nothing about
 *     them but a name and a face.
 *  2. A DEAD LINK — deactivated, or its creator's "Kan invitere" off — reads
 *     as not found and takes no registrations.
 *  3. THE GROUPS IT RECOMMENDS are live ones the creator is still in.
 *  4. THE SIGNUP is the group link's: always 202, rate limited.
 *  5. A RECOMMENDATION GRANTS NOTHING.
 *  6. THE INVITER IS TOLD AT ACTIVATION, never at the 202.
 *  8. THE PERSONAL MESSAGE reaches the holder, the label never does, and the
 *     creator can change both and the groups afterwards.
 */

let app: FastifyInstance;
let outbox: MailOutbox;

let mette: SeededUser; // the inviter
let other: SeededUser; // another member
let staff: SeededUser;

let open: SeededGroup;
let closed: SeededGroup;
let skjult: SeededGroup;
let notMine: SeededGroup;

const cookies: Record<string, string> = {};
const CLIENT = { "x-theta-client": "theta-test/1.0" };

beforeAll(async () => {
  app = await buildServer();
  await app.ready();
  outbox = installMailOutbox();

  mette = await createUser({ name: "Mette Inviter" });
  other = await createUser({ name: "Anden Person" });
  staff = await createUser({ name: "Site Admin", admin: true });
  for (const [name, user] of Object.entries({ mette, other, staff })) {
    cookies[name] = await signIn(user.id);
  }

  open = await createGroup({ privacyLevel: "public_group", name: uniq("Åben") });
  closed = await createGroup({ privacyLevel: "private_group", name: uniq("Lukket") });
  skjult = await createGroup({ privacyLevel: "secret_group", name: uniq("Skjult") });
  notMine = await createGroup({ privacyLevel: "public_group", name: uniq("Ikke min") });
  for (const g of [open, closed, skjult]) await createMembership(mette.id, g.id);
  await createMembership(other.id, notMine.id);
});

afterAll(async () => {
  restoreMailOutbox();
  await app.close();
  await closeFactories();
});

beforeEach(() => {
  outbox.clear();
  resetAuthRateLimits();
});

function req(method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", url: string, who: string | null, body?: unknown) {
  return app.inject({
    method,
    url: `/api/v1${url}`,
    headers: { ...CLIENT, ...(who ? { cookie: cookies[who]! } : {}) },
    ...(body === undefined ? {} : { payload: body as object }),
  });
}

const dataOf = (res: { body: string }) => JSON.parse(res.body).data;
const strip = (b: string) => b.replace(/"requestId":"[^"]*"/, '"requestId":"*"');

/** Make a link as `who` and return its id and token. */
async function makeLink(groupIds: number[], who = "mette", label?: string) {
  const created = await req("POST", "/me/invite-links", who, { groupIds, ...(label ? { label } : {}) });
  expect(created.statusCode).toBe(201);
  const id = dataOf(created).id as number;
  const minted = await req("POST", `/me/invite-links/${id}/link`, who);
  expect(minted.statusCode).toBe(200);
  const url = dataOf(minted).url as string;
  expect(url).toContain("/invitationer/personlig/");
  return { id, token: url.split("/").pop()! };
}

async function signUp(token: string, email: string) {
  return req("POST", `/personal-invite-links/token/${token}/registrations`, null, {
    email,
    firstName: "Ny",
    lastName: "Tilflytter",
  });
}

function activate(token: string) {
  return app.inject({
    method: "POST",
    url: "/api/v1/registrations/activate",
    headers: CLIENT,
    payload: { token, password: "et-langt-nok-kodeord" },
  });
}

async function inviteeJoinedRows(inviterId: number) {
  return admin<{ actor_id: number }[]>`
    SELECT actor_id FROM notifications
     WHERE user_id = ${inviterId} AND notification_type = 1024`;
}

describe("1. the creator's links, and what a holder learns", () => {
  it("lists, labels and counts the creator's own links — and nobody else's", async () => {
    const { id } = await makeLink([open.id, skjult.id], "mette", "til mor");

    const mine = dataOf(await req("GET", "/me/invite-links", "mette"));
    const row = mine.find((l: { id: number }) => l.id === id);
    expect(row.label).toBe("til mor");
    expect(row.groups.map((g: { id: number }) => g.id)).toEqual([open.id, skjult.id]);
    expect(row.signupCount).toBe(0);
    // No token, no URL in a read (A9).
    expect(JSON.stringify(mine)).not.toContain("/invitationer/");

    expect(dataOf(await req("GET", "/me/invite-links", "other")).map((l: { id: number }) => l.id))
      .not.toContain(id);
    // Somebody else's link is the same 404 as no link at all.
    expect((await req("POST", `/me/invite-links/${id}/link`, "other")).statusCode).toBe(404);
    expect((await req("DELETE", `/me/invite-links/${id}`, "other")).statusCode).toBe(404);
    expect((await req("GET", "/me/invite-links", null)).statusCode).toBe(401);
  });

  it("refuses to recommend a group the creator is not in, Skjult or not", async () => {
    const res = await req("POST", "/me/invite-links", "mette", { groupIds: [open.id, notMine.id] });
    expect(res.statusCode).toBe(422);
    expect(JSON.parse(res.body).error.fields[0].path).toBe("groupIds");
    // A Skjult group the creator IS in is fine (§3.2).
    expect((await req("POST", "/me/invite-links", "mette", { groupIds: [skjult.id] })).statusCode).toBe(201);
  });

  it("shows a holder the inviter's name and face and the groups' shells, nothing more", async () => {
    const { token } = await makeLink([open.id, skjult.id], "mette", "hemmelig etiket");

    const res = await req("GET", `/personal-invite-links/token/${token}`, null);
    expect(res.statusCode).toBe(200);
    const data = dataOf(res);
    expect(Object.keys(data.inviter).sort()).toEqual(["avatar", "name"]);
    expect(data.inviter.name).toBe("Mette Inviter");
    expect(data.groups.map((g: { id: number }) => g.id)).toEqual([open.id, skjult.id]);
    expect(Object.keys(data.groups[0]).sort()).toEqual(
      ["coverImageUrl", "id", "name", "privacyLevel", "slug"],
    );
    expect(data.groups[1].privacyLevel).toBe("secret_group");
    // Nothing else about the creator, and nothing of the link itself.
    expect(res.body).not.toContain(mette.email);
    expect(res.body).not.toContain(String(mette.id));
    expect(res.body).not.toContain("hemmelig etiket");
    expect(res.body).not.toContain(hashToken(token));
  });
});

describe("2. a dead link", () => {
  it("reads as not found and takes no registration once deactivated", async () => {
    const { id, token } = await makeLink([open.id]);
    expect((await req("DELETE", `/me/invite-links/${id}`, "mette")).statusCode).toBe(204);
    expect((await req("DELETE", `/me/invite-links/${id}`, "mette")).statusCode).toBe(404);

    const unknown = await req("GET", "/personal-invite-links/token/k1.ffff", null);
    const dead = await req("GET", `/personal-invite-links/token/${token}`, null);
    expect(dead.statusCode).toBe(404);
    // Deactivated and never-existed are the same answer.
    expect(strip(dead.body)).toBe(strip(unknown.body));

    const email = `${uniq("for-sent")}@example.com`;
    expect((await signUp(token, email)).statusCode).toBe(404);
    expect(await admin`SELECT 1 FROM users WHERE email = ${email}`).toHaveLength(0);
    expect(dataOf(await req("GET", "/me/invite-links", "mette")).map((l: { id: number }) => l.id))
      .not.toContain(id);
  });

  it("is revoked by the creator's 'Kan invitere' going off, and stays dead when it comes back", async () => {
    const inviter = await createUser({ name: "Kill Switch" });
    cookies.killed = await signIn(inviter.id);
    const { token } = await makeLink([], "killed");

    const off = await req("PUT", `/admin/users/${inviter.id}/can-invite`, "staff", { enabled: false });
    expect(off.statusCode).toBe(200);
    expect(dataOf(off).canInvite).toBe(false);

    expect((await req("GET", `/personal-invite-links/token/${token}`, null)).statusCode).toBe(404);
    expect((await signUp(token, `${uniq("killed")}@example.com`)).statusCode).toBe(404);
    expect((await req("POST", "/me/invite-links", "killed", { groupIds: [] })).statusCode).toBe(403);
    expect(dataOf(await req("GET", "/me", "killed")).can.invite).toBe(false);

    // Only a site admin may flip it.
    expect(
      (await req("PUT", `/admin/users/${inviter.id}/can-invite`, "other", { enabled: true })).statusCode,
    ).toBe(403);
    // Off REVOKED it (spec §3.6): on again revives nothing, and it is gone from their list.
    await req("PUT", `/admin/users/${inviter.id}/can-invite`, "staff", { enabled: true });
    expect((await req("GET", `/personal-invite-links/token/${token}`, null)).statusCode).toBe(404);
    expect(dataOf(await req("GET", "/me/invite-links", "killed"))).toEqual([]);
    // …while a new link works again.
    const fresh = await makeLink([], "killed");
    expect((await req("GET", `/personal-invite-links/token/${fresh.token}`, null)).statusCode).toBe(200);
  });
});

describe("3. the groups a link recommends", () => {
  it("leaves out a deleted group, and one the creator has since left", async () => {
    const gone = await createGroup({ name: uniq("Slettet") });
    const left = await createGroup({ privacyLevel: "secret_group", name: uniq("Forladt") });
    await createMembership(mette.id, gone.id);
    await createMembership(mette.id, left.id);
    const { id, token } = await makeLink([gone.id, open.id, left.id]);

    await admin`UPDATE groups SET deleted_at = now() WHERE id = ${gone.id}`;
    await admin`UPDATE memberships SET status = 'expelled' WHERE user_id = ${mette.id} AND group_id = ${left.id}`;

    const read = dataOf(await req("GET", `/personal-invite-links/token/${token}`, null));
    expect(read.groups.map((g: { id: number }) => g.id)).toEqual([open.id]);
    // The creator's own list agrees with what a holder is shown.
    const mine = dataOf(await req("GET", "/me/invite-links", "mette")).find((l: { id: number }) => l.id === id);
    expect(mine.groups.map((g: { id: number }) => g.id)).toEqual([open.id]);
  });
});

describe("4–6. signing up through a link", () => {
  it("answers a taken address exactly as a free one, and mails the difference", async () => {
    const { token } = await makeLink([open.id]);
    const taken = await signUp(token, other.email);
    const free = await signUp(token, `${uniq("fri")}@example.com`);
    expect(taken.statusCode).toBe(202);
    expect(strip(taken.body)).toBe(strip(free.body));
    expect(outbox.to(other.email)[0]!.kind).toBe("group_link_existing_user");
    expect(outbox.to(other.email)[0]!.subject).toContain("Mette Inviter");
  });

  it("resends an unfinished signup's activation naming no link — it records nothing from this one", async () => {
    const first = await makeLink([]);
    const second = await makeLink([], "other");
    const email = `${uniq("halvvejs")}@example.com`;
    await signUp(first.token, email);
    outbox.clear();

    expect((await signUp(second.token, email)).statusCode).toBe(202);
    const [mail] = outbox.to(email);
    expect(mail!.kind).toBe("group_link_activation");
    // Activation will deliver what the FIRST signup recorded: Mette's
    // invitation. A mail naming the second link's inviter would be a lie.
    expect(mail!.subject).not.toContain("Anden Person");
    expect(mail!.text).not.toContain("Anden Person");
    const [row] = await admin<{ invited_by_id: number }[]>`SELECT invited_by_id FROM users WHERE email = ${email}`;
    expect(Number(row!.invited_by_id)).toBe(mette.id);
  });

  it("is rate limited per address, like the group link's signup", async () => {
    const { token } = await makeLink([]);
    const email = `${uniq("hammer")}@example.com`;
    // The limiter is off for the suite (test/setup-file.ts); on for this one.
    process.env.RATE_LIMIT_ENABLED = "1";
    resetConfig();
    try {
      resetAuthRateLimits();
      const codes: number[] = [];
      for (let i = 0; i < 8; i += 1) codes.push((await signUp(token, email)).statusCode);
      expect(codes.slice(0, 5)).toEqual([202, 202, 202, 202, 202]);
      expect(codes).toContain(429);
    } finally {
      delete process.env.RATE_LIMIT_ENABLED;
      resetConfig();
    }
  });

  it("grants no membership, and tells the inviter at activation — once — not at the 202", async () => {
    const { id, token } = await makeLink([open.id, closed.id]);
    const email = `${uniq("nykommer")}@example.com`;

    expect((await signUp(token, email)).statusCode).toBe(202);
    const [created] = await admin<{ id: number; invited_by_id: number; invite_link_id: number; active: boolean }[]>`
      SELECT id, invited_by_id, invite_link_id, active FROM users WHERE email = ${email}`;
    expect(created!.active).toBe(false);
    expect(Number(created!.invited_by_id)).toBe(mette.id);
    expect(Number(created!.invite_link_id)).toBe(id);
    // An unconfirmed address notifies nobody.
    expect(await inviteeJoinedRows(mette.id)).toHaveLength(0);

    // A second submission resends — two live activation tokens for one account.
    await signUp(token, email);
    const [first, second] = outbox.to(email).map((m) => m.text.match(/\/login\/opret-konto\/([\w.]+)/)![1]!);
    expect(first).toBeDefined();
    expect(second).toBeDefined();

    expect((await activate(first!)).statusCode).toBe(200);
    expect((await activate(second!)).statusCode).toBe(200);

    const told = await inviteeJoinedRows(mette.id);
    expect(told).toHaveLength(1);
    expect(Number(told[0]!.actor_id)).toBe(Number(created!.id));

    // A recommendation is a suggestion: no membership of any kind.
    expect(await admin`SELECT 1 FROM memberships WHERE user_id = ${created!.id}`).toHaveLength(0);

    // And the bell row reads and links as the spec says.
    const bell = dataOf(await req("GET", "/notifications", "mette"));
    const row = bell.find((n: { notificationType: string }) => n.notificationType === "invitee_joined");
    expect(row.text).toBe("Ny Tilflytter er nu din kontakt");
    // OSO-2339 (D5): a personal link's newcomer is the creator's contact now.
    const [low, high] = [mette.id, Number(created!.id)].sort((a, b) => a - b) as [number, number];
    expect(await admin`SELECT 1 FROM contacts WHERE user_a_id = ${low} AND user_b_id = ${high}`).toHaveLength(1);
    expect(row.href).toBe(`/profil/${created!.id}`);

    // Activated, so the link and the admin page count them now.
    const mine = dataOf(await req("GET", "/me/invite-links", "mette")).find((l: { id: number }) => l.id === id);
    expect(mine.signupCount).toBe(1);
    const looked = dataOf(await req("GET", `/admin/users/lookup?q=${created!.id}`, "staff"));
    expect(looked.invitedBy.name).toBe("Mette Inviter");
    expect(looked.invitedCount).toBe(0);
    const inviterLooked = dataOf(await req("GET", `/admin/users/lookup?q=${mette.id}`, "staff"));
    expect(inviterLooked.invitedCount).toBeGreaterThanOrEqual(1);
    expect(inviterLooked.canInvite).toBe(true);
  });

});

/**
 * OSO-1271: a per-link switch for "tell me when somebody joins through this
 * link". Default on, so every link made before it keeps notifying.
 */
describe("7. the notify switch", () => {
  const listed = async (id: number) =>
    dataOf(await req("GET", "/me/invite-links", "mette")).find((l: { id: number }) => l.id === id);

  it("create defaults notifySignups to true and accepts false", async () => {
    const a = await req("POST", "/me/invite-links", "mette", { groupIds: [] });
    expect(dataOf(a).notifySignups).toBe(true);
    const b = await req("POST", "/me/invite-links", "mette", { groupIds: [], notifySignups: false });
    expect(dataOf(b).notifySignups).toBe(false);
    expect((await listed(dataOf(a).id)).notifySignups).toBe(true);
    expect((await listed(dataOf(b).id)).notifySignups).toBe(false);
  });

  it("PATCH switches notifySignups on the viewer's own live link", async () => {
    const { id } = await makeLink([]);
    const res = await req("PATCH", `/me/invite-links/${id}`, "mette", { notifySignups: false });
    expect(res.statusCode).toBe(200);
    expect(dataOf(res).notifySignups).toBe(false);
    expect((await listed(id)).notifySignups).toBe(false);
  });

  it("PATCH answers 404 for another member's link and for a revoked link", async () => {
    const { id } = await makeLink([]);
    const theirs = await req("PATCH", `/me/invite-links/${id}`, "other", { notifySignups: false });
    expect(theirs.statusCode).toBe(404);
    expect((await listed(id)).notifySignups).toBe(true);

    const gone = await makeLink([]);
    expect((await req("DELETE", `/me/invite-links/${gone.id}`, "mette")).statusCode).toBe(204);
    const revoked = await req("PATCH", `/me/invite-links/${gone.id}`, "mette", { notifySignups: false });
    expect(revoked.statusCode).toBe(404);
    const [row] = await admin<{ notify_signups: boolean }[]>`
      SELECT notify_signups FROM personal_invite_links WHERE id = ${gone.id}`;
    expect(row!.notify_signups).toBe(true);
  });

  it("PATCH rejects unknown fields", async () => {
    const { id } = await makeLink([]);
    // The API answers a bad body 422, not 400.
    expect((await req("PATCH", `/me/invite-links/${id}`, "mette", { token: "x" })).statusCode).toBe(422);
  });

  it("PATCH works with Kan invitere switched off", async () => {
    const { id } = await makeLink([]);
    await admin`UPDATE users SET can_invite = false WHERE id = ${mette.id}`;
    try {
      const res = await req("PATCH", `/me/invite-links/${id}`, "mette", { notifySignups: false });
      // The kill switch revokes links only through setCanInvite, not this raw
      // UPDATE, so the link is still live here.
      expect(res.statusCode).toBe(200);
    } finally {
      await admin`UPDATE users SET can_invite = true WHERE id = ${mette.id}`;
    }
  });

  it("activation through a switched-off link writes no invitee_joined notification", async () => {
    const before = (await inviteeJoinedRows(mette.id)).length;
    const off = await makeLink([]);
    await req("PATCH", `/me/invite-links/${off.id}`, "mette", { notifySignups: false });
    const offEmail = `${uniq("off")}@example.test`;
    await signUp(off.token, offEmail);
    const offToken = outbox.to(offEmail).map((m) => m.text.match(/\/login\/opret-konto\/([\w.]+)/)![1]!)[0]!;
    expect((await activate(offToken)).statusCode).toBe(200);
    expect(await inviteeJoinedRows(mette.id)).toHaveLength(before);

    const on = await makeLink([]);
    const onEmail = `${uniq("on")}@example.test`;
    await signUp(on.token, onEmail);
    const onToken = outbox.to(onEmail).map((m) => m.text.match(/\/login\/opret-konto\/([\w.]+)/)![1]!)[0]!;
    expect((await activate(onToken)).statusCode).toBe(200);
    expect(await inviteeJoinedRows(mette.id)).toHaveLength(before + 1);
  });

  it("a link revoked between signup and activation makes no contact (OSO-2339)", async () => {
    const { id, token } = await makeLink([]);
    const email = `${uniq("tilbagekaldt")}@example.test`;
    await signUp(token, email);
    const activation = outbox.to(email).map((m) => m.text.match(/\/login\/opret-konto\/([\w.]+)/)![1]!)[0]!;
    expect((await req("DELETE", `/me/invite-links/${id}`, "mette")).statusCode).toBe(204);
    expect((await activate(activation)).statusCode).toBe(200);
    const [created] = await admin<{ id: number }[]>`SELECT id FROM users WHERE email = ${email}`;
    const [low, high] = [mette.id, Number(created!.id)].sort((a, b) => a - b) as [number, number];
    expect(await admin`SELECT 1 FROM contacts WHERE user_a_id = ${low} AND user_b_id = ${high}`).toHaveLength(0);
  });
});

/**
 * "Inviter en ven" (2026-12-04): a personal message the holder reads, and a
 * link its creator can change after making it.
 */
describe("8. the personal message and editing", () => {
  const listed = async (id: number) =>
    dataOf(await req("GET", "/me/invite-links", "mette")).find((l: { id: number }) => l.id === id);

  it("the holder reads the message and never the label", async () => {
    const created = await req("POST", "/me/invite-links", "mette", {
      groupIds: [],
      label: "til mor",
      message: "  Kom med på Theta!  ",
    });
    expect(created.statusCode).toBe(201);
    expect(dataOf(created).message).toBe("Kom med på Theta!");
    const { id } = dataOf(created);
    const url = dataOf(await req("POST", `/me/invite-links/${id}/link`, "mette")).url as string;
    const res = await req("GET", `/personal-invite-links/token/${url.split("/").pop()}`, null);
    expect(res.statusCode).toBe(200);
    expect(dataOf(res).message).toBe("Kom med på Theta!");
    expect(JSON.stringify(dataOf(res))).not.toContain("til mor");
  });

  it("a link without a message reads null, and a blank one is none", async () => {
    const plain = await makeLink([]);
    expect(dataOf(await req("GET", `/personal-invite-links/token/${plain.token}`, null)).message).toBeNull();
    const blank = await req("POST", "/me/invite-links", "mette", { groupIds: [], message: "   " });
    expect(dataOf(blank).message).toBeNull();
  });

  it("PATCH changes the label, the message and the groups, and leaves the rest", async () => {
    const { id, token } = await makeLink([open.id], "mette", "først");
    const res = await req("PATCH", `/me/invite-links/${id}`, "mette", {
      label: "bagefter",
      message: "Ny besked",
      groupIds: [closed.id, skjult.id],
    });
    expect(res.statusCode).toBe(200);
    const row = await listed(id);
    expect(row.label).toBe("bagefter");
    expect(row.message).toBe("Ny besked");
    expect(row.groups.map((g: { id: number }) => g.id)).toEqual([closed.id, skjult.id]);
    expect(row.notifySignups).toBe(true);
    const read = dataOf(await req("GET", `/personal-invite-links/token/${token}`, null));
    expect(read.message).toBe("Ny besked");
    expect(read.groups.map((g: { id: number }) => g.id)).toEqual([closed.id, skjult.id]);

    // A blank message removes it; a field left out stays.
    await req("PATCH", `/me/invite-links/${id}`, "mette", { message: "" });
    const after = await listed(id);
    expect(after.message).toBeNull();
    expect(after.label).toBe("bagefter");
  });

  it("PATCH with nothing to change is a 422, not a crash", async () => {
    const { id } = await makeLink([]);
    expect((await req("PATCH", `/me/invite-links/${id}`, "mette", {})).statusCode).toBe(422);
  });

  it("PATCH refuses groups the creator is not in, and changes nothing", async () => {
    const { id } = await makeLink([open.id]);
    const res = await req("PATCH", `/me/invite-links/${id}`, "mette", { groupIds: [notMine.id], message: "x" });
    expect(res.statusCode).toBe(422);
    const row = await listed(id);
    expect(row.groups.map((g: { id: number }) => g.id)).toEqual([open.id]);
    expect(row.message).toBeNull();
  });

  it("PATCH of anything but the switch needs Kan invitere", async () => {
    const { id } = await makeLink([]);
    await admin`UPDATE users SET can_invite = false WHERE id = ${mette.id}`;
    try {
      expect((await req("PATCH", `/me/invite-links/${id}`, "mette", { message: "hej" })).statusCode).toBe(403);
      expect((await req("PATCH", `/me/invite-links/${id}`, "mette", { notifySignups: false })).statusCode).toBe(200);
    } finally {
      await admin`UPDATE users SET can_invite = true WHERE id = ${mette.id}`;
    }
  });

  it("PATCH answers 404 for another member's link before anything else", async () => {
    const { id } = await makeLink([]);
    const res = await req("PATCH", `/me/invite-links/${id}`, "other", { groupIds: [notMine.id] });
    expect(res.statusCode).toBe(404);
  });

  it("a dead link's message is not read", async () => {
    const created = await req("POST", "/me/invite-links", "mette", { groupIds: [], message: "hemmelig" });
    const { id } = dataOf(created);
    const url = dataOf(await req("POST", `/me/invite-links/${id}/link`, "mette")).url as string;
    await req("DELETE", `/me/invite-links/${id}`, "mette");
    const res = await req("GET", `/personal-invite-links/token/${url.split("/").pop()}`, null);
    expect(res.statusCode).toBe(404);
    expect(res.body).not.toContain("hemmelig");
  });
});

describe("9. the open sign-up begun from a personal link", () => {
  /** The open sign-up's form, then its code, with the personal link along. */
  async function openSignUp(email: string, personalLink?: string) {
    const asked = await req("POST", "/signup-requests", null, {
      firstName: "Åben",
      lastName: "Tilmelding",
      email,
      password: "et-langt-nok-kodeord",
    });
    expect(asked.statusCode, asked.body).toBe(202);
    const code = /^(\d{6})$/m.exec(outbox.to(email).at(-1)!.text)?.[1];
    expect(code).toBeTruthy();
    return req("POST", "/signup-requests/redeem-code", null, {
      email,
      code,
      request: dataOf(asked).request,
      ...(personalLink ? { personalLink } : {}),
    });
  }

  const invitationOf = async (email: string) =>
    (
      await admin<{ id: number; invited_by_id: number | null; invite_link_id: number | null }[]>`
        SELECT id, invited_by_id, invite_link_id FROM users WHERE lower(email) = ${email}`
    )[0]!;

  it("records the link's creator as the new account's inviter, and tells them", async () => {
    const { id, token } = await makeLink([open.id]);
    const email = `${uniq("aaben")}@example.test`;
    const res = await openSignUp(email, token);
    expect(res.statusCode, res.body).toBe(200);

    const user = await invitationOf(email);
    expect(Number(user.invited_by_id)).toBe(mette.id);
    expect(Number(user.invite_link_id)).toBe(id);
    expect((await inviteeJoinedRows(mette.id)).map((r) => Number(r.actor_id))).toContain(Number(user.id));
  });

  it("makes the account all the same from a deleted or unknown link, with no inviter", async () => {
    const { id, token } = await makeLink([]);
    expect((await req("DELETE", `/me/invite-links/${id}`, "mette")).statusCode).toBe(204);
    for (const link of [token, "ikke-et-link"]) {
      const email = `${uniq("doed")}@example.test`;
      const res = await openSignUp(email, link);
      expect(res.statusCode, res.body).toBe(200);
      expect(await invitationOf(email)).toMatchObject({ invited_by_id: null, invite_link_id: null });
    }
  });
});
