import { createSign, generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { clearSessionCache } from "../src/auth/session-cache.ts";
import { resetConfig } from "../src/config.ts";
import { resetAuthEnv } from "../src/modules/auth/env.ts";
import { clearJwksCache } from "../src/modules/auth/jwt.ts";
import { buildServer } from "../src/server.ts";
import { admin, closeFactories, createGroup, createMembership, createUser, uniq, type SeededUser } from "./factories.ts";
import { signIn } from "./groups-factories.ts";
import { installMailOutbox, restoreMailOutbox, type MailOutbox } from "./mail-helpers.ts";

/**
 * ORGANISATIONSKONTI v1 (drizzle/0216).
 *
 * What is proved here:
 *  1. MITID ERHVERV vouches for an organisation and binds to nobody: a private
 *     login is refused there, and a business login is refused as a person's
 *     MitID.
 *  2. THE VERIFIED RULE: an organisation may write only with a verified owner
 *     AND two-step, so it is read-only before two-step and after its owner goes.
 *  3. THE RESTRICTIONS hold in the routes and, as a backstop, in the database:
 *     only ever a group's active admin, never in a direct conversation.
 *  4. THE OWNER'S TOOLS: create (activation mail to the organisation's own
 *     address), reset its two-step, hand it over; a signatory takes it over.
 *  5. A GROUP ADMIN asks an organisation in, it accepts, and the group shows
 *     "Drevet af" it.
 */

const CLIENT = "theta-test/1.0";
const DOMAIN = "theta-organisations.criipto.id";
const CLIENT_ID = "urn:theta:test";
const MITID_SECRET = "test-mitid-secret-organisations";
const KID = "organisations-key";
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const JWKS = {
  keys: [{ ...(publicKey.export({ format: "jwk" }) as Record<string, unknown>), kid: KID, use: "sig", alg: "RS256" }],
};
const b64 = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString("base64url");

function idToken(claims: Record<string, unknown>): string {
  const head = b64({ alg: "RS256", typ: "JWT", kid: KID });
  const now = Math.floor(Date.now() / 1000);
  const body = b64({ iss: `https://${DOMAIN}`, aud: CLIENT_ID, exp: now + 300, iat: now, ...claims });
  const signer = createSign("RSA-SHA256");
  signer.update(`${head}.${body}`);
  signer.end();
  return `${head}.${body}.${signer.sign(privateKey).toString("base64url")}`;
}

/** A fresh eight-digit CVR number, so suites and reruns never collide. */
const cvrNumber = (): string => String(10_000_000 + (randomBytes(4).readUInt32BE() % 89_999_999));

const business = (cvr: string, role: "employee" | "signatory", name = "Testforeningen") =>
  idToken({
    sub: `{${randomUUID()}}`,
    cvrNumberIdentifier: cvr,
    "2.5.4.10": name,
    ...(role === "employee" ? { employee: "true" } : { companySignatory: "true" }),
  });

let app: FastifyInstance;
let outbox: MailOutbox;
let realFetch: typeof fetch;
type Res = Awaited<ReturnType<FastifyInstance["inject"]>>;

function call(method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", url: string, cookie?: string, payload?: unknown): Promise<Res> {
  const headers: Record<string, string> = { "x-theta-client": CLIENT };
  if (cookie) headers.cookie = cookie;
  if (method !== "GET") headers["idempotency-key"] = randomBytes(16).toString("hex");
  if (payload !== undefined) headers["content-type"] = "application/json";
  return app.inject({
    method,
    url: `/api/v1${url}`,
    headers,
    ...(payload === undefined ? {} : { payload: payload as object }),
  });
}

const dataOf = <T>(res: Res): T => res.json<{ data: T }>().data;
const codeOf = (res: Res) => res.json<{ error?: { code?: string } }>().error?.code;

/** A verified person (MitID), signed in, optionally granted `organisations`. */
async function person(opts: { granted?: boolean; name?: string } = {}): Promise<SeededUser & { cookie: string }> {
  const user = await createUser({ name: opts.name ?? "Org Ejer" });
  await admin`
    INSERT INTO user_profiles (user_id, verified_at, mitid_cpr_hash)
    VALUES (${user.id}, now(), ${uniq("hash")})
    ON CONFLICT (user_id) DO UPDATE SET verified_at = now(), mitid_cpr_hash = EXCLUDED.mitid_cpr_hash`;
  if (opts.granted !== false) {
    await admin`INSERT INTO user_features (user_id, feature, enabled) VALUES (${user.id}, 'organisations', true)`;
  }
  return { ...user, cookie: await signIn(user.id) };
}

/** Through the routes: an Erhverv login, then the account. Answers the org's ids. */
async function createOrganisation(owner: { cookie: string }, cvr = cvrNumber()) {
  const login = await call("POST", "/organisations/erhverv", owner.cookie, { idToken: business(cvr, "employee") });
  expect(login.statusCode, login.body).toBe(201);
  const { claim } = dataOf<{ claim: string }>(login);
  const email = `${uniq("org")}@example.test`;
  const created = await call("POST", "/organisations", owner.cookie, { claim, name: "Testforeningen", email });
  expect(created.statusCode, created.body).toBe(201);
  const org = dataOf<{ id: number; account: { id: number } }>(created);
  return { id: org.id, userId: org.account.id, email, cvr };
}

/** The organisation as if it had answered its activation mail and set two-step up. */
async function activate(userId: number, opts: { twoStep?: boolean } = {}): Promise<string> {
  await admin`UPDATE users SET active = true, password_hash = 'x', password_algorithm = 'argon2id' WHERE id = ${userId}`;
  if (opts.twoStep !== false) {
    await admin`
      INSERT INTO two_step_factors (user_id, kind, name, secret_ciphertext)
      VALUES (${userId}, 'totp', 'App', 'local:v1:unused')`;
  }
  const cookie = await signIn(userId);
  // A two-step account's fresh session is pending; this one passed it.
  await admin`UPDATE sessions SET two_step_at = now() WHERE user_id = ${userId}`;
  clearSessionCache();
  return cookie;
}

const verified = async (userId: number) =>
  (await admin<{ v: boolean }[]>`SELECT app_organisation_verified(${userId}) AS v`)[0]!.v;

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
});

