import { createHash, createHmac, randomBytes } from "node:crypto";
import type { FastifyRequest } from "fastify";
import { appPlatform, type AppPlatform } from "../../http/app-platform.ts";
import { Problem } from "../../http/problems.ts";
import { t } from "../../lib/i18n.ts";
import authMessages from "../../messages/auth.ts";
import { reportError } from "../../sentry.ts";
import { appUrl } from "../mail/templates.ts";
import type { requireMitidConfig } from "./env.ts";

/**
 * MITID FOR THE APP — OSO-846
 *
 * MitID refuses to run inside an embedded WebView, so the app runs the flow in
 * the platform's auth session instead (ASWebAuthenticationSession / Custom
 * Tabs). That browser shares nothing with the app, so the website's own flow —
 * where the Criipto SDK keeps the PKCE verifier in the page's storage — cannot
 * be reused. The server holds the flow's secrets instead, WITHOUT storing
 * them: the verifier and the nonce are HMACs of the state, keyed on the CPR
 * secret and bound to the user who asked for the URL. The app (mobile/) builds
 * against exactly this:
 *
 *   state    = "app." + issued-at (base36 seconds) + "." + 128 random bits
 *   key      = HMAC(secret, "theta-mitid-app-v1")
 *   verifier = HMAC(key, "theta-mitid-app-v1|verifier|" + userId + "|" + state)
 *   nonce    = HMAC(key, "theta-mitid-app-v1|nonce|"    + userId + "|" + state)
 *
 * `secret` is IDURA_CPR_HMAC_SECRET; the subkey keeps this flow's HMACs from
 * ever being computed under the key that hashes CPR subjects.
 *
 * WHY NOTHING SIGNS THE STATE. Its issued-at and its user are authenticated by
 * PKCE itself: change either and the derived verifier no longer matches the
 * challenge Idura holds for that code, so the exchange is refused. A code from
 * another member's session fails at Idura, not here.
 *
 * The "app." prefix is also how /verificer on the website recognises a
 * callback meant for the app and hands it to `theta://verificer` untouched.
 */

const LABEL = "theta-mitid-app-v1";
const STATE_RE = /^app\.([0-9a-z]{1,11})\.[A-Za-z0-9_-]{22,64}$/;
const STATE_TTL_S = 15 * 60;
/** Two replicas issue and check; a minute covers any drift between their clocks. */
const CLOCK_SKEW_S = 60;

export function newAppState(now = Date.now()): string {
  const iat = Math.floor(now / 1000).toString(36);
  return `app.${iat}.${randomBytes(16).toString("base64url")}`;
}

/**
 * "fresh", "expired" (older than 15 minutes — the member was slow), or
 * "unrecognised" (malformed, or issued in the future — nothing we minted
 * looks like that, so it is an app or contract bug worth reporting).
 */
export function checkAppState(
  state: string,
  now = Date.now(),
): "fresh" | "expired" | "unrecognised" {
  const match = STATE_RE.exec(state);
  if (!match) return "unrecognised";
  const age = Math.floor(now / 1000) - parseInt(match[1]!, 36);
  if (age < -CLOCK_SKEW_S) return "unrecognised";
  return age <= STATE_TTL_S ? "fresh" : "expired";
}

/**
 * `purpose` `two-step-reset` (OSO-2224) derives a different verifier and
 * nonce for the same state, so a code from a verification flow cannot finish
 * a two-step reset, nor the other way round: Idura refuses the exchange.
 * Verification keeps the formula above unchanged.
 */
export type AppFlowPurpose = "verify" | "two-step-reset";

export function deriveAppSecret(
  secret: string,
  kind: "verifier" | "nonce",
  userId: number,
  state: string,
  purpose: AppFlowPurpose = "verify",
): string {
  const key = createHmac("sha256", secret).update(LABEL).digest();
  const label = purpose === "verify" ? LABEL : `${LABEL}|${purpose}`;
  return createHmac("sha256", key)
    .update(`${label}|${kind}|${userId}|${state}`)
    .digest("base64url");
}

/**
 * THE WEBSITE'S TWO-STEP RESET NONCE (OSO-2224). The website runs MitID in
 * the page (the Criipto SDK), and `POST /two-step/mitid-reset` gets only the
 * id token. So that the token was issued for THIS session's reset and no other
 * flow, the page asks `POST /two-step/mitid-reset/start` for a nonce, passes
 * it to the SDK, and the reset checks the token's `nonce` claim against it.
 * Derived, not stored, like the app flow's: the same subkey and purpose label,
 * over the session id instead of a state ("web." never parses as an app state).
 */
export function webResetNonce(secret: string, userId: number, sessionId: number): string {
  return deriveAppSecret(secret, "nonce", userId, `web.${sessionId}`, "two-step-reset");
}

