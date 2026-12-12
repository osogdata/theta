import type { FastifyInstance, FastifyRequest } from "fastify";
import { withData, withReplicaData, type DataContext, type Viewer } from "../data/context.ts";
import { laterPosition, parsePosition, POSITION_HEADER } from "../db/position.ts";
import type { VerificationMethod } from "../data/identity-verification.ts";
import { notSignedIn } from "../http/errors.ts";
import { verifyClientHeader } from "../http/client-header.ts";
import { isAppApiPath } from "../modules/interop/oidc/app-token.ts";
import { isOidcProviderRoute } from "../modules/interop/oidc/provider.ts";
import { VERIFICATION_HOOK_ROUTE } from "../routes/hooks-verification.ts";
import { Problem } from "../http/problems.ts";
import { t } from "../lib/i18n.ts";
import twoStepMessages from "../messages/two-step.ts";
import {
  isAppWithoutTwoStep,
  isPending,
  resolveSession,
  viewerOf,
  type AuthUser,
  type SessionCarrier,
  type TwoStepFacts,
} from "./session.ts";

/**
 * The auth plugin — what every route gets for free.
 *
 * Registered once in src/server.ts. It gives every request four things:
 *
 *   request.viewer          { id, isStaff }. `id` is null for anonymous.
 *                           ALWAYS present — anonymous is a viewer, not an
 *                           absent one.
 *   request.optionalUser()  AuthUser | null. For routes that serve both.
 *   request.requireUser()   AuthUser, or throws 403 not_signed_in.
 *   request.data(fn)        Runs `fn` in ONE transaction with the RLS viewer
 *                           pinned (SET LOCAL app.user_id). Every route body
 *                           goes through this — see the rule below.
 *
 * THE RULE: A ROUTE HANDLER TOUCHES THE DATABASE ONLY INSIDE `request.data()`.
 * That is what guarantees `app.user_id` is set on the connection the query
 * runs on, which is what makes the RLS policies mean anything. A query issued
 * outside it runs with no viewer and sees public groups only — which fails
 * closed, but silently, and "why is my own group empty" is a miserable bug to
 * chase. There is no second way in: `src/db/client.ts`'s pool is not exported
 * past `src/data`.
 *
 * Two hooks run before every handler, in this order:
 *   1. session resolution — the `_t` cookie OR `Authorization: Bearer`
 *                          (D6's two carriers) -> request.viewer
 *   2. CSRF verification  — mutating methods only (see csrf.ts)
 * CSRF runs second so a request with a bad token is still logged with the
 * right user.
 */

declare module "fastify" {
  interface FastifyRequest {
    readonly viewer: Viewer;
    authUser: AuthUser | null;
    /**
     * The `sessions` ROW this request is authenticated by, and which of D6's
     * two carriers it arrived on. `null` for an anonymous request.
     *
     * Kept ALONGSIDE `authUser` rather than folded into it because it is a fact
     * about the REQUEST, not about the person: `GET /api/v1/sessions`
     * marks the row the caller is holding right now (`isCurrent`), and
     * `POST /me/password` revokes every session EXCEPT this one. Both need the
     * id, and neither is answerable from a user record.
     */
    authSession: { id: number; carrier: SessionCarrier; twoStep: TwoStepFacts } | null;
    /**
     * How the account this request arrived as is verified: MitID, "Verificeret
     * af Theta", a bot, or `null` (OSO-1577). Read by the write gate in
     * `defineRoute`, and by nothing that decides what rows a viewer sees. Left
     * `null` by `adoptSession`: a request that signs somebody in was anonymous
     * when the gate ran, and its handler asks the database (`isHeldBack`).
     */
    authVerification: VerificationMethod | null;
    optionalUser(): AuthUser | null;
    requireUser(): AuthUser;
    data<T>(fn: (ctx: DataContext) => Promise<T>): Promise<T>;
    /**
     * The database position this request's reads and writes reached
     * (OSO-1924, src/db/position.ts), sent back as `X-Theta-Position` by
     * the onSend hook below, on every reply. `null` until `data()` has run, and always without a
     * read replica.
     */
    dbPosition: string | null;
  }
}

const ANON_VIEWER: Viewer = Object.freeze({ id: null, isStaff: false });

/**
 * Called DIRECTLY on the root instance in src/server.ts, not via
 * `app.register()`. `register()` would put the decorators and hooks in an
 * encapsulated child scope, where the routes registered as siblings would not
 * see them — the classic Fastify footgun that `fastify-plugin` exists to
 * unwrap. A direct call keeps them on the root, and every route registered
 * afterwards inherits them. Domain route modules ARE registered normally,
 * because encapsulation inherits downward.
 */
