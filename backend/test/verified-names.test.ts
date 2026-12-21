import { createSign, generateKeyPairSync, randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resetConfig } from "../src/config.ts";
import { resetAuthEnv } from "../src/modules/auth/env.ts";
import { clearJwksCache } from "../src/modules/auth/jwt.ts";
import { defaultPick, isNameProtectionPlaceholder, isValidPick, legalNameWords, namesOfPick } from "../src/modules/users/legal-name.ts";
import { openVerifiedName, sealVerifiedName } from "../src/modules/auth/verified-name-token.ts";
import { buildServer } from "../src/server.ts";
import { admin, closeFactories, createUser, type SeededUser } from "./factories.ts";
import { signIn } from "./groups-factories.ts";
import { installMailOutbox, restoreMailOutbox, type MailOutbox } from "./mail-helpers.ts";

/**
 * "NAVN BEKRÆFTET" (drizzle/0199).
 *
 * Pinned: MitID's legal name comes back as words and a sealed token, for
 * THIS account's own identity only, and nothing is stored until the pick is
 * saved; the shown name is a word and a later word; turning on and off is
 * free, re-picking spends the one free name change (drizzle/0201); MitID run
 * again while on puts a NEW legal name under it for free, and says so when the
 * name is the same; free text is refused while on; the legal name goes with
 * its MitID (support's release) or Theta grant (revoke); staff confirm a
 * Theta-verified person's name, for free; every name carries the flag, and
 * the legal name is only on the profile and `Me`.
 *
 * And "Fortryd" (drizzle/0200): every real name change mails the account a
 * link that puts the name back, gives the change back (never more than
 * before) and signs every session out; naming an unnamed account and turning
 * the confirmed name on mail nothing.
 */

const CLIENT = { "x-theta-client": "theta-test/1.0" };
const DOMAIN = "theta-verified-names.criipto.id";
const CLIENT_ID = "urn:theta:test";
const MITID_SECRET = "test-verified-names-secret";
const KID = "verified-names-key";
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const JWKS = {
  keys: [{ ...(publicKey.export({ format: "jwk" }) as Record<string, unknown>), kid: KID, use: "sig", alg: "RS256" }],
};
const b64 = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString("base64url");

function idToken(sub: string, claims: Record<string, unknown> = { birthdate: "1980-01-01", name: "Ditlev Von Testesen" }): string {
  const head = b64({ alg: "RS256", typ: "JWT", kid: KID });
  const now = Math.floor(Date.now() / 1000);
  const body = b64({ iss: `https://${DOMAIN}`, aud: CLIENT_ID, authenticationtype: "urn:grn:authn:dk:mitid:substantial", sub, exp: now + 300, iat: now, ...claims });
  const signer = createSign("RSA-SHA256");
  signer.update(`${head}.${body}`);
  signer.end();
  return `${head}.${body}.${signer.sign(privateKey).toString("base64url")}`;
}

let app: FastifyInstance;
let realFetch: typeof fetch;
let staff: SeededUser;
let outbox: MailOutbox;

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
  outbox = installMailOutbox();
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

async function call(method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", url: string, userId: number, payload?: unknown) {
  return app.inject({
    method,
    url: `/api/v1${url}`,
    headers: { ...CLIENT, cookie: await signIn(userId), "idempotency-key": randomUUID() },
    ...(payload === undefined ? {} : { payload: payload as object }),
  });
}

const verify = (userId: number, sub: string, claims?: Record<string, unknown>) =>
  call("POST", "/me/identity-verification", userId, { idToken: idToken(sub, claims) });

const put = (userId: number, payload: unknown) => call("PUT", "/me/verified-name", userId, payload);
const offer = (userId: number, sub: string, claims?: Record<string, unknown>) =>
  call("POST", "/me/verified-name/mitid", userId, { idToken: idToken(sub, claims) });