/**
 * MITID APP SWITCH. Without it, the MitID app treats the login as a web one:
 * after approval the member must find their own way back, and on iOS that is
 * often Safari, leaving the app's auth session behind (Thomas, 2026-11-25).
 * With `appswitch:<platform>` and a universal-link `resumeUrl`, the MitID app
 * reopens Theta first — the bare resume link, no parameters — and the auth
 * session then finishes in the foreground and returns `theta://verificer`.
 * https://docs.idura.app/verify/guides/appswitch/
 *
 * The platform comes from the app's own User-Agent (`Theta-app/1.0.9 (ios
 * 18.1)`, mobile/src/auth/http.ts), so installed apps get it without a new
 * build. Anything else — a browser, an unknown client — gets no app switch.
 *
 * ANDROID GETS NO APP SWITCH (the route asks for it on iOS only). There the
 * resume link opens Theta itself, and expo-web-browser's Android auth session
 * reads "the app is active again" as the end of the session and closes the
 * Custom Tab, which still had to go on to /verificer with the code. Every
 * Android attempt then ended with nothing (2026-11-25 to 2026-12-06). Without
 * it the MitID app just closes after approval, Android goes back to the
 * Custom Tab, and the session finishes there.
 */
export type AppSwitchPlatform = AppPlatform;

/**
 * Where MitID reopens the app. Kept in step with mobile/src/shell/routes.ts
 * `MITID_RESUME_PATH`: an app link both platforms already hand to the app.
 */
export const MITID_RESUME_PATH = "/indstillinger/verificering";

export function appSwitchPlatform(userAgent: string | undefined): AppSwitchPlatform | null {
  return appPlatform(userAgent);
}

export function appAuthorizeUrl(opts: {
  domain: string;
  clientId: string;
  redirectUri: string;
  state: string;
  nonce: string;
  verifier: string;
  /** MitID app switch: the caller's platform and the universal link MitID resumes. */
  appSwitch?: { platform: AppSwitchPlatform; resumeUrl: string } | null;
}): string {
  const url = new URL(`https://${opts.domain}/oauth2/authorize`);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: opts.clientId,
    redirect_uri: opts.redirectUri,
    scope: "openid",
    acr_values: "urn:grn:authn:dk:mitid:substantial",
    state: opts.state,
    nonce: opts.nonce,
    code_challenge: createHash("sha256").update(opts.verifier).digest("base64url"),
    code_challenge_method: "S256",
    ...(opts.appSwitch && {
      login_hint: `appswitch:${opts.appSwitch.platform} appswitch:resumeUrl:${opts.appSwitch.resumeUrl}`,
    }),
  }).toString();
  return url.toString();
}

/**
 * A 400 from the token endpoint other than `invalid_grant`. `reason` is
 * Idura's own `error` and `error_description` and nothing of ours (never the
 * code or the verifier), on one line and cut at 200 characters: what a Sentry
 * tag takes, so the same text is searchable there. Before 2026-12-21 the description was
 * dropped, and a used code's `invalid_request` could not be told from a
 * misconfigured redirect URI's (THETA-APP-24).
 */
export class IduraRefusal extends Error {
  readonly reason: string;
  constructor(body: { error?: unknown; error_description?: unknown } | null) {
    const parts = [body?.error, body?.error_description].filter((v): v is string => typeof v === "string");
    const reason = (parts.length === 0 ? "(unparseable)" : parts.join(": ")).replace(/\s+/g, " ").slice(0, 200);
    super(`Idura token endpoint answered 400 ${reason}`);
    this.name = "IduraRefusal";
    this.reason = reason;
  }
}

/**
 * Trade the code for an id token at Idura — a public client, so PKCE and no
 * secret, exactly as the website's flow does.
 *
 * Resolves to `null` for `invalid_grant` only — a spent or expired code, or a
 * verifier derived for somebody else — which is the member's flow going wrong
 * and not worth an alarm. THROWS for everything else, because everything else
 * is ours or Idura's: a network error, a timeout, a 5xx, `invalid_client`,
 * `unauthorized_client`, `invalid_request` (a redirect_uri Idura does not
 * know), an unparseable error, a 200 without an id token.
 */
export async function exchangeAppCode(opts: {
  domain: string;
  clientId: string;
  redirectUri: string;
  code: string;
  verifier: string;
}): Promise<string | null> {
  const response = await fetch(`https://${opts.domain}/oauth2/token`, {
    method: "POST",
    headers: { accept: "application/json" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code: opts.code,
      redirect_uri: opts.redirectUri,
      client_id: opts.clientId,
      code_verifier: opts.verifier,
    }),
    signal: AbortSignal.timeout(10_000),
  });
  if (response.status === 400) {
    const body = (await response.json().catch(() => null)) as { error?: unknown; error_description?: unknown } | null;
    if (body?.error === "invalid_grant") return null;
    throw new IduraRefusal(body);
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`Idura token endpoint answered ${response.status}`);
  }
  const body = (await response.json()) as { id_token?: unknown };
  if (typeof body.id_token !== "string") {
    throw new Error("Idura token response carried no id_token");
  }
  return body.id_token;
}

