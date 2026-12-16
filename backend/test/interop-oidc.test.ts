import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { createLocalJWKSet, decodeJwt, jwtVerify, type JSONWebKeySet } from "jose";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resetConfig } from "../src/config.ts";
import { notificationsRepo } from "../src/data/index.ts";
import { disableApp, enableApp, removeApp } from "../src/modules/interop/admin.ts";
import { requireAppToken } from "../src/modules/interop/oidc/app-token.ts";
import { loadOrCreateJwks } from "../src/modules/interop/oidc/provider.ts";
import { hashClientSecret } from "../src/modules/interop/secrets.ts";
import { installProblemHandler } from "../src/http/problems.ts";
import { buildServer } from "../src/server.ts";
import { CLIENT_HEADER, createSignedInUser, signIn, type Session } from "./auth-helpers.ts";
import { admin, closeFactories, createGroup, createMembership, uniq, type SeededUser } from "./factories.ts";

/**
 * Theta as an OIDC provider (contracts §3, task T2): authorization code + PKCE
 * for people, client credentials for apps, consent remembered per (user, app),
 * RP-initiated logout, and the app token kept away from session resolution.
 *
 * Driven entirely through `app.inject` against the real provider: the cookies
 * oidc-provider sets travel in a small jar, and every redirect is followed by
 * hand so each hop can be asserted.
 */

const FRONTEND = "https://theta.example.test";
const ISSUER = `${FRONTEND}/oidc`;
const CLIENT_ID = uniq("app-client");
const CLIENT_SECRET = randomBytes(24).toString("base64url");
const REDIRECT_URI = "https://app.example.test/auth/callback";
const POST_LOGOUT_URI = "https://app.example.test/";
const SCOPE = "openid profile email verifications";

const saved = {
  interop: process.env.THETA_INTEROP,
  frontend: process.env.FRONTEND_URL,
};

let app: FastifyInstance;
let appId: number;
let person: SeededUser;
let other: SeededUser;
let providerSlug: string;
const providerClaims = {
  dn_medlem: true,
  medlemsnummer: "104233",
  lokalafdeling: { kode: "hjoerring", navn: "DN Hjørring", kommunekode: "0860" },
  theta_badge: "Formand · DN Hjørring",
};

/** A cookie jar: name → value. Paths are ignored; the names do not collide. */
class Jar {
  private readonly cookies = new Map<string, string>();
  constructor(session?: Session) {
    if (session) this.cookies.set("_t", session.cookie.replace(/^_t=/, ""));
  }
  take(res: LightMyRequestResponse): void {
    for (const c of res.cookies as { name: string; value: string; expires?: Date; maxAge?: number }[]) {
      const gone =
        c.value === "" ||
        c.maxAge === 0 ||
        (c.expires instanceof Date && c.expires.getTime() < Date.now());
      if (gone) this.cookies.delete(c.name);
      else this.cookies.set(c.name, c.value);
    }
  }
  set(name: string, value: string): void {
    this.cookies.set(name, value);
  }
  drop(name: string): void {
    this.cookies.delete(name);
  }
  header(): string {
    return [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
  }
}

/** The path (with query) of a URL on our issuer's origin, or the input when it is already a path. */
function local(url: string): string {
  if (url.startsWith("/")) return url;
  const u = new URL(url);
  expect(u.origin, `a redirect left Theta: ${url}`).toBe(FRONTEND);
  return u.pathname + u.search;
}

async function get(jar: Jar, url: string, headers: Record<string, string> = {}) {
  const res = await app.inject({
    method: "GET",
    url: local(url),
    headers: { cookie: jar.header(), ...headers },
  });
  jar.take(res);
  return res;
}

/**
 * Follow redirects while they stay inside the provider. Stops at the first hop
 * that leaves it: the client's redirect URI, the consent page, or the login page.
 */
async function follow(jar: Jar, url: string): Promise<string> {
  let next = url;
  for (let hop = 0; hop < 12; hop++) {
    let res = await get(jar, next);
    if (res.statusCode === 200 && /<form method="post" action="([^"]+)"/.test(res.body)) {
      // oidc-provider's self-submitting form (e.g. ending its session when the
      // account changed): submit it the way the browser would.
      res = await submitForm(jar, res.body);
    }
    expect([302, 303], `GET ${next} -> ${res.statusCode}: ${/<small>(.*)<\/small>/.exec(res.body)?.[1] ?? res.body.slice(0, 300)}`).toContain(
      res.statusCode,
    );
    const location = res.headers.location as string;
    if (
      location.startsWith(REDIRECT_URI) ||
      location.startsWith(POST_LOGOUT_URI) ||
      location.startsWith("/forbind/") ||
      location.startsWith("/login")
    ) {
      return location;
    }
    next = location;
  }
  throw new Error("redirect loop");
}

async function submitForm(jar: Jar, html: string) {
  const action = /<form method="post" action="([^"]+)"/.exec(html)![1]!;
  const fields = new URLSearchParams();
  for (const m of html.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)"\s*\/?>/g)) {
    fields.set(m[1]!, m[2]!);
  }
  const res = await app.inject({
    method: "POST",
    url: local(action.replaceAll("&amp;", "&")),
    headers: { cookie: jar.header(), "content-type": "application/x-www-form-urlencoded" },
    payload: fields.toString(),
  });
  jar.take(res);
  return res;
}

