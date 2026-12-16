import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  date,
  doublePrecision,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  uniqueIndex,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import type { GroupSidebarCard } from "../../lib/group-sidebar-card.ts";
import { createdAtOnly, fk, pk, publicPk, timestamps, ts } from "./_shared.ts";
import {
  documentUploadPolicy,
  groupInvitePolicy,
  emojiAddPolicy,
  membershipRole,
  membershipStatus,
  moderationMode,
  privacyLevel,
  statSnapshotSource,
} from "./enums.ts";
import { events } from "./events.ts";
import { uploads } from "./uploads.ts";
import { users } from "./users.ts";
export type { GroupSidebarCard } from "../../lib/group-sidebar-card.ts";

/**
 * A group. ONE table.
 *
 * In Discourse a Theta group was three things at once:
 *   - a `categories` row (name, slug, description, parent_category_id),
 *   - a `theta_group_profiles` row (privacy, rules, cover, moderation…),
 *   - a scattering of `category_custom_fields` rows
 *     (theta_fb_member_count, theta_fb_source_group_id).
 * Every read had to join all three, and the two id spaces (category_id vs
 * theta_group_profiles.id) were mixed up in the code more than once —
 * `theta_event_groups.group_profile_id` points at one, everything else at the
 * other. Here a group has exactly one id.
 *
 * The dead `parent_group_id` column (added, indexed, FK'd, then superseded by
 * `parent_category_id` five days later and never read again) is NOT carried
 * over. `about_text` is not either: it was migrated into the category
 * description in 2026-02 and has been an `ignored_column` since.
 */
