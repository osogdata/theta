import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  foreignKey,
  index,
  pgTable,
  text,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { fk, publicPk, timestamps, ts } from "./_shared.ts";
import { dmReportStatus, moderationFlagStatus } from "./enums.ts";
import { groupRules, groups } from "./groups.ts";
import { posts } from "./posts.ts";
import { users } from "./users.ts";

/**
 * A word that auto-flags a post in one group. Was `theta_moderation_words`.
 */
export const moderationWords = pgTable(
  "moderation_words",
  {
    id: publicPk("moderation_words"),
    groupId: bigint({ mode: "number" })
      .notNull()
      .references(() => groups.id, { onDelete: "cascade" }),
    word: text().notNull(),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("moderation_words_group_id_word_key").on(t.groupId, t.word),
    index("moderation_words_group_id_idx").on(t.groupId),
  ],
);

/**
 * A post in a group's moderation queue — either reported by a member
 * (`flagged_by_id` set) or auto-flagged by the wordlist / approval mode
 * (`flagged_by_id` NULL). Was `theta_moderation_flags`.
 *
 * `theta_moderation_rules` and `theta_moderation_log` are NOT ported: they were
 * created in the same week, given no model, no controller and no reader, and
 * nothing has written to them since.
 */
export const moderationFlags = pgTable(
  "moderation_flags",
  {
    id: publicPk("moderation_flags"),
    postId: bigint({ mode: "number" })
      .notNull()
      .references(() => posts.id, { onDelete: "cascade" }),
    groupId: bigint({ mode: "number" })
      .notNull()
      .references(() => groups.id, { onDelete: "cascade" }),
    flaggedById: fk().references(() => users.id, { onDelete: "set null" }),
    /**
     * THE WORDLIST RAISED THIS AND NO PERSON DID — recorded, not inferred.
     *
     * `flagged_by_id IS NULL` cannot carry this meaning, because the column is
     * `ON DELETE SET NULL`: erase a reporter and their human report would
     * start claiming to be automatic, inverting the audit trail rather than
     * merely blurring it. After such an erasure the two columns disagree on
     * purpose — `flagged_by_id` is gone, `is_automatic` is still false — and
     * that disagreement is exactly the fact `Flag.reportedBy` /
     * `Flag.isAutomatic` are read together to state. See drizzle/0018.
     */
    isAutomatic: boolean().notNull().default(false),
    reviewedById: fk().references(() => users.id, { onDelete: "set null" }),
    status: moderationFlagStatus().notNull().default("pending"),
    reason: text(),
    /**
     * The rule the REPORTER pointed at (OSO-648), or NULL — a report never
     * has to cite one, and an automatic flag cannot. Deliberately a separate
     * column from `rule_id` below: "the reporter thinks regel 2 was broken"
     * is a claim, "the verdict cited regel 2" is a ruling, and one column
     * holding both would leak the claim into the author's notification the
     * moment a verdict landed without an explicit choice.
     */
    reportedRuleId: fk(),
    reviewNote: text(),
    /**
     * The group rule a hide/delete verdict cited (OSO-648), or NULL — a
     * verdict never had to cite one, and every flag before the feature has
     * none. `ON DELETE SET NULL`: deleting a rule must not delete the audit
     * row, and a resolved flag whose rule is gone reads as "no rule cited" —
     * the notification the author got at verdict time keeps its own snapshot
     * of the rule's number and title, so nothing the author saw changes.
     */
    ruleId: fk(),
    reviewedAt: ts(),
    /**
     * A COPY OF WHAT A MEMBER REPORTED (OSO-699), taken by the statement that
     * files the report, so the author deleting the post — which erases its
     * words (drizzle/0053) — does not erase the evidence. NULL on an automatic
     * flag, on a report filed before drizzle/0054, and once
     * `runPurgeExpiredDataJob` has emptied it 90 days after the verdict.
     */
    snapshotTitle: text(),
    snapshotBodyHtml: text(),
    ...timestamps,
  },
  (t) => [
    index("moderation_flags_post_id_idx").on(t.postId),
    // The queue, and the badge count on the group header.
    index("moderation_flags_group_id_status_idx").on(t.groupId, t.status),
    index("moderation_flags_pending_idx")
      .on(t.groupId, t.createdAt.desc())
      .where(sql`${t.status} = 'pending'`),
    /**
     * ONE REPORT PER (post, reporter) — the invariant `can.flag` advertises
     * and `POST /posts/{id}/flags` answers 409 for. NULLs are distinct, so the
     * automatic flags (`flagged_by_id IS NULL`) are deliberately unconstrained
     * by it. drizzle/0018.
     */
    uniqueIndex("moderation_flags_post_flagged_by_uniq").on(
      t.postId,
      t.flaggedById,
    ),
    // Default Postgres names, like `group_rules`' own FK — drizzle/0050 wrote
    // all of them by hand.
    foreignKey({
      name: "moderation_flags_rule_id_fkey",
      columns: [t.ruleId],
      foreignColumns: [groupRules.id],
    }).onDelete("set null"),
    foreignKey({
      name: "moderation_flags_reported_rule_id_fkey",
      columns: [t.reportedRuleId],
      foreignColumns: [groupRules.id],
    }).onDelete("set null"),
    // The FKs' ON DELETE SET NULL walk when a rule is removed.
    index("moderation_flags_rule_id_idx")
      .on(t.ruleId)
      .where(sql`${t.ruleId} IS NOT NULL`),
    index("moderation_flags_reported_rule_id_idx")
      .on(t.reportedRuleId)
      .where(sql`${t.reportedRuleId} IS NOT NULL`),
  ],
);