beforeEach(() => outbox.clear());

afterAll(async () => {
  globalThis.fetch = realFetch;
  for (const key of ["IDURA_DOMAIN", "IDURA_CLIENT_ID", "IDURA_CPR_HMAC_SECRET"]) delete process.env[key];
  resetConfig();
  resetAuthEnv();
  restoreMailOutbox();
  await app.close();
  await closeFactories();
});

describe("MitID Erhverv", () => {
  it("refuses a private login, and anybody not granted or not verified", async () => {
    const owner = await person();
    const priv = await call("POST", "/organisations/erhverv", owner.cookie, { idToken: idToken({ sub: randomUUID() }) });
    expect(priv.statusCode).toBe(422);

    const ungranted = await person({ granted: false });
    const refused = await call("POST", "/organisations/erhverv", ungranted.cookie, {
      idToken: business(cvrNumber(), "employee"),
    });
    expect(refused.statusCode).toBe(403);

    const unverified = await createUser({ name: "Ikke Verificeret" });
    await admin`INSERT INTO user_features (user_id, feature, enabled) VALUES (${unverified.id}, 'organisations', true)`;
    const notVerified = await call("POST", "/organisations/erhverv", await signIn(unverified.id), {
      idToken: business(cvrNumber(), "employee"),
    });
    expect(notVerified.statusCode).toBe(403);
  });

  it("is refused as a person's own MitID", async () => {
    const member = await createUser({ name: "Privat Person" });
    // A real Erhverv token states the business level: the business sentence, not the level check's generic one.
    const res = await call("POST", "/me/identity-verification", await signIn(member.id), {
      idToken: idToken({
        sub: `{${randomUUID()}}`,
        cvrNumberIdentifier: cvrNumber(),
        companySignatory: "true",
        authenticationtype: "urn:grn:authn:dk:mitid:business",
      }),
    });
    expect(res.statusCode).toBe(422);
    expect(res.json<{ error: { message: string } }>().error.message).toBe("Brug dit private MitID her, ikke MitID Erhverv.");
    const [profile] = await admin<{ verified_at: Date | null }[]>`
      SELECT verified_at FROM user_profiles WHERE user_id = ${member.id}`;
    expect(profile?.verified_at ?? null).toBeNull();
  });

  it("creates an inactive account with no password and mails its own address", async () => {
    const owner = await person();
    const org = await createOrganisation(owner);
    const [row] = await admin<{ active: boolean; password_hash: string | null; is_organisation: boolean; first_name: string }[]>`
      SELECT active, password_hash, is_organisation, first_name FROM users WHERE id = ${org.userId}`;
    expect(row).toMatchObject({ active: false, password_hash: null, is_organisation: true, first_name: "Testforeningen" });
    const [o] = await admin<{ owner_id: string; cvr: string; method: string; erhverv_role: string }[]>`
      SELECT owner_id, cvr, method, erhverv_role FROM organisations WHERE id = ${org.id}`;
    expect(o).toMatchObject({ owner_id: String(owner.id), cvr: org.cvr, method: "mitid_erhverv", erhverv_role: "employee" });
    expect(outbox.to(org.email)).toHaveLength(1);

    // One open organisation per CVR.
    const login = await call("POST", "/organisations/erhverv", owner.cookie, { idToken: business(org.cvr, "employee") });
    expect(dataOf<{ existing: { id: number; canTakeOver: boolean } }>(login).existing).toMatchObject({
      id: org.id,
      canTakeOver: false,
    });
    const again = await call("POST", "/organisations", owner.cookie, {
      claim: dataOf<{ claim: string }>(login).claim,
      name: "Igen",
      email: `${uniq("org")}@example.test`,
    });
    expect(again.statusCode).toBe(409);
  });

  it("says so when the address is the owner's own", async () => {
    const owner = await person();
    const login = await call("POST", "/organisations/erhverv", owner.cookie, { idToken: business(cvrNumber(), "employee") });
    const res = await call("POST", "/organisations", owner.cookie, {
      claim: dataOf<{ claim: string }>(login).claim,
      name: "Min egen",
      email: owner.email,
    });
    expect(res.statusCode).toBe(409);
    expect(res.json<{ error: { message: string } }>().error.message).toContain("din egen kontos adresse");
  });

  it("refuses somebody else's claim", async () => {
    const owner = await person();
    const other = await person();
    const login = await call("POST", "/organisations/erhverv", owner.cookie, { idToken: business(cvrNumber(), "employee") });
    const res = await call("POST", "/organisations", other.cookie, {
      claim: dataOf<{ claim: string }>(login).claim,
      name: "Stjålet",
      email: `${uniq("org")}@example.test`,
    });
    expect(res.statusCode).toBe(422);
  });
});

