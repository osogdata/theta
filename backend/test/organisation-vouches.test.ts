import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { resetAuthRateLimits } from "../src/auth/rate-limit.ts";
import { clearSessionCache } from "../src/auth/session-cache.ts";
import { resetConfig } from "../src/config.ts";
import { buildServer } from "../src/server.ts";
import { admin, closeFactories, createGroup, createMembership, createPost, createUser, uniq } from "./factories.ts";
import { api, signIn } from "./groups-factories.ts";
import { installMailOutbox, restoreMailOutbox, type MailOutbox } from "./mail-helpers.ts";

/**
 * ORGANISATION VOUCHES, phase 1 (drizzle/0211, OSO-2344).
 *
 * What is proved here:
 *  1. "KAN VERIFICERE": staff give it to a verified person only, and the
 *     holder must still be verified when they use it.
 *  2. THE INVITATION: 18+ ticked, groups the organisation runs, a daily cap,
 *     resend with a new link, single use.
 *  3. THE SCOPE: a vouched-only account counts as verified in the groups a
 *     vouching organisation runs and is read-only everywhere else, with
 *     `organisationScopeOnly`; direct messages only with people in such a
 *     group, both ways; the database refuses what a route would miss.
 *  4. REMOVAL and CLOSING: the person leaves the organisation's groups and
 *     becomes read-only; a closed organisation's vouches stop counting.
 *  5. EVERY WRITE ROUTE has a rule for a vouched-only account.
 */

const PAST = "2020-01-01";
let app: FastifyInstance;
let outbox: MailOutbox;

