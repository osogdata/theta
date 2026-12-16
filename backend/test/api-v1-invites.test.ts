import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildServer } from "../src/server.ts";
import { hashToken } from "../src/auth/tokens.ts";
import { copiedInviteToken, inviteTokenFor, shortInviteToken } from "../src/modules/auth/tokens.ts";
import {
  admin,
  closeFactories,
  createGroup,
  createMembership,
  createUser,
  uniq,
  type SeededGroup,
  type SeededUser,
} from "./factories.ts";
import { signIn } from "./groups-factories.ts";
import { installMailOutbox, restoreMailOutbox, type MailOutbox } from "./mail-helpers.ts";

/**
 * §2.5 — Invitations.
 *
 * The three properties this file is here for:
 *
 *  1. NO TOKEN EVER RIDES ON A READ (A9). The legacy list re-derived a live
 *     token for every pending invitation and shipped it, so one admin screen
 *     handed its reader the credential to accept every outstanding invitation
 *     in the group. The list is scanned for the token, the URL and the
 *     `token_hash`, not merely checked for a `token` key.
 *  2. A SPENT INVITATION IS 410 AND AN UNKNOWN ONE IS 404 (§1.5) — and the
 *     410 discloses NOTHING about the group, which is the whole reason
 *     drizzle/0017 added a second, narrower SECURITY DEFINER function instead
 *     of widening drizzle/0002's.
 *  3. THE TOKEN PATH WORKS FOR A SECRET GROUP (A10), anonymously. That is what
 *     the escape hatch exists for, and a regression in it is invisible from
 *     every other test in the suite.
 */

let app: FastifyInstance;
let outbox: MailOutbox;

let owner: SeededUser;
let moderator: SeededUser;
let member: SeededUser;
let stranger: SeededUser;
let invitee: SeededUser; //   has an account, is invited
let bannedUser: SeededUser;
/** Shares `group` with the owner, is not in `otherG`: the by-name arm's subject. */
let peer: SeededUser;
/** A staged invite placeholder that has been given an ACTIVE membership by hand. */
let placeholder: SeededUser;

let group: SeededGroup;
let secretG: SeededGroup;
/** A second group the owner administers, so `peer` can be invited INTO something. */
let otherG: SeededGroup;

let peerName = "";
let strangerName = "";

const cookies: Record<string, string> = {};
const CLIENT = { "x-theta-client": "theta-test/1.0" };
const MISSING = 987_654_321;

beforeAll(async () => {
  app = await buildServer();
  await app.ready();
  outbox = installMailOutbox();

  owner = await createUser({ name: "Ejer" });
  moderator = await createUser({ name: "Moderator" });
  member = await createUser({ name: "Medlem" });
  invitee = await createUser({ name: "Inviteret" });
  bannedUser = await createUser({ name: "Udelukket" });
  // Unique names: the by-name search is asserted on, and the throwaway database
  // is shared with every other file in the same worker.
  peerName = uniq("Peer");
  strangerName = uniq("Ukendt");
  peer = await createUser({ name: peerName });
  placeholder = await createUser({ name: uniq("Pladsholder"), staged: true });
  stranger = await createUser({ name: strangerName });

  for (const [name, user] of Object.entries({
    owner,
    moderator,
    member,
    stranger,
    invitee,
    bannedUser,
    peer,
  })) {
    cookies[name] = await signIn(user.id);
  }

  group = await createGroup({ privacyLevel: "public_group", slug: uniq("aaben") });
  secretG = await createGroup({ privacyLevel: "secret_group", slug: uniq("hemmelig") });

  await createMembership(owner.id, group.id, { role: "admin" });
  await createMembership(moderator.id, group.id, { role: "moderator" });
  await createMembership(member.id, group.id);
  await createMembership(bannedUser.id, group.id, { status: "banned" });
  await createMembership(owner.id, secretG.id, { role: "admin" });

  otherG = await createGroup({ privacyLevel: "private_group", slug: uniq("anden") });
  await createMembership(owner.id, otherG.id, { role: "admin" });

  // `peer` shares `group` with the owner and nothing else; `stranger` shares
  // nothing with anybody. That one difference is the whole by-name scope.
  await createMembership(peer.id, group.id);
  await createMembership(placeholder.id, group.id);
});

afterAll(async () => {
  restoreMailOutbox();
  await app.close();
  await closeFactories();
});

function get(url: string, who?: string) {
  return app.inject({
    method: "GET",
    url,
    ...(who ? { headers: { cookie: cookies[who]! } } : {}),
  });
}

function write(
  method: "POST" | "PUT" | "PATCH" | "DELETE",
  url: string,
  who: string | null,
  body?: unknown,
  extra: Record<string, string> = {},
) {
  return app.inject({
    method,
    url,
    headers: { ...CLIENT, ...(who ? { cookie: cookies[who]! } : {}), ...extra },
    ...(body === undefined ? {} : { payload: body as object }),
  });
}

const strip = (b: string) => b.replace(/"requestId":"[^"]*"/, '"requestId":"*"');
let keySeed = 0;
const newKey = () => `invite-key-${(keySeed += 1)}-${Math.random().toString(36).slice(2)}`;

async function invite(
  groupSlug: string,
  who: string,
  email: string,
): Promise<{ id: number; body: string; status: number }> {
  const res = await write("POST", `/api/v1/groups/${groupSlug}/invites`, who, { email }, {
    "idempotency-key": newKey(),
  });
  return {
    id: res.statusCode === 201 ? res.json<{ data: { id: number } }>().data.id : 0,
    body: res.body,
    status: res.statusCode,
  };
}

