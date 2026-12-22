import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  smallint,
  text,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { createdAtOnly, fk, pk, publicPk, timestamps, ts } from "./_shared.ts";
import { groups } from "./groups.ts";
import { posts } from "./posts.ts";
import { users } from "./users.ts";

/**
 * A notification. Was Discourse core's `notifications`, whose shape Theta had
 * to bend around: `topic_id` + `post_number` as the only structured columns,
 * everything else stuffed into a JSON string in `data`.
 *
 * `notification_type` keeps the SAME numeric codes the old system registered
 * (1001 theta_reaction … 1017 theta_dm_report, see
 * lib/theta/notification_types.rb and next-app/lib/notificationTypes.ts, which
 * a test already holds in sync). The frontend switches on these numbers, so
 * they are contract, not implementation.
 *
 * `root_post_id` replaces `topic_id`: it is the top-level post the
 * notification belongs to, which is what the bell's grouping key ("ten replies
 * to one post are one row") is built from. `post_id` is the specific post —
 * the reply, the reacted-to comment — that used to be identified by
 * `post_number`.
 */
export const notifications = pgTable(
  "notifications",
  {
    id: publicPk("notifications"),
    userId: bigint({ mode: "number" })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    notificationType: smallint().notNull(),
    read: boolean().notNull().default(false),
    /**
     * Listed in the 🔔 list (drizzle/0095). False for a row that exists only
     * for its push or e-mail: the member switched "I appen" off for its kind
     * (OSO-1298, `shouldShowInApp`). Until then it meant "was pushed".
     */
    inBell: boolean().notNull().default(true),
    /**
     * The held signup push (drizzle/0127, OSO-1271, `push-hold.ts`): when a
     * push job held the row back for its hour, and when a push (or a summary)
     * covered it. `push_held_at` is NULL on every row of the other types;
     * `pushed_at` is stamped on every pushed row since OSO-1485 (the Android
     * shade's "was pushed"), and NULL on the ones pushed before it. Both set:
     * the row was in a summary; whether its push went is not in these two
     * columns (`takeSummarySendForJob`, data/notifications.ts).
     */
    pushHeldAt: ts(),
    pushedAt: ts(),

    /** Who caused it. NULL for system-generated notifications. */
    actorId: fk().references(() => users.id, { onDelete: "set null" }),
    groupId: fk().references(() => groups.id, { onDelete: "cascade" }),
    /** Top-level post — the bell's grouping key. Was topic_id. */
    rootPostId: fk().references(() => posts.id, { onDelete: "cascade" }),
    /** The specific post. Was post_number. */
    postId: fk().references(() => posts.id, { onDelete: "cascade" }),

    /** Type-specific payload. Was a JSON string. */
    data: jsonb().$type<Record<string, unknown>>().notNull().default({}),

    ...createdAtOnly,
  },
  (t) => [
    // The bell: my notifications, newest first.
    index("notifications_user_id_created_at_idx").on(
      t.userId,
      t.createdAt.desc(),
    ),
    // The unread badge.
    index("notifications_user_id_unread_idx")
      .on(t.userId, t.createdAt.desc())
      .where(sql`NOT ${t.read}`),
    // The collapse key: (root post, type) — see aggregate_items in the old
    // NotificationsController.
    index("notifications_group_key_idx").on(
      t.userId,
      t.rootPostId,
      t.notificationType,
    ),
    // A DM's excerpt is sealed at rest (drizzle/0096).
    check(
      "notifications_dm_excerpt_sealed",
      sql`${t.notificationType} <> 1016 OR coalesce(${t.data}->>'excerpt', '') = '' OR (${t.data}->>'excerpt') LIKE 'dm1.%'`,
    ),
  ],
);

