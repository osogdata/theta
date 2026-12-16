import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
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

/** What stands in the way of MitID for somebody who asked for the meeting. */
export const VERIFICATION_REQUEST_TAGS = ["unwilling", "technical", "foreign", "faroese", "other"] as const;
export type VerificationRequestTag = (typeof VERIFICATION_REQUEST_TAGS)[number];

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
    /** What stands in the way of MitID, as an admin sorted it (drizzle/0220); NULL until then. */
    tag: text().$type<VerificationRequestTag>(),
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
    check(
      "verification_requests_tag_check",
      sql`${t.tag} IS NULL OR ${t.tag} IN ('unwilling', 'technical', 'foreign', 'faroese', 'other')`,
    ),
  ],
);

/** THE STANDARD REPLY TO EACH TAG: one row per tag, seeded by drizzle/0220 and edited by the admins. */
export const verificationReplyTemplates = pgTable(
  "verification_reply_templates",
  {
    tag: text().$type<VerificationRequestTag>().primaryKey(),
    subject: text().notNull(),
    body: text().notNull(),
    updatedById: fk().references(() => users.id, { onDelete: "set null" }),
    updatedAt: ts().notNull().default(nowDefault),
  },
  (t) => [
    check(
      "verification_reply_templates_tag_check",
      sql`${t.tag} IN ('unwilling', 'technical', 'foreign', 'faroese', 'other')`,
    ),
  ],
);

/** Every reply an admin sent to a request, as it was sent. A reply does not close the request. */
export const verificationRequestReplies = pgTable(
  "verification_request_replies",
  {
    id: pk(),
    requestId: bigint({ mode: "number" })
      .notNull()
      .references(() => verificationRequests.id, { onDelete: "cascade" }),
    subject: text().notNull(),
    body: text().notNull(),
    repliedById: fk().references(() => users.id, { onDelete: "set null" }),
    ...createdAtOnly,
  },
  (t) => [index("verification_request_replies_request_id_idx").on(t.requestId, t.createdAt)],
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
 * EVERY MITID IDENTITY AN ACCOUNT HAS BEEN BOUND TO (OSO-2214, drizzle/0211).
 *
 * Holds the account id, each `user_profiles.mitid_cpr_hash` it has held and
 * when it first held it; nothing else. Kept for as long as the account exists
 * and removed with it (cascade), also after support frees the identity
 * ("Frigiv MitID") or the account verifies with another one. Its one use: a
 * staff suspension or deletion (`app_ban_identities_of`) bars every identity
 * here, not only the current one.
 *
 * Written only by the binding trigger on `user_profiles`
 * (`app_track_mitid_binding`), read only by the SECURITY DEFINER ban
 * functions in 0211; RLS admits platform admins alone.
 */
export const mitidIdentityHistory = pgTable(
  "mitid_identity_history",
  {
    userId: fk()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    mitidCprHash: text().notNull(),
    firstBoundAt: ts().notNull().default(nowDefault),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.mitidCprHash] }),
    index("mitid_identity_history_mitid_cpr_hash_idx").on(t.mitidCprHash),
  ],
);

/**
 * A GROUP EXCLUSION THAT OUTLIVED ITS ACCOUNT'S OWN DELETION (drizzle/0202).
 *
 * When an account is deleted while banned from a group, the ban is copied
 * here under the person's identity hashes (`mitidHash` from the profile,
 * `cprHash` from a live "Verificeret af Theta" grant; the two kinds of
 * `banned_identities`), so deleting the account and coming back does not
 * wipe it. When either hash is bound to an account again, a trigger
 * recreates the membership as banned with the same end and reason, and
 * deletes the row. No user id. Kept until `bannedUntil` passes (the nightly
 * purge) or the group is deleted; NULL is for as long as the group lasts.
 * Written and read only by the SECURITY DEFINER triggers in 0202; RLS admits
 * platform admins alone, and nothing on the wire reads it.
 */