function pkce() {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

function authorizeUrl(opts: { state: string; nonce: string; challenge: string; scope?: string }) {
  const q = new URLSearchParams({
    client_id: CLIENT_ID,
    redirect_uri: REDIRECT_URI,
    response_type: "code",
    scope: opts.scope ?? SCOPE,
    state: opts.state,
    nonce: opts.nonce,
    code_challenge: opts.challenge,
    code_challenge_method: "S256",
  });
  return `/oidc/auth?${q}`;
}

const basic = (id: string, secret: string) =>
  `Basic ${Buffer.from(`${encodeURIComponent(id)}:${encodeURIComponent(secret)}`).toString("base64")}`;

async function token(form: Record<string, string>, secret = CLIENT_SECRET) {
  return app.inject({
    method: "POST",
    url: "/oidc/token",
    headers: {
      authorization: basic(CLIENT_ID, secret),
      "content-type": "application/x-www-form-urlencoded",
    },
    payload: new URLSearchParams(form).toString(),
  });
}

function uidOf(location: string): string {
  const m = /\/forbind\/([^/?#]+)/.exec(location) ?? /\/interaction\/([^/?#]+)/.exec(location);
  expect(m, `no interaction uid in ${location}`).not.toBeNull();
  return m![1]!;
}

async function postInteraction(jar: Jar, uid: string, action: "confirm" | "abort", withHeader = true) {
  const res = await app.inject({
    method: "POST",
    url: `/oidc/interaction/${uid}/${action}`,
    headers: { cookie: jar.header(), ...(withHeader ? CLIENT_HEADER : {}) },
  });
  jar.take(res);
  return res;
}

/** Run an authorization up to the consent page; returns the interaction uid. */
async function untilConsent(jar: Jar, state = "s1", nonce = "n1") {
  const { verifier, challenge } = pkce();
  const location = await follow(jar, authorizeUrl({ state, nonce, challenge }));
  expect(location).toMatch(/^\/forbind\//);
  return { uid: uidOf(location), verifier };
}

/** Consent and come back with the code. */
async function consentAndCode(jar: Jar, uid: string) {
  const res = await postInteraction(jar, uid, "confirm");
  expect(res.statusCode, res.body).toBe(200);
  const { redirectTo } = res.json() as { redirectTo: string };
  const location = await follow(jar, redirectTo);
  expect(location.startsWith(REDIRECT_URI)).toBe(true);
  return new URL(location);
}

beforeAll(async () => {
  process.env.THETA_INTEROP = "1";
  process.env.FRONTEND_URL = FRONTEND;
  resetConfig();

  person = await createSignedInUser({ name: "Jens Møller" });
  other = await createSignedInUser({ name: "Mette Lund" });

  const appRows = await admin<{ id: string }[]>`
    INSERT INTO connected_apps (slug, name, description, logo_url, client_id, client_secret_hash,
                                redirect_uris, post_logout_redirect_uris)
    VALUES (${uniq("app")}, 'Vores Test', 'En testapp', 'https://app.example.test/logo.png',
            ${CLIENT_ID}, ${hashClientSecret(CLIENT_SECRET)},
            ${[REDIRECT_URI]}, ${[POST_LOGOUT_URI]})
    RETURNING id`;
  appId = Number(appRows[0]!.id);

  providerSlug = uniq("idp");
  const prov = await admin<{ id: string }[]>`
    INSERT INTO verification_providers (slug, name, short_name, issuer, client_id,
                                        client_secret_enc, scopes, verify_label)
    VALUES (${providerSlug}, 'Some Association', 'SA', 'https://idp.example.test/oidc', 'theta',
            'k1.unused', 'openid', 'Bekræft')
    RETURNING id`;
  const revokedProv = await admin<{ id: string }[]>`
    INSERT INTO verification_providers (slug, name, short_name, issuer, client_id,
                                        client_secret_enc, scopes, verify_label)
    VALUES (${uniq("gone")}, 'Gone', 'G', 'https://gone.example.test', 'theta', 'k1.unused',
            'openid', 'Bekræft')
    RETURNING id`;
  await admin`
    INSERT INTO user_verifications (user_id, provider_id, external_sub, claims, verified_at)
    VALUES (${person.id}, ${prov[0]!.id}, 'm-104233', ${admin.json(providerClaims)},
            '2026-10-01T10:00:00Z')`;
  await admin`
    INSERT INTO user_verifications (user_id, provider_id, external_sub, claims, revoked_at)
    VALUES (${person.id}, ${revokedProv[0]!.id}, 'x-1', ${admin.json({ a: 1 })}, now())`;

  app = await buildServer();
  // The App API is T4's; this probe stands in for any route behind requireAppToken,
  // with the /api/v1 scope's error shape.
  await app.register(
    async (scope) => {
      installProblemHandler(scope);
      scope.get("/__probe", async (request) => requireAppToken(request));
    },
    { prefix: "/api/v1/app" },
  );
});

afterAll(async () => {
  await app?.close();
  for (const [key, value] of [
    ["THETA_INTEROP", saved.interop],
    ["FRONTEND_URL", saved.frontend],
  ] as const) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  resetConfig();
  await closeFactories();
});

describe("discovery", () => {
  it("publishes the issuer and its endpoints under FRONTEND_URL/oidc", async () => {
    const res = await app.inject({ method: "GET", url: "/oidc/.well-known/openid-configuration" });
    expect(res.statusCode).toBe(200);
    const doc = res.json();
    expect(doc.issuer).toBe(ISSUER);
    expect(doc.authorization_endpoint).toBe(`${ISSUER}/auth`);
    expect(doc.token_endpoint).toBe(`${ISSUER}/token`);
    expect(doc.userinfo_endpoint).toBe(`${ISSUER}/me`);
    expect(doc.jwks_uri).toBe(`${ISSUER}/jwks`);
    expect(doc.end_session_endpoint).toBe(`${ISSUER}/session/end`);
    expect(doc.grant_types_supported).toEqual(
      expect.arrayContaining(["authorization_code", "client_credentials"]),
    );
    expect(doc.scopes_supported).toEqual(
      expect.arrayContaining(["openid", "profile", "email", "verifications", "posts", "app"]),
    );
    expect(doc.claims_supported).toEqual(expect.arrayContaining(["verifications", "email", "name"]));
    expect(doc.code_challenge_methods_supported).toEqual(["S256"]);
    expect(doc.token_endpoint_auth_methods_supported).toEqual(["client_secret_basic"]);
    expect(doc.id_token_signing_alg_values_supported).toContain("RS256");
  });

  it("ignores a forwarded host: the URLs are the configured issuer's", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/oidc/.well-known/openid-configuration",
      headers: { "x-forwarded-host": "evil.example", "x-forwarded-proto": "http" },
    });
    expect(res.json().token_endpoint).toBe(`${ISSUER}/token`);
  });
});

describe("authorization code + PKCE", () => {
  it("logs in with the Theta session, asks for consent, and issues verifiable tokens", async () => {
    const jar = new Jar(await signIn(app, person.email));
    const { uid, verifier } = await untilConsent(jar, "state-1", "nonce-1");

    const details = await get(jar, `/oidc/interaction/${uid}/details`);
    expect(details.statusCode, details.body).toBe(200);
    expect(details.json()).toMatchObject({
      next: "consent",
      app: { name: "Vores Test", description: "En testapp", logoUrl: "https://app.example.test/logo.png" },
      user: { name: "Jens Møller" },
      scopes: [
        { scope: "profile", label: "Se dit navn og profilbillede" },
        { scope: "email", label: "Se din e-mailadresse" },
        // Data-driven: the providers configured here, by name — no
        // organisation's name is written into Theta's code.
        { scope: "verifications", label: "Se dine verificeringer (f.eks. G-medlemskab eller SA-medlemskab)" },
      ],
    });

    const callback = await consentAndCode(jar, uid);
    expect(callback.searchParams.get("state")).toBe("state-1");
    const code = callback.searchParams.get("code")!;
    expect(code).toBeTruthy();

    const tok = await token({
      grant_type: "authorization_code",
      code,
      code_verifier: verifier,
      redirect_uri: REDIRECT_URI,
    });
    expect(tok.statusCode, tok.body).toBe(200);
    const { id_token: idToken, access_token: accessToken } = tok.json() as {
      id_token: string;
      access_token: string;
    };

    const jwks = (await app.inject({ method: "GET", url: "/oidc/jwks" })).json() as JSONWebKeySet;
    expect(JSON.stringify(jwks)).not.toMatch(/"d":/);
    const { payload } = await jwtVerify(idToken, createLocalJWKSet(jwks), {
      issuer: ISSUER,
      audience: CLIENT_ID,
      algorithms: ["RS256"],
    });
    expect(payload.sub).toBe(String(person.id));
    expect(payload.nonce).toBe("nonce-1");
    // conformIdTokenClaims: the ID token keeps the standard claims; what the
    // scopes release — above all another provider's claims about the person —
    // is for userinfo only, so it is not copied into every token the app keeps.
    for (const claim of ["name", "picture", "email", "email_verified", "verifications"]) {
      expect(payload, claim).not.toHaveProperty(claim);
    }

    const userinfo = await app.inject({
      method: "GET",
      url: "/oidc/me",
      headers: { authorization: `Bearer ${accessToken}` },
    });
    expect(userinfo.statusCode, userinfo.body).toBe(200);
    const info = userinfo.json();
    expect(info).toMatchObject({
      sub: String(person.id),
      name: "Jens Møller",
      email: person.email,
      email_verified: true,
    });
    expect(String(info.picture)).toMatch(new RegExp(`^${FRONTEND}/`));
    const verifications = info.verifications as Record<string, { verified_at: string; claims: unknown }>;
    expect(Object.keys(verifications)).toEqual([providerSlug]);
    expect(verifications[providerSlug]!.claims).toEqual(providerClaims);
    expect(verifications[providerSlug]!.verified_at).toBe("2026-10-01T10:00:00.000Z");

    // The "yes" is remembered per (user, app).
    const rows = await admin<{ scopes: string[]; revoked_at: Date | null }[]>`
      SELECT scopes, revoked_at FROM connected_app_consents
       WHERE user_id = ${person.id} AND app_id = ${appId}`;
    expect(rows).toHaveLength(1);
    expect([...rows[0]!.scopes].sort()).toEqual(["email", "openid", "profile", "verifications"]);
  });

  it("skips the consent page the next time, also from a fresh browser", async () => {
    const jar = new Jar(await signIn(app, person.email));
    const { challenge } = pkce();
    const location = await follow(jar, authorizeUrl({ state: "again", nonce: "n", challenge }));
    expect(location.startsWith(REDIRECT_URI)).toBe(true);
    expect(new URL(location).searchParams.get("code")).toBeTruthy();
  });

  it("asks again when the remembered consent was revoked", async () => {
    await admin`UPDATE connected_app_consents SET revoked_at = now()
                 WHERE user_id = ${person.id} AND app_id = ${appId}`;
    const jar = new Jar(await signIn(app, person.email));
    const { uid } = await untilConsent(jar);
    await consentAndCode(jar, uid);
    const rows = await admin<{ revoked_at: Date | null }[]>`
      SELECT revoked_at FROM connected_app_consents
       WHERE user_id = ${person.id} AND app_id = ${appId}`;
    expect(rows[0]!.revoked_at).toBeNull();
  });

  it("sends a person with no Theta session to /login, and back to the consent page after", async () => {
    const jar = new Jar();
    const { verifier, challenge } = pkce();
    const location = await follow(jar, authorizeUrl({ state: "s", nonce: "n", challenge }));
    expect(location).toMatch(/^\/login\?redirect=%2Fforbind%2F/);
    const uid = uidOf(decodeURIComponent(location));

    // The login page names the app before anyone is signed in — to this browser only.
    const named = await get(jar, `/oidc/interaction/${uid}/app`);
    expect(named.statusCode, named.body).toBe(200);
    expect(named.json()).toEqual({
      app: { name: "Vores Test", description: "En testapp", logoUrl: "https://app.example.test/logo.png" },
    });
    expect((await get(new Jar(), `/oidc/interaction/${uid}/app`)).statusCode).toBe(404);

    // Signing in mid-flow: the session cookie now rides along with the interaction cookie.
    const signedIn = jar;
    signedIn.set("_t", (await signIn(app, other.email)).cookie.replace(/^_t=/, ""));

    // The consent page bounces a not-yet-logged-in interaction back through the provider.
    const details = await get(signedIn, `/oidc/interaction/${uid}/details`);
    expect(details.statusCode, details.body).toBe(200);
    expect(details.json()).toEqual({ next: "continue" });

    const landing = await follow(signedIn, `/oidc/interaction/${uid}`);
    expect(landing).toMatch(/^\/forbind\//);
    const callback = await consentAndCode(signedIn, uidOf(landing));
    const tok = await token({
      grant_type: "authorization_code",
      code: callback.searchParams.get("code")!,
      code_verifier: verifier,
      redirect_uri: REDIRECT_URI,
    });
    expect(tok.statusCode, tok.body).toBe(200);
    expect(decodeJwt(tok.json().id_token).sub).toBe(String(other.id));
  });

  it("follows the Theta session when a different person signs in on the same browser", async () => {
    const jar = new Jar(await signIn(app, person.email));
    const { challenge } = pkce();
    const first = await follow(jar, authorizeUrl({ state: "a", nonce: "n", challenge }));
    if (first.startsWith("/forbind/")) await consentAndCode(jar, uidOf(first));

    // Same browser (oidc-provider's session cookie stays), another Theta account.
    const switched = await signIn(app, other.email);
    jar.set("_t", switched.cookie.replace(/^_t=/, ""));
    const second = pkce();
    let location = await follow(jar, authorizeUrl({ state: "b", nonce: "n", challenge: second.challenge }));
    if (location.startsWith("/forbind/")) location = (await consentAndCode(jar, uidOf(location))).toString();
    const tok = await token({
      grant_type: "authorization_code",
      code: new URL(location).searchParams.get("code")!,
      code_verifier: second.verifier,
      redirect_uri: REDIRECT_URI,
    });
    expect(tok.statusCode, tok.body).toBe(200);
    expect(decodeJwt(tok.json().id_token).sub).toBe(String(other.id));
  });

  it("does not sign anybody in silently once the Theta session has ended", async () => {
    const jar = new Jar(await signIn(app, person.email));
    const { challenge } = pkce();
    const first = await follow(jar, authorizeUrl({ state: "a", nonce: "n", challenge }));
    if (first.startsWith("/forbind/")) await consentAndCode(jar, uidOf(first));

    // Signed out of Theta; oidc-provider's own session cookie is still there.
    jar.drop("_t");
    const again = await follow(jar, authorizeUrl({ state: "b", nonce: "n", challenge }));
    expect(again).toMatch(/^\/login\?redirect=%2Fforbind%2F/);
  });

  it("returns error=access_denied to the app when the person refuses", async () => {
    const jar = new Jar(await signIn(app, other.email));
    await admin`DELETE FROM connected_app_consents WHERE user_id = ${other.id}`;
    const { uid } = await untilConsent(jar, "refused-state");
    const res = await postInteraction(jar, uid, "abort");
    expect(res.statusCode, res.body).toBe(200);
    const location = await follow(jar, (res.json() as { redirectTo: string }).redirectTo);
    const url = new URL(location);
    expect(url.origin + url.pathname).toBe(REDIRECT_URI);
    expect(url.searchParams.get("error")).toBe("access_denied");
    expect(url.searchParams.get("state")).toBe("refused-state");
    const rows = await admin`SELECT 1 FROM connected_app_consents WHERE user_id = ${other.id}`;
    expect(rows).toHaveLength(0);
  });

  it("refuses consent without X-Theta-Client, and the interaction endpoints without a session", async () => {
    const jar = new Jar(await signIn(app, other.email));
    const { uid } = await untilConsent(jar);
    const bare = await postInteraction(jar, uid, "confirm", false);
    expect(bare.statusCode).toBe(403);
    expect(bare.json().error.code).toBe("clientHeaderRequired");
    // The exemption for the provider's own endpoints is decided on the ROUTE,
    // not the raw path: an encoded spelling of the consent route keeps the rule.
    const encoded = await app.inject({
      method: "POST",
      url: `/oidc/%69nteraction/${uid}/confirm`,
      headers: { cookie: jar.header() },
    });
    expect(encoded.statusCode).toBe(403);

    jar.drop("_t");
    const details = await get(jar, `/oidc/interaction/${uid}/details`);
    expect(details.statusCode).toBe(401);
    const confirm = await postInteraction(jar, uid, "confirm");
    expect(confirm.statusCode).toBe(401);
  });

  it("answers an unknown or expired interaction with 404 on the JSON endpoints", async () => {
    const jar = new Jar(await signIn(app, other.email));
    const res = await get(jar, "/oidc/interaction/nope/details");
    expect(res.statusCode).toBe(404);
    expect((await get(jar, "/oidc/interaction/nope/app")).statusCode).toBe(404);
  });
});

describe("RP-initiated logout", () => {
  it("ends the provider session and returns to a registered post-logout URI", async () => {
    const jar = new Jar(await signIn(app, person.email));
    const { verifier, challenge } = pkce();
    const callback = new URL(await follow(jar, authorizeUrl({ state: "s", nonce: "n", challenge })));
    const tok = await token({
      grant_type: "authorization_code",
      code: callback.searchParams.get("code")!,
      code_verifier: verifier,
      redirect_uri: REDIRECT_URI,
    });
    const idToken = tok.json().id_token as string;

    const q = new URLSearchParams({
      id_token_hint: idToken,
      post_logout_redirect_uri: POST_LOGOUT_URI,
      client_id: CLIENT_ID,
    });
    const page = await get(jar, `/oidc/session/end?${q}`);
    expect(page.statusCode, page.body).toBe(200);
    expect(page.headers["content-type"]).toMatch(/text\/html/);
    expect(page.body).toContain("Vores Test");
    const xsrf = /name="xsrf" value="([^"]+)"/.exec(page.body)?.[1];
    expect(xsrf).toBeTruthy();

    const confirm = await app.inject({
      method: "POST",
      url: "/oidc/session/end/confirm",
      headers: { cookie: jar.header(), "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams({ xsrf: xsrf!, logout: "yes" }).toString(),
    });
    expect([302, 303], confirm.body).toContain(confirm.statusCode);
    expect(confirm.headers.location).toBe(POST_LOGOUT_URI);

    // Theta's own session is untouched: only the app was logged out of.
    const me = await app.inject({ method: "GET", url: "/api/v1/me", headers: { cookie: jar.header() } });
    expect(me.statusCode).toBe(200);
  });

  it("refuses a post-logout URI the app did not register", async () => {
    const q = new URLSearchParams({ post_logout_redirect_uri: "https://evil.example/", client_id: CLIENT_ID });
    const res = await app.inject({ method: "GET", url: `/oidc/session/end?${q}` });
    expect(res.statusCode).toBe(400);
    expect(res.headers.location).toBeUndefined();
  });
});

describe("client credentials and requireAppToken", () => {
  async function appToken(): Promise<string> {
    const res = await token({ grant_type: "client_credentials", scope: "app" });
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json();
    expect(body.token_type).toBe("Bearer");
    expect(body.expires_in).toBe(3600);
    expect(body.scope).toBe("app");
    // Opaque, not a JWT.
    expect(body.access_token.split(".")).toHaveLength(1);
    return body.access_token as string;
  }

  it("issues an app token that requireAppToken accepts as the app", async () => {
    const t = await appToken();
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/app/__probe",
      headers: { authorization: `Bearer ${t}` },
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual({ appId });
  });

  it("takes the client's secret in the Authorization header only, not in the form", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/oidc/token",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams({
        grant_type: "client_credentials",
        scope: "app",
        client_id: CLIENT_ID,
        client_secret: CLIENT_SECRET,
      }).toString(),
    });
    expect(res.statusCode, res.body).toBe(401);
    expect(res.json().error).toBe("invalid_client");
  });

  it("refuses a wrong client secret at the token endpoint", async () => {
    const res = await token({ grant_type: "client_credentials", scope: "app" }, "wrong-secret");
    expect(res.statusCode).toBe(401);
    expect(res.json().error).toBe("invalid_client");
  });

  it("never treats an app token as a session anywhere else", async () => {
    const t = await appToken();
    const headers = { authorization: `Bearer ${t}` };
    // `GET /me` is 200 for everybody (`data: null` signed out): it must say nobody.
    const me = await app.inject({ method: "GET", url: "/api/v1/me", headers });
    expect(me.statusCode).toBe(200);
    expect(me.json().data).toBeNull();
    // A signed-in-only route refuses it as it refuses any stranger.
    const res = await app.inject({ method: "GET", url: "/api/v1/notifications", headers });
    expect(res.statusCode).toBe(401);
    expect(res.json().error.code).toBe("unauthenticated");
  });

  it("does not resolve a Theta session on the App API, cookie or bearer", async () => {
    const session = await signIn(app, person.email);
    const token = session.cookie.replace(/^_t=/, "");
    for (const headers of [{ cookie: session.cookie }, { authorization: `Bearer ${token}` }]) {
      const res = await app.inject({ method: "GET", url: "/api/v1/app/__probe", headers });
      expect(res.statusCode).toBe(401);
      expect(res.json().error.code).toBe("unauthenticated");
    }
  });

  it("refuses a missing, unknown or user access token", async () => {
    const jar = new Jar(await signIn(app, person.email));
    const { verifier, challenge } = pkce();
    const callback = new URL(await follow(jar, authorizeUrl({ state: "s", nonce: "n", challenge })));
    const userToken = (
      await token({
        grant_type: "authorization_code",
        code: callback.searchParams.get("code")!,
        code_verifier: verifier,
        redirect_uri: REDIRECT_URI,
      })
    ).json().access_token as string;

    for (const authorization of [undefined, "Bearer nonsense", `Bearer ${userToken}`]) {
      const res = await app.inject({
        method: "GET",
        url: "/api/v1/app/__probe",
        headers: authorization ? { authorization } : {},
      });
      expect(res.statusCode, String(authorization)).toBe(401);
      expect(res.json().error.code).toBe("unauthenticated");
    }
  });
});