export const groups = pgTable(
  "groups",
  {
    id: publicPk("groups"),

    name: text().notNull(),
    /**
     * THE SLUG THE GROUP HAD BEFORE OSO-883, kept only so the links made with
     * it (`/grupper/albumklubben` in mail, on social media) still resolve. A group's
     * address is `/grupper/{id}/{slug}` now, with the slug derived from the
     * CURRENT name on every render (`slugify`) and checked by nothing but a
     * redirect. NULL for every group created since; never written again.
     */
    legacySlug: text(),
    description: text(),

    /**
     * Sub-groups, max depth `MAX_GROUP_DEPTH` (3 since OSO-1375: group >
     * undergruppe > under-undergruppe), with no cycles. Enforced by the
     * `groups_enforce_depth` trigger (drizzle/0135); the old system enforced
     * its depth only in a Ruby validation.
     */
    parentId: fk().references((): AnyPgColumn => groups.id, {
      onDelete: "set null",
    }),

    /**
     * OSO-1452 (D1): who a SUB-group is for. `members_only`: only the direct
     * parent's effective members may find, read or join it. Ignored when
     * `parentId` is null. The DB default is `open` (a pod on the previous build
     * writes what it always wrote); the API defaults new sub-groups to
     * `members_only`. drizzle/0135.
     */
    audience: text().notNull().default("open"),

    privacyLevel: privacyLevel().notNull().default("public_group"),
    requiresApproval: boolean().notNull().default(false),
    /** Questions an applicant answers when requesting to join. Was a JSON string. */
    applicationQuestions: jsonb().$type<string[]>().notNull().default([]),
    /** OSO-594: cards under "Om", ordered, markdown rendered on read. Why jsonb: drizzle/0145. */
    sidebarCards: jsonb().$type<GroupSidebarCard[]>().notNull().default(sql`'[]'::jsonb`),

    coverImageId: fk().references(() => uploads.id, { onDelete: "set null" }),

    moderationMode: moderationMode().notNull().default("flag_mode"),
    /**
     * UNUSED SINCE OSO-1034 — nothing reads or writes it. Dropped in the release
     * after, not this one: the migration Job runs while the old pods still
     * serve, and they select it (expand/contract, theta-migrate.yaml).
     */
    groupType: text(),
    /** Tabs the group's admins have hidden. Was a JSON string. */
    hiddenTabs: jsonb().$type<string[]>().notNull().default([]),

    allowAnonymousPosts: boolean().notNull().default(false),
    /**
     * OSO-931: authors may make a single post public (`posts.is_public`).
     * Turning it off makes every such post members-only again at once — the
     * visibility arm reads this column — and turning it back on restores them.
     */
    allowPublicPosts: boolean().notNull().default(true),
    customEmojisEnabled: boolean().notNull().default(true),
    /**
     * "Nye opslag" on the admins' Gruppechat page (OSO-1610, drizzle/0156):
     * each new post gets a card in the group's chat. Off stops new cards; the
     * old ones stay. Means nothing for a group without a chat. Off by default
     * since OSO-1634 (drizzle/0161), which also turned it off everywhere.
     */
    sharePostsInChat: boolean().notNull().default(false),
    /** The same for new events, on its own switch (OSO-1634, drizzle/0161). */
    shareEventsInChat: boolean().notNull().default(false),
    customEmojisWhoCanAdd: emojiAddPolicy().notNull().default("admins_only"),
    /**
     * WHO MAY PUT A FILE IN THE DOCUMENT TAB — OSO-717. Exactly the shape
     * `customEmojisWhoCanAdd` above already has, deliberately: one more
     * per-group "who may do this" setting, read by one predicate
     * (`canUploadDocument`), not a new mechanism.
     */
    documentsWhoCanUpload: documentUploadPolicy().notNull().default("moderators_only"),

    /**
     * WHO MAY INVITE — drizzle/0177. Read only for a private or hidden group;
     * in a public one every member may. `admins` is today's rule and the
     * default, so nobody gains the right without an admin choosing it.
     */
    whoCanInvite: groupInvitePolicy().notNull().default("admins"),

    /** Outbound ActivityPub federation. Only meaningful for public groups. */
    activityPubEnabled: boolean().notNull().default(false),

    /** Typed Danish location token, e.g. "region:1081", "kommune:0851". */
    baseLocation: text(),
    /** Optional precise pin (OSO-1342), both or neither. drizzle/0133. */
    locationLat: doublePrecision(),
    locationLng: doublePrecision(),

    /** Group import join key. Was category_custom_fields["theta_fb_source_group_id"]. */
    fbSourceGroupId: text(),
    /**
     * The size the source group had at import. Was a custom field.
     *
     * NOTHING READS IT since OSO-401: a member count in Theta is rows in
     * `memberships`, on every surface. The column stays because dropping it is
     * irreversible and the imported figure is a fact somebody may yet want to
     * show as what it is ("208 i den oprindelige gruppe") rather than as Theta's own
     * count. Do not reintroduce it into a count without saying which number it
     * is.
     */
    fbMemberCount: integer(),

    /**
     * OSO-1643: a group the platform keeps for itself. `event_host` is the one
     * group every groupless event's discussion is filed under: no members,
     * hidden from every reader by `groups_select`. NULL for every real group.
     * OSO-2326: `theta_news` is the one group every "Nyheder fra Theta" post
     * is filed under, on the same terms (drizzle/0209).
     */
    systemRole: text(),

    /**
     * A CLOSED GROUP (OSO-1722): Theta's staff took it down, with its
     * sub-groups, and may reopen it. Every read already treats a set
     * `deleted_at` as "no such group" (the `groups_select` policy, the public
     * arms, every listing), and drizzle/0223 makes the membership arm agree, so
     * closing is this column and nothing else. The row and its content stay,
     * for the staff and for the police. Groups are still never soft-deleted
     * otherwise: `DELETE /groups/:ref` is a hard delete (`deleteGroup`).
     */
    deletedAt: ts(),
    /** The site admin who closed it; NULL once reopened. */
    deletedById: fk().references(() => users.id, { onDelete: "set null" }),

    ...timestamps,
  },
  (t) => [
    uniqueIndex("groups_legacy_slug_key").on(t.legacySlug),
    // Media authorization: a group cover follows the SHELL rule. drizzle/0009.
    index("groups_cover_image_id_idx")
      .on(t.coverImageId)
      .where(sql`${t.coverImageId} IS NOT NULL`),
    index("groups_parent_id_idx").on(t.parentId),
    index("groups_base_location_idx").on(t.baseLocation),
    index("groups_point_idx")
      .on(t.locationLat, t.locationLng)
      .where(sql`${t.locationLat} IS NOT NULL AND ${t.deletedAt} IS NULL`),
    check(
      "groups_location_point",
      sql`(${t.locationLat} IS NULL) = (${t.locationLng} IS NULL) AND (${t.locationLat} IS NULL OR (${t.locationLat} BETWEEN 54.4 AND 57.9 AND ${t.locationLng} BETWEEN 7.9 AND 15.3))`,
    ),
    // "Which groups may an anonymous visitor see" is one index scan.
    index("groups_privacy_level_idx")
      .on(t.privacyLevel)
      .where(sql`${t.deletedAt} IS NULL`),
    index("groups_fb_source_group_id_idx")
      .on(t.fbSourceGroupId)
      .where(sql`${t.fbSourceGroupId} IS NOT NULL`),
    check("groups_parent_not_self", sql`${t.parentId} IS DISTINCT FROM ${t.id}`),
    check("groups_system_role", sql`${t.systemRole} IS NULL OR ${t.systemRole} IN ('event_host', 'theta_news')`),
    uniqueIndex("groups_system_role_key")
      .on(t.systemRole)
      .where(sql`${t.systemRole} IS NOT NULL`),
    check("groups_audience_valid", sql`${t.audience} IN ('open', 'members_only')`),
    // A legacy slug still resolves as a `{ref}` (OSO-883), so an all-digit one
    // would be ambiguous with an id. None exists; this keeps it that way.
    check("groups_legacy_slug_not_numeric", sql`${t.legacySlug} !~ '^[0-9]+$'`),
    check(
      "groups_base_location_format",
      sql`${t.baseLocation} IS NULL OR ${t.baseLocation} ~ '^(land|region|kommune|postnummer):[a-z0-9]+$'`,
    ),
    // Only a public group may federate outbound (design §3).
    check(
      "groups_activity_pub_public_only",
      sql`NOT ${t.activityPubEnabled} OR ${t.privacyLevel} = 'public_group'`,
    ),
  ],
);

