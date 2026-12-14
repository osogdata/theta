import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { hashLoginCode, hashToken, loginCodeMatches, mintToken } from "../src/auth/tokens.ts";
import { resetConfig } from "../src/config.ts";
import { copiedInviteToken, inviteTokenFor, mintEmailToken, shortInviteToken } from "../src/modules/auth/tokens.ts";
import { buildServer } from "../src/server.ts";
import { createInvite } from "./auth-helpers.ts";
import { installMailOutbox, restoreMailOutbox } from "./mail-helpers.ts";
import { admin, closeFactories, createGroup, createMembership, createUser } from "./factories.ts";
import { signIn } from "./groups-factories.ts";

const K1 = `k1:${Buffer.alloc(32, 0x5a).toString("base64")}`; // = vitest.config.ts
const K2 = `k2:${Buffer.alloc(32, 0x5b).toString("base64")}`;
const CLIENT = { "x-theta-client": "theta-test/1.0" };

let app: FastifyInstance;

function useRing(keys: string, active: string): void {
  process.env.THETA_MASTER_KEYS = keys;
  process.env.THETA_ACTIVE_KEY_ID = active;
  resetConfig();
}

beforeAll(async () => {
  app = await buildServer();
  await app.ready();
});
afterEach(() => useRing(K1, "k1"));
afterAll(async () => {
  await app.close();
  await closeFactories();
});

describe("token formats", () => {
  it("mints session and email tokens under the active key id", () => {
    expect(mintToken()).toMatch(/^k1\.[A-Za-z0-9_-]{43}$/);
    expect(mintEmailToken()).toMatch(/^k1\.[a-f0-9]{64}$/);
    expect(hashToken(mintToken())).toMatch(/^k1\.[a-f0-9]{64}$/);
  });

  it("gives a token without a known key id a hash that matches nothing, not even itself", () => {
    const legacy = "a".repeat(43);
    expect(hashToken(legacy)).toMatch(/^unmatchable\./);
    expect(hashToken(legacy)).not.toBe(hashToken(legacy));
    expect(hashToken("k9.abc")).toMatch(/^unmatchable\./);
  });
});

describe("rotation", () => {
  it("keeps a k1 session signed in after k2 becomes active, and ends it when k1 leaves", async () => {
    const user = await createUser();
    const cookie = await signIn(user.id);
    const whoami = () =>
      app.inject({ method: "GET", url: "/api/v1/sessions", headers: { ...CLIENT, cookie } });

    expect((await whoami()).statusCode).toBe(200);
    useRing(`${K1},${K2}`, "k2");
    expect((await whoami()).statusCode).toBe(200);
    useRing(K2, "k2");
    expect((await whoami()).statusCode).toBe(401);
  });

  it("refuses a session row written in the pre-cutover format", async () => {
    const user = await createUser();
    const legacyToken = "b".repeat(43);
    await admin`
      INSERT INTO sessions (user_id, token_hash, expires_at)
      VALUES (${user.id}, ${"c".repeat(64)}, now() + interval '1 day')`;
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/sessions",
      headers: { ...CLIENT, cookie: `_t=${legacyToken}` },
    });
    expect(res.statusCode).toBe(401);
  });

  it("re-keys an invite whose key left the ring when an admin copies its link", async () => {
    const owner = await createUser();
    const group = await createGroup();
    await createMembership(owner.id, group.id, { role: "admin" });
    const invite = await createInvite({
      groupId: group.id,
      invitedById: owner.id,
      email: `invitee-${Date.now()}@example.test`,
    });
    expect(invite.token.startsWith("k1.")).toBe(true);

    useRing(K2, "k2");
    const cookie = await signIn(owner.id);
    const link = await app.inject({
      method: "POST",
      url: `/api/v1/invites/${invite.id}/link`,
      headers: { ...CLIENT, cookie },
    });
    expect(link.statusCode).toBe(200);
    const url = (link.json() as { data: { url: string } }).data.url;
    const fresh = inviteTokenFor(invite.id, "k2");
    expect(url).toContain(copiedInviteToken(invite.id, fresh));

    const resolved = await app.inject({ method: "GET", url: `/api/v1/invites/token/${fresh}` });
    expect(resolved.statusCode).toBe(200);
    const stale = await app.inject({ method: "GET", url: `/api/v1/invites/token/${invite.token}` });
    expect([404, 410]).toContain(stale.statusCode);
  });

  it("keeps an invite's k1 link while k1 is still in the ring", async () => {
    const owner = await createUser();
    const group = await createGroup();
    await createMembership(owner.id, group.id, { role: "admin" });
    const invite = await createInvite({
      groupId: group.id,
      invitedById: owner.id,
      email: `invitee2-${Date.now()}@example.test`,
    });

    useRing(`${K1},${K2}`, "k2");
    const cookie = await signIn(owner.id);
    const link = await app.inject({
      method: "POST",
      url: `/api/v1/invites/${invite.id}/link`,
      headers: { ...CLIENT, cookie },
    });
    expect((link.json() as { data: { url: string } }).data.url).toContain(copiedInviteToken(invite.id, invite.token));
  });
});

