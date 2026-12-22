import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { resetAuthRateLimits } from "../src/auth/rate-limit.ts";
import { clearSessionCache } from "../src/auth/session-cache.ts";
import { resetConfig } from "../src/config.ts";
import { buildServer } from "../src/server.ts";
import { hashToken, mintToken } from "../src/auth/tokens.ts";
import { jobQueue, QUEUES, RecordingQueue, setJobQueue } from "../src/modules/notifications/queue.ts";
import { NOTIFICATION_TYPES } from "../src/modules/notifications/types.ts";
import { createInvite } from "./auth-helpers.ts";
import {
  admin,
  closeFactories,
  createGroup,
  createMembership,
  createPost,
  createUser,
  ensureEventHostGroup,
  uniq,
} from "./factories.ts";
import { api, signIn } from "./groups-factories.ts";
import { installMailOutbox, restoreMailOutbox, type MailOutbox } from "./mail-helpers.ts";

/**
 * ORGANISATION VOUCHES, phase 1 (drizzle/0217, OSO-2344).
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
  await admin`INSERT INTO organisation_vouchers (organisation_id, user_id, accepted_at) VALUES (${id}, ${voucher.id}, now())`;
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
  const offer = (org: { id: number }, cookie: string, userId: number) =>
    call("POST", `/organisations/${org.id}/vouchers`, cookie, { userId });
  const vouchFor = (org: { id: number; groups: { id: number }[] }, cookie: string) =>
    call("POST", `/organisations/${org.id}/vouches`, cookie, {
      name: "Bo Borger",
      email: `${uniq("bo")}@example.test`,
      groupIds: [org.groups[0]!.id],
      adult: true,
    });

  it("staff give the first role; until then the owner neither sees nor offers it", async () => {
    const org = await organisation();
    const owner = org.owner;
    // Switched off: nobody holds the role or has been offered it.
    await admin`DELETE FROM organisation_vouchers WHERE organisation_id = ${org.id}`;
    const colleague = await person({ verified: true });
    expect((await call("GET", `/organisations/${org.id}/vouching`, owner.cookie)).statusCode).toBe(404);
    expect((await offer(org, owner.cookie, colleague.id)).statusCode).toBe(404);
    const mine = dataOf<{ organisations: { id: number; vouching: boolean }[] }>(
      await call("GET", "/me/organisations", owner.cookie),
    );
    expect(mine.organisations.find((o) => o.id === org.id)?.vouching).toBe(false);

    const staff = await person({ admin: true, verified: true });
    const offered = await offer(org, staff.cookie, colleague.id);
    expect(offered.statusCode, offered.body).toBe(204);
    // Offered is not live.
    expect((await vouchFor(org, colleague.cookie)).statusCode).toBe(404);
    const me = dataOf<{ vouchingOffers: { organisationId: number }[]; vouching: unknown[] }>(
      await call("GET", "/me", colleague.cookie),
    );
    expect(me.vouchingOffers.map((o) => o.organisationId)).toEqual([org.id]);
    expect(me.vouching).toEqual([]);

    expect((await call("POST", `/organisations/${org.id}/vouchers/accept`, colleague.cookie)).statusCode).toBe(204);
    expect((await vouchFor(org, colleague.cookie)).statusCode).toBe(201);

    // Switched on: the owner sees the page and the log, but neither vouches nor offers the role.
    const page = dataOf<{ vouchers: { user: { id: number }; status: string; grantedBy: { id: number } | null }[]; can: { vouch: boolean } }>(
      await call("GET", `/organisations/${org.id}/vouching`, owner.cookie),
    );
    expect(page.vouchers.find((v) => v.user.id === colleague.id)).toMatchObject({
      status: "active",
      grantedBy: { id: staff.id },
    });
    expect(page.can.vouch).toBe(false);
    expect((await offer(org, owner.cookie, (await person({ verified: true })).id)).statusCode).toBe(403);
    const after = dataOf<{ organisations: { id: number; vouching: boolean }[] }>(
      await call("GET", "/me/organisations", owner.cookie),
    );
    expect(after.organisations.find((o) => o.id === org.id)?.vouching).toBe(true);
  });

  it("a holder offers it to a colleague; staff can too", async () => {
    const org = await organisation();
    const colleague = await person({ verified: true });
    expect((await offer(org, org.voucher.cookie, colleague.id)).statusCode).toBe(204);
    expect((await call("POST", `/organisations/${org.id}/vouchers/accept`, colleague.cookie)).statusCode).toBe(204);
    expect((await vouchFor(org, colleague.cookie)).statusCode).toBe(201);

    const staff = await person({ admin: true, verified: true });
    const third = await person({ verified: true });
    expect((await offer(org, staff.cookie, third.id)).statusCode).toBe(204);
    expect((await call("GET", `/organisations/${org.id}/vouching`, staff.cookie)).statusCode).toBe(200);
  });

  it("is never offered to an unverified or organisation-vouched person, nor by anybody else", async () => {
    const org = await organisation();
    const unverified = await person();
    expect((await offer(org, org.voucher.cookie, unverified.id)).statusCode).toBe(422);

    const { token } = await invite(org, `${uniq("bo")}@example.test`);
    const vouched = await signUp(token);
    expect((await offer(org, org.voucher.cookie, vouched.id)).statusCode).toBe(422);
    // Nor can a vouched-only account accept or manage anything.
    expect((await call("POST", `/organisations/${org.id}/vouchers/accept`, vouched.cookie)).statusCode).toBe(403);

    const outsider = await person({ verified: true });
    const colleague = await person({ verified: true });
    expect((await offer(org, outsider.cookie, colleague.id)).statusCode).toBe(404);
    expect((await call("GET", `/organisations/${org.id}/vouching`, outsider.cookie)).statusCode).toBe(404);
    expect((await call("DELETE", `/organisations/${org.id}/vouchers/${org.voucher.id}`, outsider.cookie)).statusCode).toBe(404);
  });

  it("is used only while its holder is verified", async () => {
    const org = await organisation();
    expect((await call("GET", `/organisations/${org.id}/vouching`, org.voucher.cookie)).statusCode).toBe(200);
    await admin`UPDATE user_profiles SET verified_at = NULL WHERE user_id = ${org.voucher.id}`;
    clearSessionCache();
    expect((await vouchFor(org, org.voucher.cookie)).statusCode).toBe(403);
  });

  it("removing a holder leaves their vouches live, and another holder manages them", async () => {
    const org = await organisation();
    const colleague = await person({ verified: true });
    await admin`INSERT INTO organisation_vouchers (organisation_id, user_id, accepted_at) VALUES (${org.id}, ${colleague.id}, now())`;
    const { vouch, token } = await invite(org, `${uniq("bo")}@example.test`);
    const bo = await signUp(token);

    const removed = await call("DELETE", `/organisations/${org.id}/vouchers/${org.voucher.id}`, colleague.cookie);
    expect(removed.statusCode, removed.body).toBe(204);
    expect((await vouchFor(org, org.voucher.cookie)).statusCode).toBe(404);
    // Bo still counts.
    expect((await call("POST", `/groups/${org.groups[0]!.id}/posts`, bo.cookie, { bodyMarkdown: "hej" })).statusCode).toBe(201);

    // The colleague sees every vouch, with who made it, and manages it.
    const page = dataOf<{ vouches: { id: number; status: string; vouchedBy: { id: number } | null }[] }>(
      await call("GET", `/organisations/${org.id}/vouching`, colleague.cookie),
    );
    expect(page.vouches.find((v) => v.id === vouch.id)).toMatchObject({ status: "accepted", vouchedBy: { id: org.voucher.id } });
    expect((await call("DELETE", `/organisations/${org.id}/vouches/${vouch.id}`, colleague.cookie)).statusCode).toBe(204);

    // A holder steps down; the last one may go too.
    expect((await call("DELETE", `/organisations/${org.id}/vouchers/${colleague.id}`, colleague.cookie)).statusCode).toBe(204);
    const [n] = await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM organisation_vouchers WHERE organisation_id = ${org.id} AND revoked_at IS NULL`;
    expect(n!.n).toBe(0);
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

describe("review round 1 (OSO-2344)", () => {
  /** Signed up through the invitation, then made admin of the organisation's first group. */
  async function vouchedAdmin(org: Awaited<ReturnType<typeof organisation>>) {
    const { token } = await invite(org, `${uniq("bo")}@example.test`);
    const bo = await signUp(token);
    await admin`UPDATE memberships SET role = 'admin' WHERE user_id = ${bo.id} AND group_id = ${org.groups[0]!.id}`;
    return bo;
  }

  /**
   * An account that had a life before its vouch: unverified, already a member
   * (admin) of a group the organisation does not run, then vouched for.
   */
  async function vouchedWithHistory(org: Awaited<ReturnType<typeof organisation>>) {
    const email = `${uniq("bo")}@example.test`;
    const bo = await person({ email });
    const elsewhere = await createGroup({ privacyLevel: "public_group" });
    await createMembership(bo.id, elsewhere.id, { role: "admin" });
    const { token } = await invite(org, email);
    const accepted = await call("POST", `/organisation-vouches/token/${token}/accept`, bo.cookie);
    expect(accepted.statusCode, accepted.body).toBe(200);
    clearSessionCache();
    return { bo, elsewhere };
  }

  const refusedOutOfScope = (res: Res) => {
    expect(res.statusCode, res.body).toBe(403);
    expect(code(res)).toBe("organisationScopeOnly");
  };

  it("1. an event is not moved into a group the organisation does not run", async () => {
    const org = await organisation();
    const { bo, elsewhere } = await vouchedWithHistory(org);
    const made = await call("POST", "/events", bo.cookie, {
      title: "Loppemarked",
      startsAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
      groupIds: [org.groups[0]!.id],
    });
    expect(made.statusCode, made.body).toBe(201);
    const id = dataOf<{ id: number }>(made).id;
    refusedOutOfScope(await call("PATCH", `/events/${id}`, bo.cookie, { groupIds: [org.groups[0]!.id, elsewhere.id] }));
  });

  it("2. a broadcast reaches only sub-groups the organisation runs", async () => {
    const org = await organisation();
    const bo = await vouchedAdmin(org);
    const run = await createGroup({ privacyLevel: "public_group", parentId: org.groups[0]!.id });
    await createMembership(org.accountId, run.id, { role: "admin" });
    const notRun = await createGroup({ privacyLevel: "public_group", parentId: org.groups[0]!.id });
    const broadcast = (targetGroupIds: number[]) =>
      call("POST", `/groups/${org.groups[0]!.id}/broadcasts`, bo.cookie, { bodyMarkdown: "Til alle", targetGroupIds });
    refusedOutOfScope(await broadcast([run.id, notRun.id]));
    expect((await broadcast([run.id])).statusCode).toBe(202);
  });

  it("3. a removal racing an acceptance still takes the person out of the groups", async () => {
    const org = await organisation();
    const email = `${uniq("bo")}@example.test`;
    const bo = await person({ email });
    const { vouch } = await invite(org, email);
    let removal: Promise<Res> | undefined;
    // The acceptance holds the row while the removal reads it as still an invitation.
    await admin.begin(async (tx) => {
      await tx`UPDATE organisation_vouches SET user_id = ${bo.id}, accepted_at = now() WHERE id = ${vouch.id}`;
      await tx`INSERT INTO memberships (user_id, group_id, status, role) VALUES (${bo.id}, ${org.groups[0]!.id}, 'active', 'member')`;
      removal = call("DELETE", `/organisations/${org.id}/vouches/${vouch.id}`, org.voucher.cookie);
      await new Promise((resolve) => setTimeout(resolve, 500));
    });
    expect((await removal!).statusCode).toBe(204);
    expect(await isMember(bo.id, org.groups[0]!.id)).toBe(false);
  });

  it("4. an address with a never-activated account signs up through the invitation", async () => {
    const org = await organisation();
    const email = `${uniq("halv")}@example.test`;
    const half = await createUser({ email, active: false, name: null });
    await admin`UPDATE users SET password_hash = NULL WHERE id = ${half.id}`;
    const { token } = await invite(org, email);
    expect(dataOf<{ isExistingUser: boolean }>(await call("GET", `/organisation-vouches/token/${token}`)).isExistingUser).toBe(false);
    const bo = await signUp(token);
    expect(bo.id).toBe(half.id);
    const [row] = await admin<{ active: boolean; has_password: boolean }[]>`
      SELECT active, password_hash IS NOT NULL AS has_password FROM users WHERE id = ${half.id}`;
    expect(row).toEqual({ active: true, has_password: true });
    expect(await isMember(bo.id, org.groups[0]!.id)).toBe(true);
    // The password typed on the invitation is the one that signs in.
    const login = await call("POST", "/sessions", undefined, { login: email, password: "en-lang-adgangskode" });
    expect(login.statusCode, login.body).toBe(201);
  });

  it("5. a vouch counts only while the organisation itself is verified", async () => {
    const org = await organisation();
    const { token } = await invite(org, `${uniq("bo")}@example.test`);
    const bo = await signUp(token);
    await admin`DELETE FROM two_step_factors WHERE user_id = ${org.accountId}`;
    clearSessionCache();
    const me = dataOf<{ verification: { isVerified: boolean }; vouchedBy: unknown[] }>(await call("GET", "/me", bo.cookie));
    expect(me.verification.isVerified).toBe(false);
    expect(me.vouchedBy).toEqual([]);
    const res = await call("POST", `/groups/${org.groups[0]!.id}/posts`, bo.cookie, { bodyMarkdown: "hej" });
    expect(code(res)).toBe("identityVerificationRequired");
  });

  it("6. a direct conversation from before the vouch is closed both ways", async () => {
    const org = await organisation();
    const email = `${uniq("bo")}@example.test`;
    const bo = await person({ email });
    const stranger = await person({ verified: true });
    const [conv] = await admin<{ id: string }[]>`INSERT INTO conversations (created_by_id) VALUES (${stranger.id}) RETURNING id`;
    await admin`
      INSERT INTO conversation_participants (conversation_id, user_id, state)
      VALUES (${conv!.id}, ${stranger.id}, 'accepted'), (${conv!.id}, ${bo.id}, 'accepted')`;
    const { token } = await invite(org, email);
    expect((await call("POST", `/organisation-vouches/token/${token}/accept`, bo.cookie)).statusCode).toBe(200);
    clearSessionCache();
    const hi = { bodyMarkdown: "hej" };
    const theirs = await call("POST", `/conversations/${conv!.id}/messages`, stranger.cookie, hi);
    expect(theirs.statusCode).toBe(403);
    expect(code(theirs)).toBe("forbidden");
    refusedOutOfScope(await call("POST", `/conversations/${conv!.id}/messages`, bo.cookie, hi));
  });

  it("7. a personal invite link from before the vouch is quietened or taken back, not changed", async () => {
    const org = await organisation();
    const { token } = await invite(org, `${uniq("bo")}@example.test`);
    const bo = await signUp(token);
    const [link] = await admin<{ id: string }[]>`
      INSERT INTO personal_invite_links (created_by_id, token_hash) VALUES (${bo.id}, ${uniq("plink")}) RETURNING id`;
    expect((await call("PATCH", `/me/invite-links/${link!.id}`, bo.cookie, { label: "til mor" })).statusCode).toBe(403);
    const quiet = await call("PATCH", `/me/invite-links/${link!.id}`, bo.cookie, { notifySignups: false });
    expect(quiet.statusCode, quiet.body).toBe(200);
    const gone = await call("DELETE", `/me/invite-links/${link!.id}`, bo.cookie);
    expect(gone.statusCode, gone.body).toBe(204);
  });

  it("9a. a suspended member's row becomes a ban when the vouch is removed", async () => {
    const org = await organisation();
    const { vouch, token } = await invite(org, `${uniq("bo")}@example.test`);
    const bo = await signUp(token);
    await admin`
      UPDATE memberships SET suspended_until = now() + interval '7 days', suspension_reason = 'spam'
       WHERE user_id = ${bo.id} AND group_id = ${org.groups[0]!.id}`;
    expect((await call("DELETE", `/organisations/${org.id}/vouches/${vouch.id}`, org.voucher.cookie)).statusCode).toBe(204);
    const [row] = await admin<{ status: string; ban_reason: string | null; banned: boolean }[]>`
      SELECT status, ban_reason, banned_until IS NOT NULL AS banned FROM memberships
       WHERE user_id = ${bo.id} AND group_id = ${org.groups[0]!.id}`;
    expect(row).toEqual({ status: "banned", ban_reason: "spam", banned: true });
  });

  it("9b. the daily cap holds for two invitations at once", async () => {
    const org = await organisation();
    await admin`
      INSERT INTO organisation_vouches (organisation_id, email, vouched_name, adult_confirmed_at, vouched_by_id, group_ids, token_hash, expires_at)
      SELECT ${org.id}, 'y' || n || '@example.test', 'Y', now(), ${org.voucher.id}, ARRAY[${org.groups[0]!.id}]::bigint[], ${uniq("h")} || n, now() + interval '30 days'
        FROM generate_series(1, 46) n`;
    const send = () =>
      call("POST", `/organisations/${org.id}/vouches`, org.voucher.cookie, {
        name: "Bo Borger",
        email: `${uniq("bo")}@example.test`,
        groupIds: [org.groups[0]!.id],
        adult: true,
      });
    // Eight at once with room for four: each counts after the one before it has written.
    const statuses = (await Promise.all(Array.from({ length: 8 }, send))).map((r) => r.statusCode).sort();
    expect(statuses).toEqual([201, 201, 201, 201, 429, 429, 429, 429]);
  });

  it("9c. staff read a closed organisation's page; its holders do not", async () => {
    const org = await organisation();
    const staff = await person({ admin: true, verified: true });
    expect((await call("PATCH", `/admin/organisations/${org.id}`, staff.cookie, { closed: true })).statusCode).toBe(200);
    const page = await call("GET", `/organisations/${org.id}/vouching`, staff.cookie);
    expect(page.statusCode, page.body).toBe(200);
    expect(dataOf<{ can: { vouch: boolean; manageVouchers: boolean } }>(page).can).toEqual({ vouch: false, manageVouchers: false });
    expect((await call("GET", `/organisations/${org.id}/vouching`, org.voucher.cookie)).statusCode).toBe(404);
  });

  it("the token joins refuse a group the organisation does not run", async () => {
    const org = await organisation();
    const bo = await vouchedAdmin(org);
    const owner = await person({ verified: true });
    const elsewhere = await createGroup({ privacyLevel: "public_group" });
    await createMembership(owner.id, elsewhere.id, { role: "admin" });

    const linkToken = mintToken();
    await admin`INSERT INTO group_invite_links (group_id, token_hash, created_by_id) VALUES (${elsewhere.id}, ${hashToken(linkToken)}, ${owner.id})`;
    refusedOutOfScope(await call("POST", `/invite-links/token/${linkToken}/join`, bo.cookie));

    const [row] = await admin<{ email: string }[]>`SELECT email FROM users WHERE id = ${bo.id}`;
    const emailed = await createInvite({ groupId: elsewhere.id, invitedById: owner.id, email: row!.email, userId: bo.id });
    refusedOutOfScope(await call("POST", `/invites/token/${emailed.token}/accept`, bo.cookie));
    expect(await isMember(bo.id, elsewhere.id)).toBe(false);
  });

  it("a moderator's delete reaches only the organisation's groups", async () => {
    const org = await organisation();
    const { bo, elsewhere } = await vouchedWithHistory(org);
    const other = await person({ verified: true });
    await createMembership(other.id, elsewhere.id);
    const theirs = await createPost({ groupId: elsewhere.id, authorId: other.id, bodyRaw: "hej" });
    refusedOutOfScope(await call("DELETE", `/posts/${theirs}`, bo.cookie));

    await admin`UPDATE memberships SET role = 'admin' WHERE user_id = ${bo.id} AND group_id = ${org.groups[0]!.id}`;
    await createMembership(other.id, org.groups[0]!.id);
    const inside = await createPost({ groupId: org.groups[0]!.id, authorId: other.id, bodyRaw: "hej" });
    expect((await call("DELETE", `/posts/${inside}`, bo.cookie)).statusCode).toBeLessThan(300);
  });
});

