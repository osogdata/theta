import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { createdAtOnly, fk, pk, publicPk, ts, nowDefault } from "./_shared.ts";
import { privacyLevel } from "./enums.ts";
import { conversations } from "./conversations.ts";
import { groups } from "./groups.ts";
import { users } from "./users.ts";

/**
 * MANDATORY VERIFICATION (OSO-1577, drizzle/0152).
 *
 * An account is VERIFIED when it has `user_profiles.verified_at` (MitID), a
 * live row in `theta_verifications` ("Verificeret af Theta"), or is a bot.
 * That rule is written once, in `src/db/verified.ts`.
 * From `THETA_VERIFICATION_REQUIRED_FROM` on, an unverified account is
 * read-only (`src/http/define-route.ts`).
 *
 * NO RLS on any of these, the `email_tokens` / `group_creation_requests`
 * precedent: the session lookup reads `theta_verifications` before there is a
 * viewer, an anonymous activation writes `held_joins` for the account it
 * activates, and an admin writes the rest for somebody else. Only
 * `src/data/identity-verification.ts` reads them, always by user id.
 */

/**
 * "VERIFICERET AF THETA": a platform admin saw the person's photo ID in a
 * video meeting, or vouches for an account that has no CPR number (a test
 * account, an App Store review account, a member without a Danish CPR).
 *
 * `cpr_hash` is an HMAC of the CPR number under its OWN key
 * (`THETA_VERIFICATION_CPR_HMAC_SECRET`), never the MitID one: the MitID hash
 * is of the token's subject, so the two could not be compared anyway. The
 * number itself is never stored. One CPR backs one live grant.
 *
 * Never expires. Revoked rows are kept: who granted, who revoked, and why is
 * the audit trail. REVOKING CLEARS `cpr_hash`: the privacy policy promises
 * that withdrawing consent removes what was stored, and the hash is the one
 * thing here derived from the person's CPR number. That is why the CHECK
 * lets a revoked row carry neither a hash nor a note.
 */
export const thetaVerifications = pgTable(
  "theta_verifications",
  {
    id: pk(),
    userId: bigint({ mode: "number" })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    cprHash: text(),
    note: text(),
    grantedById: fk().references(() => users.id, { onDelete: "set null" }),
    grantedAt: ts().notNull().default(nowDefault),
    revokedById: fk().references(() => users.id, { onDelete: "set null" }),
    revokedAt: ts(),
  },
  (t) => [
    uniqueIndex("theta_verifications_live_user_key")
      .on(t.userId)
      .where(sql`${t.revokedAt} IS NULL`),
    uniqueIndex("theta_verifications_live_cpr_hash_key")
      .on(t.cprHash)
      .where(sql`${t.revokedAt} IS NULL AND ${t.cprHash} IS NOT NULL`),
    index("theta_verifications_user_id_idx").on(t.userId),
    check(
      "theta_verifications_cpr_or_note_check",
      sql`${t.revokedAt} IS NOT NULL OR ${t.cprHash} IS NOT NULL OR btrim(coalesce(${t.note}, '')) <> ''`,
    ),
  ],
);

/**
 * SOMEBODY WITHOUT MITID ASKING FOR THE MEETING. `consent_at` is when they
 * agreed that Theta sees their CPR number in the meeting and stores a one-way
 * code of it. One open request per account; `closed_reason` says how it ended.
 */
export const verificationRequests = pgTable(
  "verification_requests",
  {
    id: publicPk("verification_requests"),
    userId: bigint({ mode: "number" })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    reason: text().notNull(),
    consentAt: ts().notNull(),
    ...createdAtOnly,
    closedAt: ts(),
    closedById: fk().references(() => users.id, { onDelete: "set null" }),
    closedReason: text(),
    /** When the operator's morning mail covered it (drizzle/0181); NULL until then. */
    operatorAlertedAt: ts(),
  },
  (t) => [
    uniqueIndex("verification_requests_open_user_key")
      .on(t.userId)
      .where(sql`${t.closedAt} IS NULL`),
    index("verification_requests_user_id_idx").on(t.userId),
    check(
      "verification_requests_closed_reason_check",
      sql`${t.closedReason} IS NULL OR ${t.closedReason} IN ('granted', 'verified', 'dismissed')`,
    ),
  ],
);