describe("POST /api/v1/groups/{ref}/invites", () => {
  it("invites a NEW address, emails a signup link, and answers one shape", async () => {
    const email = `${uniq("ny")}@example.test`;
    outbox.clear();

    const res = await write("POST", `/api/v1/groups/${group.slug}/invites`, "owner", { email }, {
      "idempotency-key": newKey(),
    });
    expect(res.statusCode).toBe(201);
    const data = res.json<{ data: Record<string, unknown> }>().data;
    expect(data.email).toBe(email);
    // ONE shape: `user` says whether the address already had an account, where
    // the legacy body made the caller branch on `existing_user`.
    expect(data.user).toBeNull();
    expect(data.invitedBy).toMatchObject({ id: owner.id });
    expect(res.headers.location).toBe(`/api/v1/invites/${data.id as number}`);

    const sent = outbox.to(email);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.kind).toBe("invite");
    // The invitation's own page since open sign-up (2026-12-02), not the form.
    expect(sent[0]!.text).toContain("/invitationer/");
  });

  it("invites a KNOWN address, creates the `invited` row, notifies AND mails the already-have-an-account mail", async () => {
    outbox.clear();
    const res = await write(
      "POST",
      `/api/v1/groups/${group.slug}/invites`,
      "owner",
      { email: invitee.email },
      { "idempotency-key": newKey() },
    );
    expect(res.statusCode).toBe(201);
    expect(res.json<{ data: { user: { id: number } } }>().data.user.id).toBe(invitee.id);

    const rows = await admin<{ status: string }[]>`
      SELECT status FROM memberships
       WHERE group_id = ${group.id} AND user_id = ${invitee.id}`;
    // `invited` grants NOTHING (src/db/visibility.ts); it is what accept flips.
    expect(rows[0]!.status).toBe("invited");

    /**
     * An admin who typed an ADDRESS expects the invitation in that inbox, so
     * it gets ONE mail — and never the stranger's "create an account" one
     * (OSO-467): it says the address already has an account.
     */
    const sent = outbox.to(invitee.email);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.kind).toBe("invite_existing_user");
    expect(sent[0]!.text).toContain("/invitationer/");
    expect(sent[0]!.text).not.toContain("/login/opret-konto");
    expect(sent[0]!.text).toContain("allerede en bruger på Theta");
    const notes = await admin<{ id: number; data: { invite_token?: string } }[]>`
      SELECT id, data FROM notifications
       WHERE user_id = ${invitee.id} AND notification_type = 1020`;
    expect(notes).toHaveLength(1);
    // The bell and the push only — the mail above is the one mail, whatever
    // the member's `groups` e-mail preference says.
    expect(
      await admin`SELECT 1 FROM pending_notification_emails WHERE notification_id = ${notes[0]!.id}`,
    ).toHaveLength(0);
    // The token rides in `data` so the href can address the invitation page —
    // the one address that also works for a SECRET group.
    expect(notes[0]!.data.invite_token).toEqual(expect.any(String));
  });

  it("does not mail an INACTIVE account 'log in as usual' — notification only", async () => {
    // A staged or never-activated account may have no password to log in with.
    const dormant = await createUser({ name: "Sovende", active: false });
    outbox.clear();
    const res = await write(
      "POST",
      `/api/v1/groups/${group.slug}/invites`,
      "owner",
      { email: dormant.email },
      { "idempotency-key": newKey() },
    );
    expect(res.statusCode).toBe(201);
    expect(outbox.to(dormant.email)).toHaveLength(0);
  });

  it("mails the account's STORED address, not the typed spelling", async () => {
    const cased = await createUser({ name: "Store Bogstaver" });
    outbox.clear();
    const res = await write(
      "POST",
      `/api/v1/groups/${group.slug}/invites`,
      "owner",
      { email: cased.email.toUpperCase() },
      { "idempotency-key": newKey() },
    );
    expect(res.statusCode).toBe(201);
    expect(outbox.to(cased.email)).toHaveLength(1);
  });

  it("CARRIES NO TOKEN AND NO URL in the response (A9)", async () => {
    const email = `${uniq("token")}@example.test`;
    const res = await write("POST", `/api/v1/groups/${group.slug}/invites`, "owner", { email }, {
      "idempotency-key": newKey(),
    });
    const id = res.json<{ data: { id: number } }>().data.id;
    expect(res.body).not.toContain(inviteTokenFor(id));
    expect(res.body).not.toContain("invite_url");
    expect(res.body).not.toContain("/invitationer/");
  });

  it("replays under the same Idempotency-Key without sending a second email", async () => {
    const email = `${uniq("replay")}@example.test`;
    const key = newKey();
    outbox.clear();

    const first = await write("POST", `/api/v1/groups/${group.slug}/invites`, "owner", { email }, {
      "idempotency-key": key,
    });
    expect(first.statusCode).toBe(201);

    const again = await write("POST", `/api/v1/groups/${group.slug}/invites`, "owner", { email }, {
      "idempotency-key": key,
    });
    expect(again.statusCode).toBe(201);
    expect(again.json<{ meta: { idempotentReplay?: boolean } }>().meta.idempotentReplay).toBe(
      true,
    );
    expect(again.json<{ data: { id: number } }>().data.id).toBe(
      first.json<{ data: { id: number } }>().data.id,
    );
    // The whole point: the invitee's inbox gets ONE message.
    expect(outbox.to(email)).toHaveLength(1);
  });

  it("does not write the invitation LINK into the idempotency record (A9)", async () => {
    /**
     * `once()` stores its work's result in `idempotency_keys.body` so a replay
     * can be served from it. Composing the email inside that result would
     * therefore write a LIVE INVITATION URL into a second table — the same
     * disclosure the legacy invite list made, one layer down and harder to
     * see. The message is built in a closure variable instead, and this is
     * what keeps it that way.
     */
    const email = `${uniq("nostore")}@example.test`;
    const res = await write("POST", `/api/v1/groups/${group.slug}/invites`, "owner", { email }, {
      "idempotency-key": newKey(),
    });
    const id = res.json<{ data: { id: number } }>().data.id;

    const stored = await admin<{ body: unknown }[]>`
      SELECT body FROM idempotency_keys ORDER BY created_at DESC LIMIT 5`;
    const text = JSON.stringify(stored);
    expect(text).not.toContain(inviteTokenFor(id));
    expect(text).not.toContain("opret-konto?invite=");
    expect(text).not.toContain("/invitationer/");
  });

  it("requires the Idempotency-Key (D13)", async () => {
    const res = await write("POST", `/api/v1/groups/${group.slug}/invites`, "owner", {
      email: `${uniq("nokey")}@example.test`,
    });
    expect(res.statusCode).toBe(400);
  });

  it("keeps every legacy refusal", async () => {
    // Already a member.
    expect((await invite(group.slug, "owner", member.email)).status).toBe(422);
    // Banned.
    expect((await invite(group.slug, "owner", bannedUser.email)).status).toBe(422);
    // Already invited (the row above).
    expect((await invite(group.slug, "owner", invitee.email)).status).toBe(422);
    // The same address twice.
    const email = `${uniq("dobbelt")}@example.test`;
    expect((await invite(group.slug, "owner", email)).status).toBe(201);
    expect((await invite(group.slug, "owner", email)).status).toBe(422);
  });

  it("refuses the second of two invitations of one person at once, as it would a moment later, and writes nothing", async () => {
    // Sentry THETA-APP-9W: both passed the check, the second insert failed with a 500.
    const twice = await createUser({ name: uniq("Dobbeltklik") });
    let raced!: Promise<{ id: number; body: string; status: number }>;
    await admin.begin(async (tx) => {
      // The first invitation's row, not yet committed: the second cannot see it.
      await tx`INSERT INTO memberships (user_id, group_id, status, role)
               VALUES (${twice.id}, ${group.id}, 'invited', 'member')`;
      raced = invite(group.slug, "owner", twice.email);
      const deadline = Date.now() + 10_000;
      for (;;) {
        const [row] = await admin<{ waiting: boolean }[]>`
          SELECT count(*) > 0 AS waiting FROM pg_stat_activity
           WHERE datname = current_database() AND wait_event_type = 'Lock'
             AND query ILIKE 'insert into "memberships"%'`;
        if (row!.waiting) break;
        if (Date.now() > deadline) throw new Error("the second invitation never waited on the first");
        await new Promise((r) => setTimeout(r, 20));
      }
    });

    const second = await raced;
    expect(second.status).toBe(422);
    expect(strip(second.body)).toBe(strip((await invite(group.slug, "owner", twice.email)).body));
    const left = await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM invites WHERE group_id = ${group.id} AND user_id = ${twice.id}`;
    expect(left[0]!.n).toBe(0);
  });

  it("lets any member of a PUBLIC group invite, and refuses a stranger to a secret group with 404", async () => {
    // drizzle/0177: anybody may join a public group, so every member may invite.
    expect((await invite(group.slug, "moderator", `${uniq("a")}@example.test`)).status).toBe(
      201,
    );
    expect((await invite(group.slug, "member", `${uniq("b")}@example.test`)).status).toBe(201);

    const denied = await write(
      "POST",
      `/api/v1/groups/${secretG.slug}/invites`,
      "stranger",
      { email: `${uniq("c")}@example.test` },
      { "idempotency-key": newKey() },
    );
    const missing = await write(
      "POST",
      `/api/v1/groups/${MISSING}/invites`,
      "stranger",
      { email: `${uniq("d")}@example.test` },
      { "idempotency-key": newKey() },
    );
    expect(denied.statusCode).toBe(404);
    expect(strip(denied.body)).toBe(strip(missing.body));
  });

  it("refuses a malformed address", async () => {
    const res = await write("POST", `/api/v1/groups/${group.slug}/invites`, "owner", {
      email: "ikke-en-adresse",
    }, { "idempotency-key": newKey() });
    expect(res.statusCode).toBe(422);
  });
});

// POST /groups/{ref}/invites — the BY-PERSON arm (OSO-441)

/**
 * Inviting somebody you know by name, without learning their address.
 *
 * Two properties, and neither is worth anything without the other:
 *
 *  1. THE SCOPE. `userId` resolves ONLY for somebody the inviter already
 *     shares an active group with — the same `sharesGroup` fact that filters
 *     `GET /users?messageableBy=me`, the picker this arm exists to serve. The
 *     search and the write are asserted TOGETHER, per person, because a scope
 *     that is wider on the write than on the search feeding it is a hole that
 *     needs no client bug to open.
 *
 *  2. THE REDACTION. An invitation that names an ACCOUNT does not disclose
 *     that account's address — not on the creation response, not on the admin
 *     list, and not on the token document an admin can mint for themselves
 *     with "Kopiér link". All three roads are walked here, because a redaction
 *     on one of them is a redaction in name only.
 */
/**
 * WHO MAY INVITE TO A PRIVATE GROUP (drizzle/0177). The group chooses: admins
 * (the default), moderators and admins, or every member. The route and the
 * policies (`app_can_invite`) are walked together: a member's invitation of
 * somebody with an account writes the `invited` membership under RLS.
 */
describe("POST /api/v1/groups/{ref}/invites — who may invite", () => {
  let closed: SeededGroup;

  beforeAll(async () => {
    closed = await createGroup({ privacyLevel: "private_group", slug: uniq("lukket") });
    await createMembership(owner.id, closed.id, { role: "admin" });
    await createMembership(moderator.id, closed.id, { role: "moderator" });
    await createMembership(member.id, closed.id);
  });

  const setPolicy = async (policy: "members" | "moderators" | "admins") => {
    const res = await write("PATCH", `/api/v1/groups/${closed.slug}`, "owner", { whoCanInvite: policy });
    expect(res.statusCode).toBe(200);
    expect(res.json<{ data: { whoCanInvite: string } }>().data.whoCanInvite).toBe(policy);
  };
  const canInviteFlag = async (who: string) =>
    (await get(`/api/v1/groups/${closed.slug}`, who)).json<{ data: { can: { invite: boolean } } }>().data.can.invite;

  it("starts at admins only", async () => {
    expect((await invite(closed.slug, "moderator", `${uniq("m")}@example.test`)).status).toBe(403);
    expect((await invite(closed.slug, "member", `${uniq("m")}@example.test`)).status).toBe(403);
    expect(await canInviteFlag("member")).toBe(false);
    expect(await canInviteFlag("owner")).toBe(true);
  });

  it("lets moderators in when the group says moderators", async () => {
    await setPolicy("moderators");
    expect((await invite(closed.slug, "moderator", `${uniq("m")}@example.test`)).status).toBe(201);
    expect((await invite(closed.slug, "member", `${uniq("m")}@example.test`)).status).toBe(403);
    expect(await canInviteFlag("moderator")).toBe(true);
    expect(await canInviteFlag("member")).toBe(false);
  });

  it("lets a member invite an account, writing its `invited` row, but not read the list", async () => {
    await setPolicy("members");
    expect(await canInviteFlag("member")).toBe(true);
    const someone = await createUser({ name: uniq("Ny") });
    expect((await invite(closed.slug, "member", someone.email)).status).toBe(201);
    const rows = await admin<{ status: string }[]>`
      SELECT status FROM memberships WHERE group_id = ${closed.id} AND user_id = ${someone.id}`;
    expect(rows).toEqual([{ status: "invited" }]);
    // The list and deleting stay with the admins.
    expect((await get(`/api/v1/groups/${closed.slug}/invites`, "member")).statusCode).toBe(404);
  });

  it("tells a member an address is already invited by somebody else, without showing them that invitation", async () => {
    const email = `${uniq("dobbelt")}@example.test`;
    expect((await invite(closed.slug, "owner", email)).status).toBe(201);
    const again = await invite(closed.slug, "member", email);
    expect(again.status).toBe(422);
    expect(again.body).toContain("allerede sendt en invitation");
  });

  it("does not let a member invite back somebody the group expelled", async () => {
    const out = await createUser({ name: uniq("Bortvist") });
    await createMembership(out.id, closed.id, { status: "expelled" });
    const refused = await invite(closed.slug, "member", out.email);
    expect(refused.status).toBe(422);
    expect(refused.body).toContain("Kun en administrator");
    expect((await invite(closed.slug, "owner", out.email)).status).toBe(201);
  });

  it("keeps a members-only sub-group with its admins, whatever it says: accepting also joins the parent", async () => {
    const sub = await createGroup({ privacyLevel: "private_group", slug: uniq("under"), parentId: closed.id, audience: "members_only" });
    await createMembership(owner.id, sub.id, { role: "admin" });
    await createMembership(member.id, sub.id);
    await admin`UPDATE groups SET who_can_invite = 'members' WHERE id = ${sub.id}`;
    expect((await invite(sub.slug, "member", `${uniq("u")}@example.test`)).status).toBe(403);
    expect((await get(`/api/v1/groups/${sub.slug}`, "member")).json<{ data: { can: { invite: boolean } } }>().data.can.invite).toBe(false);
    expect((await invite(sub.slug, "owner", `${uniq("u")}@example.test`)).status).toBe(201);
  });

  it("limits how many invitations a member who is not an admin sends an hour", async () => {
    await setPolicy("members");
    const busy = await createUser({ name: uniq("Travl") });
    cookies.busy = await signIn(busy.id);
    await createMembership(busy.id, closed.id);
    for (let i = 0; i < 20; i++) {
      expect((await invite(closed.slug, "busy", `${uniq("mange")}@example.test`)).status).toBe(201);
    }
    const stopped = await invite(closed.slug, "busy", `${uniq("mange")}@example.test`);
    expect(stopped.status).toBe(429);
    expect(stopped.body).toContain("20 invitationer i timen");
    // Admins keep today's rule.
    expect((await invite(closed.slug, "owner", `${uniq("mange")}@example.test`)).status).toBe(201);
  });

  it("refuses a suspended member", async () => {
    const quiet = await createUser({ name: uniq("Pause") });
    cookies.quiet = await signIn(quiet.id);
    await createMembership(quiet.id, closed.id);
    await admin`UPDATE memberships SET suspended_until = now() + interval '1 day'
                 WHERE group_id = ${closed.id} AND user_id = ${quiet.id}`;
    expect((await invite(closed.slug, "quiet", `${uniq("s")}@example.test`)).status).toBe(403);
  });
});

describe("POST /api/v1/groups/{ref}/invites — by person (OSO-441)", () => {
  function inviteBy(groupSlug: string, who: string, body: Record<string, unknown>) {
    return write("POST", `/api/v1/groups/${groupSlug}/invites`, who, body, {
      "idempotency-key": newKey(),
    });
  }

  it("invites a person from a SHARED group and never echoes their address", async () => {
    outbox.clear();
    const res = await inviteBy(otherG.slug, "owner", { userId: peer.id });
    expect(res.statusCode).toBe(201);

    const data = res.json<{
      data: { id: number; email: string | null; user: { id: number } };
    }>().data;
    expect(data.user.id).toBe(peer.id);
    // The whole point: the inviter picked a NAME and gets a name back.
    expect(data.email).toBeNull();
    expect(res.body).not.toContain(peer.email);

    // Below the resolution the two arms are one path: an `invited` row, which
    // grants nothing (src/db/visibility.ts). Inviting BY PERSON always means
    // the address has an account, so this arm is never the mail one.
    const rows = await admin<{ status: string }[]>`
      SELECT status FROM memberships
       WHERE group_id = ${otherG.id} AND user_id = ${peer.id}`;
    expect(rows[0]!.status).toBe("invited");
    expect(outbox.to(peer.email)).toHaveLength(0);
    expect(
      await admin`SELECT 1 FROM notifications
                   WHERE user_id = ${peer.id} AND notification_type = 1020`,
    ).toHaveLength(1);
  });

  it("keeps the address off the admin list AND off the token document", async () => {
    const list = await get(`/api/v1/groups/${otherG.slug}/invites?limit=100`, "owner");
    expect(list.statusCode).toBe(200);
    const rows = list.json<{
      data: { id: number; email: string | null; user: { id: number } | null }[];
    }>().data;
    const mine = rows.find((r) => r.user?.id === peer.id);
    expect(mine).toBeDefined();
    expect(mine!.email).toBeNull();
    expect(list.body).not.toContain(peer.email);

    /**
     * THE BACK DOOR, WALKED. An admin may mint the invitation link for
     * themselves and open it, and `GET /invites/token/{token}` is a PUBLIC
     * read that named the address unconditionally. Redacting only the admin
     * list would have left this one wide open.
     */
    const link = await write("POST", `/api/v1/invites/${mine!.id}/link`, "owner");
    expect(link.statusCode).toBe(200);
    const url = link.json<{ data: { url: string } }>().data.url;
    const token = url.split("/invitationer/")[1]!;
    const doc = await get(`/api/v1/invites/token/${encodeURIComponent(token)}`);
    expect(doc.statusCode).toBe(200);
    const pub = doc.json<{ data: { email: string | null; isExistingUser: boolean } }>().data;
    expect(pub.isExistingUser).toBe(true);
    expect(pub.email).toBeNull();
    expect(doc.body).not.toContain(peer.email);
  });

  it("a person you share NO group with is neither findable nor invitable", async () => {
    /**
     * THE SEARCH SIDE. The picker is `GET /users?messageableBy=me&sharedGroupsOnly=true` (OSO-1576); if the
     * stranger surfaced there the write below would never be asked to refuse.
     */
    const found = await get(
      `/api/v1/users?messageableBy=me&sharedGroupsOnly=true&q=${encodeURIComponent(strangerName)}`,
      "owner",
    );
    expect(found.statusCode).toBe(200);
    expect(found.json<{ data: { id: number }[] }>().data).toHaveLength(0);

    // The control: the same call for somebody who IS in a shared group.
    const visible = await get(
      `/api/v1/users?messageableBy=me&sharedGroupsOnly=true&q=${encodeURIComponent(peerName)}`,
      "owner",
    );
    expect(visible.json<{ data: { id: number }[] }>().data.map((u) => u.id)).toContain(peer.id);

    /**
     * THE WRITE SIDE, and it must be the SAME 404 an id that names nobody
     * gets: a 403 here would confirm the account exists, and ids are
     * sequential and walkable.
     */
    const denied = await inviteBy(otherG.slug, "owner", { userId: stranger.id });
    const missing = await inviteBy(otherG.slug, "owner", { userId: MISSING });
    expect(denied.statusCode).toBe(404);
    expect(strip(denied.body)).toBe(strip(missing.body));

    // And nothing was written for them.
    const rows = await admin<{ id: number }[]>`
      SELECT id FROM invites WHERE group_id = ${otherG.id} AND user_id = ${stranger.id}`;
    expect(rows).toHaveLength(0);
  });

  it("refuses yourself and a STAGED placeholder with the same 404 (DS13)", async () => {
    // `sharesGroup` is false for the viewer themself, so self needs no arm.
    expect((await inviteBy(otherG.slug, "owner", { userId: owner.id })).statusCode).toBe(404);
    /**
     * The placeholder DOES hold an active membership in `group` — it is seeded
     * that way on purpose, so the refusal can only come from DS13 and not from
     * the scope. Nobody agreed to that account; it must not be invitable by
     * name.
     */
    expect(
      (await inviteBy(otherG.slug, "owner", { userId: placeholder.id })).statusCode,
    ).toBe(404);
  });

  it("keeps every legacy refusal on the by-person arm too", async () => {
    // `peer` was invited by the first test in this block.
    expect((await inviteBy(otherG.slug, "owner", { userId: peer.id })).statusCode).toBe(422);
    // Already an active member, named by id rather than by address.
    expect((await inviteBy(group.slug, "owner", { userId: member.id })).statusCode).toBe(422);
    // A non-admin of a group that keeps inviting to its admins is 403,
    // whichever field they use (drizzle/0177).
    expect((await inviteBy(otherG.slug, "member", { userId: peer.id })).statusCode).toBe(403);
  });

  it("insists on EXACTLY ONE of email and userId", async () => {
    expect((await inviteBy(otherG.slug, "owner", {})).statusCode).toBe(422);
    expect(
      (
        await inviteBy(otherG.slug, "owner", {
          email: `${uniq("begge")}@example.test`,
          userId: peer.id,
        })
      ).statusCode,
    ).toBe(422);
  });
});

describe("GET /api/v1/groups/{ref}/invites", () => {
  it("lists pending invitations for an admin — WITH NO TOKEN IN THE PAYLOAD (A9)", async () => {
    const email = `${uniq("liste")}@example.test`;
    const made = await invite(group.slug, "owner", email);
    expect(made.status).toBe(201);

    const res = await get(`/api/v1/groups/${group.slug}/invites?limit=100`, "owner");
    expect(res.statusCode).toBe(200);
    const rows = res.json<{ data: { id: number; email: string }[] }>().data;
    expect(rows.map((r) => r.email)).toContain(email);

    // Not "no `token` key" — no token, anywhere in the bytes.
    for (const row of rows) {
      expect(res.body).not.toContain(inviteTokenFor(row.id));
      expect(res.body).not.toContain(hashToken(inviteTokenFor(row.id)));
    }
    expect(res.body).not.toContain("/invitationer/");
    expect(res.body).not.toContain("opret-konto?invite=");
  });

  it("pages, newest first, with no total", async () => {
    const res = await get(`/api/v1/groups/${group.slug}/invites?limit=1`, "owner");
    expect(res.statusCode).toBe(200);
    const page = res.json<{ page: Record<string, unknown> }>().page;
    expect(page).not.toHaveProperty("total");
    expect(page.hasMore).toBe(true);

    const next = await get(
      `/api/v1/groups/${group.slug}/invites?limit=1&cursor=${encodeURIComponent(
        page.nextCursor as string,
      )}`,
      "owner",
    );
    expect(next.statusCode).toBe(200);
    expect(next.json<{ data: { id: number }[] }>().data[0]!.id).not.toBe(
      res.json<{ data: { id: number }[] }>().data[0]!.id,
    );
  });

  it("is a 404 for everyone below ADMIN — the same answer the stats and the export give", async () => {
    const missing = await get(`/api/v1/groups/${MISSING}/invites`, "moderator");
    expect(missing.statusCode).toBe(404);
    for (const who of ["moderator", "member", "stranger", undefined]) {
      const res = await get(`/api/v1/groups/${group.slug}/invites`, who);
      expect(res.statusCode, `invites as ${who ?? "anonymous"}`).toBe(404);
      expect(strip(res.body)).toBe(strip(missing.body));
    }
  });
});

// POST /invites/{id}/link, /resend, DELETE /invites/{id}

describe("the id-addressed invite verbs", () => {
  it("mints the link ON DEMAND, and only for the group's admin", async () => {
    const email = `${uniq("link")}@example.test`;
    const made = await invite(group.slug, "owner", email);

    const res = await write("POST", `/api/v1/invites/${made.id}/link`, "owner");
    expect(res.statusCode).toBe(200);
    const url = res.json<{ data: { url: string } }>().data.url;
    // A new address goes to the invitation's page (2026-12-02), whose
    // "Ny på Theta? Opret konto" opens the form pre-filled by the token.
    expect(url).toContain("/invitationer/");
    // Not the mailed token (OSO-2228): a signup through this one confirms the address by mail.
    expect(url).toContain(copiedInviteToken(made.id, inviteTokenFor(made.id)));
    expect(url).not.toContain(shortInviteToken(made.id, inviteTokenFor(made.id)));

    // Everyone else: 404, never 403 — invite ids are sequential and walkable.
    for (const who of ["moderator", "member", "stranger"]) {
      expect(
        (await write("POST", `/api/v1/invites/${made.id}/link`, who)).statusCode,
        who,
      ).toBe(404);
    }
    expect((await write("POST", `/api/v1/invites/${made.id}/link`, null)).statusCode).toBe(401);
  });

  it("mints the accept/decline link for an address that already has an account", async () => {
    const other = await createUser({ name: "Anden" });
    const made = await invite(group.slug, "owner", other.email);
    const res = await write("POST", `/api/v1/invites/${made.id}/link`, "owner");
    expect(res.json<{ data: { url: string } }>().data.url).toContain("/invitationer/");
  });

  it("resends, 202, and rate-limits to one per minute with meta.retryAfter", async () => {
    const email = `${uniq("gensend")}@example.test`;
    const made = await invite(group.slug, "owner", email);
    outbox.clear();

    // Freshly created: `updated_at` is now, so the first resend is refused.
    const tooSoon = await write("POST", `/api/v1/invites/${made.id}/resend`, "owner");
    expect(tooSoon.statusCode).toBe(429);
    const error = tooSoon.json<{ error: { code: string; retryAfter: number } }>().error;
    expect(error.code).toBe("rateLimited");
    expect(error.retryAfter).toBeGreaterThan(0);
    expect(outbox.to(email)).toHaveLength(0);

    // Age the row past the cooldown — the limiter IS `updated_at`.
    await admin`
      UPDATE invites SET updated_at = now() - interval '2 minutes' WHERE id = ${made.id}`;
    const sent = await write("POST", `/api/v1/invites/${made.id}/resend`, "owner");
    expect(sent.statusCode).toBe(202);
    expect(outbox.to(email)).toHaveLength(1);

    // …and the resend bumped it again, so the next one is refused.
    expect((await write("POST", `/api/v1/invites/${made.id}/resend`, "owner")).statusCode).toBe(
      429,
    );
  });

  it("resends to an existing account as the already-have-an-account mail, plus a notification", async () => {
    const known = await createUser({ name: "Kendt" });
    const made = await invite(group.slug, "owner", known.email);
    await admin`
      UPDATE invites SET updated_at = now() - interval '2 minutes' WHERE id = ${made.id}`;
    outbox.clear();

    const sent = await write("POST", `/api/v1/invites/${made.id}/resend`, "owner");
    expect(sent.statusCode).toBe(202);
    const mails = outbox.to(known.email);
    expect(mails).toHaveLength(1);
    expect(mails[0]!.kind).toBe("invite_existing_user");
    expect(mails[0]!.text).toContain("/invitationer/");
    // One from the create, one from the resend — and neither queues a mail of
    // its own on top of the one above.
    const notes = await admin<{ id: number }[]>`
      SELECT id FROM notifications
       WHERE user_id = ${known.id} AND notification_type = 1020`;
    expect(notes).toHaveLength(2);
    expect(
      await admin`SELECT 1 FROM pending_notification_emails WHERE user_id = ${known.id}`,
    ).toHaveLength(0);
  });

  it("revokes: 204, the row goes, and so does the `invited` membership", async () => {
    const target = await createUser({ name: "Fortrudt" });
    const made = await invite(group.slug, "owner", target.email);
    expect(
      (
        await admin`SELECT 1 FROM memberships WHERE group_id = ${group.id} AND user_id = ${target.id}`
      ).length,
    ).toBe(1);

    const res = await write("DELETE", `/api/v1/invites/${made.id}`, "owner");
    expect(res.statusCode).toBe(204);
    expect((await admin`SELECT 1 FROM invites WHERE id = ${made.id}`).length).toBe(0);
    // Otherwise the invitee keeps a row that `can.join` reads.
    expect(
      (
        await admin`SELECT 1 FROM memberships WHERE group_id = ${group.id} AND user_id = ${target.id}`
      ).length,
    ).toBe(0);

    // The token stops working, and stops being distinguishable from a guess.
    const token = inviteTokenFor(made.id);
    const gone = await get(`/api/v1/invites/token/${token}`);
    expect(gone.statusCode).toBe(404);
  });

  it("404s an id that does not exist, for an admin as for anyone else", async () => {
    expect((await write("POST", `/api/v1/invites/${MISSING}/link`, "owner")).statusCode).toBe(
      404,
    );
    expect((await write("DELETE", `/api/v1/invites/${MISSING}`, "owner")).statusCode).toBe(404);
  });
});

// GET /invites/token/{token} — anonymous, and it must work for a SECRET group

describe("GET /api/v1/invites/token/{token}", () => {
  it("resolves ANONYMOUSLY for a SECRET group (A10)", async () => {
    const email = `${uniq("hemmelig")}@example.test`;
    const made = await invite(secretG.slug, "owner", email);
    expect(made.status).toBe(201);

    // The same viewer cannot see the group at all…
    expect((await get(`/api/v1/groups/${secretG.slug}`)).statusCode).toBe(404);
    // …and the invitation still resolves, because the token is the capability.
    const res = await get(`/api/v1/invites/token/${inviteTokenFor(made.id)}`);
    expect(res.statusCode).toBe(200);
    const data = res.json<{ data: Record<string, unknown> }>().data;
    expect(data.groupSlug).toBe(String(secretG.id));
    expect(data.email).toBe(email);
    expect(data.isExistingUser).toBe(false);
    // And NOTHING about the group beyond its name and slug.
    expect(data).not.toHaveProperty("privacyLevel");
    expect(data).not.toHaveProperty("memberCount");
    expect(data).not.toHaveProperty("groupId");
    // Who sent it, and the group's picture (none here), as the open link's page has them (2026-12-02).
    expect(data.inviter).toMatchObject({ name: expect.any(String), avatar: { small: expect.any(String) } });
    expect(data.groupCoverImageUrl).toBeNull();
  });

  /**
   * OSO-1233: the invitee reads what the group says about itself BEFORE they
   * accept — anonymously and for a Skjult group too, because its id (the slug
   * above) already opens its page, description included (OSO-932).
   */
  it("carries the group's description as its page draws it, and null when it has none", async () => {
    type Data = { data: { groupDescriptionHtml: string | null } };
    await admin`UPDATE groups SET description = ${"Vi mødes **hver tirsdag**."} WHERE id = ${secretG.id}`;
    const made = await invite(secretG.slug, "owner", `${uniq("beskrivelse")}@example.test`);
    const res = await get(`/api/v1/invites/token/${inviteTokenFor(made.id)}`);
    const html = res.json<Data>().data.groupDescriptionHtml;
    expect(html).toContain("<strong>hver tirsdag</strong>");
    // The same rendering the group page hands the holder of its id.
    const page = await get(`/api/v1/groups/${secretG.id}`);
    expect(page.json<{ data: { descriptionHtml: string } }>().data.descriptionHtml).toBe(html);

    await admin`UPDATE groups SET description = ${"   "} WHERE id = ${secretG.id}`;
    const blank = await get(`/api/v1/invites/token/${inviteTokenFor(made.id)}`);
    expect(blank.json<Data>().data.groupDescriptionHtml).toBeNull();
  });

  it("404s an unknown token", async () => {
    const res = await get(`/api/v1/invites/token/${"f".repeat(64)}`);
    expect(res.statusCode).toBe(404);
  });

  it("410s a SPENT invitation, and says nothing about the group", async () => {
    const email = `${uniq("brugt")}@example.test`;
    const made = await invite(group.slug, "owner", email);
    await admin`UPDATE invites SET accepted_at = now() WHERE id = ${made.id}`;

    const res = await get(`/api/v1/invites/token/${inviteTokenFor(made.id)}`);
    expect(res.statusCode).toBe(410);
    expect(res.json<{ error: { code: string } }>().error.code).toBe("gone");
    expect(res.body).not.toContain(group.slug);
    expect(res.body).not.toContain(email);
  });

  /**
   * OSO-1211: the invitee who joined and follows the same link again is sent
   * back into the group, and ONLY they (as an active member) learn which group
   * it was. Anonymous, a signed-in stranger, a co-member (RLS hides the row
   * from them), a banned member and the invitee after leaving all
   * keep the 410 that names nothing.
   */
  it("gives a SPENT invitation's group back to its invitee once they are an active member, and to nobody else", async () => {
    const target = await createUser({ name: "Igen" });
    cookies.again = await signIn(target.id);
    const made = await invite(group.slug, "owner", target.email);
    const url = `/api/v1/invites/token/${inviteTokenFor(made.id)}`;
    expect((await write("POST", `${url}/accept`, "again")).statusCode).toBe(200);

    const mine = await get(url, "again");
    expect(mine.statusCode).toBe(200);
    expect(mine.json<{ data: unknown }>().data).toMatchObject({
      groupSlug: String(group.id),
      groupName: group.name,
      alreadyMember: true,
      email: null,
    });

    for (const who of [undefined, "stranger", "member", "bannedUser"]) {
      const res = await get(url, who);
      expect(res.statusCode).toBe(410);
      expect(res.body).not.toContain(group.name);
      expect(res.body).not.toContain(`"${group.id}"`);
    }

    // Left the group: the link is just spent again.
    await admin`DELETE FROM memberships WHERE group_id = ${group.id} AND user_id = ${target.id}`;
    expect((await get(url, "again")).statusCode).toBe(410);
  });

  it("says alreadyMember: false on a LIVE invitation", async () => {
    const made = await invite(group.slug, "owner", `${uniq("levende")}@example.test`);
    const res = await get(`/api/v1/invites/token/${inviteTokenFor(made.id)}`, "member");
    expect(res.json<{ data: { alreadyMember: boolean } }>().data.alreadyMember).toBe(false);
  });
});

// Invitations never expire (OSO-466)

/**
 * §2.5 once carried `expiresAt` on both payloads and the service shipped it as
 * `null` forever, because nothing here expires an invitation. The decision was
 * to make that the contract rather than build a column: an invitation is live
 * until it is accepted, declined or revoked. So neither payload may advertise
 * an expiry at all, and revoking is the one way to take a link back.
 */
describe("invitations never expire", () => {
  it("advertises no expiresAt on either payload, and a revoked link is a plain 404", async () => {
    const target = await createUser({ name: "Udloeb" });
    const made = await invite(group.slug, "owner", target.email);
    expect(made.status).toBe(201);
    const token = inviteTokenFor(made.id);

    const listed = await get(`/api/v1/groups/${group.slug}/invites`, "owner");
    const row = listed.json<{ data: { id: number }[] }>().data.find((r) => r.id === made.id);
    expect(row).toBeDefined();
    expect(row).not.toHaveProperty("expiresAt");

    const held = await get(`/api/v1/invites/token/${token}`);
    expect(held.statusCode).toBe(200);
    expect(held.json<{ data: unknown }>().data).not.toHaveProperty("expiresAt");

    // The only way a live link stops working: revoked, and then it is
    // indistinguishable from a guess (404, not 410 — 410 is a SPENT one).
    expect((await write("DELETE", `/api/v1/invites/${made.id}`, "owner")).statusCode).toBe(204);
    expect((await get(`/api/v1/invites/token/${token}`)).statusCode).toBe(404);
  });
});

// accept / decline

describe("POST /api/v1/invites/token/{token}/accept", () => {
  it("makes the invitee an ACTIVE member and answers with the group", async () => {
    const target = await createUser({ name: "Accepterer" });
    cookies.accepter = await signIn(target.id);
    const made = await invite(group.slug, "owner", target.email);

    const res = await write(
      "POST",
      `/api/v1/invites/token/${inviteTokenFor(made.id)}/accept`,
      "accepter",
    );
    expect(res.statusCode).toBe(200);
    expect(res.json<{ data: { group: { slug: string } } }>().data.group.slug).toBe(String(group.id));

    const rows = await admin<{ status: string }[]>`
      SELECT status FROM memberships
       WHERE group_id = ${group.id} AND user_id = ${target.id}`;
    expect(rows[0]!.status).toBe("active");
    // The invitation is spent, and the same link now says so.
    const again = await get(`/api/v1/invites/token/${inviteTokenFor(made.id)}`);
    expect(again.statusCode).toBe(410);
  });

  it("401s when signed out — explicitly (§2.5), where the legacy route said 403", async () => {
    const target = await createUser({ name: "Ikke logget ind" });
    const made = await invite(group.slug, "owner", target.email);
    const res = await write(
      "POST",
      `/api/v1/invites/token/${inviteTokenFor(made.id)}/accept`,
      null,
    );
    expect(res.statusCode).toBe(401);
  });

  it("403s a signed-in viewer at a DIFFERENT address — the one right 403 on a token path", async () => {
    const target = await createUser({ name: "Den rigtige" });
    const made = await invite(group.slug, "owner", target.email);
    const res = await write(
      "POST",
      `/api/v1/invites/token/${inviteTokenFor(made.id)}/accept`,
      "stranger",
    );
    expect(res.statusCode).toBe(403);
  });

  it("does NOT undo a ban", async () => {
    const made = await invite(group.slug, "owner", `${uniq("ban")}@example.test`);
    // Point the invitation at the banned user's address the way an admin
    // inviting a fresh address that later turns out to be theirs would.
    await admin`
      UPDATE invites SET email = ${bannedUser.email}, user_id = NULL WHERE id = ${made.id}`;
    const res = await write(
      "POST",
      `/api/v1/invites/token/${inviteTokenFor(made.id)}/accept`,
      "bannedUser",
    );
    expect(res.statusCode).toBe(403);
    const rows = await admin<{ status: string }[]>`
      SELECT status FROM memberships
       WHERE group_id = ${group.id} AND user_id = ${bannedUser.id}`;
    expect(rows[0]!.status).toBe("banned");
  });
});

describe("POST /api/v1/invites/token/{token}/decline", () => {
  it("records declinedAt and NEVER acceptedAt (quirk A3)", async () => {
    const target = await createUser({ name: "Afviser" });
    const made = await invite(group.slug, "owner", target.email);

    const res = await write(
      "POST",
      `/api/v1/invites/token/${inviteTokenFor(made.id)}/decline`,
      null,
    );
    expect(res.statusCode).toBe(200);
    expect(res.json<{ data: { declinedAt: string | null } }>().data.declinedAt).not.toBeNull();

    const rows = await admin<{ accepted_at: Date | null; declined_at: Date | null }[]>`
      SELECT accepted_at, declined_at FROM invites WHERE id = ${made.id}`;
    // The plugin called `invite.accept!` here, so every refusal was recorded
    // as an acceptance and the two outcomes were indistinguishable afterwards.
    expect(rows[0]!.accepted_at).toBeNull();
    expect(rows[0]!.declined_at).not.toBeNull();

    // The `invited` membership row goes with it.
    expect(
      (
        await admin`SELECT 1 FROM memberships WHERE group_id = ${group.id} AND user_id = ${target.id}`
      ).length,
    ).toBe(0);

    // And the link is spent: 410, not 404.
    expect((await get(`/api/v1/invites/token/${inviteTokenFor(made.id)}`)).statusCode).toBe(410);
  });

  it("is ANONYMOUS by the spec — the holder of the link may decline it", async () => {
    const made = await invite(group.slug, "owner", `${uniq("anon")}@example.test`);
    const res = await write(
      "POST",
      `/api/v1/invites/token/${inviteTokenFor(made.id)}/decline`,
      null,
    );
    expect(res.statusCode).toBe(200);
  });

  it("does NOT touch an ACTIVE or BANNED membership — the function's narrowness", async () => {
    /**
     * `app_decline_invite_by_token_hash` (drizzle/0017) is SECURITY DEFINER
     * and is reachable ANONYMOUSLY, so what it may destroy is the whole
     * question. It deletes a row that is still `invited` and nothing else:
     * declining an invitation is not a way to leave a group you are already in,
     * and it is certainly not a way to clear a ban.
     */
    const active = await createUser({ name: "Allerede medlem" });
    await createMembership(active.id, group.id);
    const made = await invite(group.slug, "owner", `${uniq("aktiv")}@example.test`);
    await admin`
      UPDATE invites SET email = ${active.email}, user_id = ${active.id} WHERE id = ${made.id}`;

    const res = await write(
      "POST",
      `/api/v1/invites/token/${inviteTokenFor(made.id)}/decline`,
      null,
    );
    expect(res.statusCode).toBe(200);
    const rows = await admin<{ status: string }[]>`
      SELECT status FROM memberships
       WHERE group_id = ${group.id} AND user_id = ${active.id}`;
    expect(rows[0]!.status).toBe("active");

    // The same, for a ban.
    const made2 = await invite(group.slug, "owner", `${uniq("bandit")}@example.test`);
    await admin`
      UPDATE invites SET email = ${bannedUser.email}, user_id = ${bannedUser.id}
       WHERE id = ${made2.id}`;
    await write("POST", `/api/v1/invites/token/${inviteTokenFor(made2.id)}/decline`, null);
    const banRows = await admin<{ status: string }[]>`
      SELECT status FROM memberships
       WHERE group_id = ${group.id} AND user_id = ${bannedUser.id}`;
    expect(banRows[0]!.status).toBe("banned");
  });

  it("cannot undo an ACCEPTANCE", async () => {
    const target = await createUser({ name: "Allerede accepteret" });
    cookies.acceptedAlready = await signIn(target.id);
    const made = await invite(group.slug, "owner", target.email);
    expect(
      (
        await write(
          "POST",
          `/api/v1/invites/token/${inviteTokenFor(made.id)}/accept`,
          "acceptedAlready",
        )
      ).statusCode,
    ).toBe(200);

    const res = await write(
      "POST",
      `/api/v1/invites/token/${inviteTokenFor(made.id)}/decline`,
      null,
    );
    expect(res.statusCode).toBe(410);
    const rows = await admin<{ accepted_at: Date | null; declined_at: Date | null }[]>`
      SELECT accepted_at, declined_at FROM invites WHERE id = ${made.id}`;
    expect(rows[0]!.accepted_at).not.toBeNull();
    expect(rows[0]!.declined_at).toBeNull();
    // …and the membership the acceptance created survives.
    const membership = await admin<{ status: string }[]>`
      SELECT status FROM memberships
       WHERE group_id = ${group.id} AND user_id = ${target.id}`;
    expect(membership[0]!.status).toBe("active");
  });

  it("404s an unknown token and 410s one already spent", async () => {
    expect(
      (await write("POST", `/api/v1/invites/token/${"a".repeat(64)}/decline`, null)).statusCode,
    ).toBe(404);

    const made = await invite(group.slug, "owner", `${uniq("igen")}@example.test`);
    await write("POST", `/api/v1/invites/token/${inviteTokenFor(made.id)}/decline`, null);
    expect(
      (await write("POST", `/api/v1/invites/token/${inviteTokenFor(made.id)}/decline`, null))
        .statusCode,
    ).toBe(410);
  });
});