/**
 * One numbered rule of a group (OSO-648) — the thing a moderator can point at
 * when a verdict removes content: "regel 3" instead of a paragraph somewhere
 * inside a free-text blob.
 *
 * `position` is 1..N and maintained by `data/group-rules.ts`, which renumbers
 * after every move and delete; it is deliberately NOT under a unique index,
 * because a single-statement shift would trip a non-deferred constraint
 * mid-statement. A referenced rule keeps its identity through `id` — reordering
 * changes what "regel 3" points at going forward, but a flag's `rule_id` still
 * names the rule that was cited, and the notification snapshot the author got
 * carries the position as it was at verdict time.
 *
 * The free-text `groups.rules_text` predated this table; drizzle/0050 moved
 * each non-empty text into one rule here and dropped both the column and the
 * `rulesText` wire field (a deliberate contract break — see
 * `READ_ONLY_GROUP_FIELDS`, where the name still answers old writers by name).
 */
export const groupRules = pgTable(
  "group_rules",
  {
    id: publicPk("group_rules"),
    groupId: bigint({ mode: "number" }).notNull(),
    position: integer().notNull(),
    title: text().notNull(),
    body: text(),
    ...timestamps,
  },
  // The FK carries Postgres' default name because drizzle/0050 wrote it by
  // hand. See README, "Migrations are hand-written".
  (t) => [
    foreignKey({
      name: "group_rules_group_id_fkey",
      columns: [t.groupId],
      foreignColumns: [groups.id],
    }).onDelete("cascade"),
    index("group_rules_group_id_position_idx").on(t.groupId, t.position),
  ],
);

/**
 * One user's relationship to one group. Was `theta_memberships`.
 *
 * This table IS the access-control system: `status = 'active'` is the only
 * thing that grants a viewer sight of a non-public group. See
 * src/db/visibility.ts — nothing else may re-derive that.
 */