describe("the verified rule", () => {
  it("needs two-step and a verified owner who is still here", async () => {
    const owner = await person();
    const org = await createOrganisation(owner);
    await activate(org.userId, { twoStep: false });
    expect(await verified(org.userId)).toBe(false);

    await admin`
      INSERT INTO two_step_factors (user_id, kind, name, secret_ciphertext)
      VALUES (${org.userId}, 'totp', 'App', 'local:v1:unused')`;
    expect(await verified(org.userId)).toBe(true);

    await admin`UPDATE users SET suspended_at = now(), suspended_till = now() + interval '7 days' WHERE id = ${owner.id}`;
    expect(await verified(org.userId)).toBe(false);
    await admin`UPDATE users SET suspended_at = NULL, suspended_till = NULL WHERE id = ${owner.id}`;

    await admin`UPDATE user_profiles SET verified_at = NULL WHERE user_id = ${owner.id}`;
    expect(await verified(org.userId)).toBe(false);
  });

  it("is what Me says, and an organisation cannot turn two-step off", async () => {
    const owner = await person();
    const org = await createOrganisation(owner);
    const cookie = await activate(org.userId);
    const me = dataOf<{ organisation: { needsTwoStep: boolean; ownerActive: boolean; cvr: string } }>(
      await call("GET", "/me", cookie),
    );
    expect(me.organisation).toMatchObject({ needsTwoStep: false, ownerActive: true, cvr: org.cvr });

    const off = await call("DELETE", "/me/two-step", cookie);
    expect(off.statusCode).toBe(403);
    expect((await admin`SELECT 1 FROM two_step_factors WHERE user_id = ${org.userId}`).length).toBe(1);
  });
});

