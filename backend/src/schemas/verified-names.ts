import { z } from "zod";

/* #11c. "Navn bekræftet" (drizzle/0199). */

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
 * A confirmed name as OTHERS see it, on a profile: only whose check it was.
 * The legal name stays with its owner (`Me.verifiedName`), never on a profile
 * (product owner, 2026-12-10).
 */
export const VerifiedNameBadgeSchema = z
  .object({
    source: VerifiedNameSourceSchema,
  })
  .meta({ id: "VerifiedNameBadge" });

/**
 * MitID's legal name, for the person to pick from: its words, and the sealed
 * `token` (ten minutes, this account only) that carries the name to
 * `PUT /me/verified-name`. Only that pick changes the profile. App retries
 * can recover the same sealed token, not a new ten-minute window.
 */
export const VerifiedNameOfferSchema = z
  .object({
    token: z.string(),
    words: z.array(z.string()),
    /**
     * The confirmed name is on, and MitID's legal name is the same as the one
     * it stands on (drizzle/0201): "Dit navn i MitID er det samme som før."
     * Picking other words is then a name change like any other. `false`
     * otherwise: turning it on, or a NEW legal name, whose pick is free.
     */
    sameLegalName: z.boolean(),
  })
  .meta({ id: "VerifiedNameOffer" });

/**
 * Turn the confirmed name on (`token` from an offer), put a new legal name
 * under it (`token` from an offer with a changed name), or show other words
 * of it (no `token`, or a `token` whose name is the same): the indexes of the
 * words kept, at least two, in order.
 * The last kept word is the last name, the others the first name.
 */
export const VerifiedNamePickBodySchema = z
  .strictObject({
    token: z.string().min(1).max(2048).optional(),
    keep: z.array(z.number().int().min(0).max(50)).min(2).max(50),
  })
  .meta({ id: "VerifiedNamePickBody" });

/** Staff, after the meeting: the legal name as it is on the ID shown. */
export const AdminVerifiedNameBodySchema = z
  .strictObject({
    legalName: z.string().trim().min(1).max(300),
  })
  .meta({ id: "AdminVerifiedNameBody" });

/**
 * A name change undone from its mail (`POST /name-changes/undo`,
 * drizzle/0200): the name now shown, put back as it was before the change,
 * and the free name change given back (0201). `verifiedNameOff`: the change
 * undone was turning the confirmed name off; the words are back, the
 * confirmed name is not (its legal name is not kept while it is off), and
 * MitID turns it on again for free.
 */
export const NameUndoneSchema = z
  .object({
    firstName: z.string().nullable(),
    lastName: z.string().nullable(),
    verifiedNameOff: z.boolean(),
  })
  .meta({ id: "NameUndone" });
