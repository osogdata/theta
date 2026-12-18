import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";
import type { FastifyRequest } from "fastify";
import type { ErhvervRole } from "../../data/organisations.ts";
import { Problem } from "../../http/problems.ts";
import { t } from "../../lib/i18n.ts";
import messages from "../../messages/organisations.ts";
import { reportError } from "../../sentry.ts";
import type { requireMitidConfig } from "../auth/env.ts";
import { fetchJwks, verifyIdToken, type JwtClaims } from "../auth/jwt.ts";

/**
 * MITID ERHVERV (Idura, `acr_values=urn:grn:authn:dk:mitid:business`).
 *
 * A business login says "this person acts for this CVR number", not who they
 * are on Theta: its `sub` differs from the same person's private MitID. So it
 * VOUCHES for an organisation and binds to nobody. What we read:
 *
 *   cvrNumberIdentifier   the CVR number, eight digits
 *   2.5.4.10              the organisation's registered name
 *   companySignatory      "true" for somebody who may sign for the company
 *   employee              "true" for an employee the company's MitID
 *                         Erhverv administrator set up
 *
 * A private login carries neither role and is refused. A signatory's token
 * may also carry the CPR number (Idura looks signatories up by it); it is
 * never read, stored or logged here. What leaves this file is the CVR, the
 * name, the role and an HMAC of `sub`.
 *
 * THE CLAIM TOKEN. The flow has two steps (log in; name the account and give
 * its address), so the verified facts travel between them sealed
 * (AES-256-GCM under a key derived from `IDURA_CPR_HMAC_SECRET`, the
 * `mitid-takeover.ts` shape), for the person who logged in only, for 30
 * minutes. Nothing is stored until the organisation is made.
 *
 * SOMEBODY ELSE'S LOGIN (drizzle/0220). When the person with MitID Erhverv is
 * not the would-be owner, the login happens on a request's page, by somebody
 * who may have no Theta account: its claim names nobody (`personId` 0, which
 * no account has) and only that request (`requestId`), and is redeemed there
 * when they press "Giv adgang". The requester's claim, minted from the
 * confirmed request, carries `requestId` too, so creating the account or
 * taking one over spends the request.
 */

export interface ErhvervClaim {
  /** The verified person who logged in, and the only one who may redeem it. */
  personId: number;
  cvr: string;
  officialName: string;
  role: ErhvervRole;
  /** HMAC-SHA256 of the business login's `sub`. */
  subjectHash: string;
  /** The request (drizzle/0220) the facts came through, when somebody else logged in. */
  requestId?: number;
}

/** `personId` of a claim made on a request's page: nobody's, so only the request redeems it. */
export const REQUEST_HOLDER = 0;

const LABEL = "theta-organisation-erhverv-v1";
export const CLAIM_TTL_S = 30 * 60;

function key(secret: string): Buffer {
  return createHmac("sha256", secret).update(LABEL).digest();
}

export function sealClaim(secret: string, claim: ErhvervClaim, now = Date.now()): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(secret), iv);
  const body = JSON.stringify({ ...claim, e: Math.floor(now / 1000) + CLAIM_TTL_S });
  const sealed = Buffer.concat([cipher.update(body, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), sealed]).toString("base64url");
}

/** The claim, or `null` for anything that is not a live token of ours. */
export function openClaim(secret: string, token: string, now = Date.now()): ErhvervClaim | null {
  try {
    const raw = Buffer.from(token, "base64url");
    if (raw.length < 29) return null;
    const decipher = createDecipheriv("aes-256-gcm", key(secret), raw.subarray(0, 12));
    decipher.setAuthTag(raw.subarray(12, 28));
    const body: unknown = JSON.parse(Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString("utf8"));
    if (typeof body !== "object" || body === null) return null;
    const b = body as Record<string, unknown>;
    if (
      typeof b.personId !== "number" ||
      typeof b.cvr !== "string" ||
      typeof b.officialName !== "string" ||
      (b.role !== "employee" && b.role !== "signatory") ||
      typeof b.subjectHash !== "string" ||
      typeof b.e !== "number" ||
      (b.requestId !== undefined && typeof b.requestId !== "number")
    ) {
      return null;
    }
    if (b.e < Math.floor(now / 1000)) return null;
    return {
      personId: b.personId,
      cvr: b.cvr,
      officialName: b.officialName,
      role: b.role,
      subjectHash: b.subjectHash,
      ...(typeof b.requestId === "number" ? { requestId: b.requestId } : {}),
    };
  } catch {
    return null;
  }
}