async function adminOf(): Promise<{ ownerId: number; cookie: string; groupId: number; slug: string }> {
  const owner = await createUser();
  const group = await createGroup();
  await createMembership(owner.id, group.id, { role: "admin" });
  return { ownerId: owner.id, cookie: await signIn(owner.id), groupId: group.id, slug: group.slug };
}

// The short form (OSO-1218): `<kid>.` + 32 base64url characters + a closing "x".
const TOKEN = /(k[0-9]+\.[\w-]{32}x)(?![\w-])/;

async function copyInviteLink(id: number, cookie: string): Promise<string> {
  const res = await app.inject({ method: "POST", url: `/api/v1/invites/${id}/link`, headers: { ...CLIENT, cookie } });
  expect(res.statusCode).toBe(200);
  return TOKEN.exec((res.json() as { data: { url: string } }).data.url)![1]!;
}

describe("copy link heals rows that no longer match their key", () => {
  it("re-keys an invite whose stored hash does not match its key id", async () => {
    const a = await adminOf();
    const invite = await createInvite({ groupId: a.groupId, invitedById: a.ownerId, email: `mismatch-${Date.now()}@example.test` });
    await admin`UPDATE invites SET token_hash = ${"k1." + "ab".repeat(32)} WHERE id = ${invite.id}`;
    const token = await copyInviteLink(invite.id, a.cookie);
    expect((await app.inject({ method: "GET", url: `/api/v1/invites/token/${token}` })).statusCode).toBe(200);
  });

  it("re-keys an invite whose hash is in the pre-cutover format (no key id)", async () => {
    const a = await adminOf();
    const invite = await createInvite({ groupId: a.groupId, invitedById: a.ownerId, email: `legacy-${Date.now()}@example.test` });
    await admin`UPDATE invites SET token_hash = ${"c".repeat(64)} WHERE id = ${invite.id}`;
    const token = await copyInviteLink(invite.id, a.cookie);
    expect((await app.inject({ method: "GET", url: `/api/v1/invites/token/${token}` })).statusCode).toBe(200);
  });

  it("resend after the key retires mails a working link", async () => {
    const a = await adminOf();
    const email = `resend-${Date.now()}@example.test`;
    const invite = await createInvite({
      groupId: a.groupId, invitedById: a.ownerId, email,
      updatedAt: new Date(Date.now() - 10 * 60_000), // past the resend cooldown
    });
    useRing(K2, "k2");
    const cookie = await signIn(a.ownerId);
    const outbox = installMailOutbox();
    try {
      const res = await app.inject({ method: "POST", url: `/api/v1/invites/${invite.id}/resend`, headers: { ...CLIENT, cookie } });
      expect(res.statusCode).toBeLessThan(300);
      const token = TOKEN.exec(outbox.to(email)[0]!.text)![1]!;
      expect(token.startsWith("k2.")).toBe(true);
      expect((await app.inject({ method: "GET", url: `/api/v1/invites/token/${token}` })).statusCode).toBe(200);
    } finally {
      restoreMailOutbox();
    }
  });

  it("an open group link copied after its key retires still works", async () => {
    const a = await adminOf();
    const created = await app.inject({ method: "POST", url: `/api/v1/groups/${a.slug}/invite-link`, headers: { ...CLIENT, cookie: a.cookie } });
    expect(created.statusCode).toBe(201);
    const linkId = (created.json() as { data: { id: number } }).data.id;
    useRing(K2, "k2");
    const cookie = await signIn(a.ownerId);
    const res = await app.inject({ method: "POST", url: `/api/v1/invite-links/${linkId}/link`, headers: { ...CLIENT, cookie } });
    expect(res.statusCode).toBe(200);
    const token = TOKEN.exec((res.json() as { data: { url: string } }).data.url)![1]!;
    expect(token.startsWith("k2.")).toBe(true);
    expect((await app.inject({ method: "GET", url: `/api/v1/invite-links/token/${token}` })).statusCode).toBe(200);
  });
});

