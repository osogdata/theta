import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resetConfig } from "../src/config.ts";
import { RecordingQueue, setJobQueue } from "../src/modules/notifications/queue.ts";
import { buildServer } from "../src/server.ts";
import { as, createSignedInUser, signIn, type Session } from "./auth-helpers.ts";
import { admin, createGroup, createMembership, uniq, type SeededGroup, type SeededUser } from "./factories.ts";
import {
  FRONTEND,
  restoreEnv,
  appCall,
  appToken,
  card,
  consent,
  createConnectedApp,
  installedGroup,
  type SeededApp,
} from "./interop-app-fixtures.ts";

/**
 * THE APP API (contracts §4, task T4): a connected app posts into the groups
 * it is installed in — as itself or as a consenting member — keeps its card up
 * to date, and rings bells. Bare JSON in and out, `{error:{code,message}}` on
 * failure, a client-credentials token as the only credential.
 */

const saved = { THETA_INTEROP: process.env.THETA_INTEROP, FRONTEND_URL: process.env.FRONTEND_URL };

let server: FastifyInstance;
let vores: SeededApp;
let token: string;
let group: SeededGroup;
let otherGroup: SeededGroup;
let formand: SeededUser; // member, consented
let stranger: SeededUser; // consented, not a member
let noConsent: SeededUser; // member, never consented
let revoked: SeededUser; // member, consent revoked
let outsider: SeededUser; // no consent, in no installed group
let noPostsScope: SeededUser; // member, consented to sign-in but not to `posts`
let formandSession: Session;

beforeAll(async () => {
  process.env.THETA_INTEROP = "1";
  process.env.FRONTEND_URL = FRONTEND;
  resetConfig();
  setJobQueue(new RecordingQueue());
  server = await buildServer();

  vores = await createConnectedApp({ name: "Vores DN" });
  token = await appToken(server, vores);
  group = await installedGroup(vores, { name: "DN Testby" });
  otherGroup = await createGroup({ slug: uniq("ikke-installeret") });

  formand = await createSignedInUser({ name: "Jens Møller" });
  stranger = await createSignedInUser({ name: "Mette Lund" });
  noConsent = await createSignedInUser({ name: "Karen Holm" });
  revoked = await createSignedInUser({ name: "Ole Bach" });
  outsider = await createSignedInUser({ name: "Uden Forbindelse" });
  noPostsScope = await createSignedInUser({ name: "Bo Kjær" });
  await createMembership(formand.id, group.id);
  await createMembership(noConsent.id, group.id);
  await createMembership(revoked.id, group.id);
  await createMembership(stranger.id, otherGroup.id);
  await createMembership(noPostsScope.id, group.id);
  await consent(formand.id, vores.id);
  await consent(stranger.id, vores.id);
  await consent(revoked.id, vores.id, true);
  await consent(noPostsScope.id, vores.id, false, ["email", "openid", "profile", "verifications"]);
  formandSession = await signIn(server, formand.email);
});

afterAll(async () => {
  await server.close();
  restoreEnv(saved);
  resetConfig();
});

async function feed(session: Session | null, ref: string | number = group.id) {
  const res = await as(server, session, { method: "GET", url: `/api/v1/groups/${ref}/posts` });
  expect(res.statusCode, res.body).toBe(200);
  return res.json().data as Array<Record<string, any>>;
}

async function postRow(id: string | number) {
  const [row] = await admin<{ author_id: string; via_app_id: string | null; group_id: string; title: string | null }[]>`
    SELECT author_id, via_app_id, group_id, title FROM posts WHERE id = ${Number(id)}`;
  return row!;
}