type MitidConfig = ReturnType<typeof requireMitidConfig>;

/**
 * THE TWO ENDS OF AN APP FLOW, for each route that runs one: identity
 * verification (`/me/identity-verification/app-flow`) and the two-step reset
 * (`/two-step/mitid-reset/app-flow`, OSO-2224). The redirect URI is the
 * website's `/verificer` for both: it hands any `app.` state to the app.
 */
export function startAppFlow(
  cfg: MitidConfig,
  userId: number,
  userAgent: string | undefined,
  purpose: AppFlowPurpose,
): { authorizeUrl: string; state: string } {
  const state = newAppState();
  const platform = appSwitchPlatform(userAgent);
  const derive = (kind: "verifier" | "nonce") => deriveAppSecret(cfg.cprHmacSecret, kind, userId, state, purpose);
  const authorizeUrl = appAuthorizeUrl({
    domain: cfg.domain,
    clientId: cfg.clientId,
    redirectUri: appUrl("/verificer"),
    state,
    nonce: derive("nonce"),
    verifier: derive("verifier"),
    // iOS only: on Android the resume link brings Theta to the front, and
    // expo-web-browser then closes the Custom Tab before Idura has sent the
    // code back (see `appSwitchPlatform`). The resume path is an app link the
    // app already owns (mobile/app.json); older apps just show that screen.
    appSwitch: platform === "ios" ? { platform, resumeUrl: appUrl(MITID_RESUME_PATH) } : null,
  });
  return { authorizeUrl, state };
}

/**
 * THE EXCHANGE YIELDED NO TOKEN: Idura refused the code (`invalid_grant`, no
 * `cause`), answered another 400 (`cause` an `IduraRefusal`) or could not be
 * reached (`cause` what `fetch` threw). Its own class so that
 * `/me/identity-verification/app-flow/complete` can tell it from the state
 * checks' refusals: a phone that re-sends a spent code after a success it
 * never saw is answered that success (registrations.ts). The member's
 * sentence is "try again" either way.
 */
export class CodeExchangeFailed extends Problem {
  constructor(cause?: unknown) {
    super("validationFailed", { message: t(authMessages).mitidUnverifiable, cause });
    this.name = "CodeExchangeFailed";
  }

  /**
   * To Sentry (where `mitid-token-exchange`), with Idura's reason as a tag.
   * Not for `invalid_grant`: a spent or expired code, or a verifier derived
   * for somebody else, is the member's flow going wrong and no alarm;
   * everything else is ours or Idura's.
   */
  report(request: FastifyRequest): void {
    if (this.cause === undefined) return;
    reportError(this.cause, {
      requestId: request.id,
      where: "mitid-token-exchange",
      ...(this.cause instanceof IduraRefusal && { tags: { idura_reason: this.cause.reason } }),
    });
  }
}

/**
 * The id token for the code the app brought back, and the nonce it must
 * carry. A malformed, expired or future state and a refused exchange are
 * each a `422 validationFailed` with the member's sentence; the exchange's
 * is a `CodeExchangeFailed`.
 */
export async function appFlowIdToken(
  request: FastifyRequest,
  cfg: MitidConfig,
  userId: number,
  body: { code: string; state: string },
  purpose: AppFlowPurpose,
  /** `false`: the caller reports a failed exchange itself, or forgives it (registrations.ts). */
  report = true,
): Promise<{ idToken: string; nonce: string }> {
  const { code, state } = body;
  const freshness = checkAppState(state);
  if (freshness === "expired") {
    throw new Problem("validationFailed", { message: t(authMessages).mitidFlowExpired });
  }
  if (freshness === "unrecognised") {
    // We never mint a state like this: an app or contract bug.
    reportError(new Error("MitID app flow: unrecognised state"), {
      requestId: request.id,
      where: "mitid-app-state",
    });
    throw new Problem("validationFailed", { message: t(authMessages).mitidFlowUnrecognised });
  }

  const derive = (kind: "verifier" | "nonce") => deriveAppSecret(cfg.cprHmacSecret, kind, userId, state, purpose);
  const failed = (cause?: unknown) => {
    const failure = new CodeExchangeFailed(cause);
    if (report) failure.report(request);
    return failure;
  };
  let idToken: string | null;
  try {
    idToken = await exchangeAppCode({
      domain: cfg.domain,
      clientId: cfg.clientId,
      redirectUri: appUrl("/verificer"),
      code,
      verifier: derive("verifier"),
    });
  } catch (error) {
    // Idura unreachable or broken, not the member's doing: reported, and
    // still the member's "try again" rather than a 500.
    throw failed(error);
  }
  if (!idToken) throw failed();
  return { idToken, nonce: derive("nonce") };
}