describe("short invite links (OSO-1218)", () => {
  it("hands out a short link, and the long one already in an inbox still works", async () => {
    const a = await adminOf();
    const invite = await createInvite({ groupId: a.groupId, invitedById: a.ownerId, email: `short-${Date.now()}@example.test` });
    const short = await copyInviteLink(invite.id, a.cookie);
    expect(short).toMatch(/^k1\.[\w-]{32}x$/);
    // "Kopiér link" hands out its own token for the invitation (OSO-2228).
    expect(short).toBe(copiedInviteToken(invite.id, invite.token));
    expect(short).not.toBe(shortInviteToken(invite.id, invite.token));
    expect((await app.inject({ method: "GET", url: `/api/v1/invites/token/${short}` })).statusCode).toBe(200);
    expect((await app.inject({ method: "GET", url: `/api/v1/invites/token/${invite.token}` })).statusCode).toBe(200);
  });

  it("refuses a short link whose MAC or id was tampered with", async () => {
    const a = await adminOf();
    const invite = await createInvite({ groupId: a.groupId, invitedById: a.ownerId, email: `tamper-${Date.now()}@example.test` });
    const short = shortInviteToken(invite.id, invite.token);
    const raw = Buffer.from(short.slice(3, -1), "base64url");
    const flip = (i: number) => {
      const copy = Buffer.from(raw);
      copy[i]! ^= 1;
      return `k1.${copy.toString("base64url")}x`;
    };
    // The last byte of the MAC, and the last byte of the id (another invite's id, this invite's MAC).
    for (const bad of [flip(23), flip(7)]) {
      expect((await app.inject({ method: "GET", url: `/api/v1/invites/token/${bad}` })).statusCode).toBe(404);
    }
    // Without its closing "x" (what a linkifier would cut, OSO-1218) it is not a token.
    expect((await app.inject({ method: "GET", url: `/api/v1/invites/token/${short.slice(0, -1)}` })).statusCode).toBe(404);
    // Another kind of link's short token, for the same id, names nothing here.
    expect((await app.inject({ method: "GET", url: `/api/v1/invite-links/token/${short}` })).statusCode).toBe(404);
  });
});

describe("login codes (OSO-866) under the key ring", () => {
  it("stores a six-digit code as <kid>.HMAC, never the code", () => {
    const stored = hashLoginCode("123456");
    expect(stored).toMatch(/^k1\.[a-f0-9]{64}$/);
    expect(stored).not.toContain("123456");
    expect(hashToken("123456")).not.toBe(stored); // a code is not a token
  });

  it("matches the right code and nothing else", () => {
    const stored = hashLoginCode("123456");
    expect(loginCodeMatches("123456", stored)).toBe(true);
    expect(loginCodeMatches("123457", stored)).toBe(false);
    expect(loginCodeMatches("123456", "unmatchable.00")).toBe(false);
    expect(loginCodeMatches("123456", "k9.00")).toBe(false);
  });

  it("a code mailed before a key is activated still works after", () => {
    useRing(`${K1},${K2}`, "k1");
    const stored = hashLoginCode("654321");
    useRing(`${K1},${K2}`, "k2");
    expect(loginCodeMatches("654321", stored)).toBe(true);
    expect(hashLoginCode("654321").startsWith("k2.")).toBe(true);
  });
});