describe("a disabled app (interop-admin disable app)", () => {
  /**
   * oidc-provider resolves the client through the adapter on every request
   * that names one, so the switch takes effect on the next request — and,
   * since nothing is deleted, the tokens issued before it work again once the
   * app is enabled.
   */
  it("is an unknown client at authorize, token and userinfo, its app token is refused — and enable restores all of it", async () => {
    const [row] = await admin<{ slug: string }[]>`SELECT slug FROM connected_apps WHERE id = ${appId}`;
    const slug = row!.slug;

    // Before: a person's access token and an app token, both working.
    const jar = new Jar(await signIn(app, person.email));
    const { verifier, challenge } = pkce();
    const first = await follow(jar, authorizeUrl({ state: "d", nonce: "n", challenge }));
    // Run alone, this file's earlier consent is not there yet.
    const callback = first.startsWith("/forbind/") ? await consentAndCode(jar, uidOf(first)) : new URL(first);
    const accessToken = (
      await token({
        grant_type: "authorization_code",
        code: callback.searchParams.get("code")!,
        code_verifier: verifier,
        redirect_uri: REDIRECT_URI,
      })
    ).json().access_token as string;
    const appTokenRes = await token({ grant_type: "client_credentials", scope: "app" });
    expect(appTokenRes.statusCode, appTokenRes.body).toBe(200);
    const appTok = appTokenRes.json().access_token as string;

    const userinfo = () =>
      app.inject({ method: "GET", url: "/oidc/me", headers: { authorization: `Bearer ${accessToken}` } });
    const probe = () =>
      app.inject({ method: "GET", url: "/api/v1/app/__probe", headers: { authorization: `Bearer ${appTok}` } });

    const off = await notificationsRepo.withSystemData((ctx) => disableApp(ctx, slug));
    expect(off.disabledAt).toBeInstanceOf(Date);
    try {
      // Authorize: the provider's error page, never a redirect to the app.
      const auth = await get(new Jar(await signIn(app, person.email)), authorizeUrl({ state: "x", nonce: "n", challenge: pkce().challenge }));
      expect(auth.statusCode, auth.body.slice(0, 300)).toBe(400);
      expect(String(auth.headers.location ?? "")).not.toContain(REDIRECT_URI);
      expect(auth.body).toContain("invalid_client");

      const cc = await token({ grant_type: "client_credentials", scope: "app" });
      expect(cc.statusCode).toBe(401);
      expect(cc.json().error).toBe("invalid_client");

      const info = await userinfo();
      expect(info.statusCode).toBe(401);
      expect(info.json().error).toBe("invalid_token");

      const p = await probe();
      expect(p.statusCode).toBe(401);
      expect(p.json().error.code).toBe("unauthenticated");
    } finally {
      const on = await notificationsRepo.withSystemData((ctx) => enableApp(ctx, slug));
      expect(on.disabledAt).toBeNull();
    }

    expect((await userinfo()).statusCode).toBe(200);
    expect((await probe()).statusCode).toBe(200);
    expect((await token({ grant_type: "client_credentials", scope: "app" })).statusCode).toBe(200);
    const again = await follow(new Jar(await signIn(app, person.email)), authorizeUrl({ state: "y", nonce: "n", challenge: pkce().challenge }));
    expect(again.startsWith(REDIRECT_URI)).toBe(true);
  });

  it("refuses an open consent page once the app is disabled: details, app and confirm are 404, and no consent is written", async () => {
    const [row] = await admin<{ slug: string }[]>`SELECT slug FROM connected_apps WHERE id = ${appId}`;
    const newcomer = await createSignedInUser({ name: "Ny Bruger" });
    const jar = new Jar(await signIn(app, newcomer.email));
    const { uid } = await untilConsent(jar);
    expect((await get(jar, `/oidc/interaction/${uid}/details`)).statusCode).toBe(200);

    await notificationsRepo.withSystemData((ctx) => disableApp(ctx, row!.slug));
    try {
      expect((await get(jar, `/oidc/interaction/${uid}/details`)).statusCode).toBe(404);
      expect((await get(jar, `/oidc/interaction/${uid}/app`)).statusCode).toBe(404);
      expect((await postInteraction(jar, uid, "confirm")).statusCode).toBe(404);
      const consents = await admin`SELECT 1 FROM connected_app_consents WHERE user_id = ${newcomer.id}`;
      expect(consents).toHaveLength(0);
    } finally {
      await notificationsRepo.withSystemData((ctx) => enableApp(ctx, row!.slug));
    }
  });
});