describe("auth and scope", () => {
  it("refuses a call with no token, a garbage token and a person's session", async () => {
    const none = await server.inject({ method: "GET", url: "/api/v1/app/groups" });
    expect(none.statusCode).toBe(401);
    expect(none.json().error.code).toBe("unauthenticated");

    const garbage = await appCall(server, "nope", "GET", "/groups");
    expect(garbage.statusCode).toBe(401);

    const session = await server.inject({
      method: "GET",
      url: "/api/v1/app/groups",
      headers: { cookie: formandSession.cookie },
    });
    expect(session.statusCode).toBe(401);
  });

  it("lists the installed groups, and only those, in bare JSON", async () => {
    const res = await appCall(server, token, "GET", "/groups");
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual({
      groups: [{ id: String(group.id), slug: group.slug, name: "DN Testby", parentId: null, baseLocation: null }],
    });
  });

  it("is a 404 for a group the app is not installed in, and for one that does not exist", async () => {
    for (const ref of [otherGroup.slug, "findes-ikke"]) {
      const res = await appCall(server, token, "POST", "/posts", {
        group: ref,
        author: { type: "app" },
        body: "Hej",
      });
      expect(res.statusCode, res.body).toBe(404);
      expect(res.json().error.code).toBe("notFound");
    }
  });
});

