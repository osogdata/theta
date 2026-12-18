import { sql } from "drizzle-orm";
import { bigint, boolean, check, index, pgTable, text, uniqueIndex } from "drizzle-orm/pg-core";
import { createdAtOnly, fk, nowDefault, pk, publicPk, ts } from "./_shared.ts";
import { groups } from "./groups.ts";
import { users } from "./users.ts";

/**
 * ORGANISATIONSKONTI v1 (drizzle/0216).
 *
 * An organisation's account is a `users` row with `is_organisation`, so it
 * writes posts, has an avatar and a profile and signs in like anyone. What
 * makes it an organisation lives here, 1:1 by `user_id`: who stands behind it
 * and how that was proved. The later plan (organisations that own a group
 * structure and verify their own members) grows on this table.
 *
 * VERIFIED (src/db/verified.ts, `app_organisation_verified`) only while it is
 * open, its OWNER is a verified person who is neither deleted nor suspended,
 * and the account has two-step. So an organisation is read-only until it has
 * set up two-step, and again as soon as its owner is gone.
 *
 *   method `mitid_erhverv`  the owner logged in with MitID Erhverv for `cvr`;
 *                           `erhverv_role` says as what. `erhverv_subject_hash`
 *                           is an HMAC of that login's `sub` (never the CPR a
 *                           signatory login carries), kept as the audit trail
 *                           of which business identity vouched.
 *   method `theta`          Theta's staff approved it by hand (a forening with
 *                           no CVR: vedtægter and referat); `verified_by_id` is
 *                           the staff member and `cvr` may be null.
 *
 * ONE LIVE ORGANISATION PER CVR unless staff set `shared_cvr_allowed` on the
 * second (local branches under a national CVR). `pending_owner_id` is an
 * ownership handover the named person has not accepted yet.
 *
 * NO RLS, the `theta_verifications` precedent: only
 * `src/data/organisations.ts` reads or writes it, always after its own check.
 */
export const organisations = pgTable(
  "organisations",
  {
    id: publicPk("organisations"),
    userId: bigint({ mode: "number" })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    officialName: text().notNull(),
    cvr: text(),
    method: text().notNull(),
    erhvervRole: text(),
    erhvervSubjectHash: text(),
    ownerId: fk().references(() => users.id, { onDelete: "set null" }),
    pendingOwnerId: fk().references(() => users.id, { onDelete: "set null" }),
    verifiedById: fk().references(() => users.id, { onDelete: "set null" }),
    verifiedAt: ts().notNull().default(nowDefault),
    sharedCvrAllowed: boolean().notNull().default(false),
    /** The CVR register says the company has ceased; for staff to look at. */
    cvrFlaggedAt: ts(),
    closedAt: ts(),
    ...createdAtOnly,
  },
  (t) => [
    uniqueIndex("organisations_user_id_key").on(t.userId),
    uniqueIndex("organisations_live_cvr_key")
      .on(t.cvr)
      .where(sql`${t.cvr} IS NOT NULL AND ${t.closedAt} IS NULL AND NOT ${t.sharedCvrAllowed}`),
    index("organisations_owner_id_idx").on(t.ownerId),
    index("organisations_pending_owner_id_idx").on(t.pendingOwnerId),
    check("organisations_method_check", sql`${t.method} IN ('mitid_erhverv', 'theta')`),
    check(
      "organisations_erhverv_check",
      sql`(${t.method} = 'mitid_erhverv') = (${t.erhvervRole} IS NOT NULL AND ${t.cvr} IS NOT NULL)`,
    ),
    check(
      "organisations_erhverv_role_check",
      sql`${t.erhvervRole} IS NULL OR ${t.erhvervRole} IN ('employee', 'signatory')`,
    ),
    check("organisations_cvr_shape", sql`${t.cvr} IS NULL OR ${t.cvr} ~ '^[0-9]{8}$'`),
  ],
);

