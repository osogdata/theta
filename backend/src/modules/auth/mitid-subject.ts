import { createHmac } from "node:crypto";
import type { FastifyRequest } from "fastify";
import { Problem } from "../../http/problems.ts";
import { t } from "../../lib/i18n.ts";
import authMessages from "../../messages/auth.ts";
import organisationMessages from "../../messages/organisations.ts";
import { isBusinessLogin } from "../organisations/erhverv.ts";
import { reportError } from "../../sentry.ts";
import type { requireMitidConfig } from "./env.ts";
import { fetchJwks, verifyIdToken } from "./jwt.ts";

/**
 * A MitID ID TOKEN, VERIFIED, AS THE HASH THAT IDENTIFIES ITS PERSON:
 * HMAC-SHA256(`IDURA_CPR_HMAC_SECRET`, sub), the value
 * `user_profiles.mitid_cpr_hash` holds. Shared by identity verification
 * (`routes/v1/registrations.ts`, which binds it) and the two-step reset
 * (`routes/v1/two-step.ts`, OSO-2224, which only compares it). `nonce` is
 * checked when the caller knows which one it asked for (the app flow).
 */
export async function mitidSubjectHash(
  request: FastifyRequest,
  cfg: ReturnType<typeof requireMitidConfig>,
  idToken: string,
  nonce?: string,
): Promise<string> {
  const jwks = await fetchJwks(cfg.domain);
  // Idura's keys unreachable is an upstream fault, not the member's token.
  if (!jwks) {
    reportError(new Error("MitID JWKS could not be fetched"), {
      requestId: request.id,
      where: "mitid-jwks",
    });
  }
  const claims = jwks
    ? await verifyIdToken(idToken, {
        jwks,
        issuer: `https://${cfg.domain}`,
        audience: cfg.clientId,
      })
    : null;
  /**
   * ONE refusal for every way a token can fail — bad signature, wrong
   * issuer, wrong audience, expired, malformed, and a JWKS we could not
   * fetch. `verifyIdToken` returns `null` rather than a reason for exactly
   * this: telling a caller WHICH check failed is telling an attacker how
   * to iterate. A `nonce` that is not the one this flow asked for is the same
   * refusal: the app flow's nonce is what ties the token to THIS request.
   */
  if (!claims || (nonce !== undefined && claims.nonce !== nonce)) {
    throw new Problem("validationFailed", {
      message: t(authMessages).mitidUnverifiable,
    });
  }

  /**
   * A MITID ERHVERV LOGIN IS NOT A PERSON'S MITID (drizzle/0202). Its `sub`
   * is the business identity, which a person must not bind as their own, nor
   * use to reset their two-step. The client asks for a private login; this is
   * the check that it got one.
   */
  if (isBusinessLogin(claims)) {
    throw new Problem("validationFailed", { message: t(organisationMessages).personalNotBusiness });
  }

  const subject = typeof claims.sub === "string" ? claims.sub.trim() : "";
  if (subject === "") {
    throw new Problem("validationFailed", {
      message: t(authMessages).mitidNoIdentity,
    });
  }

  return createHmac("sha256", cfg.cprHmacSecret).update(subject).digest("hex");
}