describe("the restrictions", () => {
  it("only ever a group's active admin", async () => {
    const owner = await person();
    const org = await createOrganisation(owner);
    const cookie = await activate(org.userId);
    const group = await createGroup({ privacyLevel: "public_group" });

    const join = await call("PUT", `/groups/${group.id}/membership`, cookie, {});
    expect(join.statusCode).toBe(403);

    await expect(createMembership(org.userId, group.id, { role: "member" })).rejects.toThrow(/active admin/);
    await createMembership(org.userId, group.id, { role: "admin" });
    await expect(admin`UPDATE memberships SET role = 'member' WHERE user_id = ${org.userId}`).rejects.toThrow(/active admin/);
    // Removed is fine.
    await admin`UPDATE memberships SET status = 'expelled' WHERE user_id = ${org.userId}`;
  });

  it("no direct conversation, either way", async () => {
    const owner = await person();
    const org = await createOrganisation(owner);
    const cookie = await activate(org.userId);
    const group = await createGroup({ privacyLevel: "public_group" });
    await createMembership(owner.id, group.id, { role: "admin" });
    await createMembership(org.userId, group.id, { role: "admin" });

    const toOrg = dataOf<{ canMessage: boolean }>(await call("GET", `/users/${org.userId}/messaging`, owner.cookie));
    expect(toOrg.canMessage).toBe(false);
    const fromOrg = dataOf<{ canMessage: boolean }>(await call("GET", `/users/${owner.id}/messaging`, cookie));
    expect(fromOrg.canMessage).toBe(false);

    // Not even a named one with nobody in it, or one to itself: neither has a recipient to refuse.
    const named = await call("POST", "/conversations", cookie, { recipientUserIds: [], name: "Kun os" });
    expect(named.statusCode).toBe(403);
    const toSelf = await call("POST", "/conversations", cookie, { recipientUserIds: [org.userId], bodyMarkdown: "Note" });
    expect(toSelf.statusCode).toBe(403);

    const [conv] = await admin<{ id: string }[]>`INSERT INTO conversations DEFAULT VALUES RETURNING id`;
    await expect(
      admin`INSERT INTO conversation_participants (conversation_id, user_id) VALUES (${conv!.id}, ${org.userId})`,
    ).rejects.toThrow(/direct conversation/);
  });
});