export const memberships = pgTable(
  "memberships",
  {
    id: publicPk("memberships"),
    userId: bigint({ mode: "number" })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    groupId: bigint({ mode: "number" })
      .notNull()
      .references(() => groups.id, { onDelete: "cascade" }),

    role: membershipRole().notNull().default("member"),
    status: membershipStatus().notNull().default("active"),

    /** Free-text answers to the group's application questions. Was a JSON string. */
    applicationAnswers: jsonb().$type<Record<string, string>>(),

    joinedAt: ts(),
    lastVisitedAt: ts(),
    /**
     * The member closed the group's welcome greeting — the group's own
     * `description`, resolved by `welcomeGreetingExpr` in `src/data/groups.ts`.
     *
     * IT SURVIVED THE GREETING'S OWN COLUMNS (OSO-561). `groups.welcome_text`
     * and `groups.welcome_text_set_at` are gone; a greeting is now always the
     * description, whose date is the group's `created_at`. This column is the
     * other half of `showWelcomeExpr` and still the only per-member fact in it.
     */
    welcomeDismissedAt: ts(),
    isFavourite: boolean().notNull().default(false),
    /**
     * The member took this group out of their home feed (drizzle/0205), from
     * the group header's bell. The group's own page is unchanged, and so are
     * its notifications: those are the bell's other switches.
     */
    hiddenFromFeed: boolean().notNull().default(false),
    /**
     * Where the member put this group in their side menu, 1 = top (drizzle
     * 0085). NULL until they first reorder, and for a group joined since —
     * which is how a new group lands at the bottom. Read by `?sort=personal`
     * only; written as a whole list by `PUT /me/group-order`.
     */
    menuPosition: integer(),
    /**
     * Whether this admin/moderator is paged about their group's moderation
     * queue — a report, or a post held for approval.
     *
     * DEFAULTS TRUE, and it did not always. It was an opt-in defaulting to
     * false, inherited from the plugin's `on_content_flagged`, which meant the
     * out-of-the-box answer for a brand-new group was that NOBODY heard about
     * anything in its queue: the notification existed, was produced correctly
     * at every one of its four call sites, and reached an empty recipient list
     * for every group where no moderator had found the switch on
     * `/grupper/{slug}/admin/moderering`. A held post waits on somebody who
     * has not been told about it, so the quiet default was not a quiet
     * default — it was an unbounded delay.
     *
     * The switch is unchanged and still opt-OUT from here: somebody moderating
     * twenty groups can silence one.
     *
     * `drizzle/0036` carries the flip to the rows that already exist, and it
     * is BLUNTER than the default is: the column cannot tell an explicit
     * opt-out (reachable today from this page and from `PATCH /memberships`)
     * from the value nobody ever touched, so the backfill flips both. That is
     * argued in the migration and is not a claim that only untouched rows
     * moved — a moderator who had deliberately silenced a group gets one more
     * notification and has to silence it again.
     */
    notifyOnFlags: boolean().notNull().default(true),

    /**
     * NULL with status='banned' means permanent. Non-null is a legacy temp
     * ban, or a member who left while suspended (then `suspendedUntil` is set
     * too) — see drizzle/0107.
     */
    bannedUntil: ts(),
    banReason: text(),
    /**
     * OSO-1105: an ACTIVE member who may read but not take part until then.
     * In force while `> now()`; the columns are cleared by the hourly sweep.
     */
    suspendedUntil: ts(),
    suspensionReason: text(),
    /**
     * OSO-785: the event whose sign-up made this row ("via tilmelding til
     * <begivenhed>" in the admins' request list). NULL for every other join.
     */
    viaEventId: fk().references(() => events.id, { onDelete: "set null" }),
    /**
     * WHO MADE THIS ROW, when it was not the person (drizzle/0113).
     * `'verification'`: an external verification's group rule joined them
     * (`group_verification_rules.kind = 'auto_join'`), and the same rules take
     * it away again when the verification stops matching. NULL is every other
     * membership, which those rules never touch.
     */
    source: text().$type<"verification">(),
    /**
     * OSO-1495 (D9): the members-only sub-group whose invitation made this a
     * PARENT row, and who sent that invitation (or made the link). Shown to
     * the parent's admins as "Kom ind via <undergruppe> (inviteret af …)".
     * NULL for every other join.
     */
    viaGroupId: fk().references(() => groups.id, { onDelete: "set null" }),
    invitedById: fk().references(() => users.id, { onDelete: "set null" }),

    ...timestamps,
  },
  (t) => [
    uniqueIndex("memberships_user_id_group_id_key").on(t.userId, t.groupId),
    // The two indexes the visibility predicate needs, in both directions:
    // "may this viewer see this group" and "who is in this group".
    index("memberships_user_id_status_idx").on(t.userId, t.status),
    index("memberships_group_id_status_idx").on(t.groupId, t.status),
    // "My groups", ordered the way the sidebar orders them.
    index("memberships_user_id_favourite_idx")
      .on(t.userId, t.isFavourite.desc(), t.lastVisitedAt.desc())
      .where(sql`${t.status} = 'active'`),
    // The temp-ban expiry sweep.
    index("memberships_banned_until_idx")
      .on(t.bannedUntil)
      .where(sql`${t.bannedUntil} IS NOT NULL`),
    index("memberships_suspended_until_idx")
      .on(t.suspendedUntil)
      .where(sql`${t.suspendedUntil} IS NOT NULL`),
    // OSO-1495: ON DELETE SET NULL from a deleted group or account.
    index("memberships_via_group_id_idx")
      .on(t.viaGroupId)
      .where(sql`${t.viaGroupId} IS NOT NULL`),
    index("memberships_invited_by_id_idx")
      .on(t.invitedById)
      .where(sql`${t.invitedById} IS NOT NULL`),
    check("memberships_source_check", sql`${t.source} IS NULL OR ${t.source} = 'verification'`),
  ],
);

