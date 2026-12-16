import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { interopRepo, verificationsRepo } from "../../data/index.ts";
import type { VerificationProviderRow } from "../../data/interop.ts";
import { AUTHENTICATED, defineRoute, PUBLIC, VIEWER_SCOPED } from "../../http/define-route.ts";
import { ok } from "../../http/envelope.ts";
import { Problem } from "../../http/problems.ts";
import { isUniqueViolation } from "../../lib/pg-errors.ts";
import { t } from "../../lib/i18n.ts";
import messages from "../../messages/interop.ts";
import { groupSummary } from "../../modules/groups/serialize.ts";
import { decryptSecret } from "../../modules/interop/secrets.ts";
import {
  authorizeUrl,
  callbackUrl,
  discover,
  exchangeCode,
  newFlowState,
  personClaims,
  readFlowState,
  returnUrl,
  safeReturnTo,
  verifiedClaims,
  type ClientConfig,
} from "../../modules/interop/verification/flow.ts";
import { applyVerificationRules } from "../../modules/interop/verification/rules.ts";
import { reportError } from "../../sentry.ts";
import { appUrl, BRAND, escapeHtml } from "../../modules/mail/templates.ts";
import {
  CallbackQuery,
  MyVerificationSchema,
  StartVerificationQuery,
  VerificationProviderSchema,
  VerificationSlugParams,
} from "../../schemas/verifications.ts";

/**
 * EXTERNAL VERIFICATION — contracts §6. Registered only with `THETA_INTEROP`
 * on (src/routes/v1/index.ts); the flow itself is in
 * src/modules/interop/verification/flow.ts, the rules in `rules.ts` beside it.
 *
 * `start` and `callback` are BROWSER NAVIGATIONS, not API calls: a link takes
 * the person to the provider, and the provider sends them back to the
 * callback (the URL registered with it, `FRONTEND_URL/api/v1/me/verifications/
 * {slug}/callback`, reached through Next's `/api/v1` rewrite). Both answer
 * 302s. A failure the person can do something about goes back to where they
 * came from with `?verificeringsfejl=` (`afbrudt` — they cancelled at the
 * provider; `optaget` — the membership is linked to another Theta account;
 * `mislykkedes` — anything else); a state that is not ours is a 400, because
 * then there is no trustworthy "where they came from".
 */

const FAILED = "mislykkedes";
/**
 * A provider switched off with `interop-admin disable provider`. Its own code
 * would want the provider's name in the notice ("Bekræftelse via <navn> er
 * lukket lige nu."), and the notice takes names only from the API, never from
 * the address — while `/verification-providers` no longer lists a disabled
 * provider. So it says what any other failure says.
 */
const CLOSED = FAILED;

function noStore(reply: FastifyReply): FastifyReply {
  return reply.header("cache-control", "no-store");
}

async function providerOr404(request: FastifyRequest, slug: string): Promise<VerificationProviderRow> {
  const provider = await request.data((ctx) => interopRepo.findVerificationProviderBySlug(ctx, slug));
  if (!provider) throw new Problem("notFound");
  return provider;
}

function clientFor(provider: VerificationProviderRow): ClientConfig {
  return {
    clientId: provider.clientId,
    clientSecret: decryptSecret(provider.clientSecretEnc),
    scopes: provider.scopes,
    redirectUri: callbackUrl(provider.slug),
  };
}

