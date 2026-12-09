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
 * 18+ AND THE TWO 30-DAY WAITS (drizzle/0193).
 *
 * Pinned: a MitID token says the holder is 18 or older, or nothing is bound
 * and no takeover is offered; a MitID moves to another account at most once
 * in 30 days, by the takeover and by unbind-then-verify alike, while binding
 * it again to its own account never counts; an account's deletion forgets the
 * identity; a name the account already had changes at most once in 30 days;
 * a platform admin lifts either wait, and it is recorded.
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
  const body = b64({ iss: `https://${DOMAIN}`, aud: CLIENT_ID, sub, exp: now + 300, iat: now, ...claims });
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

async function call(method: "GET" | "POST" | "PATCH" | "DELETE", url: string, userId: number, payload?: unknown) {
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

/** Move the identity from whoever holds it to `to`, through the takeover the 409 offers. */
async function takeOver(to: number, sub: string) {
  const refused = await verify(to, sub);
  expect(refused.statusCode, refused.body).toBe(409);
  const token = JSON.parse(refused.body).error.takeover?.token as string | undefined;
  expect(token, refused.body).toBeTruthy();
  return call("POST", "/me/identity-verification/takeover", to, { token });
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
  it("refuses an under-18, binds nothing and offers no takeover", async () => {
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

    // The holder's identity, but a token saying under 18: no offer to move it.
    const offer = await verify(child.id, sub, { birthdate });
    expect(offer.statusCode).toBe(403);
    expect(JSON.parse(offer.body).error.takeover).toBeUndefined();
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

describe("a MitID moves once in 30 days", () => {
  it("records a first binding as no move, and re-verifying the same account never waits", async () => {
    const a = await createUser();
    const sub = `first-${randomUUID()}`;
    expect((await verify(a.id, sub)).statusCode).toBe(201);
    expect(await bindingOf(sub)).toMatchObject({ userId: a.id, movedAt: null, unboundAt: null });
    expect((await verify(a.id, sub)).statusCode).toBe(201);
    expect(await bindingOf(sub)).toMatchObject({ userId: a.id, movedAt: null });
  });

  it("lets the first move through, then refuses the next by takeover and by unbind-then-verify", async () => {
    const [a, b, c] = [await createUser(), await createUser(), await createUser()];
    const sub = `mover-${randomUUID()}`;
    expect((await verify(a.id, sub)).statusCode).toBe(201);

    const moved = await takeOver(b.id, sub);
    expect(moved.statusCode, moved.body).toBe(201);
    expect(await holderOf(sub)).toBe(b.id);
    expect((await bindingOf(sub))?.movedAt).toBeInstanceOf(Date);

    // A third account: refused with the date, and no takeover offer.
    const again = await verify(c.id, sub);
    expect(again.statusCode).toBe(409);
    expect(JSON.parse(again.body).error.code).toBe("conflict");
    expect(JSON.parse(again.body).error.message).toContain("30 dage");
    expect(JSON.parse(again.body).error.takeover).toBeUndefined();

    // Unbinding and verifying elsewhere is the same move.
    expect((await call("DELETE", "/me/identity-verification", b.id)).statusCode).toBe(204);
    expect((await bindingOf(sub))?.unboundAt).toBeInstanceOf(Date);
    expect((await verify(c.id, sub)).statusCode).toBe(409);
    expect(await holderOf(sub)).toBeNull();

    // Back on the account it left last: not a move.
    expect((await verify(b.id, sub)).statusCode).toBe(201);

    // 30 days on, it may move again.
    await admin`UPDATE mitid_bindings SET moved_at = ${daysAgo(31)} WHERE cpr_hash = ${mitidHash(sub)}`;
    expect((await takeOver(c.id, sub)).statusCode).toBe(201);
    expect(await holderOf(sub)).toBe(c.id);
  });

  it("is kept by the database too: a bind that skips the routes' check is refused", async () => {
    const [a, b, c] = [await createUser(), await createUser(), await createUser()];
    const sub = `raw-${randomUUID()}`;
    expect((await verify(a.id, sub)).statusCode).toBe(201);
    expect((await takeOver(b.id, sub)).statusCode).toBe(201);
    await admin`UPDATE user_profiles SET mitid_cpr_hash = NULL WHERE user_id = ${b.id}`;
    await expect(
      admin`INSERT INTO user_profiles (user_id, mitid_cpr_hash, verified_at)
            VALUES (${c.id}, ${mitidHash(sub)}, now())
            ON CONFLICT (user_id) DO UPDATE SET mitid_cpr_hash = EXCLUDED.mitid_cpr_hash`,
    ).rejects.toMatchObject({ code: "23514", constraint_name: "mitid_move_cooldown" });
    // Back to the account it moved to is not a move.
    await admin`UPDATE user_profiles SET mitid_cpr_hash = ${mitidHash(sub)} WHERE user_id = ${b.id}`;
    expect(await holderOf(sub)).toBe(b.id);
  });

  it("refuses a takeover token redeemed after a move elsewhere started the wait", async () => {
    const [a, b, c] = [await createUser(), await createUser(), await createUser()];
    const sub = `race-${randomUUID()}`;
    expect((await verify(a.id, sub)).statusCode).toBe(201);
    const offerToC = JSON.parse((await verify(c.id, sub)).body).error.takeover.token as string;
    expect((await takeOver(b.id, sub)).statusCode).toBe(201);
    const late = await call("POST", "/me/identity-verification/takeover", c.id, { token: offerToC });
    expect(late.statusCode).toBe(409);
    expect(await holderOf(sub)).toBe(b.id);
  });

  it("keeps the wait when the holder deletes itself, and forgets the identity 30 days later", async () => {
    const [a, b, c] = [await createUser(), await createUser(), await createUser()];
    const sub = `gone-${randomUUID()}`;
    expect((await verify(a.id, sub)).statusCode).toBe(201);
    expect((await takeOver(b.id, sub)).statusCode).toBe(201);
    await admin`DELETE FROM users WHERE id = ${b.id}`;
    const kept = await bindingOf(sub);
    expect(kept!.userId).toBeNull();
    expect(kept!.movedAt).not.toBeNull();
    expect(kept!.unboundAt).not.toBeNull();
    // A fresh account cannot pick it up inside the wait.
    const refused = await verify(c.id, sub);
    expect(refused.statusCode).toBe(409);
    expect(await holderOf(sub)).toBeNull();
    // Gone 31 days: the purge forgets it, and it binds as new.
    await admin`UPDATE mitid_bindings SET unbound_at = ${daysAgo(31)}, moved_at = ${daysAgo(31)} WHERE cpr_hash = ${mitidHash(sub)}`;
    await runPurgeExpiredDataJob();
    expect(await bindingOf(sub)).toBeNull();
    expect((await verify(c.id, sub)).statusCode).toBe(201);
  });

  it("counts binding a deleted holder's never-moved identity elsewhere as a move", async () => {
    const [a, b, c] = [await createUser(), await createUser(), await createUser()];
    const sub = `never-${randomUUID()}`;
    expect((await verify(a.id, sub)).statusCode).toBe(201);
    await admin`DELETE FROM users WHERE id = ${a.id}`;
    expect((await verify(b.id, sub)).statusCode).toBe(201);
    expect((await bindingOf(sub))!.movedAt).not.toBeNull();
    // So the next account waits.
    expect((await call("DELETE", "/me/identity-verification", b.id)).statusCode).toBe(204);
    expect((await verify(c.id, sub)).statusCode).toBe(409);
  });

  it("forgets an identity 30 days after an unbind", async () => {
    const c = await createUser();
    const other = `unbound-${randomUUID()}`;
    expect((await verify(c.id, other)).statusCode).toBe(201);
    expect((await call("DELETE", "/me/identity-verification", c.id)).statusCode).toBe(204);
    await admin`UPDATE mitid_bindings SET unbound_at = ${daysAgo(31)} WHERE cpr_hash = ${mitidHash(other)}`;
    const result = await runPurgeExpiredDataJob();
    expect(result.mitidBindings).toBeGreaterThanOrEqual(1);
    expect(await bindingOf(other)).toBeNull();
  });
});

describe("a name changes once in 30 days", () => {
  it("lets a first name be given freely, then allows one change, and says when the next may come", async () => {
    const user = await createUser();
    await admin`UPDATE users SET first_name = NULL, last_name = NULL WHERE id = ${user.id}`;
    expect((await call("PATCH", "/me", user.id, { firstName: "Ny", lastName: "Person" })).statusCode).toBe(200);
    // The same name again is not a change.
    expect((await call("PATCH", "/me", user.id, { firstName: "Ny" })).statusCode).toBe(200);
    // Nor is the same name stored with a stray space.
    await admin`UPDATE users SET last_name = ${"Person "} WHERE id = ${user.id}`;
    expect((await call("PATCH", "/me", user.id, { firstName: "Ny", lastName: "Person" })).statusCode).toBe(200);
    const [unspent] = await admin<{ name_changed_at: Date | null }[]>`
      SELECT name_changed_at FROM users WHERE id = ${user.id}`;
    expect(unspent!.name_changed_at).toBeNull();

    const changed = await call("PATCH", "/me", user.id, { firstName: "Anden" });
    expect(changed.statusCode, changed.body).toBe(200);
    const availableAt = JSON.parse(changed.body).data.nameChangeAvailableAt as string;
    expect(new Date(availableAt).getTime()).toBeGreaterThan(Date.now() + 29 * 86_400_000);

    // Refused whole: what came with the name is not written either.
    const refused = await call("PATCH", "/me", user.id, { firstName: "Tredje", dmSharedGroupsOnly: true });
    expect(refused.statusCode).toBe(409);
    expect(JSON.parse(refused.body).error.message).toContain("én gang om måneden");
    const [row] = await admin<{ first_name: string }[]>`SELECT first_name FROM users WHERE id = ${user.id}`;
    expect(row!.first_name).toBe("Anden");
    const [profile] = await admin<{ dm_shared_groups_only: boolean }[]>`
      SELECT dm_shared_groups_only FROM user_profiles WHERE user_id = ${user.id}`;
    expect(profile?.dm_shared_groups_only ?? false).toBe(false);

    await admin`UPDATE users SET name_changed_at = ${daysAgo(31)} WHERE id = ${user.id}`;
    expect((await call("PATCH", "/me", user.id, { firstName: "Tredje" })).statusCode).toBe(200);
  });
});

describe("a platform admin lifts a wait", () => {
  it("lifts the name and the MitID wait, records who and why, and is staff only", async () => {
    const [a, b, c] = [await createUser(), await createUser({ name: "Bo Navn" }), await createUser()];
    const sub = `reset-${randomUUID()}`;
    expect((await verify(a.id, sub)).statusCode).toBe(201);
    expect((await takeOver(b.id, sub)).statusCode).toBe(201);
    expect((await call("PATCH", "/me", b.id, { firstName: "Skiftet" })).statusCode).toBe(200);

    expect(
      (await call("POST", `/admin/users/${b.id}/cooldown-resets`, b.id, { kind: "name", note: "selv" })).statusCode,
    ).toBe(403);

    const lookup = await call("POST", `/admin/users/${b.id}/cooldown-resets`, staff.id, {
      kind: "mitid_move",
      note: "Hacket konto, flyttes nu",
    });
    expect(lookup.statusCode, lookup.body).toBe(201);
    const card = JSON.parse(lookup.body).data.cooldowns;
    expect(card.mitidMoveAvailableAt).toBeNull();
    expect(card.nameAvailableAt).not.toBeNull();
    expect(card.resets[0]).toMatchObject({
      kind: "mitid_move",
      note: "Hacket konto, flyttes nu",
      resetBy: { id: staff.id },
    });
    expect((await takeOver(c.id, sub)).statusCode).toBe(201);

    const named = await call("POST", `/admin/users/${b.id}/cooldown-resets`, staff.id, { kind: "name", note: "Stavefejl" });
    expect(JSON.parse(named.body).data.cooldowns.nameAvailableAt).toBeNull();
    expect((await call("PATCH", "/me", b.id, { firstName: "Rettet" })).statusCode).toBe(200);

    const empty = await call("POST", `/admin/users/${b.id}/cooldown-resets`, staff.id, { kind: "name", note: " " });
    expect(empty.statusCode).toBe(422);

    // Nothing to lift (C never changed its name; C holds the MitID, so A has no wait): refused, and not recorded.
    const again = await call("POST", `/admin/users/${c.id}/cooldown-resets`, staff.id, { kind: "name", note: "Igen" });
    expect(again.statusCode).toBe(422);
    const onA = await call("POST", `/admin/users/${a.id}/cooldown-resets`, staff.id, { kind: "mitid_move", note: "Forkert konto" });
    expect(onA.statusCode).toBe(422);
    const [logged] = await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM cooldown_resets WHERE user_id IN (${a.id}, ${b.id}, ${c.id})`;
    expect(logged!.n).toBe(2);
  });
});