async function nameOf(userId: number) {
  const [row] = await admin<{ first_name: string | null; last_name: string | null; name_verified: boolean; name_changes_left: number }[]>`
    SELECT first_name, last_name, name_verified, name_changes_left FROM users WHERE id = ${userId}`;
  return { ...row!, name_changes_left: Number(row!.name_changes_left) };
}
async function legalNameOf(userId: number): Promise<string | null> {
  const [row] = await admin<{ legal_name: string }[]>`SELECT legal_name FROM verified_names WHERE user_id = ${userId}`;
  return row?.legal_name ?? null;
}

/** A MitID-verified account with its confirmed name on: "Von Testesen" shown. */
async function confirmedPerson(sub = `vn-${randomUUID()}`) {
  const user = await createUser({ name: "Ditlev Testesen" });
  expect((await verify(user.id, sub)).statusCode).toBe(201);
  const got = await offer(user.id, sub);
  expect(got.statusCode, got.body).toBe(201);
  const { token, words } = JSON.parse(got.body).data as { token: string; words: string[] };
  expect(words).toEqual(["Ditlev", "Von", "Testesen"]);
  const on = await put(user.id, { token, keep: [1, 2] });
  expect(on.statusCode, on.body).toBe(200);
  // Turning it on is free, and mails nothing.
  expect(nameMails(user.email)).toEqual([]);
  return { user, sub };
}

const nameMails = (email: string) => outbox.ofKind("name_changed").filter((m) => m.to === email);