export async function verificationRoutes(app: FastifyInstance): Promise<void> {
  defineRoute(app, {
    method: "GET",
    url: "/verification-providers",
    visibility: PUBLIC,
    summary: "De eksterne udbydere, man kan bekræfte et medlemskab hos.",
    description:
      "Contracts §6. Configuration, the same for every viewer: the slug starts " +
      "`/me/verifications/{slug}/start`, the labels are the provider's own buttons. " +
      "A provider switched off by the operator is not listed.",
    response: { data: z.array(VerificationProviderSchema) },
    handler: async (request) => {
      const providers = await request.data((ctx) => verificationsRepo.listProviders(ctx, { enabledOnly: true }));
      return ok(
        providers.map((p) => ({
          slug: p.slug,
          name: p.name,
          shortName: p.shortName,
          verifyLabel: p.verifyLabel,
          signupLabel: p.signupLabel,
        })),
      );
    },
  });

  defineRoute(app, {
    method: "GET",
    url: "/me/verifications",
    visibility: AUTHENTICATED,
    summary: "Mine bekræftede medlemskaber.",
    description:
      "The viewer's live verifications: the provider, when, the badge, every " +
      "claim the provider last sent, and the groups the verification made them a member of.",
    response: { data: z.array(MyVerificationSchema) },
    handler: async (request) => {
      const user = request.requireUser();
      const items = await request.data(async (ctx) => {
        const [rows, groups] = await Promise.all([
          verificationsRepo.ownActiveVerifications(ctx, user.id),
          verificationsRepo.autoJoinedGroups(ctx, user.id),
        ]);
        return rows.map((v) => {
          const badge = v.badgeClaim ? v.claims[v.badgeClaim] : undefined;
          return {
            provider: { slug: v.providerSlug, name: v.providerName, shortName: v.providerShortName },
            verifiedAt: v.verifiedAt.toISOString(),
            badge: typeof badge === "string" && badge.length > 0 ? badge : null,
            claims: v.claims,
            groups: groups
              .filter((g) => g.providerId === v.providerId)
              .map((g) => groupSummary({ id: g.groupId, name: g.groupName })),
          };
        });
      });
      return ok(items);
    },
  });

  defineRoute(app, {
    method: "GET",
    url: "/me/verifications/:slug/start",
    visibility: VIEWER_SCOPED,
    summary: "Gå til udbyderen og bekræft et medlemskab (302).",
    description:
      "A browser navigation. Signed in: `302` to the provider's authorize " +
      "endpoint (code + PKCE S256; `login_hint` is the person's e-mail; " +
      "`signup=1` adds `screen_hint=signup`). " +
      "Signed out: `302` to `/login?redirect=<returnTo>`. `returnTo` must be a " +
      "path on this Theta; anything else is `/`. A provider switched off by the " +
      "operator: `302` to `returnTo?verificeringsfejl=mislykkedes`.",
    schema: { params: VerificationSlugParams, querystring: StartVerificationQuery },
    response: { bytes: true },
    handler: async (request, reply) => {
      const { slug } = request.params;
      const returnTo = safeReturnTo(request.query.returnTo);
      const user = request.optionalUser();
      if (!user) {
        return noStore(reply).redirect(`/login?redirect=${encodeURIComponent(returnTo)}`, 302);
      }
      const provider = await providerOr404(request, slug);
      if (provider.disabledAt != null) {
        return noStore(reply).redirect(returnUrl(returnTo, { verificeringsfejl: CLOSED }), 302);
      }
      const signup = request.query.signup === "1" || request.query.signup === "true";

      let target: string;
      try {
        const endpoints = await discover(provider.issuer);
        const state = newFlowState({ userId: user.id, providerSlug: slug, returnTo, signup });
        target = authorizeUrl(endpoints, clientFor(provider), state, signup, user.email);
      } catch (err) {
        request.log.error({ err, provider: slug }, "verification start failed");
        reportError(err, { requestId: String(request.id), where: "verification.start" });
        target = returnUrl(returnTo, { verificeringsfejl: FAILED });
      }
      return noStore(reply).redirect(target, 302);
    },
  });

  defineRoute(app, {
    method: "GET",
    url: "/me/verifications/:slug/callback",
    visibility: VIEWER_SCOPED,
    summary: "Udbyderen sender personen tilbage hertil (302).",
    description:
      "The redirect URI registered with the provider. Exchanges the code, " +
      "verifies the ID token (signature, issuer, audience, expiry, nonce), " +
      "stores the verification and runs the group rules, then `302`s to " +
      "`returnTo?verificeret={slug}` (plus `&meldtInd=<group ids>` when the " +
      "rules joined any). A `state` that is not ours, expired, for another " +
      "provider, or started by somebody other than the signed-in person is a `400` with a short Danish HTML page (no JSON in a browser); every later failure is logged and redirected with `verificeringsfejl=mislykkedes`, " +
      "as is a callback for a provider switched off meanwhile.",
    schema: { params: VerificationSlugParams, querystring: CallbackQuery },
    response: { bytes: true },
    handler: async (request, reply) => {
      const { slug } = request.params;
      const q = request.query;
      const m = t(messages);

      const state = q.state ? readFlowState(q.state) : null;
      if (!state || state.providerSlug !== slug) {
        return refusalPage(reply, m.verificationStateInvalid);
      }
      const user = request.optionalUser();
      if (!user || user.id !== state.userId) {
        return refusalPage(reply, m.verificationSessionMismatch);
      }
      const back = (params: Record<string, string>) =>
        noStore(reply).redirect(returnUrl(state.returnTo, params), 302);

      if (q.error) return back({ verificeringsfejl: q.error === "access_denied" ? "afbrudt" : FAILED });
      if (!q.code) return refusalPage(reply, m.verificationStateInvalid);

      /**
       * From here on the person has a trustworthy way back, so NOTHING ends
       * in a raw error document on their screen: whatever goes wrong — the
       * provider, the database, a race with the provider's own event for the
       * same sign-up — is logged and becomes `?verificeringsfejl=mislykkedes`.
       */
      try {
        return await finishCallback(request, slug, q.code, q.state!, q.iss, user.id, back);
      } catch (err) {
        request.log.error({ err, provider: slug }, "verification callback failed");
        reportError(err, { requestId: String(request.id), where: "verification.callback" });
        return back({ verificeringsfejl: FAILED });
      }
    },
  });

  defineRoute(app, {
    method: "DELETE",
    url: "/me/verifications/:slug",
    unverified: "allowed",
    visibility: AUTHENTICATED,
    summary: "Fjern et bekræftet medlemskab.",
    description:
      "Revokes the viewer's verification with the provider and re-runs the " +
      "group rules, which takes them out of every group the verification " +
      "joined them to. Manual memberships stay. `404` when there is none.",
    schema: { params: VerificationSlugParams },
    response: { noContent: true },
    handler: async (request) => {
      const user = request.requireUser();
      const provider = await providerOr404(request, request.params.slug);
      await request.data(async (ctx) => {
        if (!(await verificationsRepo.revokeOwnVerification(ctx, user.id, provider.id))) {
          throw new Problem("notFound", { message: t(messages).verificationNotFound });
        }
        await applyVerificationRules(ctx, user.id);
      });
    },
  });
}

