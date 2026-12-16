import { createHmac } from "node:crypto";
import type { FastifyRequest } from "fastify";
import { Problem } from "../../http/problems.ts";
import { t } from "../../lib/i18n.ts";
import authMessages from "../../messages/auth.ts";
import organisationMessages from "../../messages/organisations.ts";
import { isBusinessLogin } from "../organisations/erhverv.ts";
import { reportError } from "../../sentry.ts";
import type { requireMitidConfig } from "./env.ts";
import { fetchJwks, verifyIdToken, type JwtClaims } from "./jwt.ts";

/**
 * THE MITID LEVELS OF ASSURANCE THETA ACCEPTS (OSO-2333). Both clients ask
 * Idura for `substantial` (`acr_values` in next-app's `/verificer` and in
 * `appAuthorizeUrl`), but that request is built on the member's device, so
 * the level is checked here, on the token Idura signed. `high` is stronger
 * and accepted too; `low` is refused.
 *
 * Idura names the level it authenticated at in `authenticationtype` (the
 * `acr_values` it used; docs.idura.app, "Token contents"), and its MitID
 * tokens have not carried a standard `acr` claim. Both are read: each one
 * present must be in this set, and a token with neither is refused.
 */
export const MITID_ACCEPTED_LEVELS: ReadonlySet<string> = new Set([
  "urn:grn:authn:dk:mitid:substantial",
  "urn:grn:authn:dk:mitid:high",
]);

const LEVEL_CLAIMS = ["acr", "authenticationtype"] as const;

/** Whether a verified MitID token was issued at a level Theta accepts. */
export function mitidLevelAccepted(claims: JwtClaims): boolean {
  const named = LEVEL_CLAIMS.map((claim) => claims[claim]).filter((level) => level !== undefined);
  return named.length > 0 && named.every((level) => typeof level === "string" && MITID_ACCEPTED_LEVELS.has(level));
}

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/**
 * An HMAC of MitID's own `uuid`, or null when the token has no usable one.
 * Unlike `sub`, the uuid is the same at every broker. Lower-cased first, so
 * two brokers' spellings give one hash; the prefix keeps it apart from the
 * `sub` hash made with the same key.
 */
export function mitidUuidHash(secret: string, claims: JwtClaims): string | null {
  const uuid = typeof claims.uuid === "string" ? claims.uuid.trim().toLowerCase() : "";
  return UUID.test(uuid) ? createHmac("sha256", secret).update(`mitid-uuid:${uuid}`).digest("hex") : null;
}

/**
 * A MITID ID TOKEN, VERIFIED: its claims and the hash that identifies its
 * person, HMAC-SHA256(`IDURA_CPR_HMAC_SECRET`, sub), the value
 * `user_profiles.mitid_cpr_hash` holds. Every place Theta accepts a MitID
 * token goes through here: identity verification and the confirmed name
 * (`routes/v1/registrations.ts`, which also checks the person's age) and the
 * two-step reset (`routes/v1/two-step.ts`, OSO-2224, which only compares the
 * hash). `nonce` is checked when the caller knows which one it asked for.
 */
export async function verifiedMitidToken(
  request: FastifyRequest,
  cfg: ReturnType<typeof requireMitidConfig>,
  idToken: string,
  nonce?: string,
): Promise<{ cprHash: string; claims: JwtClaims }> {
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
   * refusal: the app flow's nonce is what ties the token to THIS request. So
   * is a level of assurance Theta does not accept.
   */
  if (!claims || (nonce !== undefined && claims.nonce !== nonce)) {
    throw new Problem("validationFailed", {
      message: t(authMessages).mitidUnverifiable,
    });
  }

  /**
   * A MITID ERHVERV LOGIN IS NOT A PERSON'S MITID (drizzle/0216). Its `sub`
   * is the business identity, which a person must not bind as their own, nor
   * use to reset their two-step. The client asks for a private login; this is
   * the check that it got one. Before the level check: an Erhverv token's
   * level is the business one, which that check would refuse with the
   * generic sentence and report as a change at Idura.
   */
  if (isBusinessLogin(claims)) {
    throw new Problem("validationFailed", { message: t(organisationMessages).personalNotBusiness });
  }

  if (!mitidLevelAccepted(claims)) {
    // The level claims only, never the person's: how a change at Idura shows.
    const levels = LEVEL_CLAIMS.map((claim) => `${claim}=${JSON.stringify(claims[claim] ?? null)}`).join(" ");
    reportError(new Error(`MitID token at a level Theta does not accept (${levels})`), {
      requestId: request.id,
      where: "mitid-level",
    });
    throw new Problem("validationFailed", {
      message: t(authMessages).mitidUnverifiable,
    });
  }

  const subject = typeof claims.sub === "string" ? claims.sub.trim() : "";
  if (subject === "") {
    throw new Problem("validationFailed", {
      message: t(authMessages).mitidNoIdentity,
    });
  }

  return { cprHash: createHmac("sha256", cfg.cprHmacSecret).update(subject).digest("hex"), claims };
}

/** The verified token's identity hash, for the two-step reset. */
export async function mitidSubjectHash(
  request: FastifyRequest,
  cfg: ReturnType<typeof requireMitidConfig>,
  idToken: string,
  nonce?: string,
): Promise<string> {
  return (await verifiedMitidToken(request, cfg, idToken, nonce)).cprHash;
}