/** The fixed reasons a group is reported for (OSO-1527), in the form's order. */
export const GROUP_REPORT_REASONS = ["spam", "hateful", "impersonation", "other"] as const;

/**
 * A GROUP REPORTED TO THETA'S OWN TEAM (OSO-1527), never to the group's
 * admins: the site admins' queue on `/admin/reports`, beside the DM reports.
 * One fixed reason and an optional text. One OPEN report per person per group
 * (`group_reports_one_open`); once it is closed they may report again. The
 * status is a DM report's (pending, handled, dismissed). drizzle/0152.
 */
export const groupReports = pgTable(
  "group_reports",
  {
    id: publicPk("group_reports"),
    groupId: bigint({ mode: "number" })
      .notNull()
      .references(() => groups.id, { onDelete: "cascade" }),
    reportedById: bigint({ mode: "number" })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    reason: text().$type<(typeof GROUP_REPORT_REASONS)[number]>().notNull(),
    body: text(),
    status: dmReportStatus().notNull().default("pending"),
    handledById: fk().references(() => users.id, { onDelete: "set null" }),
    handledAt: ts(),
    note: text(),
    /** Sent to the reporter with a dismissal (drizzle/0219); the note never is. */
    reply: text(),
    /** When the operator's morning mail covered it (drizzle/0222); NULL until then. */
    operatorAlertedAt: ts(),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("group_reports_one_open")
      .on(t.groupId, t.reportedById)
      .where(sql`${t.status} = 'pending'`),
    // The queue, newest first, per tab.
    index("group_reports_status_created_at_idx").on(t.status, t.createdAt),
    index("group_reports_reported_by_id_idx").on(t.reportedById),
    check(
      "group_reports_reason_check",
      sql`${t.reason} IN ('spam', 'hateful', 'impersonation', 'other')`,
    ),
  ],
);

/**
 * The fixed reasons a person is reported for: a group report's four, in the
 * same order. Their own name so the two may part later.
 */
export const USER_REPORT_REASONS = GROUP_REPORT_REASONS;

/**
 * A PERSON REPORTED TO THETA'S OWN TEAM from their profile, never to a
 * group's admins, and never shown to the person reported. Its own table and
 * not a row in `dm_reports` or `content_reports`: those name a conversation or
 * a post, and this names only the person. One OPEN report per reporter per
 * person (`user_reports_one_open`). The staff queue shows one card per person
 * and verdict; a verdict closes the person's open reports up to the newest
 * one the card showed.
 *
 * THE REPORT OUTLIVES WHAT IT IS ABOUT, as a content report's address:
 * `reported_user_id` is a plain number with NO foreign key (a public id,
 * never reused), so deleting a fake account keeps its reports and their case
 * together. The reporter is `ON DELETE SET NULL`. drizzle/0224.
 */
export const userReports = pgTable(
  "user_reports",
  {
    id: publicPk("user_reports"),
    reportedUserId: bigint({ mode: "number" }).notNull(),
    reportedById: fk().references(() => users.id, { onDelete: "set null" }),
    reason: text().$type<(typeof USER_REPORT_REASONS)[number]>().notNull(),
    body: text(),
    status: dmReportStatus().notNull().default("pending"),
    handledById: fk().references(() => users.id, { onDelete: "set null" }),
    handledAt: ts(),
    note: text(),
    /** When the operator's morning mail counted it; NULL until then. */
    operatorAlertedAt: ts(),
    ...timestamps,
  },
  (t) => [
    // NULLs are distinct here: an erased reporter's rows never collide.
    uniqueIndex("user_reports_one_open")
      .on(t.reportedUserId, t.reportedById)
      .where(sql`${t.status} = 'pending'`),
    // The queue, newest first, per tab.
    index("user_reports_status_created_at_idx").on(t.status, t.createdAt),
    // A reporter's day, for the cap; and the FK's SET NULL walk.
    index("user_reports_reported_by_id_created_at_idx").on(t.reportedById, t.createdAt),
    // A person's reports, newest first: a case's lead, count and card.
    index("user_reports_reported_user_id_created_at_idx").on(t.reportedUserId, t.createdAt),
    // "Alle", every case newest first.
    index("user_reports_created_at_id_idx").on(t.createdAt, t.id),
    check(
      "user_reports_reason_check",
      sql`${t.reason} IN ('spam', 'hateful', 'impersonation', 'other')`,
    ),
    // NULL (an erased reporter) passes.
    check("user_reports_not_self", sql`${t.reportedUserId} <> ${t.reportedById}`),
  ],
);

