import { createHmac, createSign, generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resetConfig } from "../src/config.ts";
import { resetAuthEnv } from "../src/modules/auth/env.ts";
import { clearJwksCache } from "../src/modules/auth/jwt.ts";
import { runPurgeExpiredDataJob } from "../src/modules/notifications/jobs.ts";
import { buildServer } from "../src/server.ts";
import { admin, closeFactories, createGroup, createMembership, createUser, type SeededUser } from "./factories.ts";
import { signIn } from "./groups-factories.ts";
import { installMailOutbox, restoreMailOutbox } from "./mail-helpers.ts";

/**
 * EXCLUSIONS AND BLOCKS SURVIVE AN ACCOUNT'S OWN DELETION (drizzle/0202).
 *
 * Pinned: deleting one's own account carries every group ban that still runs
 * and every block others made against it, under the person's MitID hash and
 * the CPR hash of a live "Verificeret af Theta" grant; the person's own
 * blocks and an ended ban are not carried. When either hash is bound to an
 * account again, the bans come back with the same end and reason, the blocks
 * come back, and the carried rows go. A deleted group or blocker leaves
 * nothing to apply; an ended ban is purged and never applied; neither the
 * MitID binding's purge nor support's "Frigiv MitID" clears any of it.
 */

const CLIENT = { "x-theta-client": "theta-test/1.0" };
const DOMAIN = "theta-carried-exclusions.criipto.id";
const CLIENT_ID = "urn:theta:test";
const MITID_SECRET = "test-carried-exclusions-secret";
const KID = "carried-exclusions-key";
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const JWKS = {
  keys: [{ ...(publicKey.export({ format: "jwk" }) as Record<string, unknown>), kid: KID, use: "sig", alg: "RS256" }],
};
const b64 = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString("base64url");

