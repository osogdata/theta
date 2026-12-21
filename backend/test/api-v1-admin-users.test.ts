import { createHmac, createSign, generateKeyPairSync, randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { resetConfig } from "../src/config.ts";
import { resetAuthEnv } from "../src/modules/auth/env.ts";
import { clearJwksCache } from "../src/modules/auth/jwt.ts";
import { buildServer } from "../src/server.ts";
import {
  admin,
  closeFactories,
  createGroup,
  createMembership,
  createPost,
  createUser,
  uniq,
  type SeededUser,
} from "./factories.ts";
import { as, createSignedInUser, signIn as passwordSignIn } from "./auth-helpers.ts";
import { signIn } from "./groups-factories.ts";
import { installMailOutbox, restoreMailOutbox, type MailOutbox } from "./mail-helpers.ts";

/**
 * /admin/brugere: A PLATFORM ADMIN SUSPENDS OR DELETES SOMEBODY ELSE'S ACCOUNT.
 *
 * What is pinned: only a platform admin may (a site moderator is refused like
 * anybody else), never a platform admin's account nor your own; a suspension
 * ends every session at once and lifting it ends nothing but the suspension; a
 * deletion is `DELETE /me`'s, refusals included; and `app_delete_account`
 * still refuses everyone else. Plus the barred identities (drizzle/0187): a
 * person staff deleted or suspended cannot bind the same MitID or CPR number
 * to another account while the ban lasts.
 */

const CLIENT = { "x-theta-client": "theta-test/1.0" };

const DOMAIN = "theta-admin-users.criipto.id";
const CLIENT_ID = "urn:theta:test";
const MITID_SECRET = "test-mitid-secret";
const CPR_SECRET = "test-verification-cpr-secret";
const KID = "admin-users-key";
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const JWKS = {
  keys: [{ ...(publicKey.export({ format: "jwk" }) as Record<string, unknown>), kid: KID, use: "sig", alg: "RS256" }],
};
const b64 = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString("base64url");

function idToken(sub: string): string {
  const head = b64({ alg: "RS256", typ: "JWT", kid: KID });
  const now = Math.floor(Date.now() / 1000);
  const body = b64({ iss: `https://${DOMAIN}`, aud: CLIENT_ID, authenticationtype: "urn:grn:authn:dk:mitid:substantial", sub, birthdate: "1980-01-01", exp: now + 300, iat: now });
  const signer = createSign("RSA-SHA256");
  signer.update(`${head}.${body}`);
  signer.end();
  return `${head}.${body}.${signer.sign(privateKey).toString("base64url")}`;
}

const mitidHash = (sub: string) => createHmac("sha256", MITID_SECRET).update(sub).digest("hex");
const cprHash = (cpr: string) => createHmac("sha256", CPR_SECRET).update(cpr).digest("hex");

let app: FastifyInstance;
let outbox: MailOutbox;
let realFetch: typeof fetch;
let staff: SeededUser;
let otherStaff: SeededUser;
let moderator: SeededUser;
let member: SeededUser;
const cookies = new Map<number, string>();

beforeAll(async () => {
  process.env.IDURA_DOMAIN = DOMAIN;
  process.env.IDURA_CLIENT_ID = CLIENT_ID;
  process.env.IDURA_CPR_HMAC_SECRET = MITID_SECRET;
  process.env.THETA_VERIFICATION_CPR_HMAC_SECRET = CPR_SECRET;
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
  otherStaff = await createUser({ name: "Anden Admin", admin: true });
  moderator = await createUser({ name: "Site Moderator" });
  await admin`UPDATE users SET moderator = true WHERE id = ${moderator.id}`;
  member = await createUser({ name: "Almindelig Bruger" });
  for (const u of [staff, otherStaff, moderator, member]) cookies.set(u.id, await signIn(u.id));
});

beforeEach(() => outbox.clear());

afterAll(async () => {
  globalThis.fetch = realFetch;
  for (const key of [
    "IDURA_DOMAIN",
    "IDURA_CLIENT_ID",
    "IDURA_CPR_HMAC_SECRET",
    "THETA_VERIFICATION_CPR_HMAC_SECRET",
  ]) {
    delete process.env[key];
  }
  resetConfig();
  resetAuthEnv();
  restoreMailOutbox();
  await app.close();
  await closeFactories();
});

function call(
  method: "GET" | "PUT" | "DELETE" | "POST",
  url: string,
  cookie: string,
  payload?: unknown,
) {
  return app.inject({
    method,
    url: `/api/v1${url}`,
    headers: { ...CLIENT, cookie, "idempotency-key": randomUUID() },
    ...(payload === undefined ? {} : { payload: payload as object }),
  });
}

const asStaff = (method: "GET" | "PUT" | "DELETE", url: string, payload?: unknown) =>
  call(method, url, cookies.get(staff.id)!, payload);
const suspend = (id: number, length: "7d" | "30d" | "untilLifted") =>
  asStaff("PUT", `/admin/users/${id}/suspension`, { length });
const codeOf = (res: { body: string }) => JSON.parse(res.body).error?.code as string | undefined;

async function userRow(id: number) {
  const [row] = await admin<{ suspended_at: Date | null; suspended_till: Date | null }[]>`
    SELECT suspended_at, suspended_till FROM users WHERE id = ${id}`;
  return row ?? null;
}

async function bansOf(hash: string) {
  const rows = await admin<{ kind: string; action: string; until: Date | null; created_by_id: string | null }[]>`
    SELECT kind, action, until, created_by_id FROM banned_identities WHERE hash = ${hash}`;
  return rows.map((r) => ({ ...r, created_by_id: r.created_by_id == null ? null : Number(r.created_by_id) }));
}

/** Bind a MitID identity to the account, as `POST /me/identity-verification` leaves it. */
async function withMitid(userId: number, sub: string): Promise<void> {
  await admin`
    INSERT INTO user_profiles (user_id, verified_at, mitid_cpr_hash)
    VALUES (${userId}, now(), ${mitidHash(sub)})
    ON CONFLICT (user_id) DO UPDATE SET verified_at = now(), mitid_cpr_hash = EXCLUDED.mitid_cpr_hash`;
}

async function verifyWithMitid(userId: number, sub: string) {
  return call("POST", "/me/identity-verification", await signIn(userId), { idToken: idToken(sub) });
}

/** The MitID hashes the account has held (drizzle/0211). */
async function historyOf(userId: number): Promise<string[]> {
  const rows = await admin<{ mitid_cpr_hash: string }[]>`
    SELECT mitid_cpr_hash FROM mitid_identity_history WHERE user_id = ${userId} ORDER BY mitid_cpr_hash`;
  return rows.map((r) => r.mitid_cpr_hash);
}

/** Support's "Frigiv MitID" (drizzle/0201): the account loses its identity, which may bind elsewhere at once. */
async function releaseMitid(userId: number) {
  return call("POST", `/admin/users/${userId}/mitid-release`, cookies.get(staff.id)!, {});
}

/** `sub` leaves `from` through support's release and is bound to `to`. */
async function moveMitid(from: number, to: number, sub: string) {
  const released = await releaseMitid(from);
  expect(released.statusCode, released.body).toBe(201);
  const bound = await verifyWithMitid(to, sub);
  expect(bound.statusCode, bound.body).toBe(201);
}

describe("only a platform admin", () => {
  it("is let through; a member and a site moderator get 403 on every route", async () => {
    const target = await createUser();
    for (const who of [member, moderator]) {
      const cookie = cookies.get(who.id)!;
      for (const [method, url, body] of [
        ["PUT", `/admin/users/${target.id}/suspension`, { length: "7d" }],
        ["DELETE", `/admin/users/${target.id}/suspension`, undefined],
        ["GET", `/admin/users/${target.id}/deletion-preview`, undefined],
        ["DELETE", `/admin/users/${target.id}`, undefined],
      ] as const) {
        const res = await call(method, url, cookie, body);
        expect(res.statusCode, `user ${who.id} ${method} ${url}`).toBe(403);
      }
    }
    expect(await userRow(target.id)).toEqual({ suspended_at: null, suspended_till: null });
  });

  it("404s an unknown person", async () => {
    expect((await suspend(987_654_321, "7d")).statusCode).toBe(404);
    expect((await asStaff("DELETE", "/admin/users/987654321")).statusCode).toBe(404);
    expect((await asStaff("GET", "/admin/users/987654321/deletion-preview")).statusCode).toBe(404);
  });
});

describe("PUT /admin/users/{id}/suspension", () => {
  it("writes both columns, signs the person out at once, and sign-in refuses them", async () => {
    const target = await createSignedInUser({ name: "Suspenderet Person" });
    const session = await passwordSignIn(app, target.email);
    const before = await as(app, session, { method: "GET", url: "/api/v1/me/deletion-preview" });
    expect(before.statusCode).toBe(200);

    const res = await suspend(target.id, "7d");
    expect(res.statusCode, res.body).toBe(200);
    const until = JSON.parse(res.body).data.suspension.until as string;
    const days = (Date.parse(until) - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(6.9);
    expect(days).toBeLessThan(7.1);

    const row = await userRow(target.id);
    expect(row!.suspended_at).not.toBeNull();
    expect(row!.suspended_till!.toISOString()).toBe(until);
    expect(
      await admin`SELECT 1 FROM sessions WHERE user_id = ${target.id} AND revoked_at IS NULL`,
    ).toHaveLength(0);

    // The old session is dead on the very next request.
    const after = await as(app, session, { method: "GET", url: "/api/v1/me/deletion-preview" });
    expect(after.statusCode).toBe(401);
    const signInAgain = await app.inject({
      method: "POST",
      url: "/api/v1/sessions",
      headers: { ...CLIENT, "content-type": "application/json" },
      payload: { login: target.email, password: "hemmeligt-og-langt-123" },
    });
    expect(signInAgain.statusCode).toBe(401);
  });

  it("'until lifted' is a far-future end, shown as no end at all", async () => {
    const target = await createUser();
    const res = await suspend(target.id, "untilLifted");
    expect(res.statusCode, res.body).toBe(200);
    expect(JSON.parse(res.body).data.suspension).toEqual({ until: null });
    expect((await userRow(target.id))!.suspended_till!.getUTCFullYear()).toBe(9999);

    const lookup = await asStaff("GET", `/admin/users/lookup?q=${target.id}`);
    expect(JSON.parse(lookup.body).data.suspension).toEqual({ until: null });
  });

  it("refuses a platform admin and yourself with 409, and changes nothing", async () => {
    const other = await suspend(otherStaff.id, "30d");
    expect(other.statusCode).toBe(409);
    expect(codeOf(other)).toBe("conflict");
    const self = await suspend(staff.id, "30d");
    expect(self.statusCode).toBe(409);
    expect(await userRow(otherStaff.id)).toEqual({ suspended_at: null, suspended_till: null });
    expect(await userRow(staff.id)).toEqual({ suspended_at: null, suspended_till: null });
  });

  it("422s an unknown length", async () => {
    const target = await createUser();
    expect((await asStaff("PUT", `/admin/users/${target.id}/suspension`, { length: "1y" })).statusCode).toBe(422);
  });
});

describe("DELETE /admin/users/{id}/suspension", () => {
  it("clears both columns, and the person can sign in again", async () => {
    const target = await createSignedInUser();
    await suspend(target.id, "untilLifted");

    const res = await asStaff("DELETE", `/admin/users/${target.id}/suspension`);
    expect(res.statusCode, res.body).toBe(200);
    expect(JSON.parse(res.body).data.suspension).toBeNull();
    expect(await userRow(target.id)).toEqual({ suspended_at: null, suspended_till: null });
    await passwordSignIn(app, target.email);
  });
});

describe("GET /admin/users/{id}/deletion-preview", () => {
  it("counts what the person can see, not what the admin can", async () => {
    const target = await createUser({ name: "Skal Slettes" });
    // A secret group the admin is not in: invisible to the admin's RLS.
    const secret = await createGroup({ privacyLevel: "secret_group", slug: uniq("hemmelig") });
    await createMembership(target.id, secret.id, { role: "admin" });
    await createPost({ groupId: secret.id, authorId: target.id, bodyRaw: "hemmeligt opslag" });

    const res = await asStaff("GET", `/admin/users/${target.id}/deletion-preview`);
    expect(res.statusCode, res.body).toBe(200);
    const data = JSON.parse(res.body).data;
    expect(data.posts).toBe(1);
    expect(data.soleAdminGroups.map((g: { id: number }) => g.id)).toEqual([secret.id]);
  });
});

describe("DELETE /admin/users/{id}", () => {
  it("deletes the account as DELETE /me would, and mails the receipt to their address", async () => {
    const target = await createSignedInUser({ name: "Slettet Af Staff" });
    const session = await passwordSignIn(app, target.email);
    const group = await createGroup({ privacyLevel: "private_group", slug: uniq("g") });
    await createMembership(target.id, group.id);
    const post = await createPost({ groupId: group.id, authorId: target.id, bodyRaw: "mine ord" });

    const res = await asStaff("DELETE", `/admin/users/${target.id}`);
    expect(res.statusCode, res.body).toBe(204);

    expect(await admin`SELECT 1 FROM users WHERE id = ${target.id}`).toHaveLength(0);
    expect(await admin`SELECT 1 FROM sessions WHERE user_id = ${target.id}`).toHaveLength(0);
    const [row] = await admin<{ body_raw: string; author_id: number | null }[]>`
      SELECT body_raw, author_id FROM posts WHERE id = ${post}`;
    expect(row).toEqual({ body_raw: "", author_id: null });
    expect(outbox.ofKind("account_deleted").map((m) => m.to)).toEqual([target.email]);
    const me = await as(app, session, { method: "GET", url: "/api/v1/me/deletion-preview" });
    expect(me.statusCode).toBe(401);
  });

  it("takes the contact request rows the account left in other people's bells (OSO-2339)", async () => {
    const target = await createUser({ name: "Spørger Slettet" });
    const asker = await createUser({ name: "Spurgt Modtager" });
    await admin`INSERT INTO user_profiles (user_id, verified_at) VALUES (${target.id}, now())`;
    const sent = await call("POST", "/me/contact-requests", await signIn(target.id), { userId: asker.id });
    expect(sent.statusCode, sent.body).toBe(200);
    const rows = () => admin`SELECT 1 FROM notifications WHERE user_id = ${asker.id} AND notification_type = 1041`;
    expect(await rows()).toHaveLength(1);

    expect((await asStaff("DELETE", `/admin/users/${target.id}`)).statusCode).toBe(204);
    expect(await rows()).toHaveLength(0);
  });

  it("409s the only admin of a group, naming it, and deletes nothing", async () => {
    const target = await createUser();
    const name = uniq("Eneste Gruppe");
    const group = await createGroup({ name, slug: uniq("g") });
    await createMembership(target.id, group.id, { role: "admin" });

    const res = await asStaff("DELETE", `/admin/users/${target.id}`);
    expect(res.statusCode).toBe(409);
    expect(codeOf(res)).toBe("lastAdmin");
    expect(JSON.parse(res.body).error.message).toContain(name);
    expect(await admin`SELECT 1 FROM users WHERE id = ${target.id}`).toHaveLength(1);
    expect(outbox.ofKind("account_deleted")).toHaveLength(0);
  });

  it("refuses a platform admin and yourself with 409", async () => {
    expect((await asStaff("DELETE", `/admin/users/${otherStaff.id}`)).statusCode).toBe(409);
    expect((await asStaff("DELETE", `/admin/users/${staff.id}`)).statusCode).toBe(409);
    expect(await admin`SELECT 1 FROM users WHERE id IN (${staff.id}, ${otherStaff.id})`).toHaveLength(2);
  });
});

describe("app_delete_account's guard (drizzle/0187)", () => {
  const asViewer = (viewerId: number, targetId: number) =>
    admin.begin(async (tx) => {
      await tx`SET LOCAL ROLE theta_app`;
      await tx`SELECT set_config('app.user_id', ${String(viewerId)}, true)`;
      await tx`SELECT app_delete_account(${targetId})`;
    });

  it("still refuses a member deleting somebody else", async () => {
    const victim = await createUser();
    await expect(asViewer(member.id, victim.id)).rejects.toThrow(/may only delete itself/);
    expect(await admin`SELECT 1 FROM users WHERE id = ${victim.id}`).toHaveLength(1);
  });

  it("refuses a platform admin deleting another platform admin", async () => {
    await expect(asViewer(staff.id, otherStaff.id)).rejects.toThrow(/may only delete itself/);
    expect(await admin`SELECT 1 FROM users WHERE id = ${otherStaff.id}`).toHaveLength(1);
  });
});

describe("barred identities (drizzle/0187)", () => {
  it("a staff deletion bars the MitID for good: a new account cannot verify with it", async () => {
    const sub = uniq("mitid-slettet");
    const target = await createUser();
    await withMitid(target.id, sub);

    expect((await asStaff("DELETE", `/admin/users/${target.id}`)).statusCode).toBe(204);
    const bans = await bansOf(mitidHash(sub));
    expect(bans).toEqual([{ kind: "mitid", action: "deleted", until: null, created_by_id: staff.id }]);

    const comeback = await createUser();
    const res = await verifyWithMitid(comeback.id, sub);
    expect(res.statusCode, res.body).toBe(403);
    expect(codeOf(res)).toBe("forbidden");
    expect(await admin`SELECT 1 FROM user_profiles WHERE mitid_cpr_hash = ${mitidHash(sub)}`).toHaveLength(0);
  });

  it("a suspension bars it until its end, and outlives the person deleting their own account", async () => {
    const sub = uniq("mitid-suspenderet");
    const target = await createUser();
    await withMitid(target.id, sub);
    await suspend(target.id, "7d");

    const [ban] = await bansOf(mitidHash(sub));
    expect(ban!.action).toBe("suspended");
    expect((await userRow(target.id))!.suspended_till!.toISOString()).toBe(ban!.until!.toISOString());

    // The suspended person deletes their own account to start over.
    await admin.begin(async (tx) => {
      await tx`SELECT set_config('app.user_id', ${String(target.id)}, true)`;
      await tx`SELECT app_delete_account(${target.id})`;
    });
    const comeback = await createUser();
    expect((await verifyWithMitid(comeback.id, sub)).statusCode).toBe(403);

    // Once the suspension's end has passed, the ban no longer bars it, but a
    // MitID never moves (drizzle/0201): the deleted account still holds it
    // until the nightly purge forgets it, 30 days on.
    await admin`UPDATE banned_identities SET until = now() - interval '1 minute' WHERE hash = ${mitidHash(sub)}`;
    const held = await verifyWithMitid(comeback.id, sub);
    expect(held.statusCode, held.body).toBe(409);
    expect(JSON.parse(held.body).error.code).toBe("cprAlreadyBound");

    // Purged: free for the new account.
    await admin`DELETE FROM mitid_bindings WHERE cpr_hash = ${mitidHash(sub)}`;
    const res = await verifyWithMitid(comeback.id, sub);
    expect(res.statusCode, res.body).toBe(201);
  });

  it("lifting the suspension removes its rows", async () => {
    const sub = uniq("mitid-ophaevet");
    const target = await createUser();
    await withMitid(target.id, sub);
    await suspend(target.id, "untilLifted");
    expect(await bansOf(mitidHash(sub))).toEqual([
      { kind: "mitid", action: "suspended", until: null, created_by_id: staff.id },
    ]);

    expect((await asStaff("DELETE", `/admin/users/${target.id}/suspension`)).statusCode).toBe(200);
    expect(await bansOf(mitidHash(sub))).toEqual([]);
  });

  it("a person deleting their own account, unsuspended, leaves no row", async () => {
    const sub = uniq("mitid-selv");
    const target = await createSignedInUser();
    await withMitid(target.id, sub);
    expect(await historyOf(target.id)).toEqual([mitidHash(sub)]);
    const session = await passwordSignIn(app, target.email);
    const res = await as(app, session, {
      method: "DELETE",
      url: "/api/v1/me",
      payload: { currentPassword: "hemmeligt-og-langt-123" },
    });
    expect(res.statusCode, res.body).toBe(204);
    expect(await bansOf(mitidHash(sub))).toEqual([]);
    // The history goes with the account.
    expect(await historyOf(target.id)).toEqual([]);
  });

  it("bars the CPR number of a 'Verificeret af Theta' grant: staff cannot grant it to another account", async () => {
    const cpr = "0303703333";
    const target = await createUser();
    await admin`
      INSERT INTO theta_verifications (user_id, cpr_hash, granted_by_id)
      VALUES (${target.id}, ${cprHash(cpr)}, ${staff.id})`;
    expect((await asStaff("DELETE", `/admin/users/${target.id}`)).statusCode).toBe(204);
    expect((await bansOf(cprHash(cpr))).map((b) => b.kind)).toEqual(["cpr"]);

    const comeback = await createUser();
    const res = await asStaff("PUT", `/admin/users/${comeback.id}/theta-verification`, { cpr: "030370-3333" });
    expect(res.statusCode, res.body).toBe(409);
    expect(await admin`SELECT 1 FROM theta_verifications WHERE user_id = ${comeback.id}`).toHaveLength(0);
  });

  it("is not readable by a member, and the ban functions refuse anyone but a platform admin", async () => {
    await expect(
      admin.begin(async (tx) => {
        await tx`SET LOCAL ROLE theta_app`;
        await tx`SELECT set_config('app.user_id', ${String(member.id)}, true)`;
        await tx`SELECT app_ban_identities_of(${member.id}, 'deleted', NULL)`;
      }),
    ).rejects.toThrow(/platform admins only/);
    const rows = await admin.begin(async (tx) => {
      await tx`SET LOCAL ROLE theta_app`;
      await tx`SELECT set_config('app.user_id', ${String(member.id)}, true)`;
      return tx`SELECT 1 FROM banned_identities`;
    });
    expect(rows).toHaveLength(0);
  });
});

describe("a ban reaches every MitID identity the account has held (drizzle/0211)", () => {
  it("a staff deletion bars an identity support freed from the account, before its history goes", async () => {
    const sub = uniq("mitid-frigivet-slettet");
    const first = await createUser();
    const second = await createUser();
    expect((await verifyWithMitid(first.id, sub)).statusCode).toBe(201);
    await moveMitid(first.id, second.id, sub);
    expect(
      await admin`SELECT 1 FROM user_profiles WHERE user_id = ${first.id} AND mitid_cpr_hash IS NOT NULL`,
    ).toHaveLength(0);
    expect(await historyOf(first.id)).toEqual([mitidHash(sub)]);

    // The route bans BEFORE `app_delete_account`, whose cascade takes the history.
    expect((await asStaff("DELETE", `/admin/users/${first.id}`)).statusCode).toBe(204);
    expect(await bansOf(mitidHash(sub))).toEqual([
      { kind: "mitid", action: "deleted", until: null, created_by_id: staff.id },
    ]);
    expect(await historyOf(first.id)).toEqual([]);

    // The account holding it now cannot verify with it again, support cannot
    // free it, and a new account cannot bind it.
    const again = await verifyWithMitid(second.id, sub);
    expect(again.statusCode, again.body).toBe(403);
    expect(codeOf(again)).toBe("forbidden");
    expect((await releaseMitid(second.id)).statusCode).toBe(409);
    const comeback = await createUser();
    expect((await verifyWithMitid(comeback.id, sub)).statusCode).toBe(403);
  });

  it("a suspension bars an identity the account replaced with another one, and lifting it frees both", async () => {
    const before = uniq("mitid-foer");
    const now = uniq("mitid-nu");
    const target = await createUser();
    expect((await verifyWithMitid(target.id, before)).statusCode).toBe(201);
    const replaced = await verifyWithMitid(target.id, now);
    expect(replaced.statusCode, replaced.body).toBe(201);
    expect(await historyOf(target.id)).toEqual([mitidHash(before), mitidHash(now)].sort());

    await suspend(target.id, "untilLifted");
    for (const sub of [before, now]) {
      expect(await bansOf(mitidHash(sub))).toEqual([
        { kind: "mitid", action: "suspended", until: null, created_by_id: staff.id },
      ]);
    }
    const comeback = await createUser();
    const refused = await verifyWithMitid(comeback.id, before);
    expect(refused.statusCode, refused.body).toBe(403);
    expect(codeOf(refused)).toBe("forbidden");

    expect((await asStaff("DELETE", `/admin/users/${target.id}/suspension`)).statusCode).toBe(200);
    expect(await bansOf(mitidHash(before))).toEqual([]);
    expect(await bansOf(mitidHash(now))).toEqual([]);
  });

  it("a suspension bars an identity support freed from the account, and lifting it frees the identity again", async () => {
    const sub = uniq("mitid-frigivet");
    const first = await createUser();
    const second = await createUser();
    expect((await verifyWithMitid(first.id, sub)).statusCode).toBe(201);
    await moveMitid(first.id, second.id, sub);

    await suspend(first.id, "untilLifted");
    expect(await bansOf(mitidHash(sub))).toEqual([
      { kind: "mitid", action: "suspended", until: null, created_by_id: staff.id },
    ]);
    const refused = await verifyWithMitid(second.id, sub);
    expect(refused.statusCode, refused.body).toBe(403);
    expect(codeOf(refused)).toBe("forbidden");

    expect((await asStaff("DELETE", `/admin/users/${first.id}/suspension`)).statusCode).toBe(200);
    expect(await bansOf(mitidHash(sub))).toEqual([]);
    expect((await verifyWithMitid(second.id, sub)).statusCode).toBe(201);
  });

  it("lifting one suspension keeps an identity another suspended account has held barred", async () => {
    const sub = uniq("mitid-delt");
    const first = await createUser();
    const second = await createUser();
    expect((await verifyWithMitid(first.id, sub)).statusCode).toBe(201);
    await moveMitid(first.id, second.id, sub);
    await suspend(first.id, "untilLifted");
    await suspend(second.id, "untilLifted");

    expect((await asStaff("DELETE", `/admin/users/${first.id}/suspension`)).statusCode).toBe(200);
    expect((await bansOf(mitidHash(sub))).map((b) => b.action)).toEqual(["suspended"]);

    expect((await asStaff("DELETE", `/admin/users/${second.id}/suspension`)).statusCode).toBe(200);
    expect(await bansOf(mitidHash(sub))).toEqual([]);
  });

  it("keeps a shared identity's row as long as the longest live suspension: 7 days, then until lifted", async () => {
    const sub = uniq("mitid-7-then-lifted");
    const earlier = await createUser();
    const holder = await createUser();
    expect((await verifyWithMitid(earlier.id, sub)).statusCode).toBe(201);
    await moveMitid(earlier.id, holder.id, sub);

    await suspend(earlier.id, "7d");
    const earlierTill = (await userRow(earlier.id))!.suspended_till!;
    expect((await bansOf(mitidHash(sub)))[0]!.until!.toISOString()).toBe(earlierTill.toISOString());
    await suspend(holder.id, "untilLifted");
    expect((await bansOf(mitidHash(sub)))[0]!.until).toBeNull();

    // Lifting the longer one falls back to the 7 days still running.
    expect((await asStaff("DELETE", `/admin/users/${holder.id}/suspension`)).statusCode).toBe(200);
    expect((await bansOf(mitidHash(sub)))[0]!.until!.toISOString()).toBe(earlierTill.toISOString());

    // Suspended again until lifted; meanwhile the 7 days end by time, with no
    // lift. Lifting the holder then finds no live suspension left: the row goes.
    await suspend(holder.id, "untilLifted");
    expect((await bansOf(mitidHash(sub)))[0]!.until).toBeNull();
    await admin`UPDATE users SET suspended_till = now() - interval '1 minute' WHERE id = ${earlier.id}`;
    expect((await asStaff("DELETE", `/admin/users/${holder.id}/suspension`)).statusCode).toBe(200);
    expect(await bansOf(mitidHash(sub))).toEqual([]);
    expect((await verifyWithMitid(holder.id, sub)).statusCode).toBe(201);
  });

  it("keeps a shared identity's row as long as the longest live suspension: until lifted, then 7 days", async () => {
    const sub = uniq("mitid-lifted-then-7");
    const earlier = await createUser();
    const holder = await createUser();
    expect((await verifyWithMitid(earlier.id, sub)).statusCode).toBe(201);
    await moveMitid(earlier.id, holder.id, sub);

    await suspend(earlier.id, "untilLifted");
    await suspend(holder.id, "7d");
    // The shorter, later suspension does not shorten the bar.
    expect((await bansOf(mitidHash(sub)))[0]!.until).toBeNull();

    expect((await asStaff("DELETE", `/admin/users/${earlier.id}/suspension`)).statusCode).toBe(200);
    const holderTill = (await userRow(holder.id))!.suspended_till!;
    expect((await bansOf(mitidHash(sub)))[0]!.until!.toISOString()).toBe(holderTill.toISOString());
  });

  it("a deletion's row stays when an account that shared the identity is suspended and lifted", async () => {
    const sub = uniq("mitid-slettet-suspenderet");
    const first = await createUser();
    const second = await createUser();
    expect((await verifyWithMitid(first.id, sub)).statusCode).toBe(201);
    await moveMitid(first.id, second.id, sub);
    expect((await suspend(second.id, "7d")).statusCode).toBe(200);
    expect((await asStaff("DELETE", `/admin/users/${first.id}`)).statusCode).toBe(204);
    expect((await bansOf(mitidHash(sub)))[0]).toMatchObject({ action: "deleted", until: null });

    expect((await suspend(second.id, "30d")).statusCode).toBe(200);
    expect((await asStaff("DELETE", `/admin/users/${second.id}/suspension`)).statusCode).toBe(200);
    expect(await bansOf(mitidHash(sub))).toEqual([
      { kind: "mitid", action: "deleted", until: null, created_by_id: staff.id },
    ]);
  });

  it("is not readable by a member, not even the account's own", async () => {
    const someone = await createUser();
    await withMitid(someone.id, uniq("mitid-ulaeselig"));
    expect(await historyOf(someone.id)).toHaveLength(1);
    const rows = await admin.begin(async (tx) => {
      await tx`SET LOCAL ROLE theta_app`;
      await tx`SELECT set_config('app.user_id', ${String(someone.id)}, true)`;
      return tx`SELECT 1 FROM mitid_identity_history`;
    });
    expect(rows).toHaveLength(0);
  });
});
