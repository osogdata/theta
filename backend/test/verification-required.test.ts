import { createSign, generateKeyPairSync, type JsonWebKey } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { resetAuthRateLimits } from "../src/auth/rate-limit.ts";
import { config, resetConfig } from "../src/config.ts";
import { clearJwksCache } from "../src/modules/auth/jwt.ts";
import { copiedInviteToken } from "../src/modules/auth/tokens.ts";
import { runCompleteHeldJob } from "../src/modules/notifications/held-sweep.ts";
import { runVerificationAnnouncementJob } from "../src/modules/notifications/verification-announcement.ts";
import { runOperatorDigestJob } from "../src/modules/notifications/operator-digest.ts";
import { verificationPolicy } from "../src/modules/verification/policy.ts";
import { QUEUES } from "../src/modules/notifications/queue.ts";
import { completeHeld } from "../src/routes/v1/verification-completion.ts";
import { cprHash, looksLikeCpr, normaliseCpr } from "../src/routes/v1/identity-verification.ts";
import { authRepo, groupsRepo, identityVerificationRepo, withData, type DataContext } from "../src/data/index.ts";
import { HELD_MAX_ATTEMPTS, HeldBackError } from "../src/data/identity-verification.ts";
import { buildServer } from "../src/server.ts";
import { createInvite } from "./auth-helpers.ts";
import {
  admin,
  closeFactories,
  createGroup,
  createMembership,
  createPost,
  createUser,
  uniq,
} from "./factories.ts";
import { api, signIn } from "./groups-factories.ts";
import { installMailOutbox, restoreMailOutbox, type MailOutbox } from "./mail-helpers.ts";

/**
 * MANDATORY VERIFICATION — OSO-1577.
 *
 * What these pin:
 *   - the one date: unset changes nothing, a future date announces, a reached
 *     one makes an unverified account read-only;
 *   - the write gate is DENY BY DEFAULT: every write route is refused for an
 *     unverified account unless it is on the list in this file;
 *   - "Verificeret af Theta": admins only, a CPR number stored as an HMAC and
 *     backing one account, a note instead of a number, revocable;
 *   - the request for the meeting: consent, one open per account, the
 *     operator is mailed;
 *   - a join asked for while unverified is KEPT and runs through the ordinary
 *     path on verification, by either route (a grant, MitID);
 *   - the announcement mail goes once per date.
 */

const PAST = "2020-01-01";
const FUTURE = "2999-01-01";
const CPR_SECRET = "test-verification-cpr-secret";

const DOMAIN = "theta-test.criipto.id";
const CLIENT_ID = "urn:theta:test";
const KID = "test-key-1";
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const JWKS = {
  keys: [{ ...(publicKey.export({ format: "jwk" }) as JsonWebKey), kid: KID, use: "sig", alg: "RS256" }],
};

function idToken(sub: string): string {
  const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const head = b64({ alg: "RS256", typ: "JWT", kid: KID });
  const body = b64({ iss: `https://${DOMAIN}`, aud: CLIENT_ID, authenticationtype: "urn:grn:authn:dk:mitid:substantial", sub, birthdate: "1980-01-01", exp: now + 300, iat: now });
  const signer = createSign("RSA-SHA256");
  signer.update(`${head}.${body}`);
  signer.end();
  return `${head}.${body}.${signer.sign(privateKey).toString("base64url")}`;
}

let app: FastifyInstance;
let outbox: MailOutbox;
let realFetch: typeof fetch;

/** Set (or clear) the ONE setting, as an operator would. */
function requiredFrom(date: string | null): void {
  if (date == null) delete process.env.THETA_VERIFICATION_REQUIRED_FROM;
  else process.env.THETA_VERIFICATION_REQUIRED_FROM = date;
  resetConfig();
}

/** A MitID-verified account, written the way the binding writes it. */
async function verify(userId: number): Promise<void> {
  await admin`
    INSERT INTO user_profiles (user_id, verified_at) VALUES (${userId}, now())
    ON CONFLICT (user_id) DO UPDATE SET verified_at = now()`;
}

async function person(opts: { verified?: boolean; admin?: boolean; name?: string } = {}) {
  const user = await createUser({ name: opts.name ?? "Ada Lovelace", admin: opts.admin ?? false });
  if (opts.verified) await verify(user.id);
  return { ...user, cookie: await signIn(user.id) };
}

const call = (
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  url: string,
  cookie?: string,
  payload?: unknown,
) => api(app as never, { method, url: `/api/v1${url}`, cookie, payload });

const code = (res: { body: string; json: <T>() => T }) =>
  res.body === "" ? undefined : res.json<{ error?: { code?: string } }>().error?.code;

const membership = async (groupId: number, userId: number) =>
  (
    await admin<{ status: string }[]>`
      SELECT status FROM memberships WHERE group_id = ${groupId} AND user_id = ${userId}`
  )[0]?.status ?? null;

const heldJoins = async (userId: number) =>
  admin<{ group_id: string; kind: string }[]>`
    SELECT group_id, kind FROM held_joins WHERE user_id = ${userId} ORDER BY id`;