type Res = Awaited<ReturnType<typeof api>>;
const call = (method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", url: string, cookie?: string, payload?: unknown) =>
  api(app as never, { method, url: `/api/v1${url}`, cookie, payload });
const dataOf = <T>(res: Res): T => res.json<{ data: T }>().data;
const code = (res: Res) => (res.body === "" ? undefined : res.json<{ error?: { code?: string } }>().error?.code);

function requiredFrom(date: string | null): void {
  if (date == null) delete process.env.THETA_VERIFICATION_REQUIRED_FROM;
  else process.env.THETA_VERIFICATION_REQUIRED_FROM = date;
  resetConfig();
}

async function verify(userId: number): Promise<void> {
  await admin`
    INSERT INTO user_profiles (user_id, verified_at) VALUES (${userId}, now())
    ON CONFLICT (user_id) DO UPDATE SET verified_at = now()`;
}

async function person(opts: { verified?: boolean; admin?: boolean; name?: string; email?: string } = {}) {
  const user = await createUser({
    name: opts.name ?? "Ada Lovelace",
    admin: opts.admin ?? false,
    ...(opts.email ? { email: opts.email } : {}),
  });
  if (opts.verified) await verify(user.id);
  return { ...user, cookie: await signIn(user.id) };
}

/**
 * An open, verified organisation (owner verified, two-step on the account)
 * that runs `groups` (its account an active admin), with `voucher` holding
 * "Kan verificere".
 */
async function organisation(groupCount = 1) {
  const owner = await person({ verified: true, name: "Org Ejer" });
  const account = await createUser({ name: uniq("Klubben") });
  await admin`UPDATE users SET is_organisation = true, active = true WHERE id = ${account.id}`;
  await admin`
    INSERT INTO two_step_factors (user_id, kind, name, secret_ciphertext)
    VALUES (${account.id}, 'totp', 'App', 'local:v1:unused')`;
  const [made] = await admin<{ id: string }[]>`
    INSERT INTO organisations (user_id, official_name, cvr, method, owner_id, verified_by_id, verified_at)
    VALUES (${account.id}, 'Klubben', NULL, 'theta', ${owner.id}, ${owner.id}, now())
    RETURNING id`;
  const id = Number(made!.id);
  const groups = [];
  for (let i = 0; i < groupCount; i++) {
    const group = await createGroup({ privacyLevel: "public_group" });
    await createMembership(account.id, group.id, { role: "admin" });
    groups.push(group);
  }
  const voucher = await person({ verified: true, name: "Vera Voucher" });
  await admin`INSERT INTO organisation_vouchers (organisation_id, user_id) VALUES (${id}, ${voucher.id})`;
  return { id, accountId: account.id, groups, voucher, owner };
}

const tokenFrom = (to: string): string => {
  const mail = outbox.to(to).at(-1);
  const match = /organisationsinvitation\/([^\s"<]+)/.exec(mail?.text ?? "");
  if (!match) throw new Error(`no invitation mailed to ${to}`);
  return match[1]!;
};

async function invite(org: Awaited<ReturnType<typeof organisation>>, email: string, groupIds = [org.groups[0]!.id]) {
  const res = await call("POST", `/organisations/${org.id}/vouches`, org.voucher.cookie, {
    name: "Bo Borger",
    email,
    groupIds,
    adult: true,
  });
  expect(res.statusCode, res.body).toBe(201);
  return { vouch: dataOf<{ id: number; status: string }>(res), token: tokenFrom(email) };
}

/** A new person through the invitation, signed in: the cookie their signup set. */
async function signUp(token: string) {
  const res = await call("POST", `/organisation-vouches/token/${token}/registrations`, undefined, {
    firstName: "Bo",
    lastName: "Borger",
    password: "en-lang-adgangskode",
  });
  expect(res.statusCode, res.body).toBe(201);
  const userId = dataOf<{ user: { id: number } }>(res).user.id;
  return { id: userId, cookie: await signIn(userId) };
}

const isMember = async (userId: number, groupId: number) =>
  (await admin<{ status: string }[]>`
    SELECT status FROM memberships WHERE user_id = ${userId} AND group_id = ${groupId}`)[0]?.status === "active";

beforeAll(async () => {
  app = await buildServer();
  await app.ready();
  outbox = installMailOutbox();
});

beforeEach(() => {
  requiredFrom(PAST);
  outbox.clear();
  resetAuthRateLimits();
  clearSessionCache();
});

afterAll(async () => {
  requiredFrom(null);
  restoreMailOutbox();
  await app.close();
  await closeFactories();
});

describe("Kan verificere", () => {
  it("staff give it to a verified person only, and take it back", async () => {
    const org = await organisation();
    const staff = await person({ admin: true, verified: true });
    const unverified = await person();
    const holder = await person({ verified: true });

    const refused = await call("POST", `/admin/organisations/${org.id}/vouchers`, staff.cookie, { userId: unverified.id });
    expect(refused.statusCode).toBe(422);
    const notStaff = await call("POST", `/admin/organisations/${org.id}/vouchers`, holder.cookie, { userId: holder.id });
    expect([401, 403, 404]).toContain(notStaff.statusCode);

    const granted = await call("POST", `/admin/organisations/${org.id}/vouchers`, staff.cookie, { userId: holder.id });
    expect(granted.statusCode, granted.body).toBe(204);
    const list = dataOf<{ user: { id: number } }[]>(await call("GET", `/admin/organisations/${org.id}/vouchers`, staff.cookie));
    expect(list.map((v) => v.user.id)).toContain(holder.id);
    const me = dataOf<{ vouching: { organisationId: number }[] }>(await call("GET", "/me", holder.cookie));
    expect(me.vouching.map((v) => v.organisationId)).toContain(org.id);

    expect((await call("DELETE", `/admin/organisations/${org.id}/vouchers/${holder.id}`, staff.cookie)).statusCode).toBe(204);
    expect((await call("GET", `/organisations/${org.id}/vouching`, holder.cookie)).statusCode).toBe(404);
  });

  it("is used only while its holder is verified", async () => {
    const org = await organisation();
    expect((await call("GET", `/organisations/${org.id}/vouching`, org.voucher.cookie)).statusCode).toBe(200);
    await admin`UPDATE user_profiles SET verified_at = NULL WHERE user_id = ${org.voucher.id}`;
    clearSessionCache();
    const res = await call("POST", `/organisations/${org.id}/vouches`, org.voucher.cookie, {
      name: "Bo Borger",
      email: `${uniq("bo")}@example.test`,
      groupIds: [org.groups[0]!.id],
      adult: true,
    });
    expect(res.statusCode).toBe(403);
  });
});

describe("the invitation", () => {
  it("needs the 18+ tick and the organisation's own groups", async () => {
    const org = await organisation();
    const other = await createGroup();
    const email = `${uniq("bo")}@example.test`;
    const base = { name: "Bo Borger", email, groupIds: [org.groups[0]!.id], adult: true };
    expect((await call("POST", `/organisations/${org.id}/vouches`, org.voucher.cookie, { ...base, adult: false })).statusCode).toBe(422);
    expect(
      (await call("POST", `/organisations/${org.id}/vouches`, org.voucher.cookie, { ...base, groupIds: [other.id] })).statusCode,
    ).toBe(422);
    const stranger = await person({ verified: true });
    expect((await call("POST", `/organisations/${org.id}/vouches`, stranger.cookie, base)).statusCode).toBe(404);
    expect(outbox.to(email)).toHaveLength(0);
  });

  it("is capped at 50 a day per role holder", async () => {
    const org = await organisation();
    await admin`
      INSERT INTO organisation_vouches (organisation_id, email, vouched_name, adult_confirmed_at, vouched_by_id, group_ids, token_hash, expires_at)
      SELECT ${org.id}, 'x' || n || '@example.test', 'X', now(), ${org.voucher.id}, ARRAY[${org.groups[0]!.id}]::bigint[], ${uniq("h")} || n, now() + interval '30 days'
        FROM generate_series(1, 50) n`;
    const res = await call("POST", `/organisations/${org.id}/vouches`, org.voucher.cookie, {
      name: "Bo Borger",
      email: `${uniq("bo")}@example.test`,
      groupIds: [org.groups[0]!.id],
      adult: true,
    });
    expect(res.statusCode).toBe(429);
  });

  it("is sent again with a new link, not twice in ten minutes, and works once", async () => {
    const org = await organisation();
    const email = `${uniq("bo")}@example.test`;
    const { vouch, token } = await invite(org, email);
    expect(vouch.status).toBe("invited");

    const landing = dataOf<{ organisation: { name: string }; isExistingUser: boolean }>(
      await call("GET", `/organisation-vouches/token/${token}`),
    );
    expect(landing).toMatchObject({ organisation: { name: expect.stringContaining("Klubben") }, isExistingUser: false });

    const tooSoon = await call("POST", `/organisations/${org.id}/vouches/${vouch.id}/resend`, org.voucher.cookie);
    expect(tooSoon.statusCode).toBe(429);
    await admin`UPDATE organisation_vouches SET sent_at = now() - interval '1 hour' WHERE id = ${vouch.id}`;
    const resent = await call("POST", `/organisations/${org.id}/vouches/${vouch.id}/resend`, org.voucher.cookie);
    expect(resent.statusCode, resent.body).toBe(200);
    const fresh = tokenFrom(email);
    expect(fresh).not.toBe(token);
    expect((await call("GET", `/organisation-vouches/token/${token}`)).statusCode).toBe(404);

    await signUp(fresh);
    expect((await call("GET", `/organisation-vouches/token/${fresh}`)).statusCode).toBe(410);
    const again = await call("POST", `/organisation-vouches/token/${fresh}/registrations`, undefined, {
      firstName: "Bo",
      lastName: "Igen",
      password: "en-lang-adgangskode",
    });
    expect(again.statusCode).toBe(410);
  });

  it("an expired invitation is refused and shows as expired", async () => {
    const org = await organisation();
    const email = `${uniq("bo")}@example.test`;
    const { vouch, token } = await invite(org, email);
    await admin`UPDATE organisation_vouches SET expires_at = now() - interval '1 minute' WHERE id = ${vouch.id}`;
    expect((await call("GET", `/organisation-vouches/token/${token}`)).statusCode).toBe(410);
    const page = dataOf<{ vouches: { id: number; status: string }[] }>(
      await call("GET", `/organisations/${org.id}/vouching`, org.voucher.cookie),
    );
    expect(page.vouches.find((v) => v.id === vouch.id)?.status).toBe("expired");
  });

  it("an existing account accepts with its own address only", async () => {
    const org = await organisation();
    const email = `${uniq("eksist")}@example.test`;
    const existing = await person({ email });
    const someoneElse = await person();
    const { token } = await invite(org, email);
    expect(dataOf<{ isExistingUser: boolean }>(await call("GET", `/organisation-vouches/token/${token}`)).isExistingUser).toBe(true);
    expect((await call("POST", `/organisation-vouches/token/${token}/registrations`, undefined, {
      firstName: "A",
      lastName: "B",
      password: "en-lang-adgangskode",
    })).statusCode).toBe(409);

    expect((await call("POST", `/organisation-vouches/token/${token}/accept`, someoneElse.cookie)).statusCode).toBe(403);
    const accepted = await call("POST", `/organisation-vouches/token/${token}/accept`, existing.cookie);
    expect(accepted.statusCode, accepted.body).toBe(200);
    expect(await isMember(existing.id, org.groups[0]!.id)).toBe(true);
    clearSessionCache();
    const me = dataOf<{ verification: { isVerified: boolean; method: string | null }; vouchedBy: { id: number }[] }>(
      await call("GET", "/me", existing.cookie),
    );
    expect(me.verification).toMatchObject({ isVerified: true, method: null });
    expect(me.vouchedBy.map((v) => v.id)).toEqual([org.accountId]);
  });
});

describe("the scope", () => {
  it("writes in the organisation's groups and nowhere else, with organisationScopeOnly", async () => {
    const org = await organisation(2);
    const { token } = await invite(org, `${uniq("bo")}@example.test`, [org.groups[0]!.id]);
    const bo = await signUp(token);
    expect(await isMember(bo.id, org.groups[0]!.id)).toBe(true);

    // In: a post in the group it was invited to.
    expect((await call("POST", `/groups/${org.groups[0]!.id}/posts`, bo.cookie, { bodyMarkdown: "hej" })).statusCode).toBe(201);
    // In: joining another group the organisation runs.
    const join = await call("PUT", `/groups/${org.groups[1]!.id}/membership`, bo.cookie, {});
    expect(join.statusCode, join.body).toBeLessThan(300);

    // Out: a group the organisation does not run.
    const elsewhere = await createGroup({ privacyLevel: "public_group" });
    const verifiedMember = await person({ verified: true });
    await createMembership(verifiedMember.id, elsewhere.id);
    const post = await createPost({ groupId: elsewhere.id, authorId: verifiedMember.id, bodyRaw: "hej" });
    const refused = [
      await call("PUT", `/groups/${elsewhere.id}/membership`, bo.cookie, {}),
      await call("POST", `/posts/${post}/comments`, bo.cookie, { bodyMarkdown: "svar" }),
      await call("POST", "/groups", bo.cookie, { name: "Ny gruppe", privacyLevel: "public_group" }),
    ];
    for (const res of refused) {
      expect(res.statusCode, res.body).toBe(403);
      expect(code(res)).toBe("organisationScopeOnly");
    }
    const message = refused[0]!.json<{ error: { message: string } }>().error.message;
    expect(message).toContain("MitID");
    expect(message).not.toContain("—");

    const me = dataOf<{ can: { createGroup: boolean } }>(await call("GET", "/me", bo.cookie));
    expect(me.can.createGroup).toBe(false);

    // The database refuses it too, whatever writes the row.
    await expect(
      admin`INSERT INTO memberships (user_id, group_id, status, role) VALUES (${bo.id}, ${elsewhere.id}, 'active', 'member')`,
    ).rejects.toThrow(/organisation_scope_only|organisation/);
  });

  it("direct messages only with people in a group the organisation runs, both ways", async () => {
    const org = await organisation();
    const { token } = await invite(org, `${uniq("bo")}@example.test`);
    const bo = await signUp(token);
    const neighbour = await person({ verified: true });
    await createMembership(neighbour.id, org.groups[0]!.id);
    // Somebody a verified person could write to as a request (OSO-1341): not on a vouch.
    const stranger = await person({ verified: true });

    const hi = { bodyMarkdown: "hej" };
    expect((await call("POST", "/conversations", bo.cookie, { ...hi, recipientUserIds: [neighbour.id] })).statusCode).toBe(201);
    const out = await call("POST", "/conversations", bo.cookie, { ...hi, recipientUserIds: [stranger.id] });
    expect(out.statusCode).toBe(403);
    const inbound = await call("POST", "/conversations", stranger.cookie, { ...hi, recipientUserIds: [bo.id] });
    expect(inbound.statusCode).toBe(403);
    expect(dataOf<{ canMessage: boolean }>(await call("GET", `/users/${bo.id}/messaging`, stranger.cookie)).canMessage).toBe(false);
  });

  it("shows Verificeret af on the profile", async () => {
    const org = await organisation();
    const { token } = await invite(org, `${uniq("bo")}@example.test`);
    const bo = await signUp(token);
    const viewer = await person({ verified: true });
    const profile = dataOf<{ vouchedBy: { id: number; name: string }[] }>(await call("GET", `/users/${bo.id}`, viewer.cookie));
    expect(profile.vouchedBy).toEqual([{ id: org.accountId, name: expect.any(String) }]);
  });
});

describe("removal and closing", () => {
  it("a removed vouch takes the person out of the organisation's groups and leaves them read-only", async () => {
    const org = await organisation();
    const { vouch, token } = await invite(org, `${uniq("bo")}@example.test`);
    const bo = await signUp(token);
    expect(await isMember(bo.id, org.groups[0]!.id)).toBe(true);

    const removed = await call("DELETE", `/organisations/${org.id}/vouches/${vouch.id}`, org.voucher.cookie);
    expect(removed.statusCode, removed.body).toBe(204);
    expect(await isMember(bo.id, org.groups[0]!.id)).toBe(false);
    const me = dataOf<{ verification: { isVerified: boolean }; vouchedBy: unknown[] }>(await call("GET", "/me", bo.cookie));
    expect(me.verification.isVerified).toBe(false);
    expect(me.vouchedBy).toEqual([]);
    const res = await call("POST", `/groups/${org.groups[0]!.id}/posts`, bo.cookie, { bodyMarkdown: "hej" });
    expect(res.statusCode).toBe(403);
    const page = dataOf<{ vouches: { id: number; status: string }[] }>(
      await call("GET", `/organisations/${org.id}/vouching`, org.voucher.cookie),
    );
    expect(page.vouches.find((v) => v.id === vouch.id)?.status).toBe("removed");
  });

  it("staff remove one too; a MitID-verified person keeps their groups", async () => {
    const org = await organisation();
    const staff = await person({ admin: true, verified: true });
    const { vouch, token } = await invite(org, `${uniq("bo")}@example.test`);
    const bo = await signUp(token);
    await verify(bo.id);
    clearSessionCache();
    expect((await call("DELETE", `/organisations/${org.id}/vouches/${vouch.id}`, staff.cookie)).statusCode).toBe(204);
    expect(await isMember(bo.id, org.groups[0]!.id)).toBe(true);
  });

  it("a closed organisation's vouches stop counting", async () => {
    const org = await organisation();
    const staff = await person({ admin: true, verified: true });
    const { token } = await invite(org, `${uniq("bo")}@example.test`);
    const bo = await signUp(token);
    expect((await call("POST", `/groups/${org.groups[0]!.id}/posts`, bo.cookie, { bodyMarkdown: "hej" })).statusCode).toBe(201);
    const closed = await call("PATCH", `/admin/organisations/${org.id}`, staff.cookie, { closed: true });
    expect(closed.statusCode, closed.body).toBe(200);
    const res = await call("POST", `/groups/${org.groups[0]!.id}/posts`, bo.cookie, { bodyMarkdown: "hej" });
    expect(res.statusCode).toBe(403);
    expect(code(res)).toBe("identityVerificationRequired");
  });
});

describe("every write route has a rule for a vouched-only account", () => {
  /** Confined by the handler: the group is in a token or the body. */
  const HANDLER = [
    "POST /api/v1/conversations",
    "POST /api/v1/events",
    "POST /api/v1/invite-links/token/:token/join",
    "POST /api/v1/invites/token/:token/accept",
  ];
  /** Never on a vouch alone. */
  const REFUSED = [
    "POST /api/v1/conversation-invite-links/token/:token/join",
    "POST /api/v1/group-creation-requests",
    "POST /api/v1/group-creation-requests/preview",
    "POST /api/v1/group-creation-requests/redeem",
    "POST /api/v1/group-creation-requests/redeem-code",
  ];
  /** Gated writes open to a vouched-only account wherever (their own state). */
  const GATED_ANYWHERE = [
    "POST /api/v1/me/two-step/offer/dismiss",
    "POST /api/v1/me/verification/complete-held",
    "POST /api/v1/uploads/video",
  ];

  it("is classified, and a gated write with no subject in its URL is refused", async () => {
    const table = app.routeTable;
    const writes = table.filter((r) => !["GET", "HEAD", "OPTIONS"].includes(r.method) && r.config.thetaWriteGate);
    const key = (r: (typeof writes)[number]) => `${r.method} ${r.url}`;
    // Every write defineRoute registered carries a rule.
    expect(writes.filter((r) => !r.config.thetaVouched).map(key)).toEqual([]);
    expect(writes.filter((r) => r.config.thetaVouched === "handler").map(key).sort()).toEqual([...HANDLER].sort());
    expect(writes.filter((r) => r.config.thetaVouched === "refused").map(key).sort()).toEqual([...REFUSED].sort());
    expect(
      writes
        .filter((r) => r.config.thetaVouched === "anywhere" && r.config.thetaWriteGate === "gated")
        .map(key)
        .sort(),
    ).toEqual([...GATED_ANYWHERE].sort());
    // An open route (unverified: "allowed") is "anywhere" unless it says otherwise.
    for (const r of writes.filter((w) => w.config.thetaWriteGate === "open")) {
      expect(["anywhere", "subject", "handler", "refused"]).toContain(r.config.thetaVouched);
    }
  });
});