/** The token in the newest name change mail to `email`. */
function undoTokenOf(email: string): string {
  const mail = nameMails(email).at(-1);
  expect(mail, `a name change mail to ${email}`).toBeDefined();
  const token = /\/navn\/fortryd\/([^\s"<]+)/.exec(mail!.text)?.[1];
  expect(token).toBeDefined();
  return token!;
}

/** The mail's button, pressed: no session, as from a signed-out browser. */
const undo = (token: string) =>
  app.inject({ method: "POST", url: "/api/v1/name-changes/undo", headers: CLIENT, payload: { token } });

async function liveSessions(userId: number): Promise<number> {
  const [row] = await admin<{ n: number }[]>`
    SELECT count(*)::int AS n FROM sessions WHERE user_id = ${userId} AND revoked_at IS NULL`;
  return row!.n;
}

describe("words and picks", () => {
  it("splits on whitespace, keeps hyphens, and picks a word and a later word", () => {
    expect(legalNameWords("  Anne-Marie   Ib  Hansen ")).toEqual(["Anne-Marie", "Ib", "Hansen"]);
    const words = ["Anne-Marie", "Ib", "Hansen"];
    expect(isValidPick(words, [0, 2])).toBe(true);
    expect(isValidPick(words, [1, 2])).toBe(true);
    expect(isValidPick(words, [0, 1, 2])).toBe(true);
    expect(isValidPick(words, [2])).toBe(false);
    expect(isValidPick(words, [2, 1])).toBe(false);
    expect(isValidPick(words, [1, 1])).toBe(false);
    expect(isValidPick(words, [0, 3])).toBe(false);
    expect(namesOfPick(words, [0, 1, 2])).toEqual({ firstName: "Anne-Marie Ib", lastName: "Hansen" });
    expect(namesOfPick(words, [1, 2])).toEqual({ firstName: "Ib", lastName: "Hansen" });
    expect(defaultPick(words)).toEqual([0, 2]);
    expect(defaultPick(["Madonna"])).toBeNull();
  });

  it("knows MitID's name protection stand-in, however it is spelled", () => {
    expect(isNameProtectionPlaceholder("NAVNE- OG ADRESSEBESKYTTELSE")).toBe(true);
    expect(isNameProtectionPlaceholder("NAVNE & ADRESSEBESKYTTELSE")).toBe(true);
    expect(isNameProtectionPlaceholder("Navne og adressebeskyttelse")).toBe(true);
    expect(isNameProtectionPlaceholder("Anne-Marie Ib Hansen")).toBe(false);
  });

  it("opens only its own sealed token, untampered and in time", () => {
    const token = sealVerifiedName("s", { userId: 7, legalName: "A B" });
    expect(openVerifiedName("s", token)).toEqual({ userId: 7, legalName: "A B" });
    expect(openVerifiedName("other", token)).toBeNull();
    expect(openVerifiedName("s", token.slice(0, -2) + "xx")).toBeNull();
    expect(openVerifiedName("s", token, Date.now() + 11 * 60_000)).toBeNull();
    const renamed = sealVerifiedName("s", { userId: 7, legalName: "A C", newLegalName: true });
    expect(openVerifiedName("s", renamed)).toEqual({ userId: 7, legalName: "A C", newLegalName: true });
  });
});

describe("turning a confirmed name on with MitID", () => {
  it("stores nothing until the pick, then shows the kept words for free", async () => {
    const user = await createUser({ name: "Ditlev Testesen" });
    const sub = `vn-${randomUUID()}`;
    expect((await verify(user.id, sub)).statusCode).toBe(201);
    const got = await offer(user.id, sub);
    expect(got.statusCode, got.body).toBe(201);
    expect(await legalNameOf(user.id)).toBeNull();

    const { token, sameLegalName } = JSON.parse(got.body).data as { token: string; sameLegalName: boolean };
    expect(sameLegalName).toBe(false);
    expect((await put(user.id, { token, keep: [2, 1] })).statusCode).toBe(422);
    const on = await put(user.id, { token, keep: [0, 1, 2] });
    expect(on.statusCode, on.body).toBe(200);
    expect(JSON.parse(on.body).data).toEqual({ legalName: "Ditlev Von Testesen", source: "mitid" });
    expect(await nameOf(user.id)).toMatchObject({ first_name: "Ditlev Von", last_name: "Testesen", name_verified: true, name_changes_left: 1 });
  });

  it("refuses another identity's token, an account with no MitID, another account's token, and a name of one word", async () => {
    const user = await createUser();
    const sub = `vn-${randomUUID()}`;
    expect((await offer(user.id, sub)).statusCode).toBe(422);
    expect((await verify(user.id, sub)).statusCode).toBe(201);
    expect((await offer(user.id, `other-${randomUUID()}`)).statusCode).toBe(422);
    expect((await offer(user.id, sub, { birthdate: "1980-01-01", name: "Madonna" })).statusCode).toBe(422);
    const missing = await offer(user.id, sub, { birthdate: "1980-01-01" });
    expect(missing.statusCode).toBe(422);

    const { token } = JSON.parse((await offer(user.id, sub)).body).data as { token: string };
    const other = await createUser();
    expect((await put(other.id, { token, keep: [0, 2] })).statusCode).toBe(422);
    expect(await legalNameOf(other.id)).toBeNull();
  });

  it("refuses MitID's stand-in for a person with name and address protection", async () => {
    const user = await createUser();
    const sub = `vn-${randomUUID()}`;
    expect((await verify(user.id, sub)).statusCode).toBe(201);
    const got = await offer(user.id, sub, { birthdate: "1980-01-01", name: "NAVNE- OG ADRESSEBESKYTTELSE" });
    expect(got.statusCode, got.body).toBe(422);
    expect(got.body).toContain("adressebeskyttelse");
  });
});

describe("\"Verificér med navn\": one MitID for both", () => {
  const verifyWithName = (userId: number, sub: string, claims?: Record<string, unknown>) =>
    call("POST", "/me/identity-verification", userId, { idToken: idToken(sub, claims), withName: true });

  it("verifies and offers the name from the same token, storing nothing until the pick", async () => {
    const user = await createUser({ name: "Ditlev Testesen" });
    const got = await verifyWithName(user.id, `vn-${randomUUID()}`);
    expect(got.statusCode, got.body).toBe(201);
    const data = JSON.parse(got.body).data as { verifiedAt: string; nameOffer: { token: string; words: string[] } | null };
    expect(data.verifiedAt).toBeTruthy();
    expect(data.nameOffer?.words).toEqual(["Ditlev", "Von", "Testesen"]);
    expect(await legalNameOf(user.id)).toBeNull();

    const on = await put(user.id, { token: data.nameOffer!.token, keep: [0, 2] });
    expect(on.statusCode, on.body).toBe(200);
    expect(await nameOf(user.id)).toMatchObject({ first_name: "Ditlev", last_name: "Testesen", name_verified: true, name_changes_left: 1 });
  });

  it("offers nothing without withName, and still verifies when the name is missing, one word or name protection's stand-in", async () => {
    const plain = await createUser();
    const without = await verify(plain.id, `vn-${randomUUID()}`);
    expect(without.statusCode).toBe(201);
    expect(JSON.parse(without.body).data.nameOffer).toBeNull();

    const oneWord = await createUser();
    const got = await verifyWithName(oneWord.id, `vn-${randomUUID()}`, { birthdate: "1980-01-01", name: "Madonna" });
    expect(got.statusCode, got.body).toBe(201);
    expect(JSON.parse(got.body).data.nameOffer).toBeNull();

    const nameless = await createUser();
    const missing = await verifyWithName(nameless.id, `vn-${randomUUID()}`, { birthdate: "1980-01-01" });
    expect(missing.statusCode, missing.body).toBe(201);
    expect(JSON.parse(missing.body).data.nameOffer).toBeNull();

    const protectedName = await createUser();
    const placeholder = await verifyWithName(protectedName.id, `vn-${randomUUID()}`, {
      birthdate: "1980-01-01",
      name: "NAVNE & ADRESSEBESKYTTELSE",
    });
    expect(placeholder.statusCode, placeholder.body).toBe(201);
    expect(JSON.parse(placeholder.body).data).toMatchObject({ nameOffer: null, nameProtected: true });
    expect(JSON.parse(missing.body).data.nameProtected).toBeUndefined();
  });

  it("offers no name for a MitID bound to another account, and binds nothing", async () => {
    const sub = `vn-${randomUUID()}`;
    const old = await createUser();
    expect((await verify(old.id, sub)).statusCode).toBe(201);
    const fresh = await createUser();
    const refused = await verifyWithName(fresh.id, sub);
    expect(refused.statusCode, refused.body).toBe(409);
    expect(refused.body).not.toContain("Testesen");
    expect(JSON.parse(refused.body).error.takeover).toBeUndefined();
    expect(await legalNameOf(fresh.id)).toBeNull();
  });
});

describe("while a confirmed name is on", () => {
  it("refuses free text, lets other words be picked with the one free change, and turning off is free", async () => {
    const { user } = await confirmedPerson();
    const free = await call("PATCH", "/me", user.id, { firstName: "Hr" });
    expect(free.statusCode).toBe(422);
    expect((await nameOf(user.id)).name_changes_left).toBe(1);

    const repicked = await put(user.id, { keep: [0, 2] });
    expect(repicked.statusCode, repicked.body).toBe(200);
    expect(await nameOf(user.id)).toMatchObject({ first_name: "Ditlev", last_name: "Testesen", name_changes_left: 0 });
    // PATCH /me and the re-pick share the one change.
    const again = await put(user.id, { keep: [0, 1] });
    expect(again.statusCode).toBe(422);
    expect(JSON.parse(again.body).error.message).toContain("gratis navneskift");

    expect((await call("DELETE", "/me/verified-name", user.id)).statusCode).toBe(204);
    const off = await nameOf(user.id);
    expect(off).toMatchObject({ first_name: "Ditlev", last_name: "Testesen", name_verified: false, name_changes_left: 0 });
    expect(await legalNameOf(user.id)).toBeNull();
    expect((await put(user.id, { keep: [0, 1] })).statusCode).toBe(422);
  });

  it("goes with its MitID: released by support, the legal name is deleted and the shown name kept", async () => {
    const { user } = await confirmedPerson();
    const released = await call("POST", `/admin/users/${user.id}/mitid-release`, staff.id, {});
    expect(released.statusCode, released.body).toBe(201);
    expect(await legalNameOf(user.id)).toBeNull();
    expect(await nameOf(user.id)).toMatchObject({ first_name: "Von", last_name: "Testesen", name_verified: false, name_changes_left: 1 });
  });
});

describe("MitID again while on: \"Har du skiftet navn?\"", () => {
  const renamed = { birthdate: "1980-01-01", name: "Ditlev Von Nyborg" };

  it("puts a new legal name under it, and the pick is free", async () => {
    const { user, sub } = await confirmedPerson();
    await admin`UPDATE users SET name_changes_left = 0 WHERE id = ${user.id}`;
    const got = await offer(user.id, sub, renamed);
    expect(got.statusCode, got.body).toBe(201);
    const data = JSON.parse(got.body).data as { token: string; words: string[]; sameLegalName: boolean };
    expect(data).toMatchObject({ words: ["Ditlev", "Von", "Nyborg"], sameLegalName: false });

    const picked = await put(user.id, { token: data.token, keep: [0, 2] });
    expect(picked.statusCode, picked.body).toBe(200);
    expect(JSON.parse(picked.body).data).toEqual({ legalName: "Ditlev Von Nyborg", source: "mitid" });
    expect(await nameOf(user.id)).toMatchObject({ first_name: "Ditlev", last_name: "Nyborg", name_verified: true, name_changes_left: 0 });
  });

  it("says when MitID's name is the same, spacing aside, and the re-pick then spends the change", async () => {
    const { user, sub } = await confirmedPerson();
    const got = await offer(user.id, sub, { birthdate: "1980-01-01", name: " Ditlev  Von Testesen " });
    expect(got.statusCode, got.body).toBe(201);
    const data = JSON.parse(got.body).data as { token: string; sameLegalName: boolean };
    expect(data.sameLegalName).toBe(true);

    expect((await put(user.id, { token: data.token, keep: [0, 2] })).statusCode).toBe(200);
    expect(await nameOf(user.id)).toMatchObject({ first_name: "Ditlev", last_name: "Testesen", name_changes_left: 0 });
    expect(await legalNameOf(user.id)).toBe("Ditlev Von Testesen");

    const { token } = JSON.parse((await offer(user.id, sub)).body).data as { token: string };
    const refused = await put(user.id, { token, keep: [1, 2] });
    expect(refused.statusCode).toBe(422);
    expect(JSON.parse(refused.body).error.message).toContain("gratis navneskift");
  });

  it("does not trust a token whose new name was already put under it", async () => {
    const { user, sub } = await confirmedPerson();
    const first = JSON.parse((await offer(user.id, sub, renamed)).body).data as { token: string };
    const second = JSON.parse((await offer(user.id, sub, renamed)).body).data as { token: string };
    expect((await put(user.id, { token: first.token, keep: [0, 2] })).statusCode).toBe(200);
    await admin`UPDATE users SET name_changes_left = 0 WHERE id = ${user.id}`;
    // The same new name is not new any more: a re-pick, with no change left.
    expect((await put(user.id, { token: second.token, keep: [1, 2] })).statusCode).toBe(422);
  });
});

describe("a Theta-verified person's name, typed by staff", () => {
  it("is staff only, Theta-grant only, on at once with the first and last word, and goes with a revoke", async () => {
    const person = await createUser({ name: "Bo Hansen" });
    const route = `/admin/users/${person.id}/verified-name`;
    expect((await call("PUT", route, staff.id, { legalName: "Bo Erik Hansen" })).statusCode).toBe(422);

    const granted = await call("PUT", `/admin/users/${person.id}/theta-verification`, staff.id, {
      note: "Pas vist i møde",
      confirmedAdult: true,
    });
    expect(granted.statusCode, granted.body).toBe(200);
    expect((await call("PUT", route, person.id, { legalName: "Bo Erik Hansen" })).statusCode).toBe(403);
    expect((await call("PUT", route, staff.id, { legalName: "Bo" })).statusCode).toBe(422);

    const set = await call("PUT", route, staff.id, { legalName: " Bo  Erik Hansen " });
    expect(set.statusCode, set.body).toBe(200);
    expect(JSON.parse(set.body).data.verifiedName).toEqual({ legalName: "Bo Erik Hansen", source: "theta" });
    // Free: staff setting it spends none of the person's changes.
    expect(await nameOf(person.id)).toMatchObject({ first_name: "Bo", last_name: "Hansen", name_verified: true, name_changes_left: 1 });

    // The person picks other words themself, with their one change.
    expect((await put(person.id, { keep: [1, 2] })).statusCode).toBe(200);
    expect((await nameOf(person.id)).name_changes_left).toBe(0);

    expect((await call("DELETE", `/admin/users/${person.id}/theta-verification`, staff.id)).statusCode).toBe(200);
    expect(await legalNameOf(person.id)).toBeNull();
  });
});

describe("what others see", () => {
  it("every name carries the flag; the legal name is on Me only, never on a profile", async () => {
    const { user } = await confirmedPerson();
    const viewer = await createUser();
    await admin`INSERT INTO user_profiles (user_id, verified_at) VALUES (${viewer.id}, now()) ON CONFLICT DO NOTHING`;

    const profile = await call("GET", `/users/${user.id}`, viewer.id);
    expect(profile.statusCode, profile.body).toBe(200);
    // Others see whose check it was, never the legal name (2026-12-10).
    expect(JSON.parse(profile.body).data.verifiedName).toEqual({ source: "mitid" });
    expect(profile.body).not.toContain("Ditlev Von Testesen");

    const me = JSON.parse((await call("GET", "/me", user.id)).body).data;
    expect(me.verifiedName).toEqual({ legalName: "Ditlev Von Testesen", source: "mitid" });

    const found = await call("GET", `/users?q=${encodeURIComponent("Von")}&messageableBy=me`, viewer.id);
    expect(found.statusCode, found.body).toBe(200);
    const hit = (JSON.parse(found.body).data as { id: number; nameVerified: boolean }[]).find((u) => u.id === user.id);
    expect(hit?.nameVerified).toBe(true);
    // Only this person's row: other tests here leave people showing all three words.
    expect(JSON.stringify(hit)).not.toContain("Ditlev Von Testesen");
  });
});

describe("a name change can be undone from its mail (drizzle/0200)", () => {
  it("mails the old and the new name, and the undo puts the name back and gives the change back", async () => {
    const user = await createUser({ name: "Bo Hansen" });
    expect((await nameOf(user.id)).name_changes_left).toBe(1);

    expect((await call("PATCH", "/me", user.id, { firstName: "Prank" })).statusCode).toBe(200);
    const mails = nameMails(user.email);
    expect(mails).toHaveLength(1);
    expect(mails[0]!.subject).toBe("Dit navn på Theta er ændret");
    expect(mails[0]!.text).toContain("Dit navn på Theta er ændret fra Bo Hansen til Prank Hansen.");
    expect(mails[0]!.text).toContain("Fortryd ændringen");
    expect(mails[0]!.text).toContain("Så får du også dit navneskift tilbage.");
    // The change is spent: the owner cannot simply change it back.
    expect((await call("PATCH", "/me", user.id, { firstName: "Bo" })).statusCode).toBe(422);

    const token = undoTokenOf(user.email);
    // Stored hashed, like every mailed link.
    const stored = await admin<{ token_hash: string; first_name: string | null; last_name: string | null }[]>`
      SELECT token_hash, first_name, last_name FROM email_tokens
       WHERE user_id = ${user.id} AND scope = 'name_undo' AND confirmed_at IS NULL`;
    expect(stored).toHaveLength(1);
    expect(stored[0]!.token_hash).not.toBe(token);
    expect(stored[0]).toMatchObject({ first_name: "Bo", last_name: "Hansen" });

    const res = await undo(token);
    expect(res.statusCode, res.body).toBe(200);
    expect(JSON.parse(res.body).data).toEqual({ firstName: "Bo", lastName: "Hansen", verifiedNameOff: false });
    expect(await nameOf(user.id)).toMatchObject({ first_name: "Bo", last_name: "Hansen", name_changes_left: 1 });

    // It did not count: the owner may change the name now.
    expect((await call("PATCH", "/me", user.id, { firstName: "Bodil" })).statusCode).toBe(200);
    expect((await nameOf(user.id)).name_changes_left).toBe(0);
  });

  it("never gives back more than the account had before the change", async () => {
    const user = await createUser({ name: "Bo Hansen" });
    expect((await call("PATCH", "/me", user.id, { lastName: "Prank" })).statusCode).toBe(200);
    // Support gave one more in the meantime: the undo adds nothing to it.
    expect((await call("POST", `/admin/users/${user.id}/name-changes`, staff.id, {})).statusCode).toBe(201);
    expect((await undo(undoTokenOf(user.email))).statusCode).toBe(200);
    expect(await nameOf(user.id)).toMatchObject({ first_name: "Bo", last_name: "Hansen", name_changes_left: 1 });
  });

  it("works for the newest change only, once, and not after it runs out", async () => {
    const user = await createUser({ name: "Bo Hansen" });
    expect((await call("PATCH", "/me", user.id, { firstName: "Første" })).statusCode).toBe(200);
    const first = undoTokenOf(user.email);
    await admin`UPDATE users SET name_changes_left = 1 WHERE id = ${user.id}`;
    expect((await call("PATCH", "/me", user.id, { firstName: "Anden" })).statusCode).toBe(200);
    const second = undoTokenOf(user.email);
    expect(second).not.toBe(first);

    // The older mail's link stopped working at the second change.
    expect((await undo(first)).statusCode).toBe(410);
    expect((await undo(second)).statusCode).toBe(200);
    expect(await nameOf(user.id)).toMatchObject({ first_name: "Første", last_name: "Hansen" });
    // Spent.
    const again = await undo(second);
    expect(again.statusCode).toBe(410);
    expect(JSON.parse(again.body).error.message).toBe("Linket er brugt eller udløbet.");

    expect((await call("PATCH", "/me", user.id, { firstName: "Tredje" })).statusCode).toBe(200);
    const third = undoTokenOf(user.email);
    expect((await nameOf(user.id)).name_changes_left).toBe(0);
    await admin`UPDATE email_tokens SET expires_at = now() - interval '1 second'
                 WHERE user_id = ${user.id} AND scope = 'name_undo' AND confirmed_at IS NULL`;
    expect((await undo(third)).statusCode).toBe(410);
    expect(await nameOf(user.id)).toMatchObject({ first_name: "Tredje" });
    expect((await undo("k1.unknown")).statusCode).toBe(410);
  });

  it("signs every session of the account out, the one that made the change too", async () => {
    const user = await createUser({ name: "Bo Hansen" });
    const prankster = await signIn(user.id);
    const changed = await app.inject({
      method: "PATCH",
      url: "/api/v1/me",
      headers: { ...CLIENT, cookie: prankster, "idempotency-key": randomUUID() },
      payload: { firstName: "Prank" },
    });
    expect(changed.statusCode, changed.body).toBe(200);
    expect(await liveSessions(user.id)).toBeGreaterThan(0);

    expect((await undo(undoTokenOf(user.email))).statusCode).toBe(200);
    expect(await liveSessions(user.id)).toBe(0);
    const me = await app.inject({ method: "GET", url: "/api/v1/me", headers: { ...CLIENT, cookie: prankster } });
    // Signed out, whichever way the server says it.
    expect(me.statusCode === 401 ? null : me.json<{ data: { id: number } | null }>().data).toBeNull();
  });

  it("mails nothing for naming an unnamed account, or for sending the name it already has", async () => {
    const user = await createUser({ name: "Bo Hansen" });
    await admin`UPDATE users SET first_name = NULL, last_name = NULL WHERE id = ${user.id}`;
    expect((await call("PATCH", "/me", user.id, { firstName: "Ny", lastName: "Person" })).statusCode).toBe(200);
    expect((await call("PATCH", "/me", user.id, { firstName: "Ny" })).statusCode).toBe(200);
    expect(nameMails(user.email)).toEqual([]);
    expect(await admin`SELECT 1 FROM email_tokens WHERE user_id = ${user.id} AND scope = 'name_undo'`).toHaveLength(0);
  });

  it("undoes a re-pick of the confirmed name and keeps it confirmed", async () => {
    const { user } = await confirmedPerson();
    expect((await put(user.id, { keep: [0, 2] })).statusCode).toBe(200);
    expect(nameMails(user.email).at(-1)!.text).toContain("fra Von Testesen til Ditlev Testesen.");

    const res = await undo(undoTokenOf(user.email));
    expect(res.statusCode, res.body).toBe(200);
    expect(JSON.parse(res.body).data).toEqual({ firstName: "Von", lastName: "Testesen", verifiedNameOff: false });
    expect(await nameOf(user.id)).toMatchObject({
      first_name: "Von",
      last_name: "Testesen",
      name_verified: true,
      name_changes_left: 1,
    });
    expect(await legalNameOf(user.id)).toBe("Ditlev Von Testesen");
  });

  it("undoes turning it off: the words come back, the confirmed name does not, no legal name was kept, and nothing is given back", async () => {
    const { user } = await confirmedPerson();
    expect((await call("DELETE", "/me/verified-name", user.id)).statusCode).toBe(204);
    // Off again is no change, and mails nothing more.
    expect((await call("DELETE", "/me/verified-name", user.id)).statusCode).toBe(204);
    const mails = nameMails(user.email);
    expect(mails).toHaveLength(1);
    expect(mails[0]!.text).toContain("Bekræftet navn er slået fra, og dit navn er nu Von Testesen.");
    expect(mails[0]!.text).not.toContain("Ditlev");
    // Turning off was free, so the mail promises no change back.
    expect(mails[0]!.text).not.toContain("navneskift tilbage");
    const rows = await admin<{ first_name: string | null; last_name: string | null }[]>`
      SELECT first_name, last_name FROM email_tokens WHERE user_id = ${user.id} AND scope = 'name_undo'`;
    expect(rows).toEqual([{ first_name: "Von", last_name: "Testesen" }]);

    const res = await undo(undoTokenOf(user.email));
    expect(res.statusCode, res.body).toBe(200);
    expect(JSON.parse(res.body).data).toEqual({ firstName: "Von", lastName: "Testesen", verifiedNameOff: true });
    expect(await nameOf(user.id)).toMatchObject({
      first_name: "Von",
      last_name: "Testesen",
      name_verified: false,
      name_changes_left: 1,
    });
    expect(await legalNameOf(user.id)).toBeNull();
  });

  it("refuses to put back a name that is not words of a confirmed name turned on since", async () => {
    const user = await createUser({ name: "Bo Hansen" });
    const sub = `vn-${randomUUID()}`;
    expect((await verify(user.id, sub)).statusCode).toBe(201);
    expect((await call("PATCH", "/me", user.id, { firstName: "Prank" })).statusCode).toBe(200);
    const token = undoTokenOf(user.email);

    const { token: offered } = JSON.parse((await offer(user.id, sub)).body).data as { token: string };
    expect((await put(user.id, { token: offered, keep: [1, 2] })).statusCode).toBe(200);

    const refused = await undo(token);
    expect(refused.statusCode, refused.body).toBe(409);
    expect(await nameOf(user.id)).toMatchObject({ first_name: "Von", last_name: "Testesen", name_verified: true });
  });
});