/**
 * A JOIN AN UNVERIFIED PERSON ASKED FOR, kept until they are verified and
 * then run through the ordinary join path (`modules/verification/held.ts`).
 *
 *   join         the join button; `application_answers` are what they wrote
 *   invite_link  a group's open link; `token_hash` names it
 *   invite       an e-mail invitation; `token_hash` names it
 *   link_signup  an account made through an open link, whose `invited`
 *                membership the activation mail would have turned on
 *
 * Never expires. A deleted group takes its rows along; a revoked link or
 * invitation makes the join fail when it is run, and the row is dropped.
 *
 * ONE ROW PER (PERSON, GROUP), AND AN INVITATION OUTRANKS A PLAIN JOIN: a
 * later press of the join button must not turn a kept link or invitation
 * (straight in) into an application (the approval queue). See `holdJoin`.
 */
export const heldJoins = pgTable(
  "held_joins",
  {
    id: pk(),
    userId: bigint({ mode: "number" })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    groupId: bigint({ mode: "number" })
      .notNull()
      .references(() => groups.id, { onDelete: "cascade" }),
    kind: text().notNull(),
    tokenHash: text(),
    applicationAnswers: jsonb().$type<Record<string, string>>(),
    /** Runs that failed for a reason that is not the group's refusal; the sweep stops at a few. */
    attempts: integer().notNull().default(0),
    ...createdAtOnly,
  },
  (t) => [
    uniqueIndex("held_joins_user_group_key").on(t.userId, t.groupId),
    index("held_joins_group_id_idx").on(t.groupId),
    check(
      "held_joins_kind_check",
      sql`${t.kind} IN ('join', 'invite_link', 'invite', 'link_signup')`,
    ),
  ],
);

/**
 * A GROUP CONVERSATION'S INVITE LINK FOLLOWED BY SOMEBODY UNVERIFIED
 * (OSO-1713): kept, and run through the link's ordinary join once they are
 * verified. Also what an account made through the link leaves behind, for
 * its activation and verification to run. A table of its own rather than a
 * nullable `held_joins.group_id`: every reader of that table is about a
 * group, and the previous build would drop a row of a kind it does not know.
 * A revoked link, or one whose creator has left, makes the join fail when it
 * is run, and the row is dropped.
 */
export const heldConversationJoins = pgTable(
  "held_conversation_joins",
  {
    id: pk(),
    userId: bigint({ mode: "number" })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    conversationId: bigint({ mode: "number" })
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    tokenHash: text().notNull(),
    attempts: integer().notNull().default(0),
    ...createdAtOnly,
  },
  (t) => [
    uniqueIndex("held_conversation_joins_user_conversation_key").on(t.userId, t.conversationId),
    index("held_conversation_joins_conversation_id_idx").on(t.conversationId),
  ],
);

/**
 * A GROUP THE LAUNCH PAGE (`/opret-faellesskab`) WAS ASKED FOR by somebody
 * unverified: created, as them, once they are verified.
 */
export const heldGroupCreations = pgTable(
  "held_group_creations",
  {
    // On the wire (`DELETE /me/held-group-creations/{id}`), so not a sequence.
    id: publicPk("held_group_creations"),
    userId: bigint({ mode: "number" })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    groupName: text().notNull(),
    groupDescription: text(),
    privacyLevel: privacyLevel().notNull(),
    attempts: integer().notNull().default(0),
    ...createdAtOnly,
  },
  (t) => [uniqueIndex("held_group_creations_user_name_key").on(t.userId, t.groupName)],
);

/**
 * THE ANNOUNCEMENT MAIL WAS SENT. One row per announced date, so the admin's
 * button cannot send twice for one date; moving the date allows one more.
 */
export const verificationAnnouncements = pgTable(
  "verification_announcements",
  {
    id: pk(),
    requiredFrom: date({ mode: "string" }).notNull(),
    sentById: fk().references(() => users.id, { onDelete: "set null" }),
    sentAt: ts().notNull().default(nowDefault),
    recipientCount: integer().notNull(),
  },
  (t) => [uniqueIndex("verification_announcements_required_from_key").on(t.requiredFrom)],
);