describe("a group asks an organisation in", () => {
  it("invite, accept, and the group shows Drevet af", async () => {
    const owner = await person();
    const org = await createOrganisation(owner);
    const orgCookie = await activate(org.userId);
    const groupAdmin = await person({ granted: false });
    const group = await createGroup({ privacyLevel: "public_group" });
    await createMembership(groupAdmin.id, group.id, { role: "admin" });

    const found = dataOf<{ id: number }[]>(await call("GET", "/organisations?q=Testforen", groupAdmin.cookie));
    expect(found.map((o) => o.id)).toContain(org.userId);

    const invite = await call("POST", `/groups/${group.id}/organisation-invites`, groupAdmin.cookie, {
      organisationUserId: org.userId,
    });
    expect(invite.statusCode, invite.body).toBe(201);

    const mine = dataOf<{ id: number; group: { id: number } }[]>(await call("GET", "/me/organisation-invites", orgCookie));
    expect(mine).toHaveLength(1);
    const accept = await call("POST", `/me/organisation-invites/${mine[0]!.id}/accept`, orgCookie);
    expect(accept.statusCode, accept.body).toBe(204);

    const [m] = await admin<{ role: string; status: string }[]>`
      SELECT role, status FROM memberships WHERE user_id = ${org.userId} AND group_id = ${group.id}`;
    expect(m).toMatchObject({ role: "admin", status: "active" });
    const shown = dataOf<{ runBy: { id: number; name: string }[] }>(await call("GET", `/groups/${group.id}`, groupAdmin.cookie));
    expect(shown.runBy).toEqual([{ id: org.userId, name: "Testforeningen" }]);

    // Already its admin: nothing to ask.
    const again = await call("POST", `/groups/${group.id}/organisation-invites`, groupAdmin.cookie, {
      organisationUserId: org.userId,
    });
    expect(again.statusCode).toBe(409);

    // A person is not an organisation to invite.
    const wrong = await call("POST", `/groups/${group.id}/organisation-invites`, groupAdmin.cookie, {
      organisationUserId: owner.id,
    });
    expect(wrong.statusCode).toBe(422);
  });
});

describe("the owner's tools", () => {
  it("resets the organisation's two-step and signs it out", async () => {
    const owner = await person();
    const org = await createOrganisation(owner);
    await activate(org.userId);
    const stranger = await person();
    expect((await call("POST", `/organisations/${org.id}/two-step-reset`, stranger.cookie)).statusCode).toBe(404);

    const res = await call("POST", `/organisations/${org.id}/two-step-reset`, owner.cookie);
    expect(res.statusCode, res.body).toBe(200);
    expect(dataOf<{ hasTwoStep: boolean; verified: boolean }>(res)).toMatchObject({ hasTwoStep: false, verified: false });
    expect((await admin`SELECT 1 FROM two_step_factors WHERE user_id = ${org.userId}`).length).toBe(0);
    expect((await admin`SELECT 1 FROM sessions WHERE user_id = ${org.userId} AND revoked_at IS NULL`).length).toBe(0);
  });

  it("hands the organisation over to a verified person who accepts", async () => {
    const owner = await person();
    const org = await createOrganisation(owner);
    const next = await person({ granted: false });
    const offer = await call("PUT", `/organisations/${org.id}/owner-offer`, owner.cookie, { userId: next.id });
    expect(offer.statusCode, offer.body).toBe(200);
    const listed = dataOf<{ organisations: { id: number }[] }>(await call("GET", "/me/organisations", next.cookie));
    expect(listed.organisations.map((o) => o.id)).toContain(org.id);
    const accept = await call("POST", `/organisations/${org.id}/owner-offer/accept`, next.cookie);
    expect(accept.statusCode, accept.body).toBe(200);
    const [o] = await admin<{ owner_id: string; pending_owner_id: string | null }[]>`
      SELECT owner_id, pending_owner_id FROM organisations WHERE id = ${org.id}`;
    expect(o).toEqual({ owner_id: String(next.id), pending_owner_id: null });
  });

  it("a signatory takes it over; an employee cannot", async () => {
    const owner = await person();
    const org = await createOrganisation(owner);
    const signatory = await person();

    const asEmployee = await call("POST", "/organisations/erhverv", signatory.cookie, { idToken: business(org.cvr, "employee") });
    const employeeClaim = dataOf<{ claim: string; existing: { canTakeOver: boolean } }>(asEmployee);
    expect(employeeClaim.existing.canTakeOver).toBe(false);
    const refused = await call("POST", `/organisations/${org.id}/takeover`, signatory.cookie, { claim: employeeClaim.claim });
    expect(refused.statusCode).toBe(403);

    const asSignatory = await call("POST", "/organisations/erhverv", signatory.cookie, { idToken: business(org.cvr, "signatory") });
    const claim = dataOf<{ claim: string; existing: { canTakeOver: boolean } }>(asSignatory);
    expect(claim.existing.canTakeOver).toBe(true);
    const taken = await call("POST", `/organisations/${org.id}/takeover`, signatory.cookie, { claim: claim.claim });
    expect(taken.statusCode, taken.body).toBe(200);
    const [o] = await admin<{ owner_id: string; erhverv_role: string }[]>`
      SELECT owner_id, erhverv_role FROM organisations WHERE id = ${org.id}`;
    expect(o).toEqual({ owner_id: String(signatory.id), erhverv_role: "signatory" });
    expect(codeOf(refused)).toBe("forbidden");
  });

  it("a signatory takes over a staff-made organisation with a CVR", async () => {
    // As `POST /admin/organisations` makes it: method theta, no Erhverv role, a CVR.
    const owner = await person();
    const cvr = cvrNumber();
    const account = await createUser({ name: "Klubben" });
    await admin`UPDATE users SET is_organisation = true WHERE id = ${account.id}`;
    const [made] = await admin<{ id: string }[]>`
      INSERT INTO organisations (user_id, official_name, cvr, method, owner_id, verified_by_id, verified_at)
      VALUES (${account.id}, 'Klubben', ${cvr}, 'theta', ${owner.id}, ${owner.id}, now())
      RETURNING id`;
    const orgId = Number(made!.id);
    const signatory = await person();
    const login = await call("POST", "/organisations/erhverv", signatory.cookie, { idToken: business(cvr, "signatory") });
    const claim = dataOf<{ claim: string }>(login).claim;
    const taken = await call("POST", `/organisations/${orgId}/takeover`, signatory.cookie, { claim });
    expect(taken.statusCode, taken.body).toBe(200);
    const [o] = await admin<{ method: string; owner_id: string }[]>`SELECT method, owner_id FROM organisations WHERE id = ${orgId}`;
    expect(o).toEqual({ method: "mitid_erhverv", owner_id: String(signatory.id) });
  });
});