describe("POST /app/posts", () => {
  it("writes the post as the app's bot, visible in the group with the app's name, logo and card", async () => {
    const c = card();
    const res = await appCall(server, token, "POST", "/posts", {
      group: group.slug,
      author: { type: "app" },
      title: "Ny proces: Naturplan",
      body: "Afdelingerne bedes give input **inden fristen**.",
      card: c,
      externalId: c.externalId,
    });
    expect(res.statusCode, res.body).toBe(201);
    const body = res.json();
    expect(Object.keys(body).sort()).toEqual(["id", "url"]);
    expect(typeof body.id).toBe("string");
    expect(body.url).toBe(`${FRONTEND}/grupper/${group.id}/opslag/${body.id}`);

    const row = await postRow(body.id);
    expect(Number(row.author_id)).toBe(vores.botUserId);
    expect(Number(row.via_app_id)).toBe(vores.id);

    const posts = await feed(null);
    const post = posts.find((p) => String(p.id) === body.id)!;
    expect(post, "the app's post is in the public group's feed").toBeDefined();
    expect(post.author.id).toBe(vores.botUserId);
    expect(post.viaApp).toEqual({ name: "Vores DN", logoUrl: "https://app.example.test/logo.png", postedAsApp: true });
    expect(post.appCard).toMatchObject({
      externalId: c.externalId,
      title: c.title,
      subtitle: c.subtitle,
      badge: { text: "Afventer godkendelse", tone: "warning" },
      fields: c.fields,
      body: c.body,
      link: c.link,
      app: { name: "Vores DN", logoUrl: "https://app.example.test/logo.png" },
    });
    // Signed out: no button is anybody's to press.
    expect(post.appCard.actions).toEqual([]);
  });

  it("refuses to post as a person who never consented, revoked, or is not a member: 403 userNotEligible", async () => {
    for (const person of [noConsent, revoked, stranger]) {
      const res = await appCall(server, token, "POST", "/posts", {
        group: group.slug,
        author: { type: "user", sub: String(person.id) },
        body: "Mit høringssvar",
      });
      expect(res.statusCode, `${person.email}: ${res.body}`).toBe(403);
      expect(res.json().error.code).toBe("userNotEligible");
    }
    const bogus = await appCall(server, token, "POST", "/posts", {
      group: group.slug,
      author: { type: "user", sub: "not-a-sub" },
      body: "x",
    });
    expect(bogus.statusCode).toBe(403);
    expect(bogus.json().error.code).toBe("userNotEligible");
  });

  it("refuses to post or comment as an unverified person once verification is mandatory (OSO-1577)", async () => {
    // The App API is not a session surface: `defineRoute`'s gate never sees it.
    const lurker = await createSignedInUser({ name: "Uverificeret Medlem" });
    await createMembership(lurker.id, group.id);
    await consent(lurker.id, vores.id);
    const asLurker = (body: string) =>
      appCall(server, token, "POST", "/posts", {
        group: group.slug,
        author: { type: "user", sub: String(lurker.id) },
        body,
      });
    const before = await asLurker("Før datoen");
    expect(before.statusCode, before.body).toBe(201);

    process.env.THETA_VERIFICATION_REQUIRED_FROM = "2020-01-01";
    resetConfig();
    try {
      const refused = await asLurker("Efter datoen");
      expect(refused.statusCode, refused.body).toBe(403);
      expect(refused.json().error.code).toBe("userNotEligible");
      const comment = await appCall(server, token, "POST", `/posts/${before.json().id}/comments`, {
        author: { type: "user", sub: String(lurker.id) },
        body: "Heller ikke en kommentar",
      });
      expect(comment.statusCode, comment.body).toBe(403);
      expect(comment.json().error.code).toBe("userNotEligible");
      const [n] = await admin<{ n: number }[]>`SELECT count(*)::int AS n FROM posts WHERE author_id = ${lurker.id}`;
      expect(n!.n).toBe(1);

      // The app may still write as itself, and as the person once they are verified.
      const asApp = await appCall(server, token, "POST", "/posts", {
        group: group.slug,
        author: { type: "app" },
        body: "Fra appen selv",
      });
      expect(asApp.statusCode, asApp.body).toBe(201);
      await admin`
        INSERT INTO user_profiles (user_id, verified_at) VALUES (${lurker.id}, now())
        ON CONFLICT (user_id) DO UPDATE SET verified_at = now()`;
      expect((await asLurker("Verificeret")).statusCode).toBe(201);
    } finally {
      delete process.env.THETA_VERIFICATION_REQUIRED_FROM;
      resetConfig();
    }
  });

  it("refuses to post as a member whose consent lacks the `posts` scope, and writes nothing in their name", async () => {
    const res = await appCall(server, token, "POST", "/posts", {
      group: group.slug,
      author: { type: "user", sub: String(noPostsScope.id) },
      body: "Uden lov til at skrive",
      externalId: uniq("uden-posts"),
    });
    expect(res.statusCode, res.body).toBe(403);
    expect(res.json().error.code).toBe("userNotEligible");
    const [n] = await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM posts WHERE author_id = ${noPostsScope.id}`;
    expect(n!.n).toBe(0);
  });

  it("answers a sub without consent the same in a members-only subgroup, member or not (OSO-1208)", async () => {
    // The group is looked up AS the person, and a members-only subgroup's row is not there for
    // someone outside it and its parent (0136): before the consent came first, that was a 404 for
    // them and a 403 for a member, so an app could probe who belongs without anyone's consent.
    const parent = await createGroup({ name: uniq("DN Landsforening") });
    const closed = await installedGroup(vores, { parentId: parent.id, audience: "members_only" });
    const inside = await createSignedInUser({ name: uniq("Medlem") });
    const parentOnly = await createSignedInUser({ name: uniq("Kun foreningen") });
    const outside = await createSignedInUser({ name: uniq("Ikke medlem") });
    await createMembership(inside.id, parent.id);
    await createMembership(inside.id, closed.id);
    await createMembership(parentOnly.id, parent.id);
    for (const person of [inside, parentOnly, outside]) {
      const res = await appCall(server, token, "POST", "/posts", {
        group: closed.slug,
        author: { type: "user", sub: String(person.id) },
        body: "Hvem er med?",
      });
      expect({ status: res.statusCode, code: res.json().error?.code }, person.email).toEqual({
        status: 403,
        code: "userNotEligible",
      });
    }
  });

  it("answers a replayed key the same in a members-only subgroup, whichever person it names (OSO-1208)", async () => {
    // The replay runs before the consent check, so its group must be read as the app, not as the
    // person: else a member heard 200 and a non-member 404 for the same key.
    const parent = await createGroup({ name: uniq("DN Landsforening") });
    const closed = await installedGroup(vores, { parentId: parent.id, audience: "members_only" });
    const inside = await createSignedInUser({ name: uniq("Medlem") });
    const outside = await createSignedInUser({ name: uniq("Ikke medlem") });
    await createMembership(inside.id, parent.id);
    await createMembership(inside.id, closed.id);
    const key = uniq("lukket");
    const first = await appCall(server, token, "POST", "/posts", {
      group: closed.slug,
      author: { type: "app" },
      body: "Kun for medlemmer",
      externalId: key,
    });
    expect(first.statusCode, first.body).toBe(201);
    for (const person of [inside, outside]) {
      const res = await appCall(server, token, "POST", "/posts", {
        group: closed.slug,
        author: { type: "user", sub: String(person.id) },
        body: "Kun for medlemmer",
        externalId: key,
      });
      expect({ status: res.statusCode, body: res.json() }, person.email).toEqual({ status: 200, body: first.json() });
    }
  });

  it("posts AS a consenting member, via the app", async () => {
    const res = await appCall(server, token, "POST", "/posts", {
      group: String(group.id),
      author: { type: "user", sub: String(formand.id) },
      title: "Ny sag: Lokalplan 12",
      body: "Vi skal vurdere sagen.",
    });
    expect(res.statusCode, res.body).toBe(201);
    const row = await postRow(res.json().id);
    expect(Number(row.author_id)).toBe(formand.id);
    expect(Number(row.via_app_id)).toBe(vores.id);
    expect(row.title).toBe("Ny sag: Lokalplan 12");

    const post = (await feed(formandSession)).find((p) => String(p.id) === res.json().id)!;
    expect(post.author.id).toBe(formand.id);
    expect(post.viaApp).toEqual({ name: "Vores DN", logoUrl: "https://app.example.test/logo.png", postedAsApp: false });
    expect(post.appCard).toBeNull();
  });

  it("refuses to post as a person Theta's staff suspended (OSO-1596), until it is lifted", async () => {
    const post = () =>
      appCall(server, token, "POST", "/posts", {
        group: String(group.id),
        author: { type: "user", sub: String(formand.id) },
        body: "Skrevet mens kontoen er suspenderet",
      });
    await admin`UPDATE users SET suspended_till = '9999-12-31' WHERE id = ${formand.id}`;
    try {
      const refused = await post();
      expect(refused.statusCode, refused.body).toBe(403);
      expect(refused.json().error.code).toBe("userNotEligible");
    } finally {
      await admin`UPDATE users SET suspended_till = NULL WHERE id = ${formand.id}`;
    }
    expect((await post()).statusCode).toBe(201);
  });

  it("is idempotent on externalId: the same key twice is the same post, 200 the second time", async () => {
    const key = uniq("proces");
    const send = () =>
      appCall(server, token, "POST", "/posts", {
        group: group.slug,
        author: { type: "app" },
        body: "Ingen kort, bare tekst",
        externalId: key,
      });
    const first = await send();
    expect(first.statusCode, first.body).toBe(201);
    const again = await send();
    expect(again.statusCode, again.body).toBe(200);
    expect(again.json()).toEqual(first.json());
    const [counted] = await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM posts WHERE via_app_id = ${vores.id} AND body_raw = 'Ingen kort, bare tekst'`;
    expect(counted!.n).toBe(1);
  });

  it("makes ONE post when two attempts with the same key arrive together", async () => {
    const c = card();
    const send = () =>
      appCall(server, token, "POST", "/posts", { group: group.slug, author: { type: "app" }, body: "Samtidig", card: c });
    const results = await Promise.all([send(), send(), send()]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([200, 200, 201]);
    expect(new Set(results.map((r) => r.json().id)).size).toBe(1);
    const [counted] = await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM app_cards WHERE app_id = ${vores.id} AND external_id = ${c.externalId}`;
    expect(counted!.n).toBe(1);
  });

  it("refuses an invalid card with a 400 that names the fields", async () => {
    const tooMany = card({
      actions: [1, 2, 3, 4].map((i) => ({ id: `a${i}`, label: `Knap ${i}`, style: "secondary" })),
    });
    const r1 = await appCall(server, token, "POST", "/posts", {
      group: group.slug, author: { type: "app" }, body: "x", card: tooMany,
    });
    expect(r1.statusCode, r1.body).toBe(400);
    expect(r1.json().error.code).toBe("badRequest");
    expect(r1.json().error.fields.map((f: { path: string }) => f.path)).toContain("card.actions");

    const longTitle = card({ title: "x".repeat(121) });
    const r2 = await appCall(server, token, "POST", "/posts", {
      group: group.slug, author: { type: "app" }, body: "x", card: longTitle,
    });
    expect(r2.statusCode).toBe(400);
    expect(r2.json().error.fields.map((f: { path: string }) => f.path)).toContain("card.title");

    const httpLink = card({ link: { label: "Åbn", url: "http://app.example.test/x" } });
    const r3 = await appCall(server, token, "POST", "/posts", {
      group: group.slug, author: { type: "app" }, body: "x", card: httpLink,
    });
    expect(r3.statusCode).toBe(400);
    expect(r3.json().error.fields.map((f: { path: string }) => f.path)).toContain("card.link.url");

    const noBody = await appCall(server, token, "POST", "/posts", { group: group.slug, author: { type: "app" } });
    expect(noBody.statusCode).toBe(400);
  });

  it("shows each button only to its audience, and never the audience itself", async () => {
    const c = card({
      actions: [
        { id: "endorse", label: "Tilslut mig", style: "secondary" },
        { id: "approve", label: "Godkend og send", style: "primary", audience: [String(formand.id)], confirm: "Sikker?" },
      ],
    });
    const res = await appCall(server, token, "POST", "/posts", { group: group.slug, author: { type: "app" }, body: "Til godkendelse", card: c });
    expect(res.statusCode).toBe(201);

    const forFormand = (await feed(formandSession)).find((p) => String(p.id) === res.json().id)!;
    expect(forFormand.appCard.actions).toEqual([
      { id: "endorse", label: "Tilslut mig", style: "secondary", confirm: null },
      { id: "approve", label: "Godkend og send", style: "primary", confirm: "Sikker?" },
    ]);
    const karen = await signIn(server, noConsent.email);
    const forKaren = (await feed(karen)).find((p) => String(p.id) === res.json().id)!;
    expect(forKaren.appCard.actions.map((a: { id: string }) => a.id)).toEqual(["endorse"]);
    expect(JSON.stringify(forKaren)).not.toContain(String(formand.id) + '"]');
    expect(JSON.stringify(forKaren.appCard)).not.toContain("audience");
  });
});

describe("fix round 1", () => {
  it("holds a person's post in an approval-mode group, flags it and hides it; the app's own post is trusted", async () => {
    const approving = await installedGroup(vores, { name: "Godkendes" });
    await admin`UPDATE groups SET moderation_mode = 'approval_mode' WHERE id = ${approving.id}`;
    await createMembership(formand.id, approving.id);

    const asMember = await appCall(server, token, "POST", "/posts", {
      group: approving.slug,
      author: { type: "user", sub: String(formand.id) },
      body: "Skal godkendes",
    });
    expect(asMember.statusCode, asMember.body).toBe(201);
    const [held] = await admin<{ hidden_at: Date | null }[]>`
      SELECT hidden_at FROM posts WHERE id = ${Number(asMember.json().id)}`;
    expect(held!.hidden_at).not.toBeNull();
    const [flag] = await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM moderation_flags WHERE post_id = ${Number(asMember.json().id)}`;
    expect(flag!.n).toBe(1);
    const karen = await signIn(server, noConsent.email);
    await createMembership(noConsent.id, approving.id);
    expect((await feed(karen, approving.id)).map((p) => String(p.id))).not.toContain(asMember.json().id);

    const asApp = await appCall(server, token, "POST", "/posts", {
      group: approving.slug,
      author: { type: "app" },
      body: "Fra appen selv",
    });
    expect(asApp.statusCode).toBe(201);
    const [trusted] = await admin<{ hidden_at: Date | null }[]>`
      SELECT hidden_at FROM posts WHERE id = ${Number(asApp.json().id)}`;
    expect(trusted!.hidden_at).toBeNull();
    expect((await feed(karen, approving.id)).map((p) => String(p.id))).toContain(asApp.json().id);
  });

  it("keeps a top-level externalId and a card's externalId apart", async () => {
    const shared = uniq("samme-noegle");
    const first = await appCall(server, token, "POST", "/posts", {
      group: group.slug, author: { type: "app" }, body: "Med nøgle", externalId: shared,
    });
    expect(first.statusCode).toBe(201);
    const cardOnly = await appCall(server, token, "POST", "/posts", {
      group: group.slug, author: { type: "app" }, body: "Med kort", card: card({ externalId: shared }),
    });
    expect(cardOnly.statusCode, cardOnly.body).toBe(201);
    expect(cardOnly.json().id).not.toBe(first.json().id);
    // …and each still replays as itself.
    const again = await appCall(server, token, "POST", "/posts", {
      group: group.slug, author: { type: "app" }, body: "Med kort", card: card({ externalId: shared }),
    });
    expect(again.statusCode).toBe(200);
    expect(again.json().id).toBe(cardOnly.json().id);
  });

  it("refuses a [poll] block in the body", async () => {
    const res = await appCall(server, token, "POST", "/posts", {
      group: group.slug,
      author: { type: "app" },
      body: 'Stem her\n[poll name="Hvornår"]\n* Ja\n* Nej\n[/poll]',
    });
    expect(res.statusCode, res.body).toBe(400);
    expect(res.json().error.fields[0].path).toBe("body");
  });
});

describe("PUT /app/cards/:externalId", () => {
  it("replaces the card, and the group's feed shows the new one", async () => {
    const c = card();
    const created = await appCall(server, token, "POST", "/posts", { group: group.slug, author: { type: "app" }, body: "Sag", card: c });
    expect(created.statusCode).toBe(201);

    const next = { ...c, title: "Lokalplan 1234 — sendt", badge: { text: "Sendt", tone: "success" }, actions: [] };
    const res = await appCall(server, token, "PUT", `/cards/${encodeURIComponent(c.externalId)}`, { card: next });
    expect(res.statusCode, res.body).toBe(200);
    const [stored] = await admin<{ id: string; version: number }[]>`
      SELECT id, version FROM app_cards WHERE app_id = ${vores.id} AND external_id = ${c.externalId}`;
    expect(res.json()).toEqual({ id: String(stored!.id) });
    expect(stored!.version).toBe(2);

    const post = (await feed(null)).find((p) => String(p.id) === created.json().id)!;
    expect(post.appCard.title).toBe("Lokalplan 1234 — sendt");
    expect(post.appCard.badge).toEqual({ text: "Sendt", tone: "success" });
  });

  it("is a 404 for an unknown card and a 400 for a card naming another externalId", async () => {
    const unknown = await appCall(server, token, "PUT", "/cards/findes-ikke", { card: card({ externalId: "findes-ikke" }) });
    expect(unknown.statusCode).toBe(404);
    expect(unknown.json().error.code).toBe("notFound");

    const c = card();
    await appCall(server, token, "POST", "/posts", { group: group.slug, author: { type: "app" }, body: "Sag", card: c });
    const mismatch = await appCall(server, token, "PUT", `/cards/${c.externalId}`, { card: card() });
    expect(mismatch.statusCode).toBe(400);
  });

  it("cannot touch another app's card", async () => {
    const other = await createConnectedApp({ name: "Anden app" });
    const otherToken = await appToken(server, other);
    const c = card();
    await appCall(server, token, "POST", "/posts", { group: group.slug, author: { type: "app" }, body: "Sag", card: c });
    const res = await appCall(server, otherToken, "PUT", `/cards/${c.externalId}`, { card: c });
    expect(res.statusCode).toBe(404);
  });
});

describe("POST /app/notifications", () => {
  it("rings the bell with the app's name and its own sentence and link; unknown subs are skipped", async () => {
    const res = await appCall(server, token, "POST", "/notifications", {
      recipients: [String(formand.id), String(noConsent.id), String(outsider.id), "999999999999", "nonsense"],
      text: "Høringssvaret til Lokalplan 12 afventer din godkendelse",
      href: "https://app.example.test/sager/12",
    });
    expect(res.statusCode, res.body).toBe(200);
    // Formand (consent + member) and Karen (member) — not the outsider, who
    // neither consented nor is in a group the app is installed in.
    expect(res.json()).toEqual({ delivered: 2 });
    const [outsiderRows] = await admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM notifications WHERE user_id = ${outsider.id}`;
    expect(outsiderRows!.n).toBe(0);

    const bell = await as(server, formandSession, { method: "GET", url: "/api/v1/notifications" });
    expect(bell.statusCode, bell.body).toBe(200);
    const row = (bell.json().data as Array<Record<string, any>>).find((n) => n.notificationType === "app_notification")!;
    expect(row).toBeDefined();
    expect(row.text).toBe("Vores DN: Høringssvaret til Lokalplan 12 afventer din godkendelse");
    expect(row.href).toBe("https://app.example.test/sager/12");
    expect(row.app).toEqual({ name: "Vores DN", logoUrl: "https://app.example.test/logo.png" });
    expect(row.actor.id).toBe(vores.botUserId);
  });

  it("reaches a person with a live consent even outside the app's groups, and nobody else", async () => {
    const res = await appCall(server, token, "POST", "/notifications", {
      recipients: [String(stranger.id), String(outsider.id), String(revoked.id)],
      text: "Velkommen til Vores DN",
      href: "/feed",
    });
    // Mette: consent. Ole: revoked consent, but a member of an installed group.
    expect(res.json()).toEqual({ delivered: 2 });
  });

  it("takes a Theta path and a postId in an installed group", async () => {
    const post = await appCall(server, token, "POST", "/posts", { group: group.slug, author: { type: "app" }, body: "Proces" });
    const res = await appCall(server, token, "POST", "/notifications", {
      recipients: [String(noConsent.id)],
      text: "Din afdeling er bedt om input",
      href: `/grupper/${group.id}/opslag/${post.json().id}`,
      postId: post.json().id,
    });
    expect(res.json()).toEqual({ delivered: 1 });
    const [row] = await admin<{ root_post_id: string; group_id: string }[]>`
      SELECT root_post_id, group_id FROM notifications
       WHERE user_id = ${noConsent.id} AND notification_type = 1027 AND root_post_id IS NOT NULL`;
    expect(Number(row!.root_post_id)).toBe(Number(post.json().id));
    expect(Number(row!.group_id)).toBe(group.id);
  });

  it("refuses a text over 200 characters and a link that is neither a URL nor a Theta path", async () => {
    const long = await appCall(server, token, "POST", "/notifications", {
      recipients: [String(formand.id)], text: "x".repeat(201), href: "/feed",
    });
    expect(long.statusCode).toBe(400);
    for (const href of ["//evil.example/x", "javascript:alert(1)", "feed", "http://app.example.test/sager/12"]) {
      const bad = await appCall(server, token, "POST", "/notifications", {
        recipients: [String(formand.id)], text: "Hej", href,
      });
      expect(bad.statusCode, href).toBe(400);
    }
  });
});

describe("THETA_INTEROP off", () => {
  it("has no App API and no card fields", async () => {
    process.env.THETA_INTEROP = "0";
    resetConfig();
    const off = await buildServer();
    try {
      const res = await appCall(off, token, "GET", "/groups");
      expect(res.statusCode).toBe(404);
      const posts = await as(off, null, { method: "GET", url: `/api/v1/groups/${group.id}/posts` });
      for (const p of posts.json().data) {
        expect(p.viaApp).toBeNull();
        expect(p.appCard).toBeNull();
      }
    } finally {
      await off.close();
      process.env.THETA_INTEROP = "1";
      resetConfig();
    }
  });
});