export const carriedGroupBans = pgTable(
  "carried_group_bans",
  {
    id: pk(),
    mitidHash: text(),
    cprHash: text(),
    groupId: fk()
      .notNull()
      .references(() => groups.id, { onDelete: "cascade" }),
    bannedUntil: ts(),
    banReason: text(),
    // A member who left while suspended is a banned row with these set too (drizzle/0107).
    suspendedUntil: ts(),
    suspensionReason: text(),
    ...createdAtOnly,
  },
  (t) => [
    index("carried_group_bans_mitid_hash_idx").on(t.mitidHash),
    index("carried_group_bans_cpr_hash_idx").on(t.cprHash),
    index("carried_group_bans_group_id_idx").on(t.groupId),
    index("carried_group_bans_banned_until_idx").on(t.bannedUntil),
    check("carried_group_bans_hash_check", sql`${t.mitidHash} IS NOT NULL OR ${t.cprHash} IS NOT NULL`),
  ],
);

/**
 * A DM BLOCK AGAINST A PERSON THAT OUTLIVED THEIR ACCOUNT'S OWN DELETION
 * (drizzle/0202). As `carriedGroupBans`: the blocker, and the blocked
 * person's identity hashes. Recreated as an ordinary `dm_blocks` row when
 * either hash is bound to an account again; kept until then, or until the
 * blocker's account is deleted. The deleted person's own blocks are not kept.
 */
export const carriedDmBlocks = pgTable(
  "carried_dm_blocks",
  {
    id: pk(),
    mitidHash: text(),
    cprHash: text(),
    blockerId: fk()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    ...createdAtOnly,
  },
  (t) => [
    index("carried_dm_blocks_mitid_hash_idx").on(t.mitidHash),
    index("carried_dm_blocks_cpr_hash_idx").on(t.cprHash),
    index("carried_dm_blocks_blocker_id_idx").on(t.blockerId),
    check("carried_dm_blocks_hash_check", sql`${t.mitidHash} IS NOT NULL OR ${t.cprHash} IS NOT NULL`),
  ],
);

/**
 * WHICH ACCOUNT EACH MITID IDENTITY IS BOUND TO (drizzle/0196, 0201).
 *
 * A MitID never moves between accounts: binding an identity whose row names
 * another account, or one that deleted itself (`userId` NULL), is refused by
 * the trigger on `user_profiles`, which alone writes this table. Only support
 * frees an identity, by deleting its row ("Frigiv MitID"). The row outlives
 * its account's own deletion and is forgotten by the nightly purge 30 days
 * after `unboundAt`. `movedAt` is the 30-day move wait of 0196, no longer
 * written. RLS admits platform admins alone; the routes ask
 * `app_mitid_bound_elsewhere`.
 */
export const mitidBindings = pgTable("mitid_bindings", {
  cprHash: text().primaryKey(),
  // NULL once the account that last held it deleted itself (drizzle/0198).
  userId: fk().references(() => users.id, { onDelete: "set null" }),
  movedAt: ts(),
  unboundAt: ts(),
});

/**
 * WHAT SUPPORT DID FOR A PERSON on /admin, and why (drizzle/0196, 0201):
 * `kind` 'name' gave an extra name change (before 0201: lifted the name
 * wait), 'mitid_release' freed their MitID for another account, and
 * 'mitid_move' (0196 only) lifted the move wait. Who did it, and an
 * optional note. Platform admins only.
 */
export const cooldownResets = pgTable(
  "cooldown_resets",
  {
    id: pk(),
    userId: fk()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    kind: text().notNull(),
    note: text(),
    resetById: fk().references(() => users.id, { onDelete: "set null" }),
    ...createdAtOnly,
  },
  (t) => [
    index("cooldown_resets_user_id_idx").on(t.userId),
    check("cooldown_resets_kind_check", sql`${t.kind} IN ('name', 'mitid_move', 'mitid_release')`),
  ],
);

/**
 * "NAVN BEKRÆFTET" (drizzle/0199): the person's legal name, from MitID's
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