/**
 * A PERSON THETA'S STAFF SUSPENDED OR DELETED, BY IDENTITY ONLY (drizzle/0187).
 *
 * The hash a MitID verification keeps (`user_profiles.mitid_cpr_hash`, kind
 * `mitid`) or a "Verificeret af Theta" grant keeps (`theta_verifications.cpr_hash`,
 * kind `cpr`), so the person cannot come back with a new account. No user id,
 * no name, no email: the row outlives the account on purpose, including a
 * suspended person deleting their own account to start over.
 *
 * `until` NULL is for good (a staff deletion, or a suspension "until lifted");
 * otherwise the suspension's end. Lifting a suspension removes its rows.
 * Written and read only through the SECURITY DEFINER functions in 0187; RLS
 * admits platform admins alone.
 */
export const bannedIdentities = pgTable(
  "banned_identities",
  {
    id: pk(),
    kind: text().notNull(),
    hash: text().notNull(),
    until: ts(),
    action: text().notNull(),
    createdById: fk().references(() => users.id, { onDelete: "set null" }),
    ...createdAtOnly,
  },
  (t) => [
    uniqueIndex("banned_identities_kind_hash_key").on(t.kind, t.hash),
    check("banned_identities_kind_check", sql`${t.kind} IN ('mitid', 'cpr')`),
    check("banned_identities_action_check", sql`${t.action} IN ('suspended', 'deleted')`),
  ],
);

/**
 * WHERE EACH MITID IDENTITY WAS LAST BOUND, AND WHEN IT LAST MOVED (drizzle/0192).
 *
 * A MitID may move to another account once in 30 days, by the takeover or by
 * unbinding and verifying elsewhere. `user_profiles.mitid_cpr_hash` forgets an
 * identity on unbind, so this row outlives it: written only by the trigger on
 * `user_profiles` (every path that binds goes through it), read only through
 * `app_mitid_move_available_at`. `moved_at` is set when the identity lands on a
 * DIFFERENT account than the row names; a first binding leaves it NULL.
 * Gone with the account (`ON DELETE CASCADE`: self-deletion keeps nothing),
 * and 30 days after an unbind (`unbound_at`, the nightly purge). RLS admits
 * platform admins alone.
 */
export const mitidBindings = pgTable("mitid_bindings", {
  cprHash: text().primaryKey(),
  // NULL once the account that last held it deleted itself (drizzle/0194):
  // the row stays 30 days so the move wait survives the deletion.
  userId: fk().references(() => users.id, { onDelete: "set null" }),
  movedAt: ts(),
  unboundAt: ts(),
});

/**
 * A STAFF MEMBER LIFTED A PERSON'S 30-DAY WAIT EARLY (drizzle/0192): the name
 * change (`users.name_changed_at`) or the MitID move (`mitid_bindings.moved_at`).
 * The audit row, with the reason. Platform admins only.
 */
export const cooldownResets = pgTable(
  "cooldown_resets",
  {
    id: pk(),
    userId: fk()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    kind: text().notNull(),
    note: text().notNull(),
    resetById: fk().references(() => users.id, { onDelete: "set null" }),
    ...createdAtOnly,
  },
  (t) => [
    index("cooldown_resets_user_id_idx").on(t.userId),
    check("cooldown_resets_kind_check", sql`${t.kind} IN ('name', 'mitid_move')`),
  ],
);

/**
 * "NAVN BEKRÆFTET" (drizzle/0195): the person's legal name, from MitID's
 * `name` claim or typed by Theta staff from an ID, ONLY WHILE THE CONFIRMED
 * NAME IS ON. Their shown name is words picked from it. Triggers delete the
 * row when its source goes (MitID unbound or moved; Theta grant revoked) and
 * keep `users.name_verified` in step.
 */
export const verifiedNames = pgTable(
  "verified_names",
  {
    userId: fk()
      .primaryKey()
      .references(() => users.id, { onDelete: "cascade" }),
    legalName: text().notNull(),
    source: text().notNull(),
    setById: fk().references(() => users.id, { onDelete: "set null" }),
    confirmedAt: ts().notNull().default(nowDefault),
  },
  (t) => [
    check("verified_names_source_check", sql`${t.source} IN ('mitid', 'theta')`),
    check(
      "verified_names_legal_name_check",
      sql`btrim(${t.legalName}) <> '' AND length(${t.legalName}) <= 300`,
    ),
  ],
);