describe("a removed app (interop-admin remove app)", () => {
  it("takes its real tokens with it: userinfo and requireAppToken refuse them, and no oidc_payloads row names the client", async () => {
    // An app of its own: this file's shared one must outlive the test.
    const clientId = uniq("gone-client");
    const secret = randomBytes(24).toString("base64url");
    const slug = uniq("gone-app");
    await admin`
      INSERT INTO connected_apps (slug, name, client_id, client_secret_hash, redirect_uris)
      VALUES (${slug}, 'Forsvinder', ${clientId}, ${hashClientSecret(secret)}, ${[REDIRECT_URI]})`;
    const tokenFor = (form: Record<string, string>) =>
      app.inject({
        method: "POST",
        url: "/oidc/token",
        headers: { authorization: basic(clientId, secret), "content-type": "application/x-www-form-urlencoded" },
        payload: new URLSearchParams(form).toString(),
      });

    // A person's code-flow access token…
    const jar = new Jar(await signIn(app, person.email));
    const { verifier, challenge } = pkce();
    const q = new URLSearchParams({
      client_id: clientId,
      redirect_uri: REDIRECT_URI,
      response_type: "code",
      scope: SCOPE,
      state: "g",
      nonce: "n",
      code_challenge: challenge,
      code_challenge_method: "S256",
    });
    const first = await follow(jar, `/oidc/auth?${q}`);
    const callback = first.startsWith("/forbind/") ? await consentAndCode(jar, uidOf(first)) : new URL(first);
    const accessRes = await tokenFor({
      grant_type: "authorization_code",
      code: callback.searchParams.get("code")!,
      code_verifier: verifier,
      redirect_uri: REDIRECT_URI,
    });
    expect(accessRes.statusCode, accessRes.body).toBe(200);
    const accessToken = accessRes.json().access_token as string;
    // …and its own client-credentials token.
    const ccRes = await tokenFor({ grant_type: "client_credentials", scope: "app" });
    expect(ccRes.statusCode, ccRes.body).toBe(200);
    const appTok = ccRes.json().access_token as string;

    const userinfo = () =>
      app.inject({ method: "GET", url: "/oidc/me", headers: { authorization: `Bearer ${accessToken}` } });
    const probe = () =>
      app.inject({ method: "GET", url: "/api/v1/app/__probe", headers: { authorization: `Bearer ${appTok}` } });
    expect((await userinfo()).statusCode).toBe(200);
    expect((await probe()).statusCode).toBe(200);

    const summary = await notificationsRepo.withSystemData((ctx) => removeApp(ctx, slug, { dryRun: false }));
    expect(summary.counts["oidc_payloads (tokens, codes, grants)"]).toBeGreaterThanOrEqual(3);

    expect((await userinfo()).statusCode).toBe(401);
    const p = await probe();
    expect(p.statusCode).toBe(401);
    expect(p.json().error.code).toBe("unauthenticated");
    const named = await admin`
      SELECT type, id FROM oidc_payloads
       WHERE payload ->> 'clientId' = ${clientId}
          OR payload -> 'params' ->> 'client_id' = ${clientId}
          OR jsonb_exists(payload -> 'authorizations', ${clientId}::text)`;
    expect(named).toEqual([]);
  });
});