/** An emailed invitation into one group. Was `theta_invites`. */
export const invites = pgTable(
  "invites",
  {
    id: pk(),
    groupId: bigint({ mode: "number" })
      .notNull()
      .references(() => groups.id, { onDelete: "cascade" }),
    invitedById: fk().references(() => users.id, { onDelete: "set null" }),
    /** Set once the invite resolves to an existing/created account. */
    userId: fk().references(() => users.id, { onDelete: "set null" }),
    email: text().notNull(),
    tokenHash: text().notNull(),
    acceptedAt: ts(),
    declinedAt: ts(),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("invites_token_hash_key").on(t.tokenHash),
    index("invites_group_id_email_idx").on(t.groupId, t.email),
    index("invites_email_idx").on(t.email),
    index("invites_user_id_idx").on(t.userId),
    // "Still pending" = not accepted and not expired; the sweep reads this.
    index("invites_group_id_pending_idx")
      .on(t.groupId, t.createdAt.desc())
      .where(sql`${t.acceptedAt} IS NULL AND ${t.declinedAt} IS NULL`),
  ],
);

/**
 * A GROUP ASKED FOR ON THE LAUNCH PAGE, WAITING FOR ITS CREATOR (OSO-1499,
 * `/opret-faellesskab`). Nothing is created until the creator proves the
 * address: the 6-digit code typed back into the page
 * (`POST /group-creation-requests/redeem-code`, OSO-1554) or the mailed link's
 * button (`/redeem`). Either signs the creator in and creates the group.
 *
 * NO RLS, like `email_tokens`: the anonymous form writes it and the anonymous
 * redeems read it by token hash or by address, and no viewer ever owns a row.
 * Only the backend reads it. Deleted by the nightly purge once `expires_at`
 * passes, confirmed or not: the group is the record.
 *
 * The code has login codes' rules (OSO-866): hashed (`code_hash`), alive until
 * `code_expires_at` (15 minutes), only the address's newest request takes one,
 * five wrong guesses spend it (`code_hash` goes null; the link still works),
 * and `failed_attempts` summed over the address's requests of the last day is
 * the per-address cap. `confirmed_at` is "spent or superseded", as on
 * `email_tokens`; a superseded row is kept so its wrong guesses still count.
 */