beforeAll(async () => {
  process.env.IDURA_DOMAIN = DOMAIN;
  process.env.IDURA_CLIENT_ID = CLIENT_ID;
  process.env.IDURA_CPR_HMAC_SECRET = "test-mitid-secret";
  process.env.THETA_VERIFICATION_CPR_HMAC_SECRET = CPR_SECRET;
  process.env.THETA_EMAILS_ENABLED = "1";
  process.env.THETA_FEEDBACK_NOTIFY_TO = "drift@theta.test";
  resetConfig();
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

afterAll(async () => {
  globalThis.fetch = realFetch;
  for (const key of [
    "IDURA_DOMAIN",
    "IDURA_CLIENT_ID",
    "IDURA_CPR_HMAC_SECRET",
    "THETA_VERIFICATION_CPR_HMAC_SECRET",
    "THETA_VERIFICATION_REQUIRED_FROM",
    "THETA_EMAILS_ENABLED",
    "THETA_FEEDBACK_NOTIFY_TO",
  ]) {
    delete process.env[key];
  }
  resetConfig();
  restoreMailOutbox();
  await app?.close();
  await closeFactories();
});

beforeEach(() => {
  requiredFrom(null);
  outbox.clear();
  resetAuthRateLimits();
});

describe("the one date", () => {
  it("is off when unset, announced when in the future, enforced once reached", () => {
    requiredFrom(null);
    expect(verificationPolicy()).toEqual({ requiredFrom: null, enforced: false });
    requiredFrom(FUTURE);
    expect(verificationPolicy()).toEqual({ requiredFrom: FUTURE, enforced: false });
    requiredFrom(PAST);
    expect(verificationPolicy()).toEqual({ requiredFrom: PAST, enforced: true });
  });

  it("starts at midnight in Denmark, summer and winter", () => {
    requiredFrom("2027-01-15");
    expect(config().verificationRequired?.from.toISOString()).toBe("2027-01-14T23:00:00.000Z");
    expect(verificationPolicy(Date.parse("2027-01-14T22:59:59Z")).enforced).toBe(false);
    expect(verificationPolicy(Date.parse("2027-01-14T23:00:00Z")).enforced).toBe(true);
    requiredFrom("2027-07-01");
    expect(config().verificationRequired?.from.toISOString()).toBe("2027-06-30T22:00:00.000Z");
  });

  it("refuses to boot on anything that is not a date, rather than reading it as off", () => {
    for (const bad of ["snart", "2027-13-01", "2027-02-30", "15-01-2027"]) {
      requiredFrom(bad);
      expect(() => config()).toThrow(/THETA_VERIFICATION_REQUIRED_FROM/);
    }
  });

  it("is on GET /meta and on Me, with the person's own standing", async () => {
    requiredFrom(FUTURE);
    const meta = await call("GET", "/meta");
    expect(meta.json<{ data: { verification: unknown } }>().data.verification).toEqual({
      requiredFrom: FUTURE,
      enforced: false,
    });

    const lurker = await person();
    const member = await person({ verified: true });
    const me = async (cookie: string) =>
      (await call("GET", "/me", cookie)).json<{ data: { verification: unknown } }>().data.verification;
    expect(await me(lurker.cookie)).toEqual({
      isVerified: false,
      method: null,
      requiredFrom: FUTURE,
      enforced: false,
    });
    expect(await me(member.cookie)).toEqual({
      isVerified: true,
      method: "mitid",
      requiredFrom: FUTURE,
      enforced: false,
    });
  });
});

describe("the write gate", () => {
  /**
   * EVERY WRITE AN UNVERIFIED ACCOUNT MAY STILL MAKE. A route that is not on
   * this list and is not a GET is refused for it once the date is reached.
   * Adding a write route changes nothing here, and it is closed; opening one
   * means adding it to this list as well as declaring `unverified: "allowed"`.
   */
  const OPEN_TO_UNVERIFIED = [
    // An organisation's invitation (drizzle/0217): what makes them count, in its groups.
    "POST /api/v1/organisation-vouches/token/:token/accept",
    "POST /api/v1/organisation-vouches/token/:token/registrations",
    // Getting verified, and signing in or out.
    "POST /api/v1/me/identity-verification",
    "POST /api/v1/me/identity-verification/app-flow",
    "POST /api/v1/me/identity-verification/app-flow/complete",
    // Turning a confirmed name off (drizzle/0199): a removal.
    "DELETE /api/v1/me/verified-name",
    // A name change undone from its mail (drizzle/0200): from a signed-out browser, too.
    "POST /api/v1/name-changes/undo",
    "POST /api/v1/me/verification-request",
    "POST /api/v1/sessions",
    "DELETE /api/v1/sessions/current",
    "DELETE /api/v1/sessions/:id",
    "DELETE /api/v1/sessions",
    // Totrinsbekræftelse (OSO-2223): the person's own account's security.
    "POST /api/v1/me/two-step/totp",
    "POST /api/v1/me/two-step/totp/confirm",
    "PATCH /api/v1/me/two-step/factors/:id",
    "DELETE /api/v1/me/two-step/factors/:id",
    "DELETE /api/v1/me/two-step",
    "POST /api/v1/me/two-step/recovery-codes",
    "POST /api/v1/two-step/verify",
    // OSO-2224: passkeys, the passkey sign-in and the MitID reset.
    "POST /api/v1/me/two-step/passkeys/options",
    "POST /api/v1/me/two-step/passkeys",
    "POST /api/v1/two-step/passkey-options",
    "POST /api/v1/two-step/mitid-reset",
    "POST /api/v1/two-step/mitid-reset/app-flow",
    "POST /api/v1/two-step/mitid-reset/app-flow/complete",
    "POST /api/v1/two-step/mitid-reset/start",
    "POST /api/v1/sessions/passkey/options",
    "POST /api/v1/sessions/passkey",
    // The setup's last step (drizzle/0208).
    "POST /api/v1/me/two-step/activate",
    "POST /api/v1/password-resets",
    "POST /api/v1/password-resets/redeem",
    "POST /api/v1/login-codes",
    "POST /api/v1/login-codes/redeem",
    "POST /api/v1/login-links/redeem",
    "POST /api/v1/registrations",
    "POST /api/v1/registrations/activate",
    "POST /api/v1/registrations/activation-status",
    "POST /api/v1/registrations/activation-resend",
    "POST /api/v1/invite-links/token/:token/registrations",
    "POST /api/v1/conversation-invite-links/token/:token/registrations",
    "POST /api/v1/personal-invite-links/token/:token/registrations",
    "POST /api/v1/messenger-claims/:token/registrations",
    // The person's own account, profile and private state.
    "PATCH /api/v1/me",
    "DELETE /api/v1/me",
    "PUT /api/v1/me/experiments/:feature",
    "POST /api/v1/me/password",
    "POST /api/v1/me/email-change",
    "POST /api/v1/me/email-change/confirm",
    "POST /api/v1/me/account-code",
    "POST /api/v1/me/welcome/seen",
    // Nyheder fra Theta (OSO-2326): the reader's own switches and seen mark.
    "PUT /api/v1/me/theta-news",
    "POST /api/v1/theta-news/seen",
    "POST /api/v1/me/data-exports",
    "PUT /api/v1/me/group-order",
    "PUT /api/v1/me/blocks/:userId",
    "DELETE /api/v1/me/blocks/:userId",
    "DELETE /api/v1/me/verifications/:slug",
    "DELETE /api/v1/me/connected-apps/:slug",
    "POST /api/v1/uploads",
    "PUT /api/v1/news/prefs",
    "POST /api/v1/posts/read",
    "POST /api/v1/notifications/read",
    "POST /api/v1/notifications/unread",
    "POST /api/v1/notifications/delete",
    "PATCH /api/v1/me/notification-preferences",
    "POST /api/v1/me/notification-preferences/unsubscribe",
    "PUT /api/v1/me/notification-preferences/groups/:ref",
    "DELETE /api/v1/me/notification-preferences/groups/:ref",
    "POST /api/v1/me/push-subscriptions",
    "DELETE /api/v1/me/push-subscriptions/:id",
    "PATCH /api/v1/email-preferences/:token",
    "POST /api/v1/email-preferences/:token/unsubscribe",
    "PATCH /api/v1/groups/:ref/membership",
    "POST /api/v1/conversations/:id/read",
    "POST /api/v1/conversations/:id/unread",
    "PATCH /api/v1/conversations/:id/participation",
    "PUT /api/v1/events/:id/mute",
    "DELETE /api/v1/events/:id/mute",
    "PUT /api/v1/posts/:id/mute",
    "DELETE /api/v1/posts/:id/mute",
    "PUT /api/v1/posts/:id/bookmark",
    "DELETE /api/v1/posts/:id/bookmark",
    "PATCH /api/v1/notifications/:id/mute-options",
    // Stepping back: leaving, declining, withdrawing.
    "DELETE /api/v1/groups/:ref/membership",
    "DELETE /api/v1/groups/:ref/follow",
    "POST /api/v1/conversations/:id/leave",
    "POST /api/v1/conversations/:id/decline",
    "POST /api/v1/invites/token/:token/decline",
    "DELETE /api/v1/events/:id/rsvp",
    "DELETE /api/v1/events/:id/attendance-request",
    // Taking your own back: a post or comment (somebody else's is refused in
    // the handler), a reaction, a vote.
    "DELETE /api/v1/posts/:id",
    "DELETE /api/v1/posts/:id/reaction",
    "DELETE /api/v1/posts/:id/polls/:pollId/vote",
    "DELETE /api/v1/messages/:id/reactions/:emoji",
    "DELETE /api/v1/messages/:id",
    // Changing their mind about a launch-page group that is kept for them.
    "DELETE /api/v1/me/held-group-creations/:id",
    // Reporting and feedback.
    "POST /api/v1/posts/:id/flags",
    "POST /api/v1/posts/:id/reports",
    "POST /api/v1/conversations/:id/reports",
    "POST /api/v1/groups/:ref/reports",
    "POST /api/v1/feedback",
    // A public event's sign-up: a signed-in unverified person is a guest.
    "POST /api/v1/events/:id/signups",
    "POST /api/v1/event-signups/redeem",
    // Kept, not refused: the handler holds the join or the group (held.ts).
    "PUT /api/v1/groups/:ref/membership",
    "POST /api/v1/invite-links/token/:token/join",
    "POST /api/v1/conversation-invite-links/token/:token/join",
    "DELETE /api/v1/me/verification/held-conversation-joins/:conversationId",
    "POST /api/v1/invites/token/:token/accept",
    "POST /api/v1/group-creation-requests",
    "POST /api/v1/group-creation-requests/preview",
    "POST /api/v1/group-creation-requests/redeem",
    "POST /api/v1/group-creation-requests/redeem-code",
    // Open sign-up: there is nobody signed in to verify yet.
    "POST /api/v1/signup-requests",
    "POST /api/v1/signup-requests/redeem-code",
    // The admin's verification tools: the first grant on a deployment with no MitID.
    "PUT /api/v1/admin/users/:id/theta-verification",
    "DELETE /api/v1/admin/users/:id/theta-verification",
    "POST /api/v1/admin/verification-requests/:id/dismiss",
    "POST /api/v1/admin/verification/announcement",
  ];

  /**
   * WRITES THAT `defineRoute` DID NOT REGISTER, so no gate runs in front of
   * them. Each is here for a stated reason; a new `app.route` write that is
   * not fails the test below, which is how the App API's "post as a person"
   * went unnoticed (review of #1021).
   */
  const NOT_SESSION_WRITES: Record<string, string> = {
    // Bytes for a ticket that `POST /uploads/video` issued, and that route is gated.
    "POST /api/v1/uploads/tus": "TUS",
    "PATCH /api/v1/uploads/tus/:id": "TUS",
    "DELETE /api/v1/uploads/tus/:id": "TUS",
    // The App API: an app's token, not a session. Writing AS A PERSON is
    // refused for an unverified one in `requireAppConsent` (interop-app-api.test.ts).
    "POST /api/v1/app/posts": "App API",
    "POST /api/v1/app/posts/:id/comments": "App API",
    "PUT /api/v1/app/cards/:externalId": "App API, the app's own card",
    "POST /api/v1/app/notifications": "App API, from the app",
    // Signed by a provider, not sent by a person.
    "POST /hooks/bunny-stream": "webhook",
    "POST /hooks/verification/:slug": "webhook",
    "POST /hooks/livekit": "webhook",
    // The person's own consent to an app (their account, like revoking it);
    // what the app may then write as them is refused above.
    "POST /oidc/interaction/:uid/confirm": "OIDC consent",
    "POST /oidc/interaction/:uid/abort": "OIDC consent",
  };

  it("is closed for every write route that is not on a list, however it was registered", async () => {
    // The whole surface: the flag-gated interop routes too.
    process.env.THETA_INTEROP = "1";
    resetConfig();
    let table: FastifyInstance["routeTable"];
    try {
      const probe = await buildServer();
      await probe.ready();
      table = probe.routeTable;
      await probe.close();
    } finally {
      delete process.env.THETA_INTEROP;
      resetConfig();
    }

    const writes = table
      .filter((r) => !["GET", "HEAD", "OPTIONS"].includes(r.method))
      // oidc-provider's own catch-all: its endpoints take an app's credentials, never the `_t` session.
      .filter((r) => r.url !== "/oidc" && r.url !== "/oidc/*")
      .map((r) => ({ key: `${r.method} ${r.url}`, gate: r.config.thetaWriteGate }));
    expect(writes.length).toBeGreaterThan(150);

    expect(
      writes
        .filter((w) => w.gate === "open")
        .map((w) => w.key)
        .sort(),
    ).toEqual([...OPEN_TO_UNVERIFIED].sort());
    expect(
      writes
        .filter((w) => w.gate === undefined)
        .map((w) => w.key)
        .sort(),
    ).toEqual(Object.keys(NOT_SESSION_WRITES).sort());
    // And everything else is behind the gate.
    expect(writes.filter((w) => w.gate === "gated").length).toBe(
      writes.length - OPEN_TO_UNVERIFIED.length - Object.keys(NOT_SESSION_WRITES).length,
    );
  });

  it("refuses an unverified account's write with 403 identityVerificationRequired, in its language", async () => {
    requiredFrom(PAST);
    const lurker = await person();
    const group = await createGroup();
    await createMembership(lurker.id, group.id);
    const postId = await createPost({ groupId: group.id, authorId: lurker.id, bodyRaw: "hej" });

    const refused = [
      await call("POST", `/groups/${group.id}/posts`, lurker.cookie, { bodyMarkdown: "hej igen" }),
      await call("POST", `/posts/${postId}/comments`, lurker.cookie, { bodyMarkdown: "svar" }),
      await call("PUT", `/posts/${postId}/reaction`, lurker.cookie, { emoji: "heart" }),
      await call("POST", "/groups", lurker.cookie, { name: "Ny gruppe", privacyLevel: "public_group" }),
      await call("POST", "/conversations", lurker.cookie, { recipientUserIds: [lurker.id], bodyMarkdown: "hej" }),
      await call("PATCH", `/groups/${group.id}`, lurker.cookie, { description: "ny" }),
    ];
    for (const res of refused) {
      expect(res.statusCode).toBe(403);
      expect(code(res)).toBe("identityVerificationRequired");
    }
    // Self-explanatory for an app build that has never heard of the code.
    expect(refused[0]!.json<{ error: { message: string } }>().error.message).toMatch(/verificere din identitet/);
    expect(refused[0]!.json<{ error: { message: string } }>().error.message).not.toContain("—");
  });

  it("refuses nobody before the date, and nobody verified after it", async () => {
    const lurker = await person();
    const member = await person({ verified: true });
    const group = await createGroup();
    await createMembership(lurker.id, group.id);
    await createMembership(member.id, group.id);
    const body = { bodyMarkdown: "hej" };

    requiredFrom(null);
    expect((await call("POST", `/groups/${group.id}/posts`, lurker.cookie, body)).statusCode).toBe(201);
    requiredFrom(FUTURE);
    expect((await call("POST", `/groups/${group.id}/posts`, lurker.cookie, body)).statusCode).toBe(201);
    requiredFrom(PAST);
    expect((await call("POST", `/groups/${group.id}/posts`, member.cookie, body)).statusCode).toBe(201);
    expect((await call("POST", `/groups/${group.id}/posts`, lurker.cookie, body)).statusCode).toBe(403);
  });

  it("excepts neither platform staff nor a group's admin, and never asks a bot", async () => {
    requiredFrom(PAST);
    const staff = await person({ admin: true });
    const group = await createGroup();
    await createMembership(staff.id, group.id, { role: "admin" });
    expect(code(await call("PATCH", `/groups/${group.id}`, staff.cookie, { description: "ny" }))).toBe(
      "identityVerificationRequired",
    );

    const bot = await createUser({ name: "Havebotten", isBot: true });
    await createMembership(bot.id, group.id);
    const res = await call("POST", `/groups/${group.id}/posts`, await signIn(bot.id), { bodyMarkdown: "bip" });
    expect(res.statusCode).toBe(201);
  });

  it("never asks an app-store review account either, and shows it no badge", async () => {
    requiredFrom(PAST);
    const reviewer = await person();
    const group = await createGroup();
    // Member first: the account is then held to the groups it is in (drizzle/0112).
    await createMembership(reviewer.id, group.id);
    await admin`UPDATE users SET review_account = true WHERE id = ${reviewer.id}`;
    const res = await call("POST", `/groups/${group.id}/posts`, reviewer.cookie, { bodyMarkdown: "hej" });
    expect(res.statusCode).toBe(201);
    const me = (await call("GET", "/me", reviewer.cookie)).json<{ data: { verification: unknown } }>().data;
    expect(me.verification).toMatchObject({ isVerified: true, method: null });
  });

  it("still reads everything it could: the existing member keeps the private group", async () => {
    requiredFrom(PAST);
    const lurker = await person();
    const group = await createGroup({ privacyLevel: "private_group" });
    await createMembership(lurker.id, group.id);
    await createPost({ groupId: group.id, authorId: lurker.id, bodyRaw: "kun for medlemmer" });
    const res = await call("GET", `/groups/${group.id}/posts`, lurker.cookie);
    expect(res.statusCode).toBe(200);
    expect(res.json<{ data: unknown[] }>().data).toHaveLength(1);
  });

  it("leaves the declared writes open: profile, private state, reporting, leaving", async () => {
    requiredFrom(PAST);
    const lurker = await person();
    const author = await person({ verified: true });
    const group = await createGroup();
    await createMembership(lurker.id, group.id);
    await createMembership(author.id, group.id);
    const postId = await createPost({ groupId: group.id, authorId: author.id, bodyRaw: "hej" });

    const open = [
      await call("PATCH", "/me", lurker.cookie, { firstName: "Ada" }),
      await call("POST", "/posts/read", lurker.cookie, { postIds: [postId] }),
      await call("POST", `/posts/${postId}/flags`, lurker.cookie, { reason: "spam" }),
      await call("POST", "/notifications/read", lurker.cookie, { all: true }),
      await call("DELETE", `/groups/${group.id}/membership`, lurker.cookie),
    ];
    for (const res of open) {
      expect(code(res), `${res.statusCode} ${res.body}`).not.toBe("identityVerificationRequired");
      expect(res.statusCode).toBeLessThan(500);
    }
    expect(await membership(group.id, lurker.id)).toBeNull();
  });

  it("lets them take their own back: a post, a comment, a reaction, a vote", async () => {
    requiredFrom(PAST);
    const lurker = await person();
    const other = await person({ verified: true });
    const group = await createGroup();
    await createMembership(lurker.id, group.id, { role: "moderator" });
    await createMembership(other.id, group.id);
    const own = await createPost({ groupId: group.id, authorId: lurker.id, bodyRaw: "mit eget" });
    const theirs = await createPost({ groupId: group.id, authorId: other.id, bodyRaw: "en andens" });
    const ownComment = await createPost({
      groupId: group.id,
      authorId: lurker.id,
      bodyRaw: "min kommentar",
      parentId: theirs,
    });
    await admin`INSERT INTO reactions (post_id, user_id, emoji) VALUES (${theirs}, ${lurker.id}, 'heart')`;

    const reaction = await call("DELETE", `/posts/${theirs}/reaction?emoji=heart`, lurker.cookie);
    expect(code(reaction), reaction.body).toBeUndefined();
    expect(reaction.statusCode).toBeLessThan(300);
    expect(await admin`SELECT 1 FROM reactions WHERE post_id = ${theirs} AND user_id = ${lurker.id}`).toHaveLength(0);
    // No poll here: what matters is that the gate is not what answers.
    expect(code(await call("DELETE", `/posts/${theirs}/polls/1/vote`, lurker.cookie))).not.toBe(
      "identityVerificationRequired",
    );

    // Their own message in a conversation, which was always the sender's alone to delete.
    const dm = await call("POST", "/conversations", other.cookie, {
      recipientUserIds: [lurker.id],
      bodyMarkdown: "Hej",
    });
    const conversationId = dm.json<{ data: { id: number } }>().data.id;
    // Written before the date, while they still could.
    requiredFrom(FUTURE);
    const sent = await call("POST", `/conversations/${conversationId}/messages`, lurker.cookie, {
      bodyMarkdown: "svar",
    });
    expect(sent.statusCode, sent.body).toBeLessThan(300);
    const mine = sent.json<{ data: { id: number } }>().data.id;
    requiredFrom(PAST);
    const theirMessage = (
      await admin<{ id: string }[]>`
        SELECT id FROM messages WHERE conversation_id = ${conversationId} AND author_id = ${other.id} LIMIT 1`
    )[0]!.id;
    expect((await call("DELETE", `/messages/${mine}`, lurker.cookie)).statusCode).toBe(204);
    expect(code(await call("DELETE", `/messages/${theirMessage}`, lurker.cookie))).not.toBe(
      "identityVerificationRequired",
    );
    expect(
      (await admin<{ deleted_at: Date | null }[]>`SELECT deleted_at FROM messages WHERE id = ${theirMessage}`)[0]!
        .deleted_at,
    ).toBeNull();

    expect((await call("DELETE", `/posts/${ownComment}`, lurker.cookie)).statusCode).toBe(204);
    expect((await call("DELETE", `/posts/${own}`, lurker.cookie)).statusCode).toBe(204);

    // Somebody else's is moderation, which a moderator may only do verified.
    const refused = await call("DELETE", `/posts/${theirs}`, lurker.cookie);
    expect(refused.statusCode).toBe(403);
    expect(code(refused)).toBe("identityVerificationRequired");
    expect(
      (await admin<{ deleted_at: Date | null }[]>`SELECT deleted_at FROM posts WHERE id = ${theirs}`)[0]!.deleted_at,
    ).toBeNull();

    await verify(lurker.id);
    expect((await call("DELETE", `/posts/${theirs}`, lurker.cookie)).statusCode).toBe(204);
  });

  it("lets a verified person write to an unverified one, who cannot answer", async () => {
    requiredFrom(PAST);
    const lurker = await person({ name: "Lurker Larsen" });
    const member = await person({ verified: true, name: "Mette Medlem" });
    const started = await call("POST", "/conversations", member.cookie, {
      recipientUserIds: [lurker.id],
      bodyMarkdown: "Hej, er du der?",
    });
    expect(started.statusCode, started.body).toBeLessThan(300);
    const id = started.json<{ data: { id: number } }>().data.id;

    expect((await call("GET", `/conversations/${id}`, lurker.cookie)).statusCode).toBe(200);
    expect(
      code(await call("POST", `/conversations/${id}/messages`, lurker.cookie, { bodyMarkdown: "Ja" })),
    ).toBe("identityVerificationRequired");

    // The writer is told, so the silence is not a mystery; not about a verified person, nor before the date.
    const readOnly = async (subject: number) =>
      (await call("GET", `/users/${subject}/messaging`, member.cookie)).json<{ data: { recipientReadOnly: boolean } }>().data
        .recipientReadOnly;
    expect(await readOnly(lurker.id)).toBe(true);
    expect(await readOnly((await person({ verified: true })).id)).toBe(false);
    requiredFrom(FUTURE);
    expect(await readOnly(lurker.id)).toBe(false);
  });
});

describe("Verificeret af Theta", () => {
  const grant = (adminCookie: string, userId: number, body: Record<string, unknown>) =>
    call("PUT", `/admin/users/${userId}/theta-verification`, adminCookie, body);

  it("normalises a CPR number and refuses what is not one", () => {
    expect(normaliseCpr("010190-1234")).toBe("0101901234");
    expect(normaliseCpr(" 010190 1234 ")).toBe("0101901234");
    for (const bad of ["", "12345", "010190-12345", "320190-1234", "011390-1234", "abcdefghij"]) {
      expect(normaliseCpr(bad)).toBeNull();
    }
  });

  it("stores an HMAC of the CPR number under its own key, never the number", async () => {
    const boss = await person({ admin: true, verified: true });
    const target = await person();
    const res = await grant(boss.cookie, target.id, { cpr: "010190-1234" });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.body).not.toContain("0101901234");
    expect(res.body).not.toContain("010190-1234");
    expect(res.json<{ data: { theta: { hasCpr: boolean; grantedBy: { id: number } } } }>().data.theta).toMatchObject({
      hasCpr: true,
      grantedBy: { id: boss.id },
    });

    const rows = await admin<{ cpr_hash: string; note: string | null; granted_by_id: string }[]>`
      SELECT cpr_hash, note, granted_by_id FROM theta_verifications WHERE user_id = ${target.id}`;
    expect(rows).toHaveLength(1);
    expect(rows[0]!.cpr_hash).toBe(cprHash(CPR_SECRET, "0101901234"));
    expect(Number(rows[0]!.granted_by_id)).toBe(boss.id);
    const everything = JSON.stringify(await admin`SELECT * FROM theta_verifications`);
    expect(everything).not.toContain("0101901234");

    // The person is verified from their next request on, and it says how.
    const me = await call("GET", "/me", target.cookie);
    expect(me.json<{ data: { verification: unknown } }>().data.verification).toMatchObject({
      isVerified: true,
      method: "theta",
    });
    const profile = await call("GET", `/users/${target.id}`, boss.cookie);
    const shown = profile.json<{ data: { mitIdVerifiedAt: string | null; thetaVerifiedAt: string | null } }>().data;
    expect(shown.mitIdVerifiedAt).toBeNull();
    expect(shown.thetaVerifiedAt).not.toBeNull();
  });

  it("refuses a CPR number that already verifies another account, naming it to the admin", async () => {
    const boss = await person({ admin: true, verified: true });
    const first = await person({ name: "Første Konto" });
    const second = await person({ name: "Anden Konto" });
    expect((await grant(boss.cookie, first.id, { cpr: "0202801111" })).statusCode).toBe(200);

    const res = await grant(boss.cookie, second.id, { cpr: "020280-1111" });
    expect(res.statusCode).toBe(409);
    expect(code(res)).toBe("cprAlreadyBound");
    const message = res.json<{ error: { message: string } }>().error.message;
    expect(message).toContain("Første Konto");
    expect(message).toContain(first.email);
    expect(message).not.toContain("0202801111");
    expect(await admin`SELECT 1 FROM theta_verifications WHERE user_id = ${second.id}`).toHaveLength(0);

    // Revoked, the hash is ERASED (the row, who and when stay), so the number is free again.
    expect((await call("DELETE", `/admin/users/${first.id}/theta-verification`, boss.cookie)).statusCode).toBe(200);
    const revoked = await admin<
      { cpr_hash: string | null; note: string | null; granted_by_id: string; revoked_by_id: string; revoked_at: Date }[]
    >`SELECT cpr_hash, note, granted_by_id, revoked_by_id, revoked_at FROM theta_verifications WHERE user_id = ${first.id}`;
    expect(revoked).toHaveLength(1);
    expect(revoked[0]!.cpr_hash).toBeNull();
    expect(revoked[0]!.revoked_at).toBeInstanceOf(Date);
    expect(Number(revoked[0]!.granted_by_id)).toBe(boss.id);
    expect(Number(revoked[0]!.revoked_by_id)).toBe(boss.id);
    expect(JSON.stringify(await admin`SELECT * FROM theta_verifications`)).not.toContain(
      cprHash(CPR_SECRET, "0202801111"),
    );
    expect((await grant(boss.cookie, second.id, { cpr: "0202801111" })).statusCode).toBe(200);
    // And to the person it was taken from, too.
    expect((await call("DELETE", `/admin/users/${second.id}/theta-verification`, boss.cookie)).statusCode).toBe(200);
    expect((await grant(boss.cookie, first.id, { cpr: "020280-1111", note: "set igen" })).statusCode).toBe(200);
  });

  it("takes a note instead of a number, and requires one of the two", async () => {
    const boss = await person({ admin: true, verified: true });
    const review = await person({ name: "App Review" });
    const empty = await grant(boss.cookie, review.id, {});
    expect(empty.statusCode).toBe(422);
    expect((await grant(boss.cookie, review.id, { note: "   " })).statusCode).toBe(422);
    const bad = await grant(boss.cookie, review.id, { cpr: "123" });
    expect(bad.statusCode).toBe(422);
    expect(bad.body).not.toContain("123\"");

    // Without a CPR to read the age from, the admin vouches for 18+.
    const unvouched = await grant(boss.cookie, review.id, { note: "App Store review-konto" });
    expect(unvouched.statusCode).toBe(422);
    expect(unvouched.body).toContain("confirmedAdult");
    const res = await grant(boss.cookie, review.id, { note: "App Store review-konto", confirmedAdult: true });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json<{ data: { theta: unknown } }>().data.theta).toMatchObject({
      hasCpr: false,
      note: "App Store review-konto",
    });
    // Once is enough.
    expect((await grant(boss.cookie, review.id, { note: "igen", confirmedAdult: true })).statusCode).toBe(409);
  });

  it("refuses a CPR number of somebody under 18, whatever the admin says", async () => {
    const boss = await person({ admin: true, verified: true });
    const child = await person({ name: "Barn" });
    // Born 1 January 2015 (seventh digit 4, year 15: 2015).
    const res = await grant(boss.cookie, child.id, { cpr: "010115-4000", confirmedAdult: true });
    expect(res.statusCode).toBe(422);
    expect(res.body).toContain("ikke fyldt 18");
    expect(res.body).not.toContain("010115");
    const rows = await admin<{ n: number }[]>`SELECT count(*)::int AS n FROM theta_verifications WHERE user_id = ${child.id}`;
    expect(rows[0]!.n).toBe(0);
  });

  it("recognises a CPR number however it is typed, and little else", () => {
    for (const text of [
      "0101901234",
      "010190-1234",
      "010190 1234",
      "010190 - 1234",
      "010190\u20131234",
      "010190 \u2014 1234",
      "01 01 90 1234",
      "01-01-90-1234",
      "01.01.90-1234",
      "cpr 010190-1234 set i møde",
      "Mit nummer er 311299-9999.",
    ]) {
      expect(looksLikeCpr(text), text).toBe(true);
    }
    for (const text of [
      "App Store review-konto, oprettet 2026-11-23",
      "ringede på 12345678",
      "tlf. +45 12 34 56 78",
      "bruger 145149613409375",
      "Jeg bor i udlandet og har ikke MitID.",
      "postnummer 2200, født i 1990",
      // Ten digits, but no day 45 and no month 13.
      "4512345678",
      "0113901234",
    ]) {
      expect(looksLikeCpr(text), text).toBe(false);
    }
  });

  it("refuses a note that carries a CPR number, so it is never stored as written", async () => {

    const boss = await person({ admin: true, verified: true });
    const target = await person();
    for (const body of [
      { note: "010190-1234" },
      { note: "Set i møde, cpr 0101901234" },
      { cpr: "0101901234", note: "nummeret er 010190 1234" },
    ]) {
      const res = await grant(boss.cookie, target.id, body);
      expect(res.statusCode, res.body).toBe(422);
      expect(res.json<{ error: { fields: { path: string }[] } }>().error.fields[0]!.path).toBe("note");
      expect(res.body).not.toContain("1234");
    }
    expect(await admin`SELECT 1 FROM theta_verifications WHERE user_id = ${target.id}`).toHaveLength(0);
  });

  it("answers 422 integrationNotConfigured for a CPR number without the key; a note still works", async () => {
    delete process.env.THETA_VERIFICATION_CPR_HMAC_SECRET;
    resetConfig();
    try {
      const boss = await person({ admin: true, verified: true });
      const target = await person();
      const res = await grant(boss.cookie, target.id, { cpr: "0101901234" });
      expect(res.statusCode).toBe(422);
      expect(code(res)).toBe("integrationNotConfigured");
      expect((await grant(boss.cookie, target.id, { note: "testkonto", confirmedAdult: true })).statusCode).toBe(200);
    } finally {
      process.env.THETA_VERIFICATION_CPR_HMAC_SECRET = CPR_SECRET;
      resetConfig();
    }
  });

  it("is for site admins only: not a member, not a moderator, not anonymous", async () => {
    const target = await person();
    const member = await person({ verified: true });
    const moderator = await createUser({ name: "Mod" });
    await admin`UPDATE users SET moderator = true WHERE id = ${moderator.id}`;
    await verify(moderator.id);
    const modCookie = await signIn(moderator.id);

    for (const cookie of [member.cookie, modCookie]) {
      expect((await grant(cookie, target.id, { note: "nej" })).statusCode).toBe(403);
      expect((await call("DELETE", `/admin/users/${target.id}/theta-verification`, cookie)).statusCode).toBe(403);
      expect((await call("GET", "/admin/verification-requests", cookie)).statusCode).toBe(403);
      expect((await call("GET", "/admin/verification", cookie)).statusCode).toBe(403);
      expect((await call("POST", "/admin/verification/announcement", cookie)).statusCode).toBe(403);
    }
    expect((await grant(undefined as never, target.id, { note: "nej" })).statusCode).toBe(401);
    expect(await admin`SELECT 1 FROM theta_verifications WHERE user_id = ${target.id}`).toHaveLength(0);
  });

  it("lets an unverified admin grant, so a deployment without MitID can start", async () => {
    requiredFrom(PAST);
    const boss = await person({ admin: true });
    expect((await grant(boss.cookie, boss.id, { note: "første administrator", confirmedAdult: true })).statusCode).toBe(200);
    const group = await createGroup();
    await createMembership(boss.id, group.id, { role: "admin" });
    expect((await call("PATCH", `/groups/${group.id}`, boss.cookie, { description: "ny" })).statusCode).toBe(200);
  });

  it("revokes: the grant is kept as revoked and the person is read-only again", async () => {
    requiredFrom(PAST);
    const boss = await person({ admin: true, verified: true });
    const target = await person();
    const group = await createGroup();
    await createMembership(target.id, group.id);
    await grant(boss.cookie, target.id, { note: "testkonto", confirmedAdult: true });
    expect((await call("POST", `/groups/${group.id}/posts`, target.cookie, { bodyMarkdown: "hej" })).statusCode).toBe(201);

    const res = await call("DELETE", `/admin/users/${target.id}/theta-verification`, boss.cookie);
    expect(res.statusCode).toBe(200);
    expect(res.json<{ data: { theta: unknown } }>().data.theta).toBeNull();
    const rows = await admin<{ revoked_at: Date | null; revoked_by_id: string | null }[]>`
      SELECT revoked_at, revoked_by_id FROM theta_verifications WHERE user_id = ${target.id}`;
    expect(rows[0]!.revoked_at).not.toBeNull();
    expect(Number(rows[0]!.revoked_by_id)).toBe(boss.id);

    expect(code(await call("POST", `/groups/${group.id}/posts`, target.cookie, { bodyMarkdown: "hej" }))).toBe(
      "identityVerificationRequired",
    );
    // The membership is left alone.
    expect(await membership(group.id, target.id)).toBe("active");
    expect((await call("DELETE", `/admin/users/${target.id}/theta-verification`, boss.cookie)).statusCode).toBe(404);
  });

  it("shows on the admin's person card", async () => {
    const boss = await person({ admin: true, verified: true });
    const target = await person();
    await grant(boss.cookie, target.id, { note: "testkonto", confirmedAdult: true });
    const res = await call("GET", `/admin/users/lookup?q=${target.id}`, boss.cookie);
    expect(res.json<{ data: { verification: unknown } }>().data.verification).toMatchObject({
      mitIdVerifiedAt: null,
      theta: { note: "testkonto", hasCpr: false },
      request: null,
    });
  });
});

