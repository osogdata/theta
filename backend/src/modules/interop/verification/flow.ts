import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { JsonWebKey } from "node:crypto";
import { activeKeyId, isKnownKeyId, mac } from "../../../crypto/keys.ts";
import { verifyIdToken, type JwtClaims } from "../../auth/jwt.ts";
import { appUrl } from "../../mail/templates.ts";
import { outboundInit, readJsonAnswer } from "../outbound.ts";

/**
 * EXTERNAL VERIFICATION — THETA AS AN OIDC CLIENT (contracts §6)
 *
 * A verification provider is an OIDC provider whose ID token says something
 * about a Theta user ("member of X"). The flow is MitID's for the app
 * (`modules/auth/mitid-app-flow.ts`) made generic: authorization code + PKCE
 * (S256), with the flow's secrets held by the server WITHOUT storing them.
 *
 *   payload  = base64url(JSON { u: user id, p: provider slug, r: returnTo,
 *                               s: signup 0|1, t: issued-at, n: 128 random bits })
 *   state    = payload + "." + kid + "." + HMAC(k, LABEL|state|payload)
 *   verifier = HMAC(k, LABEL|verifier|payload)
 *   nonce    = HMAC(k, LABEL|nonce|payload)
 *
 * `k` is `purposeKey("verification-flow", kid)` from the master ring, so the
 * state rotates with the ring like every other derived secret.
 *
 * WHY THE STATE IS SIGNED HERE, when MitID's is not: it CARRIES the return
 * path, which the callback redirects to. PKCE alone would authenticate the
 * user and the issued-at (change them and the verifier no longer matches the
 * challenge the provider holds), but a forged return path would be followed
 * before the exchange. The MAC makes the whole state ours; the callback also
 * requires that the signed-in user is the one who started the flow.
 *
 * No row, no cookie: a second tab, a slow provider or a restart in between
 * cost nothing, and the state is good for 15 minutes.
 */

const LABEL = "theta-verification-v1";
const STATE_TTL_S = 15 * 60;
/** Two replicas issue and check; a minute covers drift between their clocks. */
const CLOCK_SKEW_S = 60;

export interface FlowState {
  userId: number;
  providerSlug: string;
  returnTo: string;
  signup: boolean;
  issuedAt: number;
}

interface WireState {
  u: number;
  p: string;
  r: string;
  s: 0 | 1;
  t: number;
  n: string;
}

function derive(kid: string, kind: "state" | "verifier" | "nonce", payload: string): string {
  return mac("verification-flow", kid, `${LABEL}|${kind}|${payload}`).toString("base64url");
}

export function newFlowState(
  input: Omit<FlowState, "issuedAt">,
  now = Date.now(),
): string {
  const wire: WireState = {
    u: input.userId,
    p: input.providerSlug,
    r: input.returnTo,
    s: input.signup ? 1 : 0,
    t: Math.floor(now / 1000),
    n: randomBytes(16).toString("base64url"),
  };
  const payload = Buffer.from(JSON.stringify(wire)).toString("base64url");
  const kid = activeKeyId();
  return `${payload}.${kid}.${derive(kid, "state", payload)}`;
}

function split(state: string): { payload: string; kid: string; sig: string } | null {
  const parts = state.split(".");
  if (parts.length !== 3) return null;
  const [payload, kid, sig] = parts as [string, string, string];
  if (!payload || !kid || !sig || !isKnownKeyId(kid)) return null;
  return { payload, kid, sig };
}

/**
 * The state's contents when it is ours, unexpired and not from the future;
 * `null` otherwise — one refusal for every reason, as `verifyIdToken` does.
 */
export function readFlowState(state: string, now = Date.now()): FlowState | null {
  if (state.length > 4096) return null;
  const parts = split(state);
  if (!parts) return null;
  const expected = Buffer.from(derive(parts.kid, "state", parts.payload));
  const actual = Buffer.from(parts.sig);
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null;

  let wire: WireState;
  try {
    wire = JSON.parse(Buffer.from(parts.payload, "base64url").toString("utf8")) as WireState;
  } catch {
    return null;
  }
  if (
    typeof wire.u !== "number" ||
    typeof wire.p !== "string" ||
    typeof wire.r !== "string" ||
    typeof wire.t !== "number"
  ) {
    return null;
  }
  const age = Math.floor(now / 1000) - wire.t;
  if (age < -CLOCK_SKEW_S || age > STATE_TTL_S) return null;
  return {
    userId: wire.u,
    providerSlug: wire.p,
    returnTo: wire.r,
    signup: wire.s === 1,
    issuedAt: wire.t,
  };
}