export const groupCreationRequests = pgTable(
  "group_creation_requests",
  {
    id: pk(),
    creatorFirstName: text().notNull(),
    creatorLastName: text().notNull(),
    creatorEmail: text().notNull(),
    groupName: text().notNull(),
    groupDescription: text(),
    privacyLevel: privacyLevel().notNull(),
    tokenHash: text().notNull(),
    codeHash: text(),
    codeExpiresAt: ts(),
    failedAttempts: integer().notNull().default(0),
    expiresAt: ts().notNull(),
    confirmedAt: ts(),
    ...createdAtOnly,
  },
  (t) => [
    uniqueIndex("group_creation_requests_token_hash_key").on(t.tokenHash),
    index("group_creation_requests_expires_at_idx").on(t.expiresAt),
    index("group_creation_requests_creator_email_idx").on(t.creatorEmail, t.createdAt),
  ],
);

/**
 * THE OPEN INVITATION LINK — one URL an admin can post anywhere, that anyone
 * holding may follow to create an account and land in the group (OSO-409).
 *
 * It is NOT a row in `invites` with a null email: every invariant on that
 * table is built on the address (single use, one addressee, the RLS arm that
 * admits the invited party, the registration route's refusal of a token
 * issued to somebody else). See drizzle/0027 for the full argument.
 *
 * `revokedAt` rather than a delete: the token is derived from the id, so the
 * row is also the only thing that can answer "who did this link bring in".
 * At most one live link per group — `group_invite_links_one_live_idx`.
 */