describe("the request for a meeting", () => {
  const ask = (cookie: string, body: Record<string, unknown>) => call("POST", "/me/verification-request", cookie, body);

  it("needs a reason and the consent, records when it was given, and tells the operator next morning", async () => {
    requiredFrom(PAST);
    // One database for every file: earlier requests are not this test's.
    await admin`UPDATE verification_requests SET operator_alerted_at = now() WHERE operator_alerted_at IS NULL`;
    await admin`UPDATE feedbacks SET operator_alerted_at = now() WHERE operator_alerted_at IS NULL`;
    await admin`UPDATE content_reports SET operator_alerted_at = now() WHERE operator_alerted_at IS NULL`;
    await admin`UPDATE dm_reports SET operator_alerted_at = now() WHERE operator_alerted_at IS NULL AND category IS NOT NULL`;
    const lurker = await person({ name: "Ingen MitID" });
    expect((await ask(lurker.cookie, { reason: "Jeg bor i udlandet." })).statusCode).toBe(422);
    expect((await ask(lurker.cookie, { reason: "Jeg bor i udlandet.", consent: false })).statusCode).toBe(422);
    expect((await ask(lurker.cookie, { reason: "  ", consent: true })).statusCode).toBe(422);
    expect(outbox.all).toHaveLength(0);

    const res = await ask(lurker.cookie, { reason: "Jeg bor i udlandet.", consent: true });
    expect(res.statusCode, res.body).toBe(201);
    const rows = await admin<{ reason: string; consent_at: Date; closed_at: Date | null }[]>`
      SELECT reason, consent_at, closed_at FROM verification_requests WHERE user_id = ${lurker.id}`;
    expect(rows).toHaveLength(1);
    expect(rows[0]!.consent_at).toBeInstanceOf(Date);

    // Nothing on arrival: the weekday morning mail carries it.
    expect(outbox.all).toHaveLength(0);
    expect(await runOperatorDigestJob()).toEqual({ feedback: 0, verificationRequests: 1, illegalReports: 0, sent: true });
    const alert = outbox.ofKind("operator_digest");
    expect(alert).toHaveLength(1);
    expect(alert[0]!.to).toBe("drift@theta.test");
    expect(alert[0]!.subject).toBe("Theta: 1 anmodning om verificering");
    expect(alert[0]!.text).toContain("Ingen MitID");
    expect(alert[0]!.text).toContain(lurker.email);
    expect(alert[0]!.text).toContain("Jeg bor i udlandet.");
    expect(alert[0]!.text).toContain("/admin/verificering");

    // One open request per account.
    expect((await ask(lurker.cookie, { reason: "Igen", consent: true })).statusCode).toBe(409);
    expect((await runOperatorDigestJob()).verificationRequests).toBe(0);

    const mine = await call("GET", "/me/verification", lurker.cookie);
    expect(mine.json<{ data: { request: { reason: string } | null; isVerified: boolean } }>().data).toMatchObject({
      isVerified: false,
      enforced: true,
      request: { reason: "Jeg bor i udlandet." },
    });
  });

  it("refuses a reason that carries a CPR number: it would be stored and mailed as written", async () => {
    const lurker = await person();
    for (const reason of ["Mit CPR er 010190-1234", "01 01 90 1234, jeg har ikke MitID"]) {
      const res = await ask(lurker.cookie, { reason, consent: true });
      expect(res.statusCode, res.body).toBe(422);
      const field = res.json<{ error: { fields: { path: string; message: string }[] } }>().error.fields[0]!;
      expect(field.path).toBe("reason");
      expect(field.message).toMatch(/Skriv ikke dit CPR-nummer her/);
      expect(res.body).not.toContain("1234");
    }
    expect(await admin`SELECT 1 FROM verification_requests WHERE user_id = ${lurker.id}`).toHaveLength(0);
    expect(outbox.all).toHaveLength(0);
    expect((await ask(lurker.cookie, { reason: "Jeg har ikke MitID.", consent: true })).statusCode).toBe(201);
  });

  it("is sorted and answered by an admin, once per key, and stays open", async () => {
    const boss = await person({ admin: true, verified: true });
    const lurker = await person({ name: "Grace Hopper" });
    await ask(lurker.cookie, { reason: "Appen <fejler>", consent: true });
    type Row = { id: number; user: { id: number }; tag: string | null; replies: { subject: string; body: string; repliedBy: { id: number } | null }[] };
    const mine = async () =>
      (await call("GET", "/admin/verification-requests", boss.cookie)).json<{ data: Row[] }>().data.find((r) => r.user.id === lurker.id)!;
    const { id, tag, replies } = await mine();
    expect({ tag, replies }).toEqual({ tag: null, replies: [] });

    const path = `/admin/verification-requests/${id}`;
    expect((await call("PUT", `${path}/tag`, boss.cookie, { tag: "technical" })).statusCode).toBe(204);
    expect((await mine()).tag).toBe("technical");
    expect((await call("PUT", `${path}/tag`, boss.cookie, { tag: "nonsense" })).statusCode).toBe(422);

    outbox.clear();
    // Not `call`, which mints a key of its own for every request.
    const send = (key?: string) =>
      app.inject({
        method: "POST",
        url: `/api/v1${path}/reply`,
        headers: { cookie: boss.cookie, "x-theta-client": "theta-test/1.0", ...(key ? { "idempotency-key": key } : {}) },
        payload: { subject: "Prøv igen", body: "Vi har rettet fejl.\n\nVenlig hilsen\nTheta" },
      });
    expect((await send()).statusCode).toBe(400);
    const key = uniq("reply-key");
    expect((await send(key)).statusCode).toBe(204);
    expect((await send(key)).statusCode).toBe(204);
    const mails = outbox.ofKind("verification_reply");
    expect(mails).toHaveLength(1);
    expect(mails[0]).toMatchObject({ to: lurker.email, subject: "Prøv igen" });
    expect(mails[0]!.text).toContain("Hej Grace Hopper");
    expect(mails[0]!.text).toContain("> Appen <fejler>");
    expect(mails[0]!.html).not.toContain("<fejler>");

    const answered = await mine();
    expect(answered.replies).toHaveLength(1);
    expect(answered.replies[0]).toMatchObject({ subject: "Prøv igen", repliedBy: { id: boss.id } });

    // Stored and mailed as written, so never with a CPR number in it.
    const withCpr = await call("POST", `${path}/reply`, boss.cookie, { subject: "Svar", body: "Dit nummer 010190-1234" });
    expect(withCpr.statusCode).toBe(422);
    expect(withCpr.body).not.toContain("1234");

    await call("POST", `${path}/dismiss`, boss.cookie);
    // Handled: what was kept to handle it goes.
    expect(await admin`SELECT 1 FROM verification_request_replies WHERE request_id = ${id}`).toHaveLength(0);
    expect((await admin`SELECT tag FROM verification_requests WHERE id = ${id}`)[0]!.tag).toBeNull();
    expect((await send(uniq("reply-key"))).statusCode).toBe(404);
    expect((await call("PUT", `${path}/tag`, boss.cookie, { tag: null })).statusCode).toBe(404);
  });

  it("has a standard reply for every tag, which only a site admin reads or changes", async () => {
    const boss = await person({ admin: true, verified: true });
    const member = await person({ verified: true });
    const url = "/admin/verification-reply-templates";
    const body = { subject: "Nyt emne", body: "Ny tekst" };
    expect((await call("GET", url, member.cookie)).statusCode).toBe(403);
    expect((await call("PUT", `${url}/other`, member.cookie, body)).statusCode).toBe(403);

    const read = async () =>
      (await call("GET", url, boss.cookie)).json<{ data: { tag: string; subject: string; body: string }[] }>().data;
    // The suite empties the tables the migration seeded: every tag is still there, blank.
    expect((await read()).map((r) => r.tag).sort()).toEqual(["faroese", "foreign", "other", "technical", "unwilling"]);
    expect((await call("PUT", `${url}/other`, boss.cookie, body)).statusCode).toBe(200);
    const again = await call("PUT", `${url}/other`, boss.cookie, { ...body, body: "Rettet" });
    expect(again.json<{ data: unknown }>().data).toEqual({ tag: "other", subject: "Nyt emne", body: "Rettet" });
    expect((await read()).find((r) => r.tag === "other")).toEqual({ tag: "other", subject: "Nyt emne", body: "Rettet" });
  });

  it("is listed for the admin, and closes when they grant or dismiss", async () => {
    const boss = await person({ admin: true, verified: true });
    const first = await person({ name: "Første" });
    const second = await person({ name: "Anden" });
    await ask(first.cookie, { reason: "Ingen MitID", consent: true });
    await ask(second.cookie, { reason: "Heller ikke", consent: true });

    // Of these two: earlier tests in this file left requests of their own open.
    const list = async () =>
      (await call("GET", "/admin/verification-requests", boss.cookie))
        .json<{ data: { id: number; user: { id: number; email: string }; reason: string }[] }>()
        .data.filter((r) => [first.id, second.id].includes(r.user.id));
    const open = await list();
    expect(open.map((r) => r.user.id)).toEqual([first.id, second.id]);
    expect(open[0]!.user.email).toBe(first.email);

    await call("PUT", `/admin/users/${first.id}/theta-verification`, boss.cookie, { cpr: "0303701111" });
    expect((await list()).map((r) => r.user.id)).toEqual([second.id]);
    expect(
      (await admin<{ closed_reason: string }[]>`
        SELECT closed_reason FROM verification_requests WHERE user_id = ${first.id}`)[0]!.closed_reason,
    ).toBe("granted");

    const id = (await list())[0]!.id;
    expect((await call("POST", `/admin/verification-requests/${id}/dismiss`, boss.cookie)).statusCode).toBe(204);
    expect(await list()).toEqual([]);
    expect((await call("POST", `/admin/verification-requests/${id}/dismiss`, boss.cookie)).statusCode).toBe(404);
    // Dismissed is not refused for good: they may ask again.
    expect((await ask(second.cookie, { reason: "Nyt forsøg", consent: true })).statusCode).toBe(201);
  });

  it("is refused for somebody already verified", async () => {
    const member = await person({ verified: true });
    expect((await ask(member.cookie, { reason: "Hvorfor ikke", consent: true })).statusCode).toBe(409);
  });
});