/** Per-user notification switches. Was `theta_notification_preferences`. */
export const notificationPreferences = pgTable(
  "notification_preferences",
  {
    id: pk(),
    userId: bigint({ mode: "number" })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),

    pushActivity: boolean().notNull().default(true),
    /** Split from `activity` (drizzle/0065); backfilled from `push_activity`. */
    pushReactions: boolean().notNull().default(true),
    pushMentions: boolean().notNull().default(true),
    pushGroups: boolean().notNull().default(true),
    pushEvents: boolean().notNull().default(true),
    pushModeration: boolean().notNull().default(true),
    pushMessages: boolean().notNull().default(true),
    /**
     * NEW POSTS AND COMMENTS IN A GROUP — its OWN category, and the only pair
     * on this table that defaults to FALSE (drizzle/0031).
     *
     * `groups` was not reusable: it means MEMBERSHIP events, and every member
     * who left it on consented to hearing about approvals and invitations, not
     * to a ping per post. `activity` was not reusable either — it is activity
     * on YOUR OWN content.
     *
     * Off by default because a notification per post is the loudest thing a
     * community app can switch on for somebody who did not ask, and the daily
     * digest already answers "what happened in my groups". The bell in the
     * group header is how a member opts in, per group.
     */
    pushPosts: boolean().notNull().default(false),
    /**
     * "<name> kom på Theta via dit link" (OSO-454, drizzle/0087) — its own
     * switch, as the spec asks. Push on, email off by default.
     */
    pushInvites: boolean().notNull().default(true),

    /**
     * "I APPEN" — the bell and its badge, the third switch per category
     * (OSO-1298, drizzle/0144). Until then the bell listed exactly what was
     * pushed, so the migration copied each `push_*` in: nobody's bell changed.
     * Off, the category's rows are still written for push or e-mail, with
     * `notifications.in_bell` false. Same defaults as push, posts off.
     * No `in_app_messages`: a message has its own inbox, never a bell row.
     */
    inAppActivity: boolean().notNull().default(true),
    inAppReactions: boolean().notNull().default(true),
    inAppMentions: boolean().notNull().default(true),
    inAppGroups: boolean().notNull().default(true),
    inAppEvents: boolean().notNull().default(true),
    inAppModeration: boolean().notNull().default(true),
    inAppPosts: boolean().notNull().default(false),
    inAppInvites: boolean().notNull().default(true),

    /**
     * A new member's email is direct messages; the rest start off
     * (drizzle/0079, OSO-925; the digest too since drizzle/0191). Members who
     * existed at 0079 kept theirs.
     */
    emailActivity: boolean().notNull().default(false),
    /**
     * Split from `activity` (drizzle/0065) and OFF — by default AND for every
     * member who existed when it was added, whatever their `email_activity`
     * said. A reaction is not worth an email unless somebody asks for one.
     */
    emailReactions: boolean().notNull().default(false),
    emailMentions: boolean().notNull().default(false),
    emailGroups: boolean().notNull().default(false),
    emailEvents: boolean().notNull().default(false),
    emailModeration: boolean().notNull().default(false),
    emailMessages: boolean().notNull().default(true),
    /** Off by default, for the reason spelled out on `pushPosts` above. */
    emailPosts: boolean().notNull().default(false),
    emailInvites: boolean().notNull().default(false),
    /**
     * "Nyheder om Theta på e-mail" — new versions and changes to the project,
     * not a notification about anything in it (drizzle/0170). A timestamp, not
     * a boolean, because it is consent: NULL is off, and the time is when the
     * member ticked it. Off by default; the wire calls it `emailNews`.
     */
    newsEmailOptInAt: ts(),
    /**
     * "Nyheder fra Theta" on push, and the bell row that pairs with it
     * (OSO-2326, drizzle/0209). THREE states: NULL is "not asked yet", which
     * counts as no; the first Nyt card a member sees asks. Never mailed.
     */
    pushThetaNews: boolean(),
    /**
     * "Giv mig besked om nye anmeldelser" on `/admin/reports` (drizzle/0234):
     * push and bell for a report to Theta's staff. On, and read for nobody but
     * the staff, the only ones sent one. Never mailed.
     */
    staffReports: boolean().notNull().default(true),

    /** Opt-in since drizzle/0191: off by default, and switched off for every member then. */
    dailyDigest: boolean().notNull().default(false),
    digestHour: smallint().notNull().default(8),
    lastDigestAt: ts(),

    /** Local hours, 0-23. Both NULL means no quiet hours. */
    quietHoursStart: smallint(),
    quietHoursEnd: smallint(),

    /**
     * THE ZONE `digestHour` AND THE QUIET HOURS ARE EXPRESSED IN — spec §1.13,
     * quirk QN3. An IANA name; `Europe/Copenhagen` for everybody who has not
     * said otherwise.
     *
     * NOT NULL with a real default rather than nullable-means-inherit: see
     * drizzle/0016_notification_preferences_timezone.sql for why, and note
     * that `DEFAULT_PREFERENCES` in src/modules/notifications/policy.ts
     * restates this value, as it does every other default on this table.
     *
     * ONLY NAMES IN `pg_timezone_names` MAY LAND HERE. Nothing in the schema
     * enforces it — `AT TIME ZONE` raises rather than returning NULL, and it
     * raises inside the hourly digest sweep, for every member at once. The
     * enforcement is `canonicalTimeZone` in src/data/notifications.ts, on the
     * write path, and it is the reason this column is validated against the
     * DATABASE's zone set rather than against Node's `Intl`.
     */
    timezone: text().notNull().default("Europe/Copenhagen"),

    ...timestamps,
  },
  (t) => [
    uniqueIndex("notification_preferences_user_id_key").on(t.userId),
    // The digest scheduler picks users by the hour they asked for.
    index("notification_preferences_digest_idx")
      .on(t.digestHour)
      .where(sql`${t.dailyDigest}`),
    // OSO-2326: the Nyt publisher's audience, the yeses only.
    index("notification_preferences_push_theta_news_idx")
      .on(t.userId)
      .where(sql`${t.pushThetaNews}`),
  ],
);

