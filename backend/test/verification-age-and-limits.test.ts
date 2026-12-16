import { createHmac, createSign, generateKeyPairSync, randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resetConfig } from "../src/config.ts";
import { resetAuthEnv } from "../src/modules/auth/env.ts";
import { birthdateFromCpr, isAdultByBirthdate, isAdultByCpr } from "../src/modules/auth/age.ts";
import { clearJwksCache } from "../src/modules/auth/jwt.ts";
import { runPurgeExpiredDataJob } from "../src/modules/notifications/jobs.ts";
import { buildServer } from "../src/server.ts";
import { admin, closeFactories, createUser, type SeededUser } from "./factories.ts";
import { signIn } from "./groups-factories.ts";
import { installMailOutbox, restoreMailOutbox } from "./mail-helpers.ts";

/**
 * 18+, ONE MITID PER ACCOUNT AND ONE FREE NAME CHANGE (drizzle/0196, 0201).
 *
 * Pinned: a MitID token says the holder is 18 or older, or nothing is bound;
 * a MitID never moves between accounts: bound to another account, kept for a
 * self-deleted one (until the purge, 30 days on) or barred by a staff ban, it
 * is refused, and only support's "Frigiv MitID" frees it, at once; the member
 * has no route to remove their own; a name the account already had changes
 * once for free, and support gives another; both support actions are logged.
 */

const CLIENT = { "x-theta-client": "theta-test/1.0" };
const DOMAIN = "theta-age-cooldowns.criipto.id";
const CLIENT_ID = "urn:theta:test";
const MITID_SECRET = "test-age-cooldowns-secret";
const KID = "age-cooldowns-key";
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const JWKS = {
  keys: [{ ...(publicKey.export({ format: "jwk" }) as Record<string, unknown>), kid: KID, use: "sig", alg: "RS256" }],
};
const b64 = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString("base64url");

function idToken(sub: string, claims: Record<string, unknown> = { birthdate: "1980-01-01" }): string {
  const head = b64({ alg: "RS256", typ: "JWT", kid: KID });
  const now = Math.floor(Date.now() / 1000);
  const body = b64({ iss: `https://${DOMAIN}`, aud: CLIENT_ID, authenticationtype: "urn:grn:authn:dk:mitid:substantial", sub, exp: now + 300, iat: now, ...claims });
  const signer = createSign("RSA-SHA256");
  signer.update(`${head}.${body}`);
  signer.end();
  return `${head}.${body}.${signer.sign(privateKey).toString("base64url")}`;
}
const mitidHash = (sub: string) => createHmac("sha256", MITID_SECRET).update(sub).digest("hex");

let app: FastifyInstance;
let realFetch: typeof fetch;
let staff: SeededUser;

beforeAll(async () => {
  process.env.IDURA_DOMAIN = DOMAIN;
  process.env.IDURA_CLIENT_ID = CLIENT_ID;
  process.env.IDURA_CPR_HMAC_SECRET = MITID_SECRET;
  resetConfig();
  resetAuthEnv();
  clearJwksCache();
  realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: unknown) =>
    String(input) === `https://${DOMAIN}/.well-known/jwks.json`
      ? new Response(JSON.stringify(JWKS), { status: 200, headers: { "content-type": "application/json" } })
      : new Response("not found", { status: 404 })) as typeof fetch;
  app = await buildServer();
  await app.ready();
  installMailOutbox();
  staff = await createUser({ name: "Platform Admin", admin: true });
  await admin`INSERT INTO user_profiles (user_id, verified_at) VALUES (${staff.id}, now())`;
});

afterAll(async () => {
  globalThis.fetch = realFetch;
  for (const key of ["IDURA_DOMAIN", "IDURA_CLIENT_ID", "IDURA_CPR_HMAC_SECRET"]) delete process.env[key];
  resetConfig();
  resetAuthEnv();
  restoreMailOutbox();
  await app.close();
  await closeFactories();
});

async function call(method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE", url: string, userId: number, payload?: unknown) {
  return app.inject({
    method,
    url: `/api/v1${url}`,
    headers: { ...CLIENT, cookie: await signIn(userId), "idempotency-key": randomUUID() },
    ...(payload === undefined ? {} : { payload: payload as object }),
  });
}

const verify = (userId: number, sub: string, claims?: Record<string, unknown>) =>
  call("POST", "/me/identity-verification", userId, { idToken: idToken(sub, claims) });

async function holderOf(sub: string): Promise<number | null> {
  const [row] = await admin<{ user_id: string }[]>`
    SELECT user_id FROM user_profiles WHERE mitid_cpr_hash = ${mitidHash(sub)}`;
  return row ? Number(row.user_id) : null;
}

