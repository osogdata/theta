import { z } from "zod";

/* #11c. "Navn bekræftet" (drizzle/0196). */

/** Whose ID a confirmed name was checked against. */
export const VerifiedNameSourceSchema = z.enum(["mitid", "theta"]).meta({ id: "VerifiedNameSource" });

/**
 * A confirmed name, for the person themself (`Me`) and on their profile:
 * the full legal name. Nowhere else; elsewhere a name carries only
 * `UserSummary.nameVerified`.
 */
export const VerifiedNameSchema = z
  .object({
    legalName: z.string(),
    source: VerifiedNameSourceSchema,
  })
  .meta({ id: "VerifiedName" });

/**
 * MitID's legal name, for the person to pick from: its words, and the sealed
 * `token` (ten minutes, this account only) that carries the name to
 * `PUT /me/verified-name`. Nothing is stored until then.
 */
export const VerifiedNameOfferSchema = z
  .object({
    token: z.string(),
    words: z.array(z.string()),
  })
  .meta({ id: "VerifiedNameOffer" });

/**
 * Turn the confirmed name on (`token` from an offer) or show other words of
 * it (no `token`): word indexes into the legal name, `first` before `last`.
 */
export const VerifiedNamePickBodySchema = z
  .strictObject({
    token: z.string().min(1).max(2048).optional(),
    first: z.number().int().min(0).max(50),
    last: z.number().int().min(1).max(50),
  })
  .meta({ id: "VerifiedNamePickBody" });

/** Staff, after the meeting: the legal name as it is on the ID shown. */
export const AdminVerifiedNameBodySchema = z
  .strictObject({
    legalName: z.string().trim().min(1).max(300),
  })
  .meta({ id: "AdminVerifiedNameBody" });