export const installAuth = async (app: FastifyInstance): Promise<void> => {
  app.decorateRequest("authUser", null);
  app.decorateRequest("authSession", null);
  app.decorateRequest("authVerification", null);
  app.decorateRequest("dbPosition", null);

  /**
   * `viewer` is DERIVED from `authUser`, not stored alongside it.
   *
   * Fastify refuses to decorate a request with a shared object anyway ("is a
   * reference type"), and that refusal is pointing at a real hazard: two
   * fields holding the same fact drift, and the one that drifts here decides
   * what rows the database returns. One source, computed.
   */
  app.decorateRequest("viewer", {
    getter(this: FastifyRequest): Viewer {
      const user = this.authUser;
      // ONE derivation of "what viewer is this principal", in session.ts —
      // used here and by `adoptSession`, which attaches the principal a
      // sign-in has just created to the request it arrived on.
      return user ? viewerOf(user) : ANON_VIEWER;
    },
  });

  app.decorateRequest("optionalUser", function (this: FastifyRequest) {
    return this.authUser;
  });

  app.decorateRequest("requireUser", function (this: FastifyRequest) {
    if (!this.authUser) throw notSignedIn();
    return this.authUser;
  });

  app.decorateRequest(
    "data",
    function <T>(this: FastifyRequest, fn: (ctx: DataContext) => Promise<T>) {
      // A GET's body reads from the replica when one is configured; it falls
      // back to the primary by itself if it turns out to write
      // (src/data/context.ts `withReplicaData`).
      const note = (position: string | null) => {
        this.dbPosition = laterPosition(this.dbPosition, position);
      };
      if (this.method === "GET" || this.method === "HEAD") {
        // Never from an instance behind what this client has already seen.
        return withReplicaData(this.viewer, fn, {
          minPosition: parsePosition(this.headers[POSITION_HEADER]),
          onPosition: note,
        });
      }
      return withData(this.viewer, fn, { afterCommitPosition: note });
    },
  );

  /**
   * OSO-1924: how far the database had got for this answer (src/db/position.ts),
   * on EVERY reply that ran `data()`: a 204 delete, a byte route and an error
   * after a write included, not only the envelopes `defineRoute` builds. A
   * delete without it would let the next poll bring the deleted row back.
   */
  app.addHook("onSend", async (request, reply, payload) => {
    if (request.dbPosition) void reply.header(POSITION_HEADER, request.dbPosition);
    return payload;
  });

  app.addHook("onRequest", async (request) => {
    /**
     * THE APP API IS NOT A SESSION SURFACE (contracts §3). Its Bearer token is
     * an app's client-credentials token, which must never be looked up as a
     * session token, and a person's session — cookie or bearer — must not
     * authenticate anything there either. Those routes authenticate with
     * `requireAppToken` (src/modules/interop/oidc/app-token.ts) and run as
     * anonymous here.
     */
    if (isAppApiPath(request.url) || isAppApiPath(request.routeOptions.url ?? "")) return;
    const resolved = await resolveSession(request);
    request.authUser = resolved?.user ?? null;
    request.authVerification = resolved?.verification ?? null;
    request.authSession = resolved
      ? { id: resolved.sessionId, carrier: resolved.carrier, twoStep: resolved.twoStep }
      : null;

    /**
     * THE PENDING GATE (OSO-2223, D4). A session of a two-step account that
     * has not passed a factor:
     *   - is itself on the routes that declare `twoStepPending: "allowed"`
     *     (`defineRoute`): the two-step routes and signing out;
     *   - is ANONYMOUS on the routes that declare `"anonymous"` (signing in
     *     again, whose new session replaces this one's cookie) and on every
     *     safe read that is public anyway (`GET /meta`, a public group list,
     *     `/health`, `/uploads/*`): the page around the two-step screen
     *     renders, and nothing the account holds is read;
     *   - and answers `403 twoStepRequired` EVERYWHERE ELSE, a route added
     *     tomorrow included, which the clients read as "show the two-step
     *     screen". Here, once: every way to mint a session (`startSession`)
     *     lands in this state with no code of its own.
     */
    if (resolved && isPending(resolved.twoStep)) {
      const routeConfig = request.routeOptions.config;
      const rule = routeConfig?.thetaTwoStepPending;
      const safe = request.method === "GET" || request.method === "HEAD";
      const visibility = routeConfig?.thetaVisibility;
      if (rule === "allowed") {
        // As resolved.
      } else if (rule === "anonymous" || (safe && (visibility === undefined || visibility.kind === "public"))) {
        request.authUser = null;
        request.authVerification = null;
        request.authSession = null;
      } else {
        throw new Problem(
          "twoStepRequired",
          isAppWithoutTwoStep(request) ? { message: t(twoStepMessages).appUpdateRequired } : {},
        );
      }
    }
  });

  app.addHook("onRequest", async (request) => {
    /**
     * One CSRF strategy for the whole service — D6, everywhere.
     *
     * This used to call `verifyCsrf` (src/auth/csrf.ts): the double-submit
     * `_csrf` cookie plus `X-CSRF-Token`, issued by `GET /session/csrf.json`
     * and demanded of every mutation outside `/api/v1`, which carried D6's
     * replacement instead.
     *
     * STEP 4 DELETED THE ISSUER along with the rest of `/theta/*`, and a
     * double-submit check with no way to obtain the token is not a guard — it
     * is a permanent 403 on any root route somebody adds next. The cookie, the
     * token endpoint, the "BAD CSRF" retry string next-app used to key its
     * one retry on, and `src/auth/csrf.ts` itself all went with it.
     *
     * WHAT STANDS HERE NOW IS D6's RULE, applied to the root as well: a
     * cookie-authenticated mutation must carry `X-Theta-Client`, and its
     * `Origin` — when the browser sends one — must be ours. A cross-site form
     * can set neither. `src/http/client-header.ts` argues why that is
     * sufficient and what it deliberately does not refuse.
     *
     * THE `/api/v1` EXEMPTION IS NOT AN EXEMPTION FROM THE RULE, only from
     * checking it twice: `installClientHeaderGuard` already runs inside that
     * scope. This hook is on the ROOT (see the note above `installAuth`), so
     * the skip has to be a path test rather than encapsulation, and it is
     * spelled against the mounted prefix from src/server.ts.
     *
     * TODAY THIS GUARDS NOTHING, and that is the honest state: the only routes
     * outside `/api/v1` are `GET /health` and `GET /uploads/*`, both safe
     * methods. It is here so that the FIRST root mutation anybody adds is
     * protected by the same rule as the other hundred-odd operations, rather
     * than by whatever its author remembers.
     */
    if (request.url === "/api/v1" || request.url.startsWith("/api/v1/")) return;
    /**
     * THE ROOT MUTATION ARRIVED (OSO-652), and it is exempt for a stronger
     * reason than the rule: Bunny's webhook cannot send `X-Theta-Client`, and
     * it authenticates with an HMAC over its whole BODY, keyed on a secret
     * (src/modules/uploads/bunny.ts#verifyBunnyWebhook) — which a cross-site
     * form cannot forge for the same reason it cannot set a header, plus one:
     * it would need the key. The route verifies the signature before reading
     * a byte of the payload; an unsigned POST here dies there instead.
     */
    if (request.url === "/hooks/bunny-stream") return;
    /**
     * LiveKit's room events (src/routes/webhooks/livekit.ts, OSO-1655), exempt
     * for the Bunny webhook's reason: LiveKit posts server to server and cannot
     * set the header, and every event carries a JWT signed with the LiveKit API
     * secret over the digest of the raw body, which a cross-site form cannot
     * forge. The route verifies it before reading the event.
     */
    if (request.url === "/hooks/livekit") return;
    /**
     * oidc-provider's own endpoints (src/routes/oidc.ts) are exempt too, and
     * for the same kind of reason: each carries a credential a cross-site
     * form cannot forge. `/oidc/token`, `/token/revocation` and a POSTed
     * `/me` are called server-to-server by apps, authenticated by the client
     * secret or the access token; `/oidc/session/end/confirm` is the
     * provider's logout form, guarded by its own per-session xsrf token. None
     * of them acts on the `_t` session. The interaction routes under
     * `/oidc/interaction/` DO act on it (consent), so they keep the rule.
     *
     * Decided on the matched ROUTE, not the raw URL: the router decodes the
     * path, so `/oidc/%69nteraction/…/confirm` reaches the consent route
     * while its raw spelling does not start with `/oidc/interaction/`.
     */
    if (isOidcProviderRoute(request.routeOptions.url)) return;
    /**
     * A verification provider's signed events (src/routes/hooks-verification.ts),
     * exempt for the Bunny webhook's reason: the sender cannot set the header,
     * and the route verifies an HMAC over the raw body, keyed on a secret a
     * cross-site form does not have, before reading anything. Decided on the
     * matched route, as above.
     */
    if (request.routeOptions.url === VERIFICATION_HOOK_ROUTE) return;
    verifyClientHeader(request);
  });
};