describe("held joins", () => {
  const boss = () => person({ admin: true, verified: true });
  /** A group's open link, made by its admin: the id, and the token a holder follows. */
  const openLink = async (groupId: number, ownerCookie: string) => {
    const made = await call("POST", `/groups/${groupId}/invite-link`, ownerCookie);
    expect(made.statusCode, made.body).toBe(201);
    const id = made.json<{ data: { id: number } }>().data.id;
    const link = await call("POST", `/invite-links/${id}/link`, ownerCookie);
    const token = /\/([^/]+)$/.exec(link.json<{ data: { url: string } }>().data.url)![1]!;
    return { id, token };
  };
  const grantTo = async (userId: number) => {
    const admin_ = await boss();
    const res = await call("PUT", `/admin/users/${userId}/theta-verification`, admin_.cookie, { note: "set i møde", confirmedAdult: true });
    expect(res.statusCode, res.body).toBe(200);
  };

  it("keeps the join button's press and makes the membership on a Theta grant", async () => {
    requiredFrom(PAST);
    const lurker = await person();
    const group = await createGroup({ name: uniq("Åben gruppe") });

    const res = await call("PUT", `/groups/${group.id}/membership`, lurker.cookie, {});
    expect(res.statusCode).toBe(403);
    expect(code(res)).toBe("joinHeld");
    expect(await membership(group.id, lurker.id)).toBeNull();
    expect(await heldJoins(lurker.id)).toEqual([{ group_id: String(group.id), kind: "join" }]);

    // Pressing again keeps one.
    await call("PUT", `/groups/${group.id}/membership`, lurker.cookie, {});
    expect(await heldJoins(lurker.id)).toHaveLength(1);

    const mine = await call("GET", "/me/verification", lurker.cookie);
    expect(mine.json<{ data: { heldJoins: { group: { id: number; name: string } }[] } }>().data.heldJoins).toEqual([
      expect.objectContaining({ group: { id: group.id, slug: String(group.id), name: group.name } }),
    ]);

    outbox.clear();
    await grantTo(lurker.id);
    expect(await membership(group.id, lurker.id)).toBe("active");
    expect(await heldJoins(lurker.id)).toEqual([]);

    // And the person is told, with what it set in motion.
    const told = outbox.ofKind("theta_verified");
    expect(told.map((m) => m.to)).toEqual([lurker.email]);
    expect(told[0]!.subject).toBe("Du er nu verificeret af Theta");
    expect(told[0]!.text).toContain(`Du er nu medlem af: ${group.name}.`);
    expect(`${told[0]!.text}${told[0]!.html}`).not.toContain("—");
  });

  it("finishes in the sweep what a verification left half done", async () => {
    requiredFrom(PAST);
    const lurker = await person();
    const still = await person();
    const group = await createGroup();
    await call("PUT", `/groups/${group.id}/membership`, lurker.cookie, {});
    await call("PUT", `/groups/${group.id}/membership`, still.cookie, {});
    // Verified, and the process died before the kept join was run.
    await verify(lurker.id);
    expect(await membership(group.id, lurker.id)).toBeNull();

    const swept = await runCompleteHeldJob();
    expect(swept.people).toBeGreaterThanOrEqual(1);
    expect(await membership(group.id, lurker.id)).toBe("active");
    expect(await heldJoins(lurker.id)).toEqual([]);
    // Somebody still unverified keeps theirs.
    expect(await membership(group.id, still.id)).toBeNull();
    expect(await heldJoins(still.id)).toHaveLength(1);
    expect((await runCompleteHeldJob()).joins).toBe(0);
  });

  it("sends an approval-required group its request only once the person is verified", async () => {
    requiredFrom(PAST);
    const lurker = await person();
    const owner = await person({ verified: true });
    const group = await createGroup({ privacyLevel: "private_group" });
    await admin`UPDATE groups SET requires_approval = true, application_questions = '["Hvorfor?"]'::jsonb WHERE id = ${group.id}`;
    await createMembership(owner.id, group.id, { role: "admin" });

    // The question is asked now, not when the join is run.
    const unanswered = await call("PUT", `/groups/${group.id}/membership`, lurker.cookie, {});
    expect(unanswered.statusCode).toBe(422);
    expect(await heldJoins(lurker.id)).toEqual([]);

    const held = await call("PUT", `/groups/${group.id}/membership`, lurker.cookie, {
      applicationAnswers: { "Hvorfor?": "Jeg bor her." },
    });
    expect(code(held)).toBe("joinHeld");
    expect(await membership(group.id, lurker.id)).toBeNull();
    const notified = async () =>
      (await admin<{ n: number }[]>`SELECT count(*)::int AS n FROM notifications WHERE user_id = ${owner.id}`)[0]!.n;
    expect(await notified()).toBe(0);

    await grantTo(lurker.id);
    expect(await membership(group.id, lurker.id)).toBe("pending");
    expect(
      (await admin<{ application_answers: unknown }[]>`
        SELECT application_answers FROM memberships WHERE group_id = ${group.id} AND user_id = ${lurker.id}`)[0]!
        .application_answers,
    ).toEqual({ "Hvorfor?": "Jeg bor her." });
    expect(await notified()).toBe(1);
  });

  it("keeps an open link's join, a Skjult group included, and completes it on MitID", async () => {
    requiredFrom(PAST);
    const lurker = await person();
    const owner = await person({ verified: true });
    const group = await createGroup({ privacyLevel: "secret_group", name: uniq("Skjult") });
    await createMembership(owner.id, group.id, { role: "admin" });
    const { token } = await openLink(group.id, owner.cookie);

    const res = await call("POST", `/invite-links/token/${token}/join`, lurker.cookie);
    expect(code(res)).toBe("joinHeld");
    expect(await membership(group.id, lurker.id)).toBeNull();
    expect(await heldJoins(lurker.id)).toEqual([{ group_id: String(group.id), kind: "invite_link" }]);
    // The name of a group RLS hides from them, because they hold its link.
    const mine = await call("GET", "/me/verification", lurker.cookie);
    expect(mine.json<{ data: { heldJoins: { group: { name: string } }[] } }>().data.heldJoins[0]!.group.name).toBe(
      group.name,
    );

    const verified = await call("POST", "/me/identity-verification", lurker.cookie, {
      idToken: idToken(uniq("mitid-subject")),
    });
    expect(verified.statusCode, verified.body).toBe(201);
    expect(verified.json<{ data: { completed: unknown } }>().data.completed).toEqual({
      joins: [{ group: { id: group.id, slug: String(group.id), name: group.name }, status: "active" }],
      createdGroups: [],
      conversationJoins: [],
    });
    expect(await membership(group.id, lurker.id)).toBe("active");
    expect(await heldJoins(lurker.id)).toEqual([]);
  });

  it("drops a held join whose link was revoked meanwhile", async () => {
    requiredFrom(PAST);
    const lurker = await person();
    const owner = await person({ verified: true });
    const group = await createGroup({ privacyLevel: "private_group" });
    await createMembership(owner.id, group.id, { role: "admin" });
    const { id: linkId, token } = await openLink(group.id, owner.cookie);
    expect(code(await call("POST", `/invite-links/token/${token}/join`, lurker.cookie))).toBe("joinHeld");

    expect((await call("DELETE", `/invite-links/${linkId}`, owner.cookie)).statusCode).toBeLessThan(300);
    await grantTo(lurker.id);
    expect(await membership(group.id, lurker.id)).toBeNull();
    expect(await heldJoins(lurker.id)).toEqual([]);
  });

  it("keeps an accepted e-mail invitation and accepts it on verification", async () => {
    requiredFrom(PAST);
    const lurker = await person();
    const owner = await person({ verified: true });
    const group = await createGroup({ privacyLevel: "private_group" });
    await createMembership(owner.id, group.id, { role: "admin" });
    const invite = await createInvite({ groupId: group.id, invitedById: owner.id, email: lurker.email });

    const res = await call("POST", `/invites/token/${invite.token}/accept`, lurker.cookie);
    expect(code(res)).toBe("joinHeld");
    expect(await membership(group.id, lurker.id)).not.toBe("active");
    expect((await heldJoins(lurker.id)).map((h) => h.kind)).toEqual(["invite"]);

    await grantTo(lurker.id);
    expect(await membership(group.id, lurker.id)).toBe("active");
    expect(
      (await admin<{ accepted_at: Date | null }[]>`SELECT accepted_at FROM invites WHERE id = ${invite.id}`)[0]!
        .accepted_at,
    ).not.toBeNull();
  });

  it("makes the account of a signup through an invitation, and keeps the membership", async () => {
    requiredFrom(PAST);
    const owner = await person({ verified: true });
    const group = await createGroup({ privacyLevel: "private_group" });
    await createMembership(owner.id, group.id, { role: "admin" });
    const email = `${uniq("ny")}@example.test`;
    const invite = await createInvite({ groupId: group.id, invitedById: owner.id, email });

    const res = await call("POST", "/registrations", undefined, {
      email,
      firstName: "Ny",
      lastName: "Bruger",
      password: "hemmeligt-og-langt-123",
      inviteToken: invite.token,
    });
    expect(res.statusCode, res.body).toBe(201);
    const userId = res.json<{ data: { user: { id: number } } }>().data.user.id;
    expect(await membership(group.id, userId)).toBeNull();
    expect((await heldJoins(userId)).map((h) => h.kind)).toEqual(["invite"]);

    await grantTo(userId);
    expect(await membership(group.id, userId)).toBe("active");
  });

  it("runs a copied invitation link's signup only once the mail is answered, and then on verification (OSO-2228)", async () => {
    const owner = await person({ verified: true });
    const group = await createGroup({ privacyLevel: "private_group" });
    await createMembership(owner.id, group.id, { role: "admin" });
    const email = `${uniq("kopi")}@example.test`;
    const invite = await createInvite({ groupId: group.id, invitedById: owner.id, email });

    const res = await call("POST", "/registrations", undefined, {
      email,
      firstName: "Ny",
      lastName: "Bruger",
      password: "hemmeligt-og-langt-123",
      inviteToken: copiedInviteToken(invite.id, invite.token),
    });
    expect(res.statusCode, res.body).toBe(201);
    const userId = res.json<{ data: { user: { id: number } } }>().data.user.id;
    expect((await heldJoins(userId)).map((h) => h.kind)).toEqual(["invite"]);
    // The rule is off, so the sweep runs what is kept: but not for an address nobody confirmed.
    await runCompleteHeldJob();
    expect(await membership(group.id, userId)).toBeNull();

    // Answered while the rule binds: kept, now for the verification.
    requiredFrom(PAST);
    const token = /\/login\/opret-konto\/([\w.-]+)/.exec(outbox.to(email)[0]!.text)![1]!;
    const activated = await call("POST", "/registrations/activate", undefined, { token, password: "et-nyt-langt-kodeord" });
    expect(activated.statusCode, activated.body).toBe(200);
    // `invited` (the proven address claims its invitations), not a member yet.
    expect(await membership(group.id, userId)).toBe("invited");

    await grantTo(userId);
    expect(await membership(group.id, userId)).toBe("active");
  });

  it("keeps an event sign-up's \"bliv medlem\", for an invited account and for a stranger", async () => {
    // The host makes the event while they still can.
    const host = await person({ verified: true, name: "Vært" });
    const group = await createGroup({ privacyLevel: "private_group" });
    await createMembership(host.id, group.id, { role: "admin" });
    const made = await call("POST", "/events", host.cookie, {
      title: uniq("fest"),
      startsAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
      groupIds: [group.id],
      isPublic: true,
      openSignup: true,
      signupGroupId: group.id,
    });
    expect(made.statusCode, made.body).toBe(201);
    const eventId = made.json<{ data: { id: number } }>().data.id;

    requiredFrom(PAST);
    const invited = await createUser({ name: "Inviteret Konto" });
    await createMembership(invited.id, group.id, { status: "invited" });
    const invite = await createInvite({
      groupId: group.id,
      invitedById: host.id,
      email: invited.email,
      userId: invited.id,
    });
    const stranger = await createUser({ name: "Fremmed Konto" });

    const TOKEN = /\/tilmelding\/(k[0-9]+\.[a-f0-9]+)/;
    for (const guest of [invited, stranger]) {
      const signup = await call("POST", `/events/${eventId}/signups`, undefined, {
        email: guest.email,
        firstName: "Gæst",
        lastName: "Gæstesen",
        joinGroup: true,
      });
      expect(signup.statusCode, signup.body).toBe(202);
      const token = TOKEN.exec(outbox.to(guest.email).at(-1)!.text)![1]!;
      const redeemed = await call("POST", "/event-signups/redeem", undefined, { token });
      // The sign-up itself stands: a guest may attend a public event.
      expect(redeemed.statusCode, redeemed.body).toBe(200);
      expect(redeemed.json<{ data: { outcome: string } }>().data.outcome).toBe("going");
    }

    // Neither is a member or an applicant, and both joins are kept.
    expect(await membership(group.id, invited.id)).toBe("invited");
    expect(await membership(group.id, stranger.id)).toBeNull();
    expect(await heldJoins(invited.id)).toEqual([{ group_id: String(group.id), kind: "join" }]);
    expect(await heldJoins(stranger.id)).toEqual([{ group_id: String(group.id), kind: "join" }]);
    const accepted = async () =>
      (await admin<{ accepted_at: Date | null }[]>`SELECT accepted_at FROM invites WHERE id = ${invite.id}`)[0]!
        .accepted_at;
    expect(await accepted()).toBeNull();

    // Verified: the invitation lets its account straight in, the stranger applies.
    await grantTo(invited.id);
    await grantTo(stranger.id);
    expect(await membership(group.id, invited.id)).toBe("active");
    expect(await accepted()).not.toBeNull();
    expect(await membership(group.id, stranger.id)).toBe("pending");
  });

  it("refuses at the membership writers themselves, for a path that forgot to keep the join", async () => {
    requiredFrom(PAST);
    const lurker = await person();
    const member = await person({ verified: true });
    const group = await createGroup();
    const as = <T>(id: number, fn: (ctx: DataContext) => Promise<T>) => withData({ id, isStaff: false }, fn);
    const active = { groupId: group.id, status: "active" as const, role: "member" as const, joinedAt: new Date() };

    await expect(as(lurker.id, (ctx) => authRepo.createMembership(ctx, { ...active, userId: lurker.id }))).rejects.toThrow(
      HeldBackError,
    );
    await expect(
      as(lurker.id, (ctx) =>
        groupsRepo.insertMembership(ctx, { ...active, userId: lurker.id, applicationAnswers: null }),
      ),
    ).rejects.toThrow(HeldBackError);
    await expect(as(lurker.id, (ctx) => authRepo.activateMembership(ctx, lurker.id, group.id))).rejects.toThrow(
      HeldBackError,
    );
    await expect(as(lurker.id, (ctx) => authRepo.activateInvitedMembership(ctx, lurker.id, group.id))).rejects.toThrow(
      HeldBackError,
    );
    await expect(as(lurker.id, (ctx) => authRepo.activateLinkInvitedMemberships(ctx, lurker.id))).rejects.toThrow(
      HeldBackError,
    );
    expect(await membership(group.id, lurker.id)).toBeNull();

    // An `invited` placeholder grants nothing and is still written; a verified person is not asked.
    await as(lurker.id, (ctx) =>
      authRepo.createMembership(ctx, { userId: lurker.id, groupId: group.id, status: "invited" }),
    );
    await as(member.id, (ctx) => authRepo.createMembership(ctx, { ...active, userId: member.id }));
    expect(await membership(group.id, member.id)).toBe("active");
  });

  it("lets the stronger intent win: a join press never turns a kept link into an application", async () => {
    requiredFrom(PAST);
    const lurker = await person();
    const owner = await person({ verified: true });
    const group = await createGroup({ privacyLevel: "private_group" });
    await admin`UPDATE groups SET requires_approval = true WHERE id = ${group.id}`;
    await createMembership(owner.id, group.id, { role: "admin" });
    const { token } = await openLink(group.id, owner.cookie);

    // Link first, then the button: the link stays.
    expect(code(await call("POST", `/invite-links/token/${token}/join`, lurker.cookie))).toBe("joinHeld");
    expect(code(await call("PUT", `/groups/${group.id}/membership`, lurker.cookie, {}))).toBe("joinHeld");
    expect((await heldJoins(lurker.id)).map((h) => h.kind)).toEqual(["invite_link"]);

    // Button first, then the link: the link replaces it.
    const other = await person();
    expect(code(await call("PUT", `/groups/${group.id}/membership`, other.cookie, {}))).toBe("joinHeld");
    expect((await heldJoins(other.id)).map((h) => h.kind)).toEqual(["join"]);
    expect(code(await call("POST", `/invite-links/token/${token}/join`, other.cookie))).toBe("joinHeld");
    expect((await heldJoins(other.id)).map((h) => h.kind)).toEqual(["invite_link"]);

    // And an open-link signup's activation over a kept join press (the SQL side of the same rule).
    const third = await person();
    await call("PUT", `/groups/${group.id}/membership`, third.cookie, {});
    await createMembership(third.id, group.id, { status: "invited" });
    const linkId = (await admin<{ id: string }[]>`SELECT id FROM group_invite_links WHERE group_id = ${group.id}`)[0]!.id;
    await admin`INSERT INTO group_invite_link_joins (link_id, user_id) VALUES (${linkId}, ${third.id})`;
    await withData({ id: third.id, isStaff: false }, (ctx) =>
      identityVerificationRepo.holdLinkInvitedMemberships(ctx, third.id),
    );
    expect((await heldJoins(third.id)).map((h) => h.kind)).toEqual(["link_signup"]);

    // Straight in, all three: nobody lands in the approval queue.
    for (const who of [lurker, other, third]) {
      await grantTo(who.id);
      expect(await membership(group.id, who.id)).toBe("active");
    }
  });

  it("asks an invited person no questions when their join is kept, as the join itself would not", async () => {
    const owner = await person({ verified: true });
    const group = await createGroup({ privacyLevel: "private_group" });
    await admin`UPDATE groups SET requires_approval = true, application_questions = '["Hvorfor?"]'::jsonb WHERE id = ${group.id}`;
    await createMembership(owner.id, group.id, { role: "admin" });
    const invited = await person();
    await createMembership(invited.id, group.id, { status: "invited" });
    await createInvite({ groupId: group.id, invitedById: owner.id, email: invited.email, userId: invited.id });
    const stranger = await person();

    requiredFrom(PAST);
    // The invitation lets them straight in, so nothing is asked: kept, not a 422.
    expect(code(await call("PUT", `/groups/${group.id}/membership`, invited.cookie, {}))).toBe("joinHeld");
    expect(await heldJoins(invited.id)).toHaveLength(1);
    // A stranger applies, and an application answers the questions.
    expect((await call("PUT", `/groups/${group.id}/membership`, stranger.cookie, {})).statusCode).toBe(422);
    expect(await heldJoins(stranger.id)).toEqual([]);

    await grantTo(invited.id);
    expect(await membership(group.id, invited.id)).toBe("active");
  });

  it("refuses now what the join would refuse later, instead of keeping it", async () => {
    requiredFrom(PAST);
    const owner = await person({ verified: true });
    const group = await createGroup({ privacyLevel: "private_group" });
    await createMembership(owner.id, group.id, { role: "admin" });

    // Left while suspended, and the suspension is still running.
    const suspended = await person();
    await admin`
      INSERT INTO memberships (user_id, group_id, status, role, banned_until, suspended_until)
      VALUES (${suspended.id}, ${group.id}, 'banned', 'member', now() + interval '7 days', now() + interval '7 days')`;
    const res = await call("PUT", `/groups/${group.id}/membership`, suspended.cookie, {});
    expect(res.statusCode).toBe(403);
    expect(code(res)).not.toBe("joinHeld");
    expect(await heldJoins(suspended.id)).toEqual([]);

    // Removed from the group, then following an invitation: nothing is kept.
    const expelled = await person();
    await createMembership(expelled.id, group.id, { status: "expelled" });
    const invite = await createInvite({ groupId: group.id, invitedById: owner.id, email: expelled.email });
    const accept = await call("POST", `/invites/token/${invite.token}/accept`, expelled.cookie);
    expect(accept.statusCode).toBe(403);
    expect(code(accept)).not.toBe("joinHeld");
    expect(await heldJoins(expelled.id)).toEqual([]);
  });

  it("lets a join press replace a kept link once that link is dead", async () => {
    requiredFrom(PAST);
    const lurker = await person();
    const owner = await person({ verified: true });
    const group = await createGroup({ privacyLevel: "private_group" });
    await createMembership(owner.id, group.id, { role: "admin" });
    const { id: linkId, token } = await openLink(group.id, owner.cookie);
    expect(code(await call("POST", `/invite-links/token/${token}/join`, lurker.cookie))).toBe("joinHeld");
    expect((await call("DELETE", `/invite-links/${linkId}`, owner.cookie)).statusCode).toBeLessThan(300);

    // The link is gone; the button is what they have left, and it is not lost.
    expect(code(await call("PUT", `/groups/${group.id}/membership`, lurker.cookie, {}))).toBe("joinHeld");
    expect((await heldJoins(lurker.id)).map((h) => h.kind)).toEqual(["join"]);
    await grantTo(lurker.id);
    expect(await membership(group.id, lurker.id)).toBe("pending");
  });

  it("runs what was kept when the date is cleared: the rollback strands nothing", async () => {
    requiredFrom(PAST);
    const lurker = await person();
    const other = await person();
    const group = await createGroup();
    await call("PUT", `/groups/${group.id}/membership`, lurker.cookie, {});
    await call("PUT", `/groups/${group.id}/membership`, other.cookie, {});
    // Still on: neither the sweep nor their own call runs it.
    await runCompleteHeldJob();
    expect(code(await call("POST", "/me/verification/complete-held", lurker.cookie))).toBe(
      "identityVerificationRequired",
    );
    expect(await membership(group.id, lurker.id)).toBeNull();

    requiredFrom(null);
    // Their own call, unverified as they are...
    const res = await call("POST", "/me/verification/complete-held", lurker.cookie);
    expect(res.statusCode, res.body).toBe(200);
    expect(await membership(group.id, lurker.id)).toBe("active");
    // ...and the sweep, for the one who never comes back to press anything.
    await runCompleteHeldJob();
    expect(await membership(group.id, other.id)).toBe("active");
    expect(await heldJoins(other.id)).toEqual([]);
  });

  it("undoes only the wish when an invitation sits beside the kept join", async () => {
    requiredFrom(PAST);
    const owner = await person({ verified: true });
    const group = await createGroup({ privacyLevel: "private_group" });
    await createMembership(owner.id, group.id, { role: "admin" });
    const invited = await person();
    await createMembership(invited.id, group.id, { status: "invited" });
    const invite = await createInvite({
      groupId: group.id,
      invitedById: owner.id,
      email: invited.email,
      userId: invited.id,
    });
    await call("PUT", `/groups/${group.id}/membership`, invited.cookie, {});
    expect(await heldJoins(invited.id)).toHaveLength(1);

    expect((await call("DELETE", `/groups/${group.id}/membership`, invited.cookie)).statusCode).toBe(204);
    expect(await heldJoins(invited.id)).toEqual([]);
    // The invitation is still theirs to take up.
    expect(await membership(group.id, invited.id)).toBe("invited");
    expect(await admin`SELECT 1 FROM invites WHERE id = ${invite.id}`).toHaveLength(1);
    // A second press, with nothing kept, is the ordinary leave.
    expect((await call("DELETE", `/groups/${group.id}/membership`, invited.cookie)).statusCode).toBe(204);
    expect(await membership(group.id, invited.id)).toBeNull();
  });

  it("drops a kept join when the person leaves, and a kept group when they cancel it", async () => {
    requiredFrom(PAST);
    const lurker = await person();
    const group = await createGroup();
    await call("PUT", `/groups/${group.id}/membership`, lurker.cookie, {});
    expect(await heldJoins(lurker.id)).toHaveLength(1);

    // No membership row, and still a 204: the kept join was what there was to leave.
    expect((await call("DELETE", `/groups/${group.id}/membership`, lurker.cookie)).statusCode).toBe(204);
    expect(await heldJoins(lurker.id)).toEqual([]);
    expect((await call("DELETE", `/groups/${group.id}/membership`, lurker.cookie)).statusCode).toBe(404);

    const name = uniq("Fortrudt");
    await call("POST", "/group-creation-requests", lurker.cookie, { groupName: name, privacyLevel: "secret_group" });
    const kept = (await call("GET", "/me/verification", lurker.cookie)).json<{
      data: { heldGroupCreations: { id: number; groupName: string }[] };
    }>().data.heldGroupCreations;
    expect(kept).toEqual([{ id: expect.any(Number), groupName: name }]);

    // Somebody else's is a 404, and it stays.
    const other = await person();
    expect((await call("DELETE", `/me/held-group-creations/${kept[0]!.id}`, other.cookie)).statusCode).toBe(404);
    expect((await call("DELETE", `/me/held-group-creations/${kept[0]!.id}`, lurker.cookie)).statusCode).toBe(204);
    expect((await call("DELETE", `/me/held-group-creations/${kept[0]!.id}`, lurker.cookie)).statusCode).toBe(404);

    // Verified afterwards, neither comes back.
    await grantTo(lurker.id);
    expect(await membership(group.id, lurker.id)).toBeNull();
    expect(await admin`SELECT 1 FROM groups WHERE name = ${name}`).toHaveLength(0);
  });

  it("makes the group once when two completions run at the same time", async () => {
    requiredFrom(PAST);
    const lurker = await person();
    const group = await createGroup();
    const name = uniq("Kun en");
    await call("PUT", `/groups/${group.id}/membership`, lurker.cookie, {});
    await call("POST", "/group-creation-requests", lurker.cookie, { groupName: name, privacyLevel: "secret_group" });
    await verify(lurker.id);

    const log = app.log;
    const runs = await Promise.all([
      completeHeld(lurker.id, log),
      completeHeld(lurker.id, log),
      completeHeld(lurker.id, log),
      call("POST", "/me/verification/complete-held", lurker.cookie),
    ]);
    expect(await admin`SELECT 1 FROM groups WHERE name = ${name}`).toHaveLength(1);
    expect(await membership(group.id, lurker.id)).toBe("active");
    // Reported by exactly one of them.
    const direct = runs.slice(0, 3) as Awaited<ReturnType<typeof completeHeld>>[];
    const viaRoute = (runs[3] as Awaited<ReturnType<typeof call>>).json<{
      data: { joins: unknown[]; createdGroups: unknown[] };
    }>().data;
    expect(direct.reduce((n, r) => n + r.createdGroups.length, 0) + viaRoute.createdGroups.length).toBe(1);
    expect(direct.reduce((n, r) => n + r.joins.length, 0) + viaRoute.joins.length).toBe(1);
    expect(await heldJoins(lurker.id)).toEqual([]);
    expect(await admin`SELECT 1 FROM held_group_creations WHERE user_id = ${lurker.id}`).toHaveLength(0);
  });

  it("gives a kept row that keeps failing a few attempts, then leaves it to the person's own call", async () => {
    requiredFrom(PAST);
    const lurker = await person();
    const group = await createGroup();
    await call("PUT", `/groups/${group.id}/membership`, lurker.cookie, {});
    await verify(lurker.id);
    // Not the group's refusal (a Problem), but a fault: the join cannot be written.
    await admin.unsafe(`
      CREATE FUNCTION pg_temp_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'boom'; END $$;
      CREATE TRIGGER held_fail BEFORE INSERT ON memberships FOR EACH ROW
        WHEN (NEW.user_id = ${lurker.id}) EXECUTE FUNCTION pg_temp_fail();`);
    const attempts = async () =>
      (await admin<{ attempts: number }[]>`SELECT attempts FROM held_joins WHERE user_id = ${lurker.id}`)[0]?.attempts;
    try {
      for (let i = 1; i <= HELD_MAX_ATTEMPTS; i += 1) {
        await runCompleteHeldJob();
        expect(await attempts()).toBe(i);
      }
      // The sweep has stopped: the row is not found, and not tried again.
      await runCompleteHeldJob();
      expect(await attempts()).toBe(HELD_MAX_ATTEMPTS);
    } finally {
      await admin.unsafe(`DROP TRIGGER held_fail ON memberships; DROP FUNCTION pg_temp_fail();`);
    }
    // The person's own call still tries it, and with the fault gone it runs.
    const res = await call("POST", "/me/verification/complete-held", lurker.cookie);
    expect(res.json<{ data: { joins: unknown[] } }>().data.joins).toHaveLength(1);
    expect(await membership(group.id, lurker.id)).toBe("active");
  });

  it("keeps an open-link signup's membership through the activation, until verification", async () => {
    requiredFrom(PAST);
    const owner = await person({ verified: true });
    const group = await createGroup({ privacyLevel: "private_group" });
    await createMembership(owner.id, group.id, { role: "admin" });
    const { token } = await openLink(group.id, owner.cookie);
    const email = `${uniq("link")}@example.test`;

    const signup = await call("POST", `/invite-links/token/${token}/registrations`, undefined, {
      email,
      firstName: "Lone",
      lastName: "Link",
    });
    expect(signup.statusCode, signup.body).toBe(202);
    const activation = /\/login\/opret-konto\/([\w.]+)/.exec(outbox.to(email)[0]!.text)![1]!;
    const activated = await call("POST", "/registrations/activate", undefined, {
      token: activation,
      password: "et-langt-nok-kodeord",
    });
    expect(activated.statusCode, activated.body).toBe(200);
    const userId = activated.json<{ data: { user: { id: number } } }>().data.user.id;

    // The account is live and signed in; the membership still grants nothing.
    expect(await membership(group.id, userId)).toBe("invited");
    expect(await heldJoins(userId)).toEqual([{ group_id: String(group.id), kind: "link_signup" }]);

    await grantTo(userId);
    expect(await membership(group.id, userId)).toBe("active");
    expect(await heldJoins(userId)).toEqual([]);
  });

  it("keeps the launch page's group for a signed-in creator and makes it on verification", async () => {
    requiredFrom(PAST);
    const lurker = await person();
    const name = uniq("Vores gade");
    const res = await call("POST", "/group-creation-requests", lurker.cookie, {
      groupName: name,
      groupDescription: "Naboer",
      privacyLevel: "private_group",
    });
    expect(res.statusCode).toBe(403);
    expect(code(res)).toBe("groupCreationHeld");
    expect(await admin`SELECT 1 FROM groups WHERE name = ${name}`).toHaveLength(0);

    const mine = await call("GET", "/me/verification", lurker.cookie);
    expect(mine.json<{ data: { heldGroupCreations: unknown } }>().data.heldGroupCreations).toEqual([
      { id: expect.any(Number), groupName: name },
    ]);

    const verified = await call("POST", "/me/identity-verification", lurker.cookie, {
      idToken: idToken(uniq("mitid-subject")),
    });
    const created = verified.json<{ data: { completed: { createdGroups: { id: number; name: string }[] } } }>().data
      .completed.createdGroups;
    expect(created).toHaveLength(1);
    expect(created[0]!.name).toBe(name);
    expect(
      (await admin<{ role: string }[]>`
        SELECT role FROM memberships WHERE group_id = ${created[0]!.id} AND user_id = ${lurker.id}`)[0]!.role,
    ).toBe("admin");
    expect(await admin`SELECT 1 FROM held_group_creations WHERE user_id = ${lurker.id}`).toHaveLength(0);
  });

  it("signs the launch page's new creator in and keeps the group, at the mailed link", async () => {
    requiredFrom(PAST);
    const email = `${uniq("stifter")}@example.test`;
    const name = uniq("Ny forening");
    await call("POST", "/group-creation-requests", undefined, {
      firstName: "Stine",
      lastName: "Stifter",
      email,
      groupName: name,
      privacyLevel: "secret_group",
    });
    const token = /\/opret-faellesskab\/bekraeft\/(\S+)/.exec(outbox.to(email).at(-1)!.text)![1]!;

    const res = await call("POST", "/group-creation-requests/redeem", undefined, { token });
    expect(res.statusCode).toBe(403);
    expect(code(res)).toBe("groupCreationHeld");
    // Signed in all the same: the cookie is on the refusal.
    const cookie = res.cookies.find((c) => c.name === "_t");
    expect(cookie?.value).toBeTruthy();
    const me = await call("GET", "/me", `_t=${cookie!.value}`);
    expect(me.json<{ data: { email: string } | null }>().data?.email).toBe(email);
    expect(await admin`SELECT 1 FROM groups WHERE name = ${name}`).toHaveLength(0);
    expect(
      await admin`SELECT 1 FROM held_group_creations h JOIN users u ON u.id = h.user_id WHERE u.email = ${email}`,
    ).toHaveLength(1);
  });

  it("holds nothing and refuses nothing for a verified person, or before the date", async () => {
    const group = await createGroup();
    const lurker = await person();
    requiredFrom(FUTURE);
    expect((await call("PUT", `/groups/${group.id}/membership`, lurker.cookie, {})).statusCode).toBe(201);

    requiredFrom(PAST);
    const member = await person({ verified: true });
    expect((await call("PUT", `/groups/${group.id}/membership`, member.cookie, {})).statusCode).toBe(201);
    expect(await heldJoins(lurker.id)).toEqual([]);
    expect(await heldJoins(member.id)).toEqual([]);
  });

  it("runs what is still kept when asked again, for a verified caller only", async () => {
    requiredFrom(PAST);
    const lurker = await person();
    const group = await createGroup();
    await call("PUT", `/groups/${group.id}/membership`, lurker.cookie, {});
    expect(code(await call("POST", "/me/verification/complete-held", lurker.cookie))).toBe(
      "identityVerificationRequired",
    );

    await verify(lurker.id);
    const res = await call("POST", "/me/verification/complete-held", lurker.cookie);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json<{ data: { joins: unknown[] } }>().data.joins).toHaveLength(1);
    expect(await membership(group.id, lurker.id)).toBe("active");
  });
});