/**
 * Notification emails waiting for the batch sender.
 * Was `theta_pending_notification_emails`. The `data` copy the old table kept
 * is gone — the row now points at the notification and reads it, which is
 * possible here because `notification_id` is a real FK (it was a bare integer
 * before, so the queue could outlive the thing it described).
 */
export const pendingNotificationEmails = pgTable(
  "pending_notification_emails",
  {
    id: pk(),
    userId: bigint({ mode: "number" })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    notificationId: bigint({ mode: "number" })
      .notNull()
      .references(() => notifications.id, { onDelete: "cascade" }),
    ...createdAtOnly,
  },
  (t) => [
    // The send job reads one user's whole queue in insert order.
    index("pending_notification_emails_user_id_id_idx").on(t.userId, t.id),
    // A notification is queued once; a retried hook must not double-list it.
    uniqueIndex("pending_notification_emails_notification_id_key").on(
      t.notificationId,
    ),
  ],
);

/**
 * One email bundle on its way out (OSO-1616 #14): the queue rows the send job
 * took, kept until the mail has gone or been given up.
 *
 * The job used to DELETE the queue rows and then look the recipient up, build
 * the mail and call the transport, so a worker that stopped in between, or a
 * lookup that threw, lost the hour's notifications with no send attempted.
 * Now the same transaction that deletes them writes this row, and the job
 * works from it (`takeEmailBatchForJob`, `runEmailJob`).
 *
 * `status`:
 *   - `pending`: taken, not yet handed to the transport. Retried, at most
 *     `EMAIL_BATCH_MAX_ATTEMPTS` runs (`attempts`), then `failed`.
 *   - `sending`: stamped just BEFORE the transport is called, and never sent
 *     again from here: a worker that died in the call may have delivered it,
 *     and one lost bundle is cheaper than the same mail twice.
 *   - `sent`, `skipped` (nothing left to say, no address, mail switched off:
 *     `reason` says which) and `failed` (`reason` too) are final.
 *
 * `locked_until` is the lease of the run working on it, or after a failed
 * attempt the time the next one is due; a run leaves it alone until then.
 * `attempts` doubles as the fencing token: every take bumps it, and every
 * later write names the value it took.
 *
 * `notification_ids`, not a join table: a notification deleted meanwhile (a
 * withdrawn reaction) is simply not found when the mail is built, which is
 * what the queue row's cascade did. Nothing here is text; the nightly purge
 * deletes rows after `EMAIL_BATCH_RETENTION_DAYS`.
 *
 * Read and written by jobs only, on the admin connection. RLS is forced with
 * no policy, so a request (`theta_app`) sees no row and can write none
 * (drizzle/0158).
 */