describe("Fjern adgang (DELETE /api/v1/me/connected-apps/:slug)", () => {
  it("ends the app's access for this person now: userinfo refuses the old token, and other people's tokens still work", async () => {
    // An app of its own, so this file's shared consent stays.
    const clientId = uniq("revoked-client");
    const secret = randomBytes(24).toString("base64url");
    const slug = uniq("revoked-app");
    await admin`
      INSERT INTO connected_apps (slug, name, client_id, client_secret_hash, redirect_uris)
      VALUES (${slug}, 'Fjernes', ${clientId}, ${hashClientSecret(secret)}, ${[REDIRECT_URI]})`;
    const accessTokenFor = async (user: SeededUser): Promise<{ accessToken: string; session: Session }> => {
      const session = await signIn(app, user.email);
      const { verifier, challenge } = pkce();
      const q = new URLSearchParams({
        client_id: clientId,
        redirect_uri: REDIRECT_URI,
        response_type: "code",
        scope: SCOPE,
        state: "r",
        nonce: "n",
        code_challenge: challenge,
        code_challenge_method: "S256",
      });
      const jar = new Jar(session);
      const first = await follow(jar, `/oidc/auth?${q}`);
      const callback = first.startsWith("/forbind/") ? await consentAndCode(jar, uidOf(first)) : new URL(first);
      const res = await app.inject({
        method: "POST",
        url: "/oidc/token",
        headers: { authorization: basic(clientId, secret), "content-type": "application/x-www-form-urlencoded" },
        payload: new URLSearchParams({
          grant_type: "authorization_code",
          code: callback.searchParams.get("code")!,
          code_verifier: verifier,
          redirect_uri: REDIRECT_URI,
        }).toString(),
      });
      expect(res.statusCode, res.body).toBe(200);
      return { accessToken: res.json().access_token as string, session };
    };
    const userinfo = (accessToken: string) =>
      app.inject({ method: "GET", url: "/oidc/me", headers: { authorization: `Bearer ${accessToken}` } });

    const leaving = await createSignedInUser({ name: "Asta Holm" });
    const staying = await createSignedInUser({ name: "Erik Bay" });
    const mine = await accessTokenFor(leaving);
    const theirs = await accessTokenFor(staying);
    expect((await userinfo(mine.accessToken)).statusCode).toBe(200);

    const revoke = await app.inject({
      method: "DELETE",
      url: `/api/v1/me/connected-apps/${slug}`,
      headers: { cookie: mine.session.cookie, ...CLIENT_HEADER },
    });
    expect(revoke.statusCode, revoke.body).toBe(204);

    const refused = await userinfo(mine.accessToken);
    expect(refused.statusCode).toBe(401);
    expect(refused.json().error).toBe("invalid_token");
    expect((await userinfo(theirs.accessToken)).statusCode).toBe(200);
    const left = await admin`
      SELECT type FROM oidc_payloads
       WHERE (payload ->> 'accountId' = ${String(leaving.id)} AND payload ->> 'clientId' = ${clientId})
          OR (type = 'Session' AND payload ->> 'accountId' = ${String(leaving.id)}
              AND jsonb_exists(payload -> 'authorizations', ${clientId}::text))`;
    expect(left).toEqual([]);
  });
});