async function bindingOf(sub: string) {
  const [row] = await admin<{ user_id: string | null; moved_at: Date | null; unbound_at: Date | null }[]>`
    SELECT user_id, moved_at, unbound_at FROM mitid_bindings WHERE cpr_hash = ${mitidHash(sub)}`;
  return row ? { userId: row.user_id == null ? null : Number(row.user_id), movedAt: row.moved_at, unboundAt: row.unbound_at } : null;
}

/** The 409 a MitID bound elsewhere gets: the support sentence, and nothing about which account. */
function expectBoundElsewhere(res: { statusCode: number; body: string }) {
  expect(res.statusCode, res.body).toBe(409);
  const error = JSON.parse(res.body).error as { code: string; message: string; takeover?: unknown };
  expect(error.code).toBe("cprAlreadyBound");
  expect(error.message).toContain("support@theta.dk");
  expect(error.takeover).toBeUndefined();
}

const release = (userId: number, by: number, note?: string) =>
  call("POST", `/admin/users/${userId}/mitid-release`, by, note === undefined ? {} : { note });

async function changesLeft(userId: number): Promise<number> {
  const [row] = await admin<{ name_changes_left: number }[]>`SELECT name_changes_left FROM users WHERE id = ${userId}`;
  return Number(row!.name_changes_left);
}

const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000);

describe("age", () => {
  it("reads a MitID birthdate in Danish time, birthdays and leap days included", () => {
    const at = (iso: string) => new Date(iso);
    // Turns 18 at midnight in Copenhagen (23:00 UTC the day before, in winter).
    expect(isAdultByBirthdate("2008-01-15", at("2026-01-14T22:59:00Z"))).toBe(false);
    expect(isAdultByBirthdate("2008-01-15", at("2026-01-14T23:00:00Z"))).toBe(true);
    // Born 29 February: 18 on 1 March in a common year.
    expect(isAdultByBirthdate("2008-02-29", at("2026-02-28T12:00:00Z"))).toBe(false);
    expect(isAdultByBirthdate("2008-02-29", at("2026-03-01T12:00:00Z"))).toBe(true);
    for (const bad of [undefined, null, 19800101, "", "1980-02-30", "01-01-1980", "1980-1-1"]) {
      expect(isAdultByBirthdate(bad, at("2026-12-09T12:00:00Z")), String(bad)).toBeNull();
    }
  });

  it("reads the century of a CPR number from its seventh digit", () => {
    expect(birthdateFromCpr("010190-1234")).toEqual({ year: 1990, month: 1, day: 1 });
    expect(birthdateFromCpr("0101154000")).toEqual({ year: 2015, month: 1, day: 1 });
    expect(birthdateFromCpr("010150-4000")).toEqual({ year: 1950, month: 1, day: 1 });
    expect(birthdateFromCpr("010110-5000")).toEqual({ year: 2010, month: 1, day: 1 });
    expect(birthdateFromCpr("010160-5000")).toEqual({ year: 1860, month: 1, day: 1 });
    expect(birthdateFromCpr("010136-9000")).toEqual({ year: 2036, month: 1, day: 1 });
    // A replacement number's day (61-91) holds no date: the admin vouches instead.
    expect(birthdateFromCpr("610190-1234")).toBeNull();
    expect(isAdultByCpr("610190-1234")).toBeNull();
    expect(isAdultByCpr("010115-4000", new Date("2026-12-09T12:00:00Z"))).toBe(false);
  });
});