/**
 * A GROUP'S ADMIN ASKS AN ORGANISATION TO HELP RUN THE GROUP. The organisation
 * accepts while signed in as itself, which makes it an active admin, and the
 * group then shows "Drevet af <organisation>". Both sides agree, so nobody can
 * hang an organisation's name on a group it does not run. One open invitation
 * per (group, organisation); answered ones are deleted.
 *
 * NO RLS, as `organisations`: `src/data/organisations.ts` only.
 */
export const organisationGroupInvites = pgTable(
  "organisation_group_invites",
  {
    id: pk(),
    groupId: bigint({ mode: "number" })
      .notNull()
      .references(() => groups.id, { onDelete: "cascade" }),
    organisationUserId: bigint({ mode: "number" })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    invitedById: fk().references(() => users.id, { onDelete: "set null" }),
    ...createdAtOnly,
  },
  (t) => [
    uniqueIndex("organisation_group_invites_group_org_key").on(t.groupId, t.organisationUserId),
    index("organisation_group_invites_org_idx").on(t.organisationUserId),
  ],
);

/**
 * "KAN VERIFICERE" (drizzle/0217, OSO-2344): a named, verified PERSON may
 * vouch for adults on behalf of one organisation. The organisation's owner,
 * anybody already holding the role, and Theta's staff offer it; the person
 * ACCEPTS it (`accepted_at`) before it is live. Being a group's admin gives
 * nothing. The holder must be verified (MitID or Theta) at the offer, the
 * acceptance and every use. Removing the role (or a holder stepping down)
 * leaves the vouches standing: they are the organisation's.
 *
 * One open row per (organisation, person), offered or live; a revoked one is
 * kept as history, so the rows are the log of who gave and took it, and when.
 *
 * NO RLS, as `organisations`: `src/data/organisation-vouches.ts` only.
 */
export const organisationVouchers = pgTable(
  "organisation_vouchers",
  {
    id: pk(),
    organisationId: bigint({ mode: "number" })
      .notNull()
      .references(() => organisations.id, { onDelete: "cascade" }),
    userId: bigint({ mode: "number" })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    grantedById: fk().references(() => users.id, { onDelete: "set null" }),
    grantedAt: ts().notNull().default(nowDefault),
    /** Null while it is only offered. */
    acceptedAt: ts(),
    revokedById: fk().references(() => users.id, { onDelete: "set null" }),
    revokedAt: ts(),
  },
  (t) => [
    uniqueIndex("organisation_vouchers_live_key")
      .on(t.organisationId, t.userId)
      .where(sql`${t.revokedAt} IS NULL`),
    index("organisation_vouchers_user_id_idx").on(t.userId),
  ],
);

/**
 * AN ORGANISATION VOUCHES FOR AN ADULT (drizzle/0217, OSO-2344).
 *
 * A role holder names the person, their address and the groups the
 * organisation runs that they join, and confirms "Personen er fyldt 18 år"
 * (`adult_confirmed_at`). The mail carries a single-use token (only its hash
 * is kept) that lives 30 days and can be sent again. Accepting it fills
 * `user_id` and `accepted_at` and makes the person a member of the groups.
 *
 * From then on, while the vouch is live (accepted, not revoked) and the
 * organisation is not closed, an account with no MitID or Theta verification
 * counts as verified (`'organisation'`, src/db/verified.ts) ONLY in the groups
 * a vouching organisation runs (`app_vouched_scope_has`). Every row is kept:
 * it is the audit of who vouched for whom, and when.
 *
 * One live accepted vouch per (organisation, person).
 *
 * NO RLS, as `organisations`: `src/data/organisation-vouches.ts` only.
 */