describe("signing keys", () => {
  it("generates the JWKS once, 0600, and loads the same key afterwards", () => {
    const dir = mkdtempSync(join(tmpdir(), "theta-jwks-"));
    const path = join(dir, "nested", "jwks.json");
    const first = loadOrCreateJwks(path);
    expect(first.keys).toHaveLength(1);
    expect(first.keys[0]).toMatchObject({ kty: "RSA", alg: "RS256", use: "sig" });
    expect(statSync(path).mode & 0o777).toBe(0o600);
    const second = loadOrCreateJwks(path);
    expect(second.keys[0]!.kid).toBe(first.keys[0]!.kid);
    expect(JSON.parse(readFileSync(path, "utf8")).keys[0].d).toBeTruthy();
  });
});

describe("THETA_INTEROP off", () => {
  it("registers none of it", async () => {
    delete process.env.THETA_INTEROP;
    resetConfig();
    const off = await buildServer();
    try {
      for (const url of ["/oidc/.well-known/openid-configuration", "/oidc/jwks", "/oidc/interaction/x"]) {
        const res = await off.inject({ method: "GET", url });
        expect(res.statusCode, url).toBe(404);
      }
    } finally {
      await off.close();
      process.env.THETA_INTEROP = "1";
      resetConfig();
    }
  });
});