function idToken(sub: string, uuid: string = randomUUID()): string {
  const head = b64({ alg: "RS256", typ: "JWT", kid: KID });
  const now = Math.floor(Date.now() / 1000);
  const body = b64({ iss: `https://${DOMAIN}`, aud: CLIENT_ID, authenticationtype: "urn:grn:authn:dk:mitid:substantial", sub, uuid, exp: now + 300, iat: now, birthdate: "1980-01-01" });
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

async function call(method: "POST", url: string, userId: number, payload?: unknown) {
  return app.inject({
    method,
    url: `/api/v1${url}`,
    headers: { ...CLIENT, cookie: await signIn(userId), "idempotency-key": randomUUID() },
    ...(payload === undefined ? {} : { payload: payload as object }),
  });
}

const verify = (userId: number, sub: string, uuid?: string) =>
  call("POST", "/me/identity-verification", userId, { idToken: idToken(sub, uuid) });

/** `DELETE /me`'s own step: the account deletes itself through `app_delete_account`. */
async function selfDelete(userId: number): Promise<void> {
  await admin.begin(async (tx) => {
    await tx`SELECT set_config('app.user_id', ${String(userId)}, true)`;
    await tx`SELECT app_delete_account(${userId})`;
  });
}

/** The MitID binding's 30 days have passed: the purge forgets it, and it may bind again. */
async function forgetBinding(sub: string): Promise<void> {
  await admin`UPDATE mitid_bindings SET unbound_at = now() - interval '31 days' WHERE cpr_hash = ${mitidHash(sub)}`;
  await runPurgeExpiredDataJob();
  const [row] = await admin<{ n: number }[]>`SELECT count(*)::int AS n FROM mitid_bindings WHERE cpr_hash = ${mitidHash(sub)}`;
  expect(row!.n).toBe(0);
}

async function banIn(userId: number, groupId: number, until: Date | null, reason: string | null): Promise<void> {
  await createMembership(userId, groupId, { status: "banned" });
  await admin`UPDATE memberships SET banned_until = ${until}, ban_reason = ${reason}
               WHERE user_id = ${userId} AND group_id = ${groupId}`;
}

async function membershipOf(userId: number, groupId: number) {
  const [row] = await admin<{ status: string; role: string; banned_until: Date | null; ban_reason: string | null }[]>`
    SELECT status, role, banned_until, ban_reason FROM memberships WHERE user_id = ${userId} AND group_id = ${groupId}`;
  return row ?? null;
}

async function blocks(blockerId: number, blockedId: number): Promise<boolean> {
  const [row] = await admin<{ n: number }[]>`
    SELECT count(*)::int AS n FROM dm_blocks WHERE user_id = ${blockerId} AND blocked_user_id = ${blockedId}`;
  return row!.n > 0;
}

async function carried(column: "mitid_hash" | "cpr_hash", hash: string): Promise<{ bans: number; blocks: number }> {
  const [row] = await admin<{ bans: number; blocks: number }[]>`
    SELECT (SELECT count(*)::int FROM carried_group_bans WHERE ${admin(column)} = ${hash}) AS bans,
           (SELECT count(*)::int FROM carried_dm_blocks WHERE ${admin(column)} = ${hash}) AS blocks`;
  return row!;
}

const inDays = (n: number) => new Date(Date.now() + n * 86_400_000);

describe("a self-deleted person's exclusions come back with their MitID", () => {
  it("carries the bans that run and the blocks against them, and applies them to the account that binds it next", async () => {
    const [a, blocker, blockedByA] = [await createUser(), await createUser(), await createUser()];
    const [timed, permanent, ended] = [await createGroup(), await createGroup(), await createGroup()];
    const sub = `carry-${randomUUID()}`;
    const hash = mitidHash(sub);
    expect((await verify(a.id, sub)).statusCode).toBe(201);

    const until = inDays(10);
    await banIn(a.id, timed.id, until, "Spam");
    await banIn(a.id, permanent.id, null, null);
    await banIn(a.id, ended.id, inDays(-1), "Gammel");
    await admin`INSERT INTO dm_blocks (user_id, blocked_user_id) VALUES (${blocker.id}, ${a.id}), (${a.id}, ${blockedByA.id})`;

    await selfDelete(a.id);
    // The ended ban and A's own block are not carried.
    expect(await carried("mitid_hash", hash)).toEqual({ bans: 2, blocks: 1 });

    // The binding's purge forgets the binding, not the exclusions.
    await forgetBinding(sub);
    expect(await carried("mitid_hash", hash)).toEqual({ bans: 2, blocks: 1 });

    // B is already an ordinary member of one of the groups.
    const b = await createUser();
    await createMembership(b.id, permanent.id);
    expect((await verify(b.id, sub)).statusCode).toBe(201);

    const t = await membershipOf(b.id, timed.id);
    expect(t).toMatchObject({ status: "banned", role: "member", ban_reason: "Spam" });
    expect(t!.banned_until!.getTime()).toBe(until.getTime());
    expect(await membershipOf(b.id, permanent.id)).toMatchObject({ status: "banned", banned_until: null });
    expect(await membershipOf(b.id, ended.id)).toBeNull();
    expect(await blocks(blocker.id, b.id)).toBe(true);
    expect(await blocks(b.id, blockedByA.id)).toBe(false);
    // They now live on B.
    expect(await carried("mitid_hash", hash)).toEqual({ bans: 0, blocks: 0 });

    // And B deleting itself carries them again.
    await selfDelete(b.id);
    expect(await carried("mitid_hash", hash)).toEqual({ bans: 2, blocks: 1 });
  });

  it("purges a ban that has ended, and never applies one", async () => {
    const a = await createUser();
    const [g1, g2] = [await createGroup(), await createGroup()];
    const sub = `ended-${randomUUID()}`;
    const hash = mitidHash(sub);
    expect((await verify(a.id, sub)).statusCode).toBe(201);
    await banIn(a.id, g1.id, inDays(1), null);
    await banIn(a.id, g2.id, inDays(1), null);
    await selfDelete(a.id);
    expect(await carried("mitid_hash", hash)).toEqual({ bans: 2, blocks: 0 });

    // G1's ban ends, and the purge forgets it.
    await admin`UPDATE carried_group_bans SET banned_until = now() - interval '1 hour'
                 WHERE mitid_hash = ${hash} AND group_id = ${g1.id}`;
    const result = await runPurgeExpiredDataJob();
    expect(result.carriedBans).toBeGreaterThanOrEqual(1);
    expect(await carried("mitid_hash", hash)).toEqual({ bans: 1, blocks: 0 });

    // G2's ends after the purge ran: still not applied.
    await admin`UPDATE carried_group_bans SET banned_until = now() - interval '1 minute' WHERE mitid_hash = ${hash}`;
    await admin`DELETE FROM mitid_bindings WHERE cpr_hash = ${hash}`;
    const b = await createUser();
    expect((await verify(b.id, sub)).statusCode).toBe(201);
    expect(await membershipOf(b.id, g1.id)).toBeNull();
    expect(await membershipOf(b.id, g2.id)).toBeNull();
    expect(await carried("mitid_hash", hash)).toEqual({ bans: 0, blocks: 0 });
  });

  it("applies nothing once the group or the blocker is gone", async () => {
    const [a, blocker] = [await createUser(), await createUser()];
    const g = await createGroup();
    const sub = `gone-${randomUUID()}`;
    const hash = mitidHash(sub);
    expect((await verify(a.id, sub)).statusCode).toBe(201);
    await banIn(a.id, g.id, null, "Chikane");
    await admin`INSERT INTO dm_blocks (user_id, blocked_user_id) VALUES (${blocker.id}, ${a.id})`;
    await selfDelete(a.id);
    expect(await carried("mitid_hash", hash)).toEqual({ bans: 1, blocks: 1 });

    await admin`DELETE FROM groups WHERE id = ${g.id}`;
    await selfDelete(blocker.id);
    expect(await carried("mitid_hash", hash)).toEqual({ bans: 0, blocks: 0 });

    await forgetBinding(sub);
    const b = await createUser();
    expect((await verify(b.id, sub)).statusCode).toBe(201);
    const [row] = await admin<{ n: number }[]>`
      SELECT (SELECT count(*) FROM memberships WHERE user_id = ${b.id})
           + (SELECT count(*) FROM dm_blocks WHERE blocked_user_id = ${b.id}) AS n`;
    expect(Number(row!.n)).toBe(0);
  });
});

describe("a self-deleted person's exclusions come back with their Theta-verified CPR number", () => {
  it("carries under the grant's CPR hash and applies on the next grant of it", async () => {
    const [a, blocker] = [await createUser(), await createUser()];
    const g = await createGroup();
    const cprHash = randomBytes(32).toString("hex");
    await admin`INSERT INTO theta_verifications (user_id, cpr_hash, granted_by_id) VALUES (${a.id}, ${cprHash}, ${staff.id})`;
    const until = inDays(5);
    await banIn(a.id, g.id, until, "Trusler");
    await admin`INSERT INTO dm_blocks (user_id, blocked_user_id) VALUES (${blocker.id}, ${a.id})`;

    await selfDelete(a.id);
    expect(await carried("cpr_hash", cprHash)).toEqual({ bans: 1, blocks: 1 });

    const b = await createUser();
    await admin`INSERT INTO theta_verifications (user_id, cpr_hash, granted_by_id) VALUES (${b.id}, ${cprHash}, ${staff.id})`;
    const m = await membershipOf(b.id, g.id);
    expect(m).toMatchObject({ status: "banned", ban_reason: "Trusler" });
    expect(m!.banned_until!.getTime()).toBe(until.getTime());
    expect(await blocks(blocker.id, b.id)).toBe(true);
    expect(await carried("cpr_hash", cprHash)).toEqual({ bans: 0, blocks: 0 });
  });

  it("carries nothing for an account with no identity hash", async () => {
    const [a, blocker] = [await createUser(), await createUser()];
    const g = await createGroup();
    await banIn(a.id, g.id, null, null);
    await admin`INSERT INTO dm_blocks (user_id, blocked_user_id) VALUES (${blocker.id}, ${a.id})`;
    const [before] = await admin<{ n: number }[]>`
      SELECT (SELECT count(*) FROM carried_group_bans WHERE group_id = ${g.id})
           + (SELECT count(*) FROM carried_dm_blocks WHERE blocker_id = ${blocker.id}) AS n`;
    await selfDelete(a.id);
    const [after] = await admin<{ n: number }[]>`
      SELECT (SELECT count(*) FROM carried_group_bans WHERE group_id = ${g.id})
           + (SELECT count(*) FROM carried_dm_blocks WHERE blocker_id = ${blocker.id}) AS n`;
    expect(Number(after!.n)).toBe(Number(before!.n));
  });
});

describe("support's Frigiv MitID", () => {
  it("leaves the returned exclusions on the account, and the carried rows of others alone", async () => {
    const [a, blocker] = [await createUser(), await createUser()];
    const g = await createGroup();
    const sub = `frigiv-${randomUUID()}`;
    expect((await verify(a.id, sub)).statusCode).toBe(201);
    await banIn(a.id, g.id, null, "Spam");
    await admin`INSERT INTO dm_blocks (user_id, blocked_user_id) VALUES (${blocker.id}, ${a.id})`;
    await selfDelete(a.id);
    await forgetBinding(sub);

    // Somebody else's carried rows, which a release must not touch.
    const other = await createUser();
    const otherSub = `frigiv-other-${randomUUID()}`;
    expect((await verify(other.id, otherSub)).statusCode).toBe(201);
    await banIn(other.id, g.id, null, null);
    await selfDelete(other.id);
    expect(await carried("mitid_hash", mitidHash(otherSub))).toEqual({ bans: 1, blocks: 0 });

    const b = await createUser();
    expect((await verify(b.id, sub)).statusCode).toBe(201);
    expect(await membershipOf(b.id, g.id)).toMatchObject({ status: "banned" });

    const released = await call("POST", `/admin/users/${b.id}/mitid-release`, staff.id, {});
    expect(released.statusCode, released.body).toBe(201);
    expect(await membershipOf(b.id, g.id)).toMatchObject({ status: "banned", ban_reason: "Spam" });
    expect(await blocks(blocker.id, b.id)).toBe(true);
    expect(await carried("mitid_hash", mitidHash(otherSub))).toEqual({ bans: 1, blocks: 0 });
  });
});

describe("the MitID uuid behind an identity (drizzle/0220)", () => {
  const uuidHash = (uuid: string) => createHmac("sha256", MITID_SECRET).update(`mitid-uuid:${uuid}`).digest("hex");
  const linksOf = async (sub: string) =>
    (
      await admin<{ uuid_hash: string }[]>`
        SELECT uuid_hash FROM mitid_uuid_links WHERE sub_hash = ${mitidHash(sub)} ORDER BY created_at, uuid_hash`
    ).map((r) => r.uuid_hash);

  it("keeps a hash of it, whatever its case, and one row however often the person verifies", async () => {
    const user = await createUser();
    const [sub, uuid] = [`link-${randomUUID()}`, randomUUID()];
    expect((await verify(user.id, sub, uuid.toUpperCase())).statusCode).toBe(201);
    expect((await verify(user.id, sub, uuid)).statusCode).toBe(201);
    expect(await linksOf(sub)).toEqual([uuidHash(uuid)]);
  });

  it("keeps both when the same sub comes with another uuid", async () => {
    const user = await createUser();
    const [sub, first, second] = [`link-${randomUUID()}`, randomUUID(), randomUUID()];
    await verify(user.id, sub, first);
    await verify(user.id, sub, second);
    expect((await linksOf(sub)).sort()).toEqual([uuidHash(first), uuidHash(second)].sort());
  });

  it("verifies the person without a usable uuid, and links nothing", async () => {
    const user = await createUser();
    const sub = `link-${randomUUID()}`;
    expect((await verify(user.id, sub, "not-a-uuid")).statusCode).toBe(201);
    expect(await linksOf(sub)).toEqual([]);
  });

  it("links nothing when the identity is refused as another account's", async () => {
    const [holder, other] = [await createUser(), await createUser()];
    const [sub, uuid] = [`link-${randomUUID()}`, randomUUID()];
    await verify(holder.id, sub, uuid);
    expect((await verify(other.id, sub, randomUUID())).statusCode).toBe(409);
    expect(await linksOf(sub)).toEqual([uuidHash(uuid)]);
  });

  it("outlives a deleted account for as long as its identity is kept, then goes with it", async () => {
    const user = await createUser();
    const [sub, uuid] = [`link-${randomUUID()}`, randomUUID()];
    await verify(user.id, sub, uuid);
    await selfDelete(user.id);
    await runPurgeExpiredDataJob();
    expect(await linksOf(sub)).toEqual([uuidHash(uuid)]);
    await forgetBinding(sub);
    expect(await linksOf(sub)).toEqual([]);
  });

  it("stays while a staff ban holds the identity", async () => {
    const user = await createUser();
    const [sub, uuid] = [`link-${randomUUID()}`, randomUUID()];
    await verify(user.id, sub, uuid);
    await admin`INSERT INTO banned_identities (kind, hash, action) VALUES ('mitid', ${mitidHash(sub)}, 'deleted')`;
    await selfDelete(user.id);
    await forgetBinding(sub);
    expect(await linksOf(sub)).toEqual([uuidHash(uuid)]);
  });
});