describe("review round 2 (OSO-2344)", () => {
  const hi = { bodyMarkdown: "hej" };

  it("1. a vouched person who left a named chat does not close it for the other two", async () => {
    const org = await organisation();
    const { token } = await invite(org, `${uniq("bo")}@example.test`);
    const bo = await signUp(token);
    const alice = await person({ verified: true, name: "Alice" });
    const bob = await person({ verified: true, name: "Bob" });
    await createMembership(alice.id, org.groups[0]!.id);
    await createMembership(bob.id, org.groups[0]!.id);
    const started = await call("POST", "/conversations", alice.cookie, { ...hi, recipientUserIds: [bob.id, bo.id] });
    expect(started.statusCode, started.body).toBe(201);
    const id = dataOf<{ id: number }>(started).id;

    await admin`UPDATE conversation_participants SET state = 'left' WHERE conversation_id = ${id} AND user_id = ${bo.id}`;
    await admin`DELETE FROM memberships WHERE user_id = ${bo.id} AND group_id = ${org.groups[0]!.id}`;
    for (const who of [alice, bob]) {
      const res = await call("POST", `/conversations/${id}/messages`, who.cookie, hi);
      expect(res.statusCode, res.body).toBe(201);
    }
  });

  it("1. a seat that has left does not count against the vouched person's own send", async () => {
    const org = await organisation();
    const email = `${uniq("bo")}@example.test`;
    const bo = await person({ email });
    const neighbour = await person({ verified: true });
    await createMembership(neighbour.id, org.groups[0]!.id);
    const gone = await person({ verified: true });
    const [conv] = await admin<{ id: string }[]>`INSERT INTO conversations (created_by_id) VALUES (${neighbour.id}) RETURNING id`;
    await admin`
      INSERT INTO conversation_participants (conversation_id, user_id, state)
      VALUES (${conv!.id}, ${neighbour.id}, 'accepted'), (${conv!.id}, ${bo.id}, 'accepted'), (${conv!.id}, ${gone.id}, 'left')`;
    const { token } = await invite(org, email);
    expect((await call("POST", `/organisation-vouches/token/${token}/accept`, bo.cookie)).statusCode).toBe(200);
    clearSessionCache();
    const res = await call("POST", `/conversations/${conv!.id}/messages`, bo.cookie, hi);
    expect(res.statusCode, res.body).toBe(201);
  });

  /**
   * A members-only sub-group the organisation runs, under a members-only
   * parent it runs, or does not: then it runs the top group, and is the
   * parent's member only as an ancestor's admin (D6), which a vouch is not.
   */
  async function membersOnlySub(org: Awaited<ReturnType<typeof organisation>>, runsParent: boolean) {
    const top = await createGroup({ privacyLevel: "public_group" });
    await createMembership(org.accountId, top.id, { role: "admin" });
    const parent = await createGroup({ privacyLevel: "public_group", parentId: top.id, audience: "members_only" });
    if (runsParent) await createMembership(org.accountId, parent.id, { role: "admin" });
    const sub = await createGroup({ privacyLevel: "public_group", parentId: parent.id, audience: "members_only" });
    await createMembership(org.accountId, sub.id, { role: "admin" });
    return { parent, sub };
  }

  it("2. a sub-group whose parent the organisation does not run is not offered, and never sinks an invitation", async () => {
    const org = await organisation();
    const { sub } = await membersOnlySub(org, false);
    const page = dataOf<{ groups: { id: number }[] }>(await call("GET", `/organisations/${org.id}/vouching`, org.voucher.cookie));
    expect(page.groups.map((g) => g.id)).not.toContain(sub.id);
    const asked = await call("POST", `/organisations/${org.id}/vouches`, org.voucher.cookie, {
      name: "Bo Borger",
      email: `${uniq("bo")}@example.test`,
      groupIds: [sub.id],
      adult: true,
    });
    expect(asked.statusCode).toBe(422);

    // One made before the parent changed hands: the rest of it still works.
    const { vouch, token } = await invite(org, `${uniq("bo")}@example.test`);
    await admin`UPDATE organisation_vouches SET group_ids = ARRAY[${org.groups[0]!.id}, ${sub.id}]::bigint[] WHERE id = ${vouch.id}`;
    const bo = await signUp(token);
    expect(await isMember(bo.id, org.groups[0]!.id)).toBe(true);
    expect(await isMember(bo.id, sub.id)).toBe(false);
  });

  it("2. a ban in a required parent skips that sub-group, not the invitation", async () => {
    const org = await organisation();
    const { parent, sub } = await membersOnlySub(org, true);
    const email = `${uniq("bo")}@example.test`;
    const bo = await person({ email });
    await admin`INSERT INTO memberships (user_id, group_id, status, role) VALUES (${bo.id}, ${parent.id}, 'banned', 'member')`;
    const { token } = await invite(org, email, [org.groups[0]!.id, sub.id]);
    const accepted = await call("POST", `/organisation-vouches/token/${token}/accept`, bo.cookie);
    expect(accepted.statusCode, accepted.body).toBe(200);
    expect(await isMember(bo.id, org.groups[0]!.id)).toBe(true);
    expect(await isMember(bo.id, sub.id)).toBe(false);
  });

  it("3. a never-activated account that already has a password is not taken over", async () => {
    const org = await organisation();
    const email = `${uniq("halv")}@example.test`;
    await createUser({ email, active: false });
    await admin`UPDATE users SET password_hash = 'x' WHERE email = ${email}`;
    const { token } = await invite(org, email);
    const res = await call("POST", `/organisation-vouches/token/${token}/registrations`, undefined, {
      firstName: "Bo",
      lastName: "Borger",
      password: "en-lang-adgangskode",
    });
    expect(res.statusCode).toBe(409);
    expect(code(res)).toBe("conflict");
  });

  it("4. an event also shown in a group the organisation does not run is outside the vouch", async () => {
    const org = await organisation();
    const { token } = await invite(org, `${uniq("bo")}@example.test`);
    const bo = await signUp(token);
    const made = await call("POST", "/events", bo.cookie, {
      title: "Loppemarked",
      startsAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
      groupIds: [org.groups[0]!.id],
    });
    expect(made.statusCode, made.body).toBe(201);
    const id = dataOf<{ id: number }>(made).id;
    expect((await call("PATCH", `/events/${id}`, bo.cookie, { title: "Loppemarked i hallen" })).statusCode).toBe(200);
    const elsewhere = await createGroup({ privacyLevel: "public_group" });
    await admin`INSERT INTO event_groups (event_id, group_id) VALUES (${id}, ${elsewhere.id})`;
    const res = await call("PATCH", `/events/${id}`, bo.cookie, { title: "Loppemarked i skolen" });
    expect(res.statusCode, res.body).toBe(403);
    expect(code(res)).toBe("organisationScopeOnly");
  });

  it("5. the open sign-up form of a groupless event takes a vouched-only account as it takes an unverified one", async () => {
    const org = await organisation();
    const { token } = await invite(org, `${uniq("bo")}@example.test`);
    const bo = await signUp(token);
    const host = await person({ verified: true });
    const made = await call("POST", "/events", host.cookie, {
      title: "Fællesspisning",
      startsAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
      groupless: true,
    });
    expect(made.statusCode, made.body).toBe(201);
    const id = dataOf<{ id: number }>(made).id;
    const unverified = await person();
    const form = { email: `${uniq("gaest")}@example.test`, firstName: "Gæst", lastName: "Gæstesen" };
    expect((await call("POST", `/events/${id}/signups`, unverified.cookie, form)).statusCode).toBe(202);
    const res = await call("POST", `/events/${id}/signups`, bo.cookie, { ...form, email: `${uniq("gaest")}@example.test` });
    expect(res.statusCode, res.body).toBe(202);
  });
});