export const organisationVouches = pgTable(
  "organisation_vouches",
  {
    id: publicPk("organisation_vouches"),
    organisationId: bigint({ mode: "number" })
      .notNull()
      .references(() => organisations.id, { onDelete: "cascade" }),
    /** The person, once they accepted. */
    userId: fk().references(() => users.id, { onDelete: "cascade" }),
    email: text().notNull(),
    vouchedName: text().notNull(),
    adultConfirmedAt: ts().notNull(),
    vouchedById: fk().references(() => users.id, { onDelete: "set null" }),
    /** The groups the organisation runs that accepting joins. */
    groupIds: bigint({ mode: "number" }).array().notNull(),
    tokenHash: text().notNull(),
    expiresAt: ts().notNull(),
    /** The last time the mail went out: the resend's cooldown. */
    sentAt: ts().notNull().default(nowDefault),
    acceptedAt: ts(),
    revokedAt: ts(),
    revokedById: fk().references(() => users.id, { onDelete: "set null" }),
    ...createdAtOnly,
  },
  (t) => [
    uniqueIndex("organisation_vouches_token_hash_key").on(t.tokenHash),
    uniqueIndex("organisation_vouches_live_person_key")
      .on(t.organisationId, t.userId)
      .where(sql`${t.acceptedAt} IS NOT NULL AND ${t.revokedAt} IS NULL`),
    index("organisation_vouches_user_id_idx").on(t.userId),
    index("organisation_vouches_organisation_id_idx").on(t.organisationId, t.createdAt.desc()),
    index("organisation_vouches_vouched_by_idx").on(t.vouchedById, t.createdAt),
    check("organisation_vouches_accepted_check", sql`(${t.acceptedAt} IS NULL) = (${t.userId} IS NULL)`),
  ],
);

/**
 * SOMEBODY ELSE'S MITID ERHVERV (drizzle/0220). The person who will run the
 * organisation's account on Theta is often not the one with MitID Erhverv
 * (the chair runs Theta, the bookkeeper holds the business login). So the
 * would-be owner makes a link (`token_hash`; the token itself is shown to
 * them once) and sends it on. Whoever opens it sees who is asking, logs in
 * with MitID Erhverv, and gives that person access to create and run the
 * organisation's account (`confirmed_at` and the business facts, as
 * `organisations` keeps them: never the CPR a signatory login carries). The
 * owner then names the account and gives its address, as after their own
 * MitID Erhverv login; that spends the request (`used_at`).
 *
 * A request lives 7 days unconfirmed and 14 days after it was confirmed.
 * Every row is kept: it is the record of who gave the access, and when.
 *
 * NO RLS, as `organisations`: `src/data/organisations.ts` only.
 */
export const organisationErhvervRequests = pgTable(
  "organisation_erhverv_requests",
  {
    id: publicPk("organisation_erhverv_requests"),
    requesterId: bigint({ mode: "number" })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    tokenHash: text().notNull(),
    expiresAt: ts().notNull(),
    confirmedAt: ts(),
    cvr: text(),
    officialName: text(),
    erhvervRole: text(),
    erhvervSubjectHash: text(),
    usedAt: ts(),
    cancelledAt: ts(),
    ...createdAtOnly,
  },
  (t) => [
    uniqueIndex("organisation_erhverv_requests_token_hash_key").on(t.tokenHash),
    index("organisation_erhverv_requests_requester_idx").on(t.requesterId, t.createdAt.desc()),
    check(
      "organisation_erhverv_requests_confirmed_check",
      sql`(${t.confirmedAt} IS NULL) = (${t.cvr} IS NULL) AND (${t.confirmedAt} IS NULL) = (${t.erhvervRole} IS NULL)`,
    ),
    check(
      "organisation_erhverv_requests_role_check",
      sql`${t.erhvervRole} IS NULL OR ${t.erhvervRole} IN ('employee', 'signatory')`,
    ),
    check("organisation_erhverv_requests_cvr_shape", sql`${t.cvr} IS NULL OR ${t.cvr} ~ '^[0-9]{8}$'`),
  ],
);