export const notificationEmailBatches = pgTable(
  "notification_email_batches",
  {
    id: pk(),
    userId: bigint({ mode: "number" })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    notificationIds: bigint({ mode: "number" }).array().notNull(),
    status: text().notNull().default("pending"),
    reason: text(),
    attempts: integer().notNull().default(1),
    lockedUntil: ts(),
    ...timestamps,
  },
  (t) => [
    // One bundle on its way per member: what a retry looks for, and what keeps
    // a second claim from mailing beside it.
    uniqueIndex("notification_email_batches_open_user_id_key")
      .on(t.userId)
      .where(sql`${t.status} IN ('pending', 'sending')`),
    // The purge.
    index("notification_email_batches_created_at_idx").on(t.createdAt),
    check(
      "notification_email_batches_status_check",
      sql`${t.status} IN ('pending', 'sending', 'sent', 'skipped', 'failed')`,
    ),
  ],
);

/** Per-group overrides of the above. Was `theta_group_notification_overrides`. */
export const groupNotificationOverrides = pgTable(
  "group_notification_overrides",
  {
    id: pk(),
    userId: bigint({ mode: "number" })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    groupId: bigint({ mode: "number" })
      .notNull()
      .references(() => groups.id, { onDelete: "cascade" }),
    /**
     * THE "LYDLØS" PRESET, AND IT WINS OVER EVERYTHING BELOW IT. Kept as its
     * own column rather than folded into the tri-states: it is what the
     * policy's first short-circuit and the digest's muted-group list are
     * written against, and re-expressing it as "all four false" would have
     * meant migrating every existing row to say what `muted` already says.
     */
    muted: boolean().notNull().default(false),
    /** NULL = inherit the user-level preference. */
    pushOverride: boolean(),
    emailOverride: boolean(),

    /**
     * THE FOUR TRI-STATES THE GROUP HEADER'S BELL WRITES (drizzle/0031). Same
     * `NULL = inherit` rule as the two channel overrides above, and MORE
     * SPECIFIC than they are: an explicit value here answers for both
     * channels, because "hold mig opdateret om nye opslag i denne gruppe" is
     * not a statement about push versus email.
     *
     * `postsOverride` governs `postCreated`; `commentsOverride` governs
     * `groupComment` ("al aktivitet" is the two together); `eventsOverride`
     * governs `eventCreated` and nothing else, because the toggle says "nye
     * begivenheder" and a reminder for an event you are attending is not one.
     * See GROUP_OVERRIDE_FIELD in src/modules/notifications/types.ts, which is
     * where that mapping lives.
     */
    postsOverride: boolean(),
    commentsOverride: boolean(),
    eventsOverride: boolean(),
    /**
     * Whether this group's activity appears in the daily digest. INDEPENDENT
     * of push and email — the case it exists for is the reverse of muting:
     * staying in the digest while turning the pings off for a busy group. A
     * MUTED group is out of the digest regardless, which is the one place the
     * independence stops.
     */
    digestOverride: boolean(),
    /**
     * "Når det angår mig" (drizzle/0094): replies, mentions and reactions
     * from this group — `ABOUT_ME_TYPES` in src/modules/notifications/types.ts.
     * `NULL` = inherit, and ONLY `false` is read: it silences both channels.
     * There is no `true` that overrules the account-wide switches.
     */
    aboutMeOverride: boolean(),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("group_notification_overrides_user_id_group_id_key").on(
      t.userId,
      t.groupId,
    ),
    index("group_notification_overrides_user_id_idx").on(t.userId),
  ],
);