describe("a ban holds", () => {
  it("a leftover invitation does not lift it, and a banned organisation cannot be asked again", async () => {
    const owner = await person();
    const org = await createOrganisation(owner);
    const orgCookie = await activate(org.userId);
    const groupAdmin = await person({ granted: false });
    const group = await createGroup({ privacyLevel: "public_group" });
    await createMembership(groupAdmin.id, group.id, { role: "admin" });

    const invite = await call("POST", `/groups/${group.id}/organisation-invites`, groupAdmin.cookie, {
      organisationUserId: org.userId,
    });
    expect(invite.statusCode, invite.body).toBe(201);
    await createMembership(org.userId, group.id, { status: "banned", role: "member" });

    const accept = await call("POST", `/me/organisation-invites/${dataOf<{ id: number }>(invite).id}/accept`, orgCookie);
    expect(accept.statusCode).toBe(403);
    const [m] = await admin<{ status: string }[]>`
      SELECT status FROM memberships WHERE user_id = ${org.userId} AND group_id = ${group.id}`;
    expect(m!.status).toBe("banned");

    const again = await call("POST", `/groups/${group.id}/organisation-invites`, groupAdmin.cookie, {
      organisationUserId: org.userId,
    });
    expect(again.statusCode).toBe(409);
  });
});

/**
 * SOMEBODY ELSE'S MITID ERHVERV (drizzle/0220): the would-be owner makes a
 * link, whoever holds MitID Erhverv opens it signed out, logs in and gives
 * access, and the owner creates the account from the confirmed request.
 */
