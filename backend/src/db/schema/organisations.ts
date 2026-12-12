import { sql } from "drizzle-orm";
import { bigint, boolean, check, index, pgTable, text, uniqueIndex } from "drizzle-orm/pg-core";
import { createdAtOnly, fk, nowDefault, pk, publicPk, ts } from "./_shared.ts";
import { groups } from "./groups.ts";
import { users } from "./users.ts";

/**
 * ORGANISATIONSKONTI v1 (drizzle/0210).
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