describe("the announcement mail", () => {
  const send = (cookie: string) => call("POST", "/admin/verification/announcement", cookie);

  it("goes once per date to everybody unverified, and to nobody else", async () => {
    await admin`DELETE FROM verification_announcements`;
    const boss = await person({ admin: true, verified: true });
    const lurker = await person({ name: "Uverificeret Person" });
    const english = await person({ name: "English Reader" });
    await admin`UPDATE users SET locale = 'en' WHERE id = ${english.id}`;
    const verified = await person({ verified: true });
    const granted = await person();
    await call("PUT", `/admin/users/${granted.id}/theta-verification`, boss.cookie, { note: "testkonto", confirmedAdult: true });
    const bot = await createUser({ isBot: true });
    const reviewer = await createUser({ name: "Anmelderkonto" });
    await admin`UPDATE users SET review_account = true WHERE id = ${reviewer.id}`;
    const staged = await createUser({ staged: true });
    const inactive = await createUser({ active: false });
    const suspended = await createUser({ name: "Suspenderet" });
    await admin`UPDATE users SET suspended_till = now() + interval '30 days' WHERE id = ${suspended.id}`;
    const wasSuspended = await createUser({ name: "Tidligere Suspenderet" });
    await admin`UPDATE users SET suspended_till = now() - interval '1 day' WHERE id = ${wasSuspended.id}`;

    // No date, no announcement.
    expect((await send(boss.cookie)).statusCode).toBe(409);

    requiredFrom("2999-01-15");
    const status = async () =>
      (await call("GET", "/admin/verification", boss.cookie)).json<{
        data: { requiredFrom: string; unverifiedCount: number; announcement: unknown; cprConfigured: boolean };
      }>().data;
    expect(await status()).toMatchObject({ requiredFrom: "2999-01-15", announcement: null, cprConfigured: true });
    // What the confirm step quotes is what the job would mail.
    const quoted = (await status() as unknown as { announcementRecipientCount: number }).announcementRecipientCount;

    const res = await send(boss.cookie);
    expect(res.statusCode, res.body).toBe(202);
    expect(outbox.queue.for(QUEUES.verificationAnnouncement)).toEqual([{ requiredFrom: "2999-01-15" }]);
    expect((await status()).announcement).toMatchObject({ requiredFrom: "2999-01-15" });

    // The button is spent for this date.
    expect((await send(boss.cookie)).statusCode).toBe(409);
    expect(outbox.queue.for(QUEUES.verificationAnnouncement)).toHaveLength(1);

    await runVerificationAnnouncementJob({ requiredFrom: "2999-01-15" });
    const mails = outbox.ofKind("verification_announcement");
    const to = mails.map((m) => m.to);
    expect(to).toContain(lurker.email);
    expect(to).toContain(english.email);
    expect(to).toContain(wasSuspended.email);
    for (const skipped of [verified, granted, bot, reviewer, staged, inactive, suspended, boss]) {
      expect(to).not.toContain(skipped.email);
    }
    expect(new Set(to).size).toBe(to.length);
    expect(to).toHaveLength(quoted);

    const danish = mails.find((m) => m.to === lurker.email)!;
    expect(danish.subject).toContain("15. januar 2999");
    expect(danish.text).toContain("/indstillinger/verificering");
    expect(danish.text).toMatch(/Har du ikke MitID/);
    expect(danish.text).toMatch(/Administrerer du en gruppe/);
    expect(`${danish.subject}${danish.text}${danish.html}`).not.toContain("—");
    expect(mails.find((m) => m.to === english.email)!.subject).toContain("15 January 2999");

    // A new date is a new announcement.
    requiredFrom("2999-02-01");
    expect((await send(boss.cookie)).statusCode).toBe(202);
  });

  it("says \"nu\" and \"siden\" when it is sent after the date", async () => {
    await admin`DELETE FROM verification_announcements`;
    const boss = await person({ admin: true, verified: true });
    const lurker = await person({ name: "Sen Læser" });
    const english = await person({ name: "Late Reader" });
    await admin`UPDATE users SET locale = 'en' WHERE id = ${english.id}`;
    requiredFrom("2026-11-30");
    expect(verificationPolicy().enforced).toBe(true);
    expect((await send(boss.cookie)).statusCode).toBe(202);

    await runVerificationAnnouncementJob({ requiredFrom: "2026-11-30" });
    const mails = outbox.ofKind("verification_announcement");
    const danish = mails.find((m) => m.to === lurker.email)!;
    expect(danish.subject).toBe("Nu skal du være verificeret for at deltage på Theta");
    expect(danish.text).toContain("Verificering er nu et krav");
    expect(danish.text).toContain("Siden 30. november 2026 skal alle på Theta");
    expect(danish.text).toContain("Indtil du er verificeret, kan du ikke godkende medlemmer");
    expect(danish.text).not.toMatch(/Fra 30\. november/);
    expect(danish.text).toMatch(/Har du ikke MitID/);
    expect(`${danish.subject}${danish.text}${danish.html}`).not.toContain("—");
    // One solid, centred button: "Verificer din bruger".
    expect(danish.html).toContain(">Verificer din bruger</a>");
    expect(danish.html).toMatch(/<td align="center" style="text-align:center;/);
    expect(danish.html).not.toMatch(/<a [^>]*background-image[^>]*>Verificer din bruger/);
    const en = mails.find((m) => m.to === english.email)!;
    expect(en.subject).toBe("You now need to be verified to take part on Theta");
    expect(en.text).toContain("Since 30 November 2026");
  });

  it("does not spend the send while mail is switched off", async () => {
    await admin`DELETE FROM verification_announcements`;
    const boss = await person({ admin: true, verified: true });
    requiredFrom(FUTURE);
    process.env.THETA_EMAILS_ENABLED = "0";
    resetConfig();
    try {
      const res = await send(boss.cookie);
      expect(res.statusCode).toBe(422);
      expect(code(res)).toBe("emailDisabled");
      expect(await admin`SELECT 1 FROM verification_announcements`).toHaveLength(0);
    } finally {
      process.env.THETA_EMAILS_ENABLED = "1";
      resetConfig();
    }
  });
});