/** The callback once the state is ours and the person is the one who started it. */
async function finishCallback(
  request: FastifyRequest,
  slug: string,
  code: string,
  state: string,
  iss: string | undefined,
  userId: number,
  back: (params: Record<string, string>) => FastifyReply,
): Promise<FastifyReply> {
  const provider = await providerOr404(request, slug);
  // Switched off while the person was at the provider: nothing it says now is taken.
  if (provider.disabledAt != null) return back({ verificeringsfejl: CLOSED });
  // RFC 9207: a provider that names itself must name ITSELF (mix-up defence).
  if (iss !== undefined && iss !== provider.issuer) return back({ verificeringsfejl: FAILED });

  let claims: Record<string, unknown> | null = null;
  try {
    const endpoints = await discover(provider.issuer);
    const client = clientFor(provider);
    const idToken = await exchangeCode(endpoints, client, code, state);
    const verified = idToken ? await verifiedClaims(endpoints, client, idToken, state) : null;
    claims = verified ? personClaims(verified) : null;
    if (!verified) request.log.warn({ provider: slug }, "verification: no valid ID token");
  } catch (err) {
    request.log.error({ err, provider: slug }, "verification: token exchange failed");
    reportError(err, { requestId: String(request.id), where: "verification.callback" });
  }
  if (!claims) return back({ verificeringsfejl: FAILED });
  const externalSub = String(claims.sub);

  let outcome: { joined: string[] } | "taken";
  try {
    outcome = await request.data(async (ctx) => {
      if (!(await verificationsRepo.claimVerificationSub(ctx, provider.id, externalSub))) {
        return "taken" as const;
      }
      await verificationsRepo.upsertOwnVerification(ctx, {
        userId,
        providerId: provider.id,
        externalSub,
        claims: claims!,
      });
      return applyVerificationRules(ctx, userId);
    });
  } catch (err) {
    // Two people linking the same membership at the same instant: the
    // unique index decides, and the loser hears what the check would have said.
    if (!isUniqueViolation(err, "user_verifications_provider_id_external_sub_key")) throw err;
    outcome = "taken";
  }
  if (outcome === "taken") return back({ verificeringsfejl: "optaget" });

  return back({
    verificeret: slug,
    ...(outcome.joined.length > 0 ? { meldtInd: outcome.joined.join(",") } : {}),
  });
}

/**
 * A callback we cannot trust enough to send anywhere — the state is not ours,
 * expired, or another person's: there is no safe "back". A 400 with a short
 * Danish page and a way home, never a JSON error document in the browser.
 */
function refusalPage(reply: FastifyReply, message: string): FastifyReply {
  const home = escapeHtml(appUrl("/"));
  return noStore(reply)
    .code(400)
    .type("text/html; charset=utf-8")
    .send(
      `<!doctype html><html lang="da"><head><meta charset="utf-8">` +
        `<meta name="viewport" content="width=device-width, initial-scale=1"><title>Theta</title></head>` +
        `<body style="font-family:system-ui,sans-serif;max-width:32rem;margin:15vh auto;padding:0 1rem;color:#1f2937">` +
        `<p>${escapeHtml(message)}</p><p><a href="${home}" style="color:${BRAND.primary}">${escapeHtml(t(messages).backToTheta)}</a></p>` +
        `</body></html>`,
    );
}