/**
 * What an "Ulovligt indhold" report says the content is (OSO-1594), in the
 * form's order. `other` ("Andet ulovligt") needs the reporter's own words.
 */
export const ILLEGAL_CONTENT_CATEGORIES = [
  "threats",
  "hate_speech",
  "child_sexual_material",
  "intimate_images",
  "fraud",
  "other",
] as const;

/**
 * A POST OR A COMMENT REPORTED TO THETA AS ILLEGAL (OSO-1594), never to the
 * group's admins. A table of its own and not a row in `moderation_flags`:
 * every member's RLS reads that table, and its queue, counts, `can.flag` and
 * moderator notifications would each have needed a filter to keep these out.
 * Here nothing a group reads can reach one.
 *
 * THE REPORT OUTLIVES WHAT IT IS ABOUT. Deleting a group is a hard delete
 * that takes its posts with it, and an account can be erased; the report is
 * evidence and stays readable to the staff either way. So the content's
 * address is plain numbers with NO foreign key (`post_id`, `root_post_id`,
 * `group_id`, `event_id`: public ids, never reused), `kind` and `group_name`
 * are written down when it is filed, and the two people are `ON DELETE SET
 * NULL`. The staff also hold no seat in a private group, so the queue could
 * not read any of this off `posts` or `groups` anyway.
 *
 * `reported_user_id` is the content's author, for "never a report about its
 * reader" in the staff queue. Stored for an anonymous post too, and never
 * serialized.
 *
 * One report per person per post or comment
 * (`content_reports_post_reporter_uniq`), beside any rule report they filed.
 * The status and the closing columns are a DM report's, for the staff's
 * verdicts in OSO-1595. drizzle/0155.
 */
export const contentReports = pgTable(
  "content_reports",
  {
    id: publicPk("content_reports"),
    postId: bigint({ mode: "number" }).notNull(),
    /** The thread's root: the post itself, or the post a comment is under. */
    rootPostId: bigint({ mode: "number" }).notNull(),
    kind: text().$type<"post" | "comment">().notNull(),
    groupId: bigint({ mode: "number" }).notNull(),
    /** The group's name when the report was filed. */
    groupName: text().notNull(),
    /** Set when the content is in an event's discussion. */
    eventId: bigint({ mode: "number" }),
    reportedById: fk().references(() => users.id, { onDelete: "set null" }),
    reportedUserId: fk().references(() => users.id, { onDelete: "set null" }),
    category: text().$type<(typeof ILLEGAL_CONTENT_CATEGORIES)[number]>().notNull(),
    body: text(),
    status: dmReportStatus().notNull().default("pending"),
    handledById: fk().references(() => users.id, { onDelete: "set null" }),
    handledAt: ts(),
    note: text(),
    /** Sent to the reporter with a dismissal (drizzle/0219); the note never is. */
    reply: text(),
    /**
     * A COPY OF WHAT WAS REPORTED (OSO-1595, drizzle/0182), taken when the
     * report is filed, as a flag's. It outlives the author's edit, delete and
     * account erasure, and `runPurgeExpiredDataJob` empties it 90 days after
     * the report was closed (or filed, if nothing closed it).
     */
    snapshotTitle: text(),
    snapshotBodyHtml: text(),
    /** Which removal closed the report; NULL while pending and when dismissed. */
    outcome: text().$type<"hidden" | "deleted">(),
    /** When the operator's morning mail covered it (drizzle/0190); NULL until then. */
    operatorAlertedAt: ts(),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("content_reports_post_reporter_uniq").on(t.postId, t.reportedById),
    index("content_reports_reported_by_id_idx").on(t.reportedById),
    // The FK's ON DELETE SET NULL walk when an account is erased.
    index("content_reports_reported_user_id_idx").on(t.reportedUserId),
    check(
      "content_reports_category_check",
      sql`${t.category} IN ('threats', 'hate_speech', 'child_sexual_material', 'intimate_images', 'fraud', 'other')`,
    ),
    check("content_reports_kind_check", sql`${t.kind} IN ('post', 'comment')`),
    check("content_reports_outcome_check", sql`${t.outcome} IN ('hidden', 'deleted')`),
  ],
);