describe("click-through (OSO-2344)", () => {
  const hi = { bodyMarkdown: "hej" };

  it("a vouched-only account makes no conversation invite link; one into its chat tells a newcomer why", async () => {
    const org = await organisation();
    const { token } = await invite(org, `${uniq("bo")}@example.test`);
    const bo = await signUp(token);
    const neighbour = await person({ verified: true });
    const other = await person({ verified: true });
    await createMembership(neighbour.id, org.groups[0]!.id);
    await createMembership(other.id, org.groups[0]!.id);
    // A named group chat: only those have a link.
    const started = await call("POST", "/conversations", neighbour.cookie, { ...hi, recipientUserIds: [bo.id, other.id] });
    expect(started.statusCode, started.body).toBe(201);
    const id = dataOf<{ id: number }>(started).id;
    expect((await call("POST", `/conversations/${id}/messages`, bo.cookie, hi)).statusCode).toBe(201);

    const own = await call("POST", `/conversations/${id}/invite-link`, bo.cookie);
    expect(code(own)).toBe("organisationScopeOnly");

    // The neighbour's link: a verified stranger is refused for the vouched person's sake, not their own.
    const made = await call("POST", `/conversations/${id}/invite-link`, neighbour.cookie);
    expect(made.statusCode, made.body).toBe(201);
    const url = dataOf<{ url: string }>(await call("POST", `/conversations/${id}/invite-link/link`, neighbour.cookie)).url;
    const stranger = await person({ verified: true });
    const join = await call("POST", `/conversation-invite-links/token/${url.split("/").pop()}/join`, stranger.cookie);
    expect(join.statusCode, join.body).toBe(403);
    expect(code(join)).toBe("forbidden");
    expect(join.json<{ error: { message: string } }>().error.message).toBe(
      "En i samtalen kan kun skrive med folk, vedkommende deler en gruppe med.",
    );
  });

  it("a verified person adding a vouched-only one is told why, not sent to MitID", async () => {
    const org = await organisation();
    const { token } = await invite(org, `${uniq("bo")}@example.test`);
    const bo = await signUp(token);
    const anna = await person({ verified: true });
    const other = await person({ verified: true });
    await createMembership(anna.id, org.groups[0]!.id);
    await createMembership(other.id, org.groups[0]!.id);
    // Somebody bo shares no group with: in a named chat with anna first.
    const outsider = await person({ verified: true });
    const started = await call("POST", "/conversations", anna.cookie, { ...hi, recipientUserIds: [other.id, outsider.id] });
    expect(started.statusCode, started.body).toBe(201);
    const id = dataOf<{ id: number }>(started).id;
    for (const who of [other, outsider]) {
      expect((await call("POST", `/conversations/${id}/messages`, who.cookie, hi)).statusCode).toBe(201);
    }

    const add = await call("POST", `/conversations/${id}/participants`, anna.cookie, { userIds: [bo.id] });
    expect(add.statusCode, add.body).toBe(403);
    expect(code(add)).toBe("forbidden");
  });
});