export const groupInviteLinks = pgTable(
  "group_invite_links",
  {
    id: pk(),
    groupId: bigint({ mode: "number" }).notNull(),
    createdById: fk(),
    tokenHash: text().notNull(),
    revokedAt: ts(),
    revokedById: fk(),
    ...timestamps,
  },
  // The foreign keys carry Postgres' default names because drizzle/0027 wrote
  // them by hand. See README, "Migrations are hand-written".
  (t) => [
    foreignKey({
      name: "group_invite_links_group_id_fkey",
      columns: [t.groupId],
      foreignColumns: [groups.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "group_invite_links_created_by_id_fkey",
      columns: [t.createdById],
      foreignColumns: [users.id],
    }).onDelete("set null"),
    foreignKey({
      name: "group_invite_links_revoked_by_id_fkey",
      columns: [t.revokedById],
      foreignColumns: [users.id],
    }).onDelete("set null"),
    uniqueIndex("group_invite_links_token_hash_key").on(t.tokenHash),
    uniqueIndex("group_invite_links_one_live_idx")
      .on(t.groupId)
      .where(sql`${t.revokedAt} IS NULL`),
  ],
);

/**
 * One person who came in through one link. Append-only, and deliberately not
 * a column on `memberships`: leaving the group must not erase the fact that
 * the link brought them in.
 */
export const groupInviteLinkJoins = pgTable(
  "group_invite_link_joins",
  {
    linkId: bigint({ mode: "number" }).notNull(),
    userId: bigint({ mode: "number" }).notNull(),
    ...createdAtOnly,
  },
  // Names as drizzle/0027 wrote them — see README, "Migrations are
  // hand-written".
  (t) => [
    primaryKey({
      name: "group_invite_link_joins_pkey",
      columns: [t.linkId, t.userId],
    }),
    foreignKey({
      name: "group_invite_link_joins_link_id_fkey",
      columns: [t.linkId],
      foreignColumns: [groupInviteLinks.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "group_invite_link_joins_user_id_fkey",
      columns: [t.userId],
      foreignColumns: [users.id],
    }).onDelete("cascade"),
    // `.nullsFirst()` because that is what a bare `DESC` means in SQL, and
    // drizzle/0027 wrote a bare `DESC`. Without it drizzle-kit records
    // `NULLS LAST`, which is a different index from the one that exists.
    index("group_invite_link_joins_link_id_idx").on(
      t.linkId,
      t.createdAt.desc().nullsFirst(),
    ),
  ],
);

/**
 * A FOLDER IN A GROUP'S DOCUMENT TAB — A ROW, SINCE OSO-716.
 *
 * It used to be the string on `documents.folder` and nothing else (OSO-587),
 * which meant a folder could not be empty, could not be created, and could not
 * be deleted: it existed exactly as long as a file carried its name, and
 * "delete" could only mean "set that string to NULL on every file". Every
 * complaint the feature collected was that one fact seen from a different
 * angle — including a folder vanishing on its own when the last file was moved
 * out of it.
 *
 * ONE LEVEL. There is no `parent_id`, and adding one is not a small change: a
 * tree needs a path or a recursive read everywhere a folder is listed, and the
 * tab has never asked for one. The absence is deliberate, not an oversight.
 */
export const documentFolders = pgTable(
  "document_folders",
  {
    id: publicPk("document_folders"),
    groupId: bigint({ mode: "number" })
      .notNull()
      .references(() => groups.id, { onDelete: "cascade" }),
    name: text().notNull(),
    createdById: fk().references(() => users.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [
    /**
     * ONE FOLDER PER FOLDED NAME. `lower(btrim())` is the same fold the string
     * model applied in `FOLDER_KEY`, promoted from a convention every query had
     * to remember into a constraint the database keeps: "kurser" can no longer
     * become a second "Kurser" no matter which route writes it.
     */
    uniqueIndex("document_folders_group_id_name_key").on(
      t.groupId,
      sql`lower(btrim(${t.name}))`,
    ),
  ],
);

/** A file published into a group's document tab. Was `theta_documents`. */
export const documents = pgTable(
  "documents",
  {
    id: publicPk("documents"),
    groupId: bigint({ mode: "number" })
      .notNull()
      .references(() => groups.id, { onDelete: "cascade" }),
    uploadId: bigint({ mode: "number" })
      .notNull()
      .references(() => uploads.id, { onDelete: "restrict" }),
    uploadedById: fk().references(() => users.id, { onDelete: "set null" }),
    title: text().notNull(),
    description: text(),
    /**
     * DEAD SINCE OSO-716 — nothing reads or writes it. `folder_id` below is
     * the folder. It is still here because the backfill that created the
     * folder rows read it, and a column dropped in the same migration as the
     * backfill that derives from it cannot be checked against afterwards.
     * OSO-719 drops it once prod has been verified.
     */
    folder: text(),
    /**
     * CASCADE, and it carries the product decision: deleting a folder deletes
     * the files in it. That is what "slet mappen" was asked to mean, and the
     * route says so in the confirmation before it happens.
     *
     * It is also the only safe direction for the FK. `RESTRICT` would leave
     * deleting a GROUP dependent on the order Postgres happens to cascade its
     * children in — `groups` cascades into both tables, and a restricted
     * `documents.folder_id` could refuse the folder half of that cascade.
     */
    folderId: fk().references(() => documentFolders.id, { onDelete: "cascade" }),
    ...timestamps,
  },
  (t) => [
    // Media authorization: a document is group CONTENT. drizzle/0009.
    index("documents_upload_id_idx").on(t.uploadId),
    index("documents_group_id_created_at_idx").on(t.groupId, t.createdAt.desc()),
    /**
     * The shelf's own read: a folder's files, newest first. Replaces
     * `documents_group_id_folder_idx`, which indexed the dead text column —
     * `group_id` leads both, and it is what the unfiled list (`folder_id IS
     * NULL`) selects on too.
     */
    index("documents_group_id_folder_id_created_at_idx").on(
      t.groupId,
      t.folderId,
      t.createdAt.desc(),
    ),
    index("documents_uploaded_by_id_idx").on(t.uploadedById),
  ],
);

/** A group's own emoji. Was `theta_custom_emojis`. */
export const customEmojis = pgTable(
  "custom_emojis",
  {
    id: publicPk("custom_emojis"),
    groupId: bigint({ mode: "number" })
      .notNull()
      .references(() => groups.id, { onDelete: "cascade" }),
    createdById: fk().references(() => users.id, { onDelete: "set null" }),
    shortcode: text().notNull(),
    uploadId: bigint({ mode: "number" })
      .notNull()
      .references(() => uploads.id, { onDelete: "restrict" }),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("custom_emojis_group_id_shortcode_key").on(
      t.groupId,
      t.shortcode,
    ),
    // Media authorization: an emoji is group content too. drizzle/0009.
    index("custom_emojis_upload_id_idx").on(t.uploadId),
    index("custom_emojis_group_id_idx").on(t.groupId),
    check(
      "custom_emojis_shortcode_format",
      sql`${t.shortcode} ~ '^[a-z0-9_-]{2,50}$'`,
    ),
  ],
);

/**
 * A point-in-time member count. Was `theta_group_stat_snapshots`:
 * `import` rows are the historical imported series, `live` rows are captured
 * monthly from on-platform membership.
 */
export const groupStatSnapshots = pgTable(
  "group_stat_snapshots",
  {
    id: pk(),
    groupId: bigint({ mode: "number" })
      .notNull()
      .references(() => groups.id, { onDelete: "cascade" }),
    capturedOn: date({ mode: "string" }).notNull(),
    members: integer().notNull().default(0),
    source: statSnapshotSource().notNull().default("import"),
    ...createdAtOnly,
  },
  (t) => [
    uniqueIndex("group_stat_snapshots_unique").on(
      t.groupId,
      t.capturedOn,
      t.source,
    ),
    index("group_stat_snapshots_group_id_captured_on_idx").on(
      t.groupId,
      t.capturedOn,
    ),
  ],
);

/**
 * THE STORED HALF OF "ANBEFALET" (OSO-1430, drizzle/0134): one row per live
 * group, rewritten every hour by the `theta.group-rank` job from memberships
 * and posts. Derived, never written by a request; a group with no row yet
 * ranks with a global score of 0. The weights and the formula are
 * `GROUP_RANK` in src/modules/groups/rank.ts.
 *
 * `globalScore` is `numeric` rounded to six places, not a float: the score a
 * request computes from it is rendered as TEXT, sealed into the cursor
 * (`sealKeyPart`, so no caller can read it) and cast back as page two's keyset
 * bound — the `SEARCH_RANK_FORMULA` argument in src/data/discovery.ts.
 *
 * `areas`: the group's area tokens for the nearness term — its own area, the
 * larger ones around it, and every area its pin lies in (`groupAreas`).
 */
export const groupRanks = pgTable(
  "group_ranks",
  {
    groupId: bigint({ mode: "number" }).notNull(),
    members: integer().notNull(),
    activePeople: integer().notNull(),
    joins: integer().notNull(),
    lastPostAt: ts(),
    areas: text().array().notNull(),
    globalScore: numeric({ precision: 12, scale: 6 }).notNull(),
    computedAt: ts().notNull(),
  },
  (t) => [
    primaryKey({ name: "group_ranks_pkey", columns: [t.groupId] }),
    foreignKey({ name: "group_ranks_group_id_fkey", columns: [t.groupId], foreignColumns: [groups.id] }).onDelete(
      "cascade",
    ),
  ],
);

/**
 * A DISCREET "FØLG" ON A PUBLIC GROUP (OSO-1524): the group's posts in the
 * follower's home feed, and nothing else. Not a membership: no notifications,
 * no posting, commenting, reacting or voting, and only this group, not its
 * sub-groups. Nobody but the follower can see the row, not even the group's
 * admins (RLS, drizzle/0153). Becoming a member ends it, and the group turning
 * private, hidden or members-only removes every follow of it (triggers, same
 * migration). `lastVisitedAt` is the follower's own unread mark, as a
 * membership's.
 */
export const groupFollows = pgTable(
  "group_follows",
  {
    userId: bigint({ mode: "number" })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    groupId: bigint({ mode: "number" })
      .notNull()
      .references(() => groups.id, { onDelete: "cascade" }),
    lastVisitedAt: ts(),
    ...createdAtOnly,
  },
  (t) => [
    primaryKey({ name: "group_follows_pkey", columns: [t.userId, t.groupId] }),
    index("group_follows_group_id_idx").on(t.groupId),
  ],
);