/** The PKCE verifier or the nonce for a state `newFlowState` minted. */
export function flowSecret(state: string, kind: "verifier" | "nonce"): string {
  const parts = split(state);
  if (!parts) throw new Error("flowSecret: not a flow state");
  return derive(parts.kid, kind, parts.payload);
}

// --- returnTo -------------------------------------------------------------------

const RETURN_TO_MAX = 1000;

/**
 * A path on THIS Theta, or "/". The value comes from a query string, so it is
 * resolved the way a browser would resolve it — against our own origin — and
 * kept only if it stays there:
 *
 *   - `https://evil.example/x`, `//evil.example`, `/\evil.example` and
 *     `/\t/evil.example` (the URL parser drops the tab) all resolve to another
 *     origin and are refused by the origin check;
 *   - `/.//evil.example` resolves to the path `//evil.example` on our origin —
 *     harmless here, but a protocol-relative URL once it is printed into a
 *     Location header, so a path starting `//` (or `/\`) is refused too.
 */
export function safeReturnTo(raw: string | undefined | null): string {
  if (!raw || raw.length > RETURN_TO_MAX) return "/";
  const base = new URL(appUrl("/"));
  let url: URL;
  try {
    url = new URL(raw, base);
  } catch {
    return "/";
  }
  if (url.origin !== base.origin) return "/";
  const path = `${url.pathname}${url.search}${url.hash}`;
  if (!path.startsWith("/") || path.startsWith("//") || path.startsWith("/\\")) return "/";
  return path;
}

/** The absolute URL to send the browser back to, with the outcome in the query. */
export function returnUrl(returnTo: string, params: Record<string, string>): string {
  const url = new URL(safeReturnTo(returnTo), appUrl("/"));
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  return url.toString();
}

// --- The provider's endpoints ---------------------------------------------------

export interface ProviderEndpoints {
  issuer: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  jwksUri: string;
}

const METADATA_TTL_MS = 60 * 60 * 1000;
/**
 * Keyed by issuer, which only ever comes from `verification_providers` (the
 * registry `interop-admin` writes), never from a request — so the key space is
 * the number of configured providers. Capped anyway, as `fetchJwks` is: a
 * request past the cap still fetches, it just is not cached.
 */
const MAX_CACHED = 16;
const metadataCache = new Map<string, { value: ProviderEndpoints; expiresAt: number }>();
const jwksCache = new Map<string, { value: { keys: JsonWebKey[] }; expiresAt: number }>();

function remember<T>(cache: Map<string, { value: T; expiresAt: number }>, key: string, value: T): void {
  if (cache.size >= MAX_CACHED && !cache.has(key)) return;
  cache.set(key, { value, expiresAt: Date.now() + METADATA_TTL_MS });
}

/** Test helper: the caches hold third parties' public metadata, nothing from the database. */
export function clearProviderCaches(): void {
  metadataCache.clear();
  jwksCache.clear();
}

async function getJson(url: string): Promise<unknown> {
  const response = await fetch(url, {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(5000),
    ...outboundInit(),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`${url} answered ${response.status}`);
  }
  return readJsonAnswer(response);
}

/** OIDC discovery for `issuer`. Throws when the document is unusable or names another issuer. */
export async function discover(issuer: string): Promise<ProviderEndpoints> {
  const hit = metadataCache.get(issuer);
  if (hit && hit.expiresAt > Date.now()) return hit.value;
  const doc = (await getJson(`${issuer.replace(/\/$/, "")}/.well-known/openid-configuration`)) as Record<
    string,
    unknown
  >;
  const pick = (k: string): string => {
    const v = doc[k];
    if (typeof v !== "string" || !v.startsWith("https://")) {
      throw new Error(`discovery for ${issuer}: no usable ${k}`);
    }
    return v;
  };
  if (doc.issuer !== issuer) throw new Error(`discovery for ${issuer} names issuer ${String(doc.issuer)}`);
  const value: ProviderEndpoints = {
    issuer,
    authorizationEndpoint: pick("authorization_endpoint"),
    tokenEndpoint: pick("token_endpoint"),
    jwksUri: pick("jwks_uri"),
  };
  remember(metadataCache, issuer, value);
  return value;
}

async function providerJwks(jwksUri: string, fresh: boolean): Promise<{ keys: JsonWebKey[] }> {
  const hit = jwksCache.get(jwksUri);
  if (!fresh && hit && hit.expiresAt > Date.now()) return hit.value;
  const body = (await getJson(jwksUri)) as { keys?: unknown };
  if (!Array.isArray(body.keys)) throw new Error(`${jwksUri}: not a JWKS`);
  const value = { keys: body.keys as JsonWebKey[] };
  remember(jwksCache, jwksUri, value);
  return value;
}