describe("review round 3 (OSO-2344)", () => {
  const hi = { bodyMarkdown: "hej" };
  const countNotifications = async (userId: number, type: number) =>
    (await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM notifications WHERE user_id = ${userId} AND notification_type = ${type}`)[0]!.n;

  it("1. the inviter of a never-activated account is told when it signs up through the invitation", async () => {
    const org = await organisation();
    const inviter = await person({ verified: true, name: "Ines Inviter" });
    const group = await createGroup({ privacyLevel: "public_group" });
    await createMembership(inviter.id, group.id);
    const link = await call("POST", "/me/invite-links", inviter.cookie, { groupIds: [group.id] });
    expect(link.statusCode, link.body).toBe(201);
    const minted = await call("POST", `/me/invite-links/${dataOf<{ id: number }>(link).id}/link`, inviter.cookie);
    const linkToken = dataOf<{ url: string }>(minted).url.split("/").pop()!;
    const email = `${uniq("halv")}@example.test`;
    const half = await call("POST", `/personal-invite-links/token/${linkToken}/registrations`, undefined, {
      email,
      firstName: "Ny",
      lastName: "Tilflytter",
    });
    expect(half.statusCode, half.body).toBeLessThan(300);

    const { token } = await invite(org, email);
    await signUp(token);
    expect(await countNotifications(inviter.id, NOTIFICATION_TYPES.inviteeJoined)).toBe(1);
  });

  /** Bo's own event in the organisation's group, also listed in a group it does not run. */
  async function sharedEvent() {
    const org = await organisation();
    const { token } = await invite(org, `${uniq("bo")}@example.test`);
    const bo = await signUp(token);
    const made = await call("POST", "/events", bo.cookie, {
      title: "Loppemarked",
      startsAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
      groupIds: [org.groups[0]!.id],
    });
    expect(made.statusCode, made.body).toBe(201);
    const id = dataOf<{ id: number }>(made).id;
    const elsewhere = await createGroup({ privacyLevel: "public_group" });
    const host = await person({ verified: true });
    await createMembership(host.id, elsewhere.id);
    await createMembership(host.id, org.groups[0]!.id);
    await admin`INSERT INTO event_groups (event_id, group_id) VALUES (${id}, ${elsewhere.id})`;
    return { org, bo, id, elsewhere, host };
  }

  it("2. an event of their own group, also in an outside one: answered and discussed, not organised", async () => {
    const { bo, id, host } = await sharedEvent();
    expect((await call("PUT", `/events/${id}/rsvp`, bo.cookie, { status: "going" })).statusCode).toBe(200);
    const own = await call("POST", `/events/${id}/posts`, bo.cookie, hi);
    expect(own.statusCode, own.body).toBe(201);
    const theirs = await call("POST", `/events/${id}/posts`, host.cookie, hi);
    expect(theirs.statusCode, theirs.body).toBe(201);
    const postId = dataOf<{ id: number }>(theirs).id;
    expect((await call("POST", `/posts/${postId}/comments`, bo.cookie, { bodyMarkdown: "svar" })).statusCode).toBe(201);
    expect((await call("PUT", `/posts/${postId}/reaction`, bo.cookie, { emoji: "👍" })).statusCode).toBeLessThan(300);

    for (const res of [
      await call("PATCH", `/events/${id}`, bo.cookie, { title: "Loppemarked i hallen" }),
      await call("DELETE", `/events/${id}`, bo.cookie),
    ]) {
      expect(res.statusCode, res.body).toBe(403);
      expect(code(res)).toBe("organisationScopeOnly");
    }
    const can = dataOf<{ can: { rsvp: boolean; comment: boolean; edit: boolean; delete: boolean } }>(
      await call("GET", `/events/${id}`, bo.cookie),
    ).can;
    expect(can).toMatchObject({ rsvp: true, comment: true, edit: false, delete: false });
  });

  it("2. an event's post follows the event's rule, whatever group it is filed under", async () => {
    const { bo, id, host, elsewhere } = await sharedEvent();
    const theirs = await call("POST", `/events/${id}/posts`, host.cookie, hi);
    const postId = dataOf<{ id: number }>(theirs).id;
    await admin`UPDATE posts SET group_id = ${elsewhere.id} WHERE id = ${postId}`;
    const res = await call("POST", `/posts/${postId}/comments`, bo.cookie, { bodyMarkdown: "svar" });
    expect(res.statusCode, res.body).toBe(201);
  });

  it("3. staff write to a vouched-only person one-to-one, and are answered", async () => {
    const org = await organisation();
    const { token } = await invite(org, `${uniq("bo")}@example.test`);
    const bo = await signUp(token);
    const staff = await person({ admin: true, verified: true });
    expect(dataOf<{ canMessage: boolean }>(await call("GET", `/users/${bo.id}/messaging`, staff.cookie)).canMessage).toBe(true);
    expect(dataOf<{ canMessage: boolean }>(await call("GET", `/users/${staff.id}/messaging`, bo.cookie)).canMessage).toBe(true);
    const started = await call("POST", "/conversations", staff.cookie, { ...hi, recipientUserIds: [bo.id] });
    expect(started.statusCode, started.body).toBe(201);
    const id = dataOf<{ id: number }>(started).id;
    const reply = await call("POST", `/conversations/${id}/messages`, bo.cookie, hi);
    expect(reply.statusCode, reply.body).toBe(201);
    expect((await call("POST", `/conversations/${id}/messages`, staff.cookie, hi)).statusCode).toBe(201);

    // The "Ny besked" picker finds them, both ways.
    const last = uniq("Borgersen").replace(/[^A-Za-z]/g, "");
    await admin`UPDATE users SET last_name = ${last} WHERE id = ${bo.id}`;
    await admin`UPDATE users SET last_name = ${last + "staff"} WHERE id = ${staff.id}`;
    const found = (who: string) =>
      call("GET", `/users?q=${last}&messageableBy=me`, who).then((r) => dataOf<{ id: number }[]>(r).map((u) => u.id));
    expect(await found(staff.cookie)).toContain(bo.id);
    expect(await found(bo.cookie)).toContain(staff.id);
  });

  it("3. a bot writes to a vouched-only person, and is answered; a stranger still is not", async () => {
    const org = await organisation();
    const { token } = await invite(org, `${uniq("bo")}@example.test`);
    const bo = await signUp(token);
    const bot = await createUser({ name: "Theta", isBot: true });
    const [conv] = await admin<{ id: string }[]>`INSERT INTO conversations (created_by_id) VALUES (${bot.id}) RETURNING id`;
    await admin`
      INSERT INTO conversation_participants (conversation_id, user_id, state)
      VALUES (${conv!.id}, ${bot.id}, 'accepted'), (${conv!.id}, ${bo.id}, 'accepted')`;
    const reply = await call("POST", `/conversations/${conv!.id}/messages`, bo.cookie, hi);
    expect(reply.statusCode, reply.body).toBe(201);

    const stranger = await person({ verified: true });
    expect(dataOf<{ canMessage: boolean }>(await call("GET", `/users/${bo.id}/messaging`, stranger.cookie)).canMessage).toBe(false);
  });

  it("4. a parent joined through the invitation is announced to its admins", async () => {
    const org = await organisation();
    const top = await createGroup({ privacyLevel: "public_group" });
    await createMembership(org.accountId, top.id, { role: "admin" });
    const tove = await person({ verified: true, name: "Tove Topadmin" });
    await createMembership(tove.id, top.id, { role: "admin" });
    const sub = await createGroup({ privacyLevel: "public_group", parentId: top.id, audience: "members_only" });
    await createMembership(org.accountId, sub.id, { role: "admin" });
    const { token } = await invite(org, `${uniq("bo")}@example.test`, [sub.id]);
    const bo = await signUp(token);
    expect(await isMember(bo.id, top.id)).toBe(true);
    expect(await isMember(bo.id, sub.id)).toBe(true);
    expect(await countNotifications(tove.id, NOTIFICATION_TYPES.joinedViaSubGroup)).toBe(1);
  });
});

describe("Kontakter (OSO-2339)", () => {
  type Profile = { contactState?: string; can: { contact?: boolean } };
  const profileOf = async (id: number, cookie: string) => dataOf<Profile>(await call("GET", `/users/${id}`, cookie));
  const request = (cookie: string, userId: number) => call("POST", "/me/contact-requests", cookie, { userId });

  it("an organisation's account neither sends nor receives a request, and shows no button", async () => {
    const org = await organisation();
    const ada = await person({ verified: true });
    expect((await request(ada.cookie, org.accountId)).statusCode).toBe(404);
    const orgCookie = await signIn(org.accountId);
    await admin`UPDATE sessions SET two_step_at = now() WHERE user_id = ${org.accountId}`;
    const fromOrg = await request(orgCookie, ada.id);
    expect(fromOrg.statusCode, fromOrg.body).toBe(403);
    expect(code(fromOrg)).toBe("forbidden");
    expect(await profileOf(org.accountId, ada.cookie)).toMatchObject({ contactState: "none", can: { contact: false } });
    expect(await profileOf(ada.id, orgCookie)).toMatchObject({ contactState: "none", can: { contact: false } });
    expect((await profileOf(org.voucher.id, ada.cookie)).can.contact).toBe(true);
  });

  it("a vouched-only account is sent no request, in the organisation's group or not, and sends none", async () => {
    const org = await organisation();
    const { token } = await invite(org, `${uniq("bo")}@example.test`);
    const bo = await signUp(token);
    const neighbour = await person({ verified: true });
    await createMembership(neighbour.id, org.groups[0]!.id);
    const stranger = await person({ verified: true });
    for (const who of [neighbour, stranger]) {
      expect((await request(who.cookie, bo.id)).statusCode).toBe(404);
      expect(await profileOf(bo.id, who.cookie)).toMatchObject({ contactState: "none", can: { contact: false } });
    }
    const out = await request(bo.cookie, neighbour.id);
    expect(code(out)).toBe("organisationScopeOnly");
    expect((await profileOf(neighbour.id, bo.cookie)).can.contact).toBe(false);
    expect(await admin`SELECT 1 FROM contact_requests WHERE to_user_id = ${bo.id} OR from_user_id = ${bo.id}`).toHaveLength(0);
  });

  it("a request that reached somebody before the vouch is not offered to them", async () => {
    const org = await organisation();
    const email = `${uniq("bo")}@example.test`;
    const bo = await person({ email });
    const ada = await person({ verified: true });
    expect((await request(ada.cookie, bo.id)).statusCode).toBe(200);
    const { token } = await invite(org, email);
    expect((await call("POST", `/organisation-vouches/token/${token}/accept`, bo.cookie)).statusCode).toBe(200);
    clearSessionCache();
    const mine = dataOf<{ incoming: unknown[] }>(await call("GET", "/me/contacts", bo.cookie));
    expect(mine.incoming).toEqual([]);
  });

  /** A verified person who loses that and is left with only an organisation's vouch. */
  const becomeVouchedOnly = async (who: { id: number; cookie: string }, email: string) => {
    const org = await organisation();
    await admin`UPDATE user_profiles SET verified_at = NULL WHERE user_id = ${who.id}`;
    const { token } = await invite(org, email);
    expect((await call("POST", `/organisation-vouches/token/${token}/accept`, who.cookie)).statusCode).toBe(200);
    clearSessionCache();
  };

  it("contacts from before a vouch stay contacts on the profile, and can be removed", async () => {
    const email = `${uniq("bo")}@example.test`;
    const bo = await person({ verified: true, email });
    const ada = await person({ verified: true });
    expect((await request(ada.cookie, bo.id)).statusCode).toBe(200);
    expect(dataOf<{ state: string }>(await request(bo.cookie, ada.id)).state).toBe("contact");
    await becomeVouchedOnly(bo, email);
    expect(await profileOf(bo.id, ada.cookie)).toMatchObject({ contactState: "contact", can: { contact: false } });
    expect((await call("DELETE", `/me/contacts/${bo.id}`, ada.cookie)).statusCode).toBe(204);
    expect((await profileOf(bo.id, ada.cookie)).contactState).toBe("none");
  });

  it("accepting a request from somebody who since became vouched-only declines it", async () => {
    const email = `${uniq("bo")}@example.test`;
    const bo = await person({ verified: true, email });
    const ada = await person({ verified: true });
    const sent = dataOf<{ requestId: number }>(await request(bo.cookie, ada.id));
    await becomeVouchedOnly(bo, email);
    expect(await profileOf(bo.id, ada.cookie)).toMatchObject({ contactState: "incoming", can: { contact: false } });
    const before = jobQueue();
    const queue = new RecordingQueue();
    setJobQueue(queue);
    try {
      const res = await call("POST", `/me/contact-requests/${sent.requestId}/accept`, ada.cookie);
      expect(res.statusCode, res.body).toBe(200);
      expect(dataOf<{ state: string }>(res).state).toBe("none");
      expect(queue.for(QUEUES.badgeSync)).toEqual([{ userId: ada.id }]);
    } finally {
      setJobQueue(before);
    }
    expect(await admin`SELECT 1 FROM contacts WHERE user_a_id IN (${ada.id}, ${bo.id})`).toHaveLength(0);
    expect(dataOf<{ incoming: unknown[] }>(await call("GET", "/me/contacts", ada.cookie)).incoming).toEqual([]);
    expect(await admin`
      SELECT 1 FROM notifications
       WHERE user_id = ${ada.id} AND actor_id = ${bo.id}
         AND notification_type = ${NOTIFICATION_TYPES.contactRequest} AND NOT read`).toHaveLength(0);
    expect((await profileOf(bo.id, ada.cookie)).contactState).toBe("none");
    // Answered: accepting or declining it again is a 404.
    expect((await call("POST", `/me/contact-requests/${sent.requestId}/accept`, ada.cookie)).statusCode).toBe(404);
    expect((await call("POST", `/me/contact-requests/${sent.requestId}/decline`, ada.cookie)).statusCode).toBe(404);
  });

  it("an event's people invites leave out an organisation's account and a vouched-apart person", async () => {
    const org = await organisation(2);
    // In a group with the host from before the vouch, which the organisation does not run.
    const email = `${uniq("bo")}@example.test`;
    const bo = await person({ email });
    const host = await person({ verified: true });
    const elsewhere = await createGroup({ privacyLevel: "public_group" });
    for (const id of [host.id, bo.id]) await createMembership(id, elsewhere.id);
    // The host shares a group with the organisation's account, not the one Bo is vouched into.
    await createMembership(host.id, org.groups[1]!.id);
    await ensureEventHostGroup();
    const { token } = await invite(org, email);
    expect((await call("POST", `/organisation-vouches/token/${token}/accept`, bo.cookie)).statusCode).toBe(200);
    expect(await isMember(bo.id, elsewhere.id)).toBe(true);
    const made = await call("POST", "/events", host.cookie, {
      title: "Fællesspisning",
      startsAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
      groupless: true,
    });
    expect(made.statusCode, made.body).toBe(201);
    const id = dataOf<{ id: number }>(made).id;
    const res = await call("POST", `/events/${id}/people-invites`, host.cookie, { userIds: [bo.id, org.accountId] });
    expect(res.statusCode, res.body).toBe(200);
    expect(dataOf<{ people: unknown[] }>(res).people).toEqual([]);
  });
});

describe("every write route has a rule for a vouched-only account", () => {
  /** Confined by the handler: the group is in a token or the body. */
  const HANDLER = [
    "POST /api/v1/conversations",
    "POST /api/v1/events",
    "POST /api/v1/invite-links/token/:token/join",
    "POST /api/v1/invites/token/:token/accept",
    "PATCH /api/v1/me/invite-links/:id",
  ];
  /** Never on a vouch alone. */
  const REFUSED = [
    "POST /api/v1/conversation-invite-links/token/:token/join",
    "POST /api/v1/conversations/:id/invite-link",
    "POST /api/v1/group-creation-requests",
    "POST /api/v1/group-creation-requests/preview",
    "POST /api/v1/group-creation-requests/redeem",
    "POST /api/v1/group-creation-requests/redeem-code",
  ];
  /** An event's organisers' writes: every group of the event in scope. */
  const ORGANISER = [
    "DELETE /api/v1/events/:id",
    "DELETE /api/v1/events/:id/editors/:userId",
    "DELETE /api/v1/events/:id/people-invites/:userId",
    "DELETE /api/v1/events/:id/removals/:userId",
    "PATCH /api/v1/events/:id",
    "POST /api/v1/events/:id/attendance-requests/decisions",
    "POST /api/v1/events/:id/people-invites",
    "PUT /api/v1/events/:id/editors/:userId",
    "PUT /api/v1/events/:id/invitees",
    "PUT /api/v1/events/:id/removals/:userId",
  ];
  /** Gated writes open to a vouched-only account wherever (their own state). */
  const GATED_ANYWHERE = [
    "DELETE /api/v1/me/invite-links/:id",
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
    expect(writes.filter((r) => r.config.thetaVouched === "organiser").map(key).sort()).toEqual([...ORGANISER].sort());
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