describe("the app scope is not a person's to grant", () => {
  it("refuses an authorization request for `app` with invalid_scope, before any consent", async () => {
    const jar = new Jar(await signIn(app, person.email));
    const { challenge } = pkce();
    const location = await follow(
      jar,
      authorizeUrl({ state: "s-app", nonce: "n-app", challenge, scope: "openid app" }),
    );
    const back = new URL(location);
    expect(back.origin + back.pathname).toBe(REDIRECT_URI);
    expect(back.searchParams.get("error")).toBe("invalid_scope");
    expect(back.searchParams.get("state")).toBe("s-app");
    expect(back.searchParams.get("code")).toBeNull();
  });

  it("logs the provider's server and grant errors through Theta's logger", async () => {
    const { oidcProvider } = await import("../src/modules/interop/oidc/provider.ts");
    process.env.THETA_INTEROP = "1";
    resetConfig();
    const fresh = await buildServer();
    try {
      expect(oidcProvider().listenerCount("server_error")).toBe(1);
      expect(oidcProvider().listenerCount("grant.error")).toBe(1);
    } finally {
      await fresh.close();
    }
  });
});

describe("the posts scope", () => {
  it("lists 'Skrive opslag og kommentarer i dit navn' with the app's name on the consent page, and remembers it", async () => {
    const writer = await createSignedInUser({ name: "Bo Kjær" });
    const jar = new Jar(await signIn(app, writer.email));
    const { challenge } = pkce();
    const location = await follow(
      jar,
      authorizeUrl({ state: "s-posts", nonce: "n-posts", challenge, scope: "openid profile posts" }),
    );
    expect(location).toMatch(/^\/forbind\//);
    const uid = uidOf(location);

    const details = await get(jar, `/oidc/interaction/${uid}/details`);
    expect(details.statusCode, details.body).toBe(200);
    expect(details.json().scopes).toEqual([
      { scope: "profile", label: "Se dit navn og profilbillede" },
      {
        scope: "posts",
        label: "Skrive opslag og kommentarer i dit navn i grupper, du er medlem af (vises som 'via Vores Test')",
      },
    ]);

    await consentAndCode(jar, uid);
    const rows = await admin<{ scopes: string[] }[]>`
      SELECT scopes FROM connected_app_consents WHERE user_id = ${writer.id} AND app_id = ${appId}`;
    expect([...rows[0]!.scopes].sort()).toEqual(["openid", "posts", "profile"]);
  });

  it("does not list it when the app does not ask for it", async () => {
    const reader = await createSignedInUser({ name: "Ida Holm" });
    const jar = new Jar(await signIn(app, reader.email));
    const { uid } = await untilConsent(jar);
    const details = await get(jar, `/oidc/interaction/${uid}/details`);
    expect(details.json().scopes.map((s: { scope: string }) => s.scope)).not.toContain("posts");
  });
});

/** Sign in, consent to `scope`, and read userinfo with the access token. */
async function userinfoFor(user: SeededUser, scope: string) {
  const jar = new Jar(await signIn(app, user.email));
  const { verifier, challenge } = pkce();
  const location = await follow(jar, authorizeUrl({ state: "s-g", nonce: "n-g", challenge, scope }));
  const callback = await consentAndCode(jar, uidOf(location));
  const tok = await token({
    grant_type: "authorization_code",
    code: callback.searchParams.get("code")!,
    code_verifier: verifier,
    redirect_uri: REDIRECT_URI,
  });
  expect(tok.statusCode, tok.body).toBe(200);
  const res = await app.inject({
    method: "GET",
    url: "/oidc/me",
    headers: { authorization: `Bearer ${tok.json().access_token}` },
  });
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as Record<string, unknown>;
}

describe("a person Theta's staff suspend (OSO-1596)", () => {
  it("loses their access tokens at userinfo while suspended, and has them back once lifted", async () => {
    const user = await createSignedInUser({ name: "Sune Spær" });
    const jar = new Jar(await signIn(app, user.email));
    const { verifier, challenge } = pkce();
    const location = await follow(jar, authorizeUrl({ state: "s-s", nonce: "n-s", challenge }));
    const callback = await consentAndCode(jar, uidOf(location));
    const accessToken = (
      await token({
        grant_type: "authorization_code",
        code: callback.searchParams.get("code")!,
        code_verifier: verifier,
        redirect_uri: REDIRECT_URI,
      })
    ).json().access_token as string;
    const userinfo = () =>
      app.inject({ method: "GET", url: "/oidc/me", headers: { authorization: `Bearer ${accessToken}` } });

    expect((await userinfo()).statusCode).toBe(200);
    await admin`UPDATE users SET suspended_till = '9999-12-31' WHERE id = ${user.id}`;
    expect((await userinfo()).statusCode).toBe(401);
    await admin`UPDATE users SET suspended_till = NULL WHERE id = ${user.id}`;
    expect((await userinfo()).statusCode).toBe(200);
  });
});

describe("the groups and feed scopes", () => {
  // Runs before anything is installed: the app is installed nowhere yet.
  it("leaves the groups claim out without the scope, and gives [] for an app installed nowhere", async () => {
    const member = await createSignedInUser({ name: "Nina Ravn" });
    const elsewhere = await createGroup({ slug: uniq("ikke-installeret") });
    await createMembership(member.id, elsewhere.id);
    expect(await userinfoFor(member, "openid profile")).not.toHaveProperty("groups");
    expect((await userinfoFor(member, "openid groups")).groups).toEqual([]);
  });

  it("releases the groups claim: installed groups the person is an active member of, with role", async () => {
    const user = await createSignedInUser({ name: "Karl Dam" });
    const a = await createGroup({ slug: uniq("gruppe-a"), name: "Gruppe A" });
    const b = await createGroup({ name: "Gruppe B" });
    const c = await createGroup({ name: "Gruppe C" });
    for (const g of [a, c]) {
      await admin`INSERT INTO connected_app_groups (app_id, group_id) VALUES (${appId}, ${g.id})`;
    }
    await createMembership(user.id, a.id, { role: "moderator" });
    await createMembership(user.id, b.id);
    await createMembership(user.id, c.id, { status: "pending" });

    const info = await userinfoFor(user, "openid groups");
    expect(info.groups).toEqual([{ id: String(a.id), slug: a.slug, name: "Gruppe A", role: "moderator" }]);
  });

  it("counts a suspended member, and not a banned or left one", async () => {
    const user = await createSignedInUser({ name: "Lis Vang" });
    const groupsMade = [];
    for (const name of ["Suspenderet", "Bandlyst", "Forladt"]) {
      const g = await createGroup({ name });
      await admin`INSERT INTO connected_app_groups (app_id, group_id) VALUES (${appId}, ${g.id})`;
      groupsMade.push(g);
    }
    const [suspended, banned, left] = groupsMade as [(typeof groupsMade)[0], (typeof groupsMade)[0], (typeof groupsMade)[0]];
    await createMembership(user.id, suspended.id);
    await admin`UPDATE memberships SET suspended_until = now() + interval '7 days'
                WHERE user_id = ${user.id} AND group_id = ${suspended.id}`;
    await createMembership(user.id, banned.id, { status: "banned" });
    await createMembership(user.id, left.id, { status: "expelled" });

    const info = await userinfoFor(user, "openid groups");
    expect(info.groups).toEqual([
      { id: String(suspended.id), slug: suspended.slug, name: "Suspenderet", role: "member" },
    ]);
  });

  it("lists groups, feed and the wider posts line on the consent page, in PERSON_SCOPES order", async () => {
    const reader = await createSignedInUser({ name: "Per Lund" });
    const jar = new Jar(await signIn(app, reader.email));
    const { challenge } = pkce();
    const location = await follow(
      jar,
      authorizeUrl({ state: "s-gf", nonce: "n-gf", challenge, scope: "openid posts feed groups" }),
    );
    const details = await get(jar, `/oidc/interaction/${uidOf(location)}/details`);
    expect(details.statusCode, details.body).toBe(200);
    expect(details.json().scopes).toEqual([
      { scope: "groups", label: "Se om du er medlem af de grupper, Vores Test er knyttet til" },
      { scope: "feed", label: "Vise dig opslag og kommentarer fra de grupper, Vores Test er knyttet til" },
      {
        scope: "posts",
        label: "Skrive opslag og kommentarer i dit navn i grupper, du er medlem af (vises som 'via Vores Test')",
      },
    ]);
  });
});

describe("clickjacking", () => {
  it("forbids framing on every /oidc page: the provider's own, and the interaction routes", async () => {
    const jar = new Jar(await signIn(app, person.email));
    const responses: [string, LightMyRequestResponse][] = [
      ["discovery", await app.inject({ method: "GET", url: "/oidc/.well-known/openid-configuration" })],
      // The provider's own HTML: the logout confirmation, and an error page.
      ["logout", await app.inject({ method: "GET", url: `/oidc/session/end?client_id=${CLIENT_ID}` })],
      ["auth error", await app.inject({ method: "GET", url: "/oidc/auth?client_id=nobody" })],
      // Ours: an unknown interaction (HTML) and the JSON the consent page reads.
      ["interaction", await get(jar, "/oidc/interaction/unknown")],
      ["details", await get(jar, "/oidc/interaction/unknown/details")],
    ];
    for (const [name, res] of responses) {
      const where = `${name}: ${res.statusCode}`;
      expect(res.headers["content-security-policy"], where).toBe("frame-ancestors 'none'");
      expect(res.headers["x-frame-options"], where).toBe("DENY");
    }
  });

  it("leaves the rest of the API alone", async () => {
    const res = await app.inject({ method: "GET", url: "/api/v1/me" });
    expect(res.headers["x-frame-options"]).toBeUndefined();
  });
});