export interface ClientConfig {
  clientId: string;
  clientSecret: string;
  scopes: string;
  redirectUri: string;
}

/** Where verification for `slug` comes back to: the URL registered at the provider. */
export function callbackUrl(slug: string): string {
  return appUrl(`/api/v1/me/verifications/${encodeURIComponent(slug)}/callback`);
}

export function authorizeUrl(
  endpoints: ProviderEndpoints,
  client: ClientConfig,
  state: string,
  signup: boolean,
  /** The person's e-mail, as OIDC's `login_hint`: the provider can fill in its login or sign-up form. */
  loginHint?: string | null,
): string {
  const url = new URL(endpoints.authorizationEndpoint);
  const params = new URLSearchParams({
    response_type: "code",
    client_id: client.clientId,
    redirect_uri: client.redirectUri,
    scope: client.scopes,
    state,
    nonce: flowSecret(state, "nonce"),
    code_challenge: createHash("sha256").update(flowSecret(state, "verifier")).digest("base64url"),
    code_challenge_method: "S256",
  });
  // The one non-standard parameter: providers that know it open on their
  // sign-up form instead of their login (contracts §2.2); others ignore it.
  if (signup) params.set("screen_hint", "signup");
  if (loginHint) params.set("login_hint", loginHint);
  for (const [k, v] of url.searchParams) if (!params.has(k)) params.set(k, v);
  url.search = params.toString();
  return url.toString();
}

/**
 * The code for an ID token, `client_secret_basic`. `null` for `invalid_grant`
 * (a spent or expired code, or a verifier from another flow — the person's
 * flow going wrong). Throws for everything else, which is ours or theirs to fix.
 */
export async function exchangeCode(
  endpoints: ProviderEndpoints,
  client: ClientConfig,
  code: string,
  state: string,
): Promise<string | null> {
  const basic = Buffer.from(
    `${encodeURIComponent(client.clientId)}:${encodeURIComponent(client.clientSecret)}`,
  ).toString("base64");
  const response = await fetch(endpoints.tokenEndpoint, {
    method: "POST",
    headers: {
      accept: "application/json",
      authorization: `Basic ${basic}`,
      "content-type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: client.redirectUri,
      code_verifier: flowSecret(state, "verifier"),
    }).toString(),
    signal: AbortSignal.timeout(10_000),
    ...outboundInit(),
  });
  if (response.status === 400) {
    const body = (await readJsonAnswer(response).catch(() => null)) as { error?: unknown } | null;
    if (body?.error === "invalid_grant") return null;
    throw new Error(`token endpoint answered 400 ${String(body?.error ?? "(unparseable)")}`);
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`token endpoint answered ${response.status}`);
  }
  const body = (await readJsonAnswer(response)) as { id_token?: unknown };
  if (typeof body.id_token !== "string") throw new Error("token response carried no id_token");
  return body.id_token;
}

/**
 * The ID token's claims when it is signed by the provider's key, issued by it
 * for us, unexpired, and carries this flow's nonce; `null` otherwise. One
 * JWKS refetch on failure covers a key rotation at the provider.
 */
export async function verifiedClaims(
  endpoints: ProviderEndpoints,
  client: ClientConfig,
  idToken: string,
  state: string,
): Promise<JwtClaims | null> {
  const opts = { issuer: endpoints.issuer, audience: client.clientId };
  let claims = await verifyIdToken(idToken, { ...opts, jwks: await providerJwks(endpoints.jwksUri, false) });
  if (!claims) {
    claims = await verifyIdToken(idToken, { ...opts, jwks: await providerJwks(endpoints.jwksUri, true) });
  }
  if (!claims) return null;
  const nonce = Buffer.from(String(claims.nonce ?? ""));
  const expected = Buffer.from(flowSecret(state, "nonce"));
  if (nonce.length !== expected.length || !timingSafeEqual(nonce, expected)) return null;
  if (typeof claims.sub !== "string" || claims.sub.length === 0 || claims.sub.length > 255) return null;
  return claims;
}

/**
 * The protocol's own claims are not the provider's statement about the
 * person: they go, the rest is stored as the verification's claims (`sub`
 * included, as the provider's events carry it).
 */
const PROTOCOL_CLAIMS = new Set([
  "iss", "aud", "exp", "iat", "nbf", "jti", "nonce", "azp", "at_hash", "c_hash", "s_hash",
  "auth_time", "sid", "acr", "amr",
]);

export function personClaims(claims: JwtClaims): Record<string, unknown> {
  return Object.fromEntries(Object.entries(claims).filter(([k]) => !PROTOCOL_CLAIMS.has(k)));
}