describe("18+ at MitID verification", () => {
  it("refuses an under-18 and binds nothing", async () => {
    const holder = await createUser();
    const sub = `child-${randomUUID()}`;
    expect((await verify(holder.id, sub)).statusCode).toBe(201);

    const child = await createUser();
    const birthdate = new Date(Date.now() - 17 * 365 * 86_400_000).toISOString().slice(0, 10);
    const res = await verify(child.id, `minor-${randomUUID()}`, { birthdate });
    expect(res.statusCode).toBe(403);
    expect(res.body).toContain("fyldt 18");
    expect(res.body).not.toContain(birthdate);
    const [row] = await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM user_profiles WHERE user_id = ${child.id} AND mitid_cpr_hash IS NOT NULL`;
    expect(row!.n).toBe(0);

    // The holder's identity, but a token saying under 18: the age is refused first.
    const offer = await verify(child.id, sub, { birthdate });
    expect(offer.statusCode).toBe(403);
    expect(await holderOf(sub)).toBe(holder.id);
  });

  it("refuses a token without a usable birthdate", async () => {
    const user = await createUser();
    for (const claims of [{}, { birthdate: "not a date" }]) {
      const res = await verify(user.id, `nobday-${randomUUID()}`, claims);
      expect(res.statusCode).toBe(422);
    }
    expect(await admin`SELECT 1 FROM user_profiles WHERE user_id = ${user.id} AND verified_at IS NOT NULL`).toHaveLength(0);
  });
});

describe("a MitID never moves between accounts", () => {
  it("binds a first time, and re-verifying the same account is never refused", async () => {
    const a = await createUser();
    const sub = `first-${randomUUID()}`;
    expect((await verify(a.id, sub)).statusCode).toBe(201);
    expect(await bindingOf(sub)).toMatchObject({ userId: a.id, unboundAt: null });
    expect((await verify(a.id, sub)).statusCode).toBe(201);
    expect(await holderOf(sub)).toBe(a.id);
  });

  it("refuses an identity bound to another account, with the support sentence and no takeover", async () => {
    const [a, b] = [await createUser(), await createUser()];
    const sub = `held-${randomUUID()}`;
    expect((await verify(a.id, sub)).statusCode).toBe(201);
    expectBoundElsewhere(await verify(b.id, sub));
    expect(await holderOf(sub)).toBe(a.id);
    // The takeover is gone, and so is the member's own unbind.
    expect((await call("POST", "/me/identity-verification/takeover", b.id, { token: "x" })).statusCode).toBe(404);
    expect((await call("DELETE", "/me/identity-verification", a.id)).statusCode).toBe(404);
    expect(await holderOf(sub)).toBe(a.id);
  });

  it("is kept by the database too: a bind that skips the routes' check is refused", async () => {
    const [a, b] = [await createUser(), await createUser()];
    const sub = `raw-${randomUUID()}`;
    expect((await verify(a.id, sub)).statusCode).toBe(201);
    // Unbound behind the routes' back: the row still names A.
    await admin`UPDATE user_profiles SET mitid_cpr_hash = NULL WHERE user_id = ${a.id}`;
    await expect(
      admin`INSERT INTO user_profiles (user_id, mitid_cpr_hash, verified_at)
            VALUES (${b.id}, ${mitidHash(sub)}, now())
            ON CONFLICT (user_id) DO UPDATE SET mitid_cpr_hash = EXCLUDED.mitid_cpr_hash`,
    ).rejects.toMatchObject({ code: "23514", constraint_name: "mitid_bound_elsewhere" });
    expectBoundElsewhere(await verify(b.id, sub));
    // Back to the account it was bound to is not a move.
    await admin`UPDATE user_profiles SET mitid_cpr_hash = ${mitidHash(sub)} WHERE user_id = ${a.id}`;
    expect(await holderOf(sub)).toBe(a.id);
  });

  it("refuses a self-deleted holder's identity until the purge forgets it, 30 days later", async () => {
    const [a, b] = [await createUser(), await createUser()];
    const sub = `gone-${randomUUID()}`;
    expect((await verify(a.id, sub)).statusCode).toBe(201);
    await admin`DELETE FROM users WHERE id = ${a.id}`;
    const kept = await bindingOf(sub);
    expect(kept!.userId).toBeNull();
    expect(kept!.unboundAt).not.toBeNull();
    expectBoundElsewhere(await verify(b.id, sub));
    expect(await holderOf(sub)).toBeNull();
    // Gone 31 days: the purge forgets it, and it binds as new.
    await admin`UPDATE mitid_bindings SET unbound_at = ${daysAgo(31)} WHERE cpr_hash = ${mitidHash(sub)}`;
    const result = await runPurgeExpiredDataJob();
    expect(result.mitidBindings).toBeGreaterThanOrEqual(1);
    expect(await bindingOf(sub)).toBeNull();
    expect((await verify(b.id, sub)).statusCode).toBe(201);
  });

  it("refuses a staff-banned identity, and support cannot release it", async () => {
    const [a, b] = [await createUser(), await createUser()];
    const sub = `banned-${randomUUID()}`;
    expect((await verify(a.id, sub)).statusCode).toBe(201);
    await admin`INSERT INTO banned_identities (kind, hash, action) VALUES ('mitid', ${mitidHash(sub)}, 'suspended')`;
    expect((await verify(b.id, sub)).statusCode).toBe(403);
    const card = await call("GET", `/admin/users/lookup?q=${a.id}`, staff.id);
    expect(JSON.parse(card.body).data.verification).toMatchObject({ mitidBanned: true, mitidReleasable: false });
    const refused = await release(a.id, staff.id);
    expect(refused.statusCode).toBe(409);
    expect(await holderOf(sub)).toBe(a.id);
    expect(await bindingOf(sub)).toMatchObject({ userId: a.id });
  });
});

describe("support releases a MitID", () => {
  it("frees the identity at once, clears the account's verification and confirmed name, and logs it", async () => {
    const [a, b] = [await createUser(), await createUser()];
    const sub = `release-${randomUUID()}`;
    expect((await verify(a.id, sub)).statusCode).toBe(201);
    await admin`INSERT INTO verified_names (user_id, legal_name, source) VALUES (${a.id}, 'Bo Testesen', 'mitid')`;
    expectBoundElsewhere(await verify(b.id, sub));

    // Platform admins only.
    expect((await release(a.id, b.id)).statusCode).toBe(403);

    const released = await release(a.id, staff.id, "Ny konto efter mail til support");
    expect(released.statusCode, released.body).toBe(201);
    const card = JSON.parse(released.body).data;
    expect(card).toMatchObject({ mitIdVerifiedAt: null, verifiedName: null, mitidReleasable: false });
    expect(card.supportLog[0]).toMatchObject({
      kind: "mitid_release",
      note: "Ny konto efter mail til support",
      by: { id: staff.id },
    });
    expect(await holderOf(sub)).toBeNull();
    expect(await bindingOf(sub)).toBeNull();
    const [user] = await admin<{ name_verified: boolean }[]>`SELECT name_verified FROM users WHERE id = ${a.id}`;
    expect(user!.name_verified).toBe(false);

    // Free for another account at once, and then it stays there.
    expect((await verify(b.id, sub)).statusCode).toBe(201);
    expect(await holderOf(sub)).toBe(b.id);
    expectBoundElsewhere(await verify(a.id, sub));

    // Nothing left to release on A.
    expect((await release(a.id, staff.id)).statusCode).toBe(404);
  });
});

describe("one free name change", () => {
  it("names an unnamed account freely, allows one change, then refuses with the support sentence", async () => {
    const user = await createUser();
    await admin`UPDATE users SET first_name = NULL, last_name = NULL WHERE id = ${user.id}`;
    const named = await call("PATCH", "/me", user.id, { firstName: "Ny", lastName: "Person" });
    expect(named.statusCode).toBe(200);
    expect(JSON.parse(named.body).data.nameChangesLeft).toBe(1);
    // The same name again is not a change.
    expect((await call("PATCH", "/me", user.id, { firstName: "Ny" })).statusCode).toBe(200);
    // Nor is the same name stored with a stray space.
    await admin`UPDATE users SET last_name = ${"Person "} WHERE id = ${user.id}`;
    expect((await call("PATCH", "/me", user.id, { firstName: "Ny", lastName: "Person" })).statusCode).toBe(200);
    expect(await changesLeft(user.id)).toBe(1);

    const changed = await call("PATCH", "/me", user.id, { firstName: "Anden" });
    expect(changed.statusCode, changed.body).toBe(200);
    expect(JSON.parse(changed.body).data.nameChangesLeft).toBe(0);

    // Refused whole: what came with the name is not written either.
    const refused = await call("PATCH", "/me", user.id, { firstName: "Tredje", dmSharedGroupsOnly: true });
    expect(refused.statusCode).toBe(422);
    expect(JSON.parse(refused.body).error.message).toContain("gratis navneskift");
    expect(JSON.parse(refused.body).error.message).toContain("support@theta.dk");
    const [row] = await admin<{ first_name: string }[]>`SELECT first_name FROM users WHERE id = ${user.id}`;
    expect(row!.first_name).toBe("Anden");
    const [profile] = await admin<{ dm_shared_groups_only: boolean }[]>`
      SELECT dm_shared_groups_only FROM user_profiles WHERE user_id = ${user.id}`;
    expect(profile?.dm_shared_groups_only ?? false).toBe(false);
  });
});

describe("support gives an extra name change", () => {
  it("adds one, logs who and why, and is staff only", async () => {
    const user = await createUser({ name: "Bo Navn" });
    expect((await call("PATCH", "/me", user.id, { firstName: "Skiftet" })).statusCode).toBe(200);
    expect((await call("PATCH", "/me", user.id, { firstName: "Igen" })).statusCode).toBe(422);

    expect((await call("POST", `/admin/users/${user.id}/name-changes`, user.id, { note: "selv" })).statusCode).toBe(403);

    const granted = await call("POST", `/admin/users/${user.id}/name-changes`, staff.id, { note: "Stavefejl" });
    expect(granted.statusCode, granted.body).toBe(201);
    const card = JSON.parse(granted.body).data;
    expect(card.nameChangesLeft).toBe(1);
    expect(card.supportLog[0]).toMatchObject({ kind: "name_change", note: "Stavefejl", by: { id: staff.id } });
    expect((await call("PATCH", "/me", user.id, { firstName: "Rettet" })).statusCode).toBe(200);
    expect(await changesLeft(user.id)).toBe(0);

    // The note is optional.
    const bare = await call("POST", `/admin/users/${user.id}/name-changes`, staff.id, {});
    expect(bare.statusCode).toBe(201);
    expect(JSON.parse(bare.body).data.supportLog[0]).toMatchObject({ kind: "name_change", note: null });
    const [logged] = await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM cooldown_resets WHERE user_id = ${user.id} AND kind = 'name'`;
    expect(logged!.n).toBe(2);
  });
});