const isTrue = (v: unknown) => v === true || v === "true";

/**
 * A BUSINESS CLAIM BY ITS LAST NAME. Idura's docs show `cvrNumberIdentifier`
 * and `2.5.4.10`, but its tokens carry them as
 * `gov:saml:attribute:CvrNumberIdentifier` and `oid:2.5.4.10` (seen on stage,
 * 2026-12-10). So a claim is found by the part after its last `:`, without
 * case: both spellings read, and neither is guessed at twice.
 */
export function businessClaim(claims: Record<string, unknown>, name: string): unknown {
  if (claims[name] !== undefined) return claims[name];
  const want = name.toLowerCase();
  for (const [k, v] of Object.entries(claims)) {
    const tail = k.slice(k.lastIndexOf(":") + 1).toLowerCase();
    if (tail === want) return v;
  }
  return undefined;
}

/** The business facts of verified claims, or null when they are not a business login. */
export function erhvervFacts(
  claims: JwtClaims,
): { cvr: string; officialName: string; role: ErhvervRole; subject: string } | null {
  const c = claims as Record<string, unknown>;
  const rawCvr = businessClaim(c, "cvrNumberIdentifier");
  const rawName = businessClaim(c, "2.5.4.10");
  const cvr = typeof rawCvr === "string" ? rawCvr.trim() : "";
  const name = typeof rawName === "string" ? rawName.trim() : "";
  const subject = typeof c.sub === "string" ? c.sub.trim() : "";
  // Signatory first: a person can be both, and a signatory may take an organisation over.
  const role: ErhvervRole | null = isTrue(businessClaim(c, "companySignatory"))
    ? "signatory"
    : isTrue(businessClaim(c, "employee"))
      ? "employee"
      : null;
  if (!/^[0-9]{8}$/.test(cvr) || subject === "" || role === null) return null;
  return { cvr, officialName: name === "" ? `CVR ${cvr}` : name, role, subject };
}

/** Does this token look like a business login? Read by the PERSONAL verification, which refuses one. */
export function isBusinessLogin(claims: JwtClaims): boolean {
  const c = claims as Record<string, unknown>;
  return (
    businessClaim(c, "cvrNumberIdentifier") !== undefined ||
    isTrue(businessClaim(c, "employee")) ||
    isTrue(businessClaim(c, "companySignatory"))
  );
}

/**
 * A MitID Erhverv id token, verified as `mitidSubjectHash` verifies a private
 * one (signature against Idura's JWKS, exact issuer, our audience), and read
 * as a business login.
 */
export async function verifyErhvervToken(
  request: FastifyRequest,
  cfg: ReturnType<typeof requireMitidConfig>,
  idToken: string,
): Promise<{ cvr: string; officialName: string; role: ErhvervRole; subjectHash: string }> {
  const jwks = await fetchJwks(cfg.domain);
  if (!jwks) {
    reportError(new Error("MitID JWKS could not be fetched"), { requestId: request.id, where: "mitid-jwks" });
  }
  const claims = jwks
    ? await verifyIdToken(idToken, { jwks, issuer: `https://${cfg.domain}`, audience: cfg.clientId })
    : null;
  if (!claims) throw new Problem("validationFailed", { message: t(messages).erhvervUnverifiable });
  const facts = erhvervFacts(claims);
  if (!facts) {
    // What came, never a person's values: the claim NAMES, the login's kind, and
    // the shape of the business claims. How a refused business login is debugged.
    const c = claims as Record<string, unknown>;
    request.log.warn(
      {
        erhverv: {
          claims: Object.keys(c).sort(),
          acr: typeof c.acr === "string" ? c.acr : null,
          amr: Array.isArray(c.amr) ? c.amr : null,
          cvrShape: ((v) => (typeof v === "string" ? (/^[0-9]{8}$/.test(v.trim()) ? "8digits" : "other") : typeof v))(
            businessClaim(c, "cvrNumberIdentifier"),
          ),
          employee: ((v) => (v === undefined ? null : String(v)))(businessClaim(c, "employee")),
          companySignatory: ((v) => (v === undefined ? null : String(v)))(businessClaim(c, "companySignatory")),
        },
      },
      "MitID Erhverv login refused: not a business login",
    );
    throw new Problem("validationFailed", { message: t(messages).erhvervNotBusiness });
  }
  return {
    cvr: facts.cvr,
    officialName: facts.officialName,
    role: facts.role,
    subjectHash: createHmac("sha256", cfg.cprHmacSecret).update(`erhverv:${facts.subject}`).digest("hex"),
  };
}