describe("a link for somebody else's MitID Erhverv", () => {
  type Req = {
    id: number;
    url?: string;
    confirmed: { claim: string; cvr: string; officialName: string; existing: { canTakeOver: boolean } | null } | null;
  };
  const tokenOf = (url: string) => url.slice(url.lastIndexOf("/") + 1);
  const requestsOf = async (cookie: string) => dataOf<{ requests: Req[] }>(await call("GET", "/me/organisations", cookie)).requests;

  async function makeLink(owner: { cookie: string }) {
    const made = await call("POST", "/organisations/erhverv-requests", owner.cookie);
    expect(made.statusCode, made.body).toBe(201);
    const req = dataOf<Req>(made);
    expect(req.url).toContain("/organisationsbekraeftelse/");
    return { id: req.id, token: tokenOf(req.url!) };
  }

  /** Signed out, on the request's page: log in with MitID Erhverv and press "Giv adgang". */
  async function giveAccess(token: string, idTok: string) {
    const login = await call("POST", `/organisation-erhverv-requests/token/${token}/erhverv`, undefined, { idToken: idTok });
    expect(login.statusCode, login.body).toBe(200);
    const { confirmation } = dataOf<{ confirmation: string }>(login);
    const given = await call("POST", `/organisation-erhverv-requests/token/${token}/confirm`, undefined, { confirmation });
    expect(given.statusCode, given.body).toBe(204);
    return dataOf<{ existing: { canTakeOver: boolean } | null }>(login);
  }

  it("shows who asks, signed out; the owner creates the account and the request is spent", async () => {
    const owner = await person({ name: "Kirsten Formand" });
    const link = await makeLink(owner);

    const page = await call("GET", `/organisation-erhverv-requests/token/${link.token}`);
    expect(page.statusCode, page.body).toBe(200);
    expect(dataOf<{ requester: { id: number; name: string } }>(page).requester.id).toBe(owner.id);

    const [before] = await requestsOf(owner.cookie);
    expect(before).toMatchObject({ id: link.id, confirmed: null });
    expect(before!.url).toBeUndefined();

    const cvr = cvrNumber();
    await giveAccess(link.token, business(cvr, "employee", "Kassererforeningen"));
    // Answered: the link is done.
    expect((await call("GET", `/organisation-erhverv-requests/token/${link.token}`)).statusCode).toBe(410);

    const [after] = await requestsOf(owner.cookie);
    expect(after!.confirmed).toMatchObject({ cvr, officialName: "Kassererforeningen", existing: null });

    const email = `${uniq("org")}@example.test`;
    const created = await call("POST", "/organisations", owner.cookie, { claim: after!.confirmed!.claim, name: "Kasserer", email });
    expect(created.statusCode, created.body).toBe(201);
    const [o] = await admin<{ owner_id: string; cvr: string; erhverv_role: string }[]>`
      SELECT owner_id, cvr, erhverv_role FROM organisations WHERE id = ${dataOf<{ id: number }>(created).id}`;
    expect(o).toEqual({ owner_id: String(owner.id), cvr, erhverv_role: "employee" });
    expect(outbox.to(email)).toHaveLength(1);

    // Spent: gone from the list, and its claim does not make a second account.
    expect(await requestsOf(owner.cookie)).toEqual([]);
    const again = await call("POST", "/organisations", owner.cookie, {
      claim: after!.confirmed!.claim,
      name: "Igen",
      email: `${uniq("org")}@example.test`,
    });
    expect(again.statusCode).toBe(422);
  });

  it("a confirmation is for its own request, and somebody else cannot redeem the owner's claim", async () => {
    const owner = await person();
    const a = await makeLink(owner);
    const b = await makeLink(owner);
    const login = await call("POST", `/organisation-erhverv-requests/token/${a.token}/erhverv`, undefined, {
      idToken: business(cvrNumber(), "employee"),
    });
    const { confirmation } = dataOf<{ confirmation: string }>(login);
    const wrong = await call("POST", `/organisation-erhverv-requests/token/${b.token}/confirm`, undefined, { confirmation });
    expect(wrong.statusCode).toBe(422);
    // Nor is a holder's confirmation a claim anybody may create with.
    const stranger = await person();
    const asClaim = await call("POST", "/organisations", stranger.cookie, {
      claim: confirmation,
      name: "Fremmed",
      email: `${uniq("org")}@example.test`,
    });
    expect(asClaim.statusCode).toBe(422);

    await call("POST", `/organisation-erhverv-requests/token/${a.token}/confirm`, undefined, { confirmation });
    const [confirmed] = (await requestsOf(owner.cookie)).filter((r) => r.id === a.id);
    const stolen = await call("POST", "/organisations", stranger.cookie, {
      claim: confirmed!.confirmed!.claim,
      name: "Fremmed",
      email: `${uniq("org")}@example.test`,
    });
    expect(stolen.statusCode).toBe(422);
  });

  it("a private login is refused on the request's page", async () => {
    const owner = await person();
    const link = await makeLink(owner);
    const res = await call("POST", `/organisation-erhverv-requests/token/${link.token}/erhverv`, undefined, {
      idToken: idToken({ sub: randomUUID() }),
    });
    expect(res.statusCode).toBe(422);
  });

  it("a withdrawn link, a replaced link, and a requester who lost the grant are gone", async () => {
    const owner = await person();
    const link = await makeLink(owner);
    const renewed = await call("POST", `/organisations/erhverv-requests/${link.id}/link`, owner.cookie);
    expect(renewed.statusCode, renewed.body).toBe(200);
    const fresh = tokenOf(dataOf<Req>(renewed).url!);
    expect((await call("GET", `/organisation-erhverv-requests/token/${link.token}`)).statusCode).toBe(410);
    expect((await call("GET", `/organisation-erhverv-requests/token/${fresh}`)).statusCode).toBe(200);

    expect((await call("DELETE", `/organisations/erhverv-requests/${link.id}`, owner.cookie)).statusCode).toBe(204);
    expect((await call("GET", `/organisation-erhverv-requests/token/${fresh}`)).statusCode).toBe(410);

    const other = await makeLink(owner);
    await admin`DELETE FROM user_features WHERE user_id = ${owner.id} AND feature = 'organisations'`;
    expect((await call("GET", `/organisation-erhverv-requests/token/${other.token}`)).statusCode).toBe(410);
  });

  it("only a verified person granted organisations makes a link, at most five open", async () => {
    const ungranted = await person({ granted: false });
    expect((await call("POST", "/organisations/erhverv-requests", ungranted.cookie)).statusCode).toBe(403);
    const owner = await person();
    for (let i = 0; i < 5; i++) await makeLink(owner);
    const sixth = await call("POST", "/organisations/erhverv-requests", owner.cookie);
    expect(sixth.statusCode).toBe(409);
  });

  it("a signatory's access lets the requester take an existing account over; an employee's is no use", async () => {
    const first = await person();
    const org = await createOrganisation(first);
    const owner = await person();

    const asEmployee = await makeLink(owner);
    const employee = await giveAccess(asEmployee.token, business(org.cvr, "employee"));
    expect(employee.existing).toEqual({ name: expect.any(String), canTakeOver: false });

    const asSignatory = await makeLink(owner);
    const signatory = await giveAccess(asSignatory.token, business(org.cvr, "signatory"));
    expect(signatory.existing?.canTakeOver).toBe(true);

    const [req] = (await requestsOf(owner.cookie)).filter((r) => r.id === asSignatory.id);
    expect(req!.confirmed!.existing?.canTakeOver).toBe(true);
    const taken = await call("POST", `/organisations/${org.id}/takeover`, owner.cookie, { claim: req!.confirmed!.claim });
    expect(taken.statusCode, taken.body).toBe(200);
    const [o] = await admin<{ owner_id: string }[]>`SELECT owner_id FROM organisations WHERE id = ${org.id}`;
    expect(o).toEqual({ owner_id: String(owner.id) });
  });
});
