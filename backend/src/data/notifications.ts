import {
  and,
  asc,
  desc,
  eq,
  gt,
  gte,
  exists,
  inArray,
  isNotNull,
  isNull,
  lte,
  max,
  ne,
  notExists,
  notInArray,
  or,
  sql,
} from "drizzle-orm";
import type { SQL, SQLWrapper } from "drizzle-orm";
import { descendantIds } from "../db/tree.ts";
import { withAfterCommit } from "../db/after-commit.ts";
import { adminClient } from "../db/client.ts";
import {
  broadcasts,
  contactRequests,
  events,
  expoPushSubscriptions,
  groupNotificationOverrides,
  groups,
  memberships,
  notificationPreferences,
  notifications,
  notificationEmailBatches,
  pendingNotificationEmails,
  postMutes,
  posts,
  pushSubscriptions,
  users,
} from "../db/schema/index.ts";
import {
  eventListed,
  groupExists,
  postReadable,
  publishedRow,
  EVENT_ROW,
} from "../db/visibility.ts";
import { packKey, timestampKey, type CursorPosition } from "../http/cursor.ts";
import {
  ANONYMOUS_DISPLAY_NAME,
} from "../lib/anonymous.ts";
import {
  BELL_TYPE_IDS,
  GROUPABLE_BY_EVENT_TYPE_IDS,
  GROUPABLE_BY_TYPE_TYPE_IDS,
  GROUPABLE_BY_GROUP_TYPE_IDS,
  GROUPABLE_BY_POST_TYPE_IDS,
  GROUPABLE_TYPE_IDS,
  MODERATION_TYPE_IDS,
  NOTIFICATION_TYPES,
  POST_AUTHOR_IDENTITY_TYPE_IDS,
} from "../modules/notifications/types.ts";
import { isSealed } from "../crypto/dm/cipher.ts";
import { DmKeysUnavailableError } from "../crypto/dm/errors.ts";
import { conversationKeys, ensureConversationKey } from "../crypto/dm/keys.ts";
import { excerptRef, openText, sealText } from "../modules/dms/sealed.ts";
import { goneConversations } from "./dm-keys.ts";
import { EMAIL_PREFERENCE_FIELDS } from "../modules/notifications/policy.ts";
import { holdLockId, type HoldKey } from "../modules/notifications/push-hold.ts";
import type { Block } from "../lib/body-blocks.ts";
import { deleteVoipToken } from "./calls.ts";
import { lockActor, LockScope, txSql, type DataContext, type Viewer } from "./context.ts";
import type { Sql } from "postgres";
import { reservePublicId } from "./public-ids.ts";
import { rootPostIdSql } from "./thread.ts";
import type { Locale } from "../lib/i18n.ts";

/**
 * The notifications repository.
 *
 * Two things here are different from `groups.ts`, and both are stated rather
 * than left to be discovered:
 *
 * 1. THESE TABLES HAD NO ROW-LEVEL SECURITY. `notifications`,
 *    `notification_preferences`, `group_notification_overrides`,
 *    `push_subscriptions`, `expo_push_subscriptions` and
 *    `pending_notification_emails` were not in migration 0001's table list —
 *    only `groups`, `posts`, `post_attachments`, `conversations` and
 *    `messages` were. `drizzle/0002_notifications_rls.sql` adds it, keyed on
 *    the same `app.user_id`, and every read below ALSO carries an explicit
 *    `user_id = viewer` predicate. Belt and braces, same as everywhere else: a
 *    notification is the most personal row in the database and "whose is it"
 *    must not depend on one `WHERE` clause somebody could forget.
 *
 *    THE TWO PUSH TABLES ARE THE EXCEPTION, and it is a considered one: a push
 *    endpoint is unique per device and must MOVE to whoever signs in on that
 *    device, which means writing a row the writer may not read — something no
 *    RLS policy can express, because Postgres applies SELECT policies to any
 *    statement that has to find rows first. They are filtered here and only
 *    here. See the end of that migration, and quirk QN7.
 *
 * 2. THE ANONYMOUS VIEWER READS NOTHING. Every function that takes the viewer's
 *    own rows returns `[]` / `null` / `0` when `ctx.viewer.id` is null, before
 *    touching the database. There is no such thing as an anonymous
 *    notification, and a query with `user_id = NULL` silently matches nothing —
 *    which is right, but by accident. This is right on purpose.
 *
 * The `*ForJob` functions at the bottom run under `withSystemData()` on the
 * ADMIN connection (BYPASSRLS) because a background job has no viewer. They are
 * named so that turns up in review, and they never take a group predicate —
 * applying one with a null viewer would silently restrict a job to public
 * groups.
 */

// Row shapes

export interface NotificationRow {
  id: number;
  userId: number;
  notificationType: number;
  read: boolean;
  actorId: number | null;
  groupId: number | null;
  rootPostId: number | null;
  postId: number | null;
  data: Record<string, unknown>;
  createdAt: Date;
  /** Listed in the bell (OSO-1298); false for a row only push or e-mail wanted. */
  inBell: boolean;
  actorName: string | null;
  actorAvatarUploadId: number | null;
  /**
   * The event whose discussion `postId` is in, `null` when it is in none. Left
   * out when this read did not see the post: `linkedEventIds` then looks it up.
   */
  subjectEventId?: number | null;
}

export interface PreferencesRow {
  userId: number;
  pushActivity: boolean;
  pushReactions: boolean;
  pushMentions: boolean;
  pushGroups: boolean;
  pushEvents: boolean;
  pushModeration: boolean;
  pushMessages: boolean;
  pushPosts: boolean;
  pushInvites: boolean;
  /**
   * OSO-2326 (D10): "Nyheder fra Theta" push, the member's yes. `null` (not
   * asked) reads as no here; the three states are `/me/theta-news`'s.
   */
  pushThetaNews: boolean;
  staffReports: boolean;
  inAppActivity: boolean;
  inAppReactions: boolean;
  inAppMentions: boolean;
  inAppGroups: boolean;
  inAppEvents: boolean;
  inAppModeration: boolean;
  inAppPosts: boolean;
  inAppInvites: boolean;
  emailActivity: boolean;
  emailReactions: boolean;
  emailMentions: boolean;
  emailGroups: boolean;
  emailEvents: boolean;
  emailModeration: boolean;
  emailMessages: boolean;
  emailPosts: boolean;
  emailInvites: boolean;
  /** `news_email_opt_in_at IS NOT NULL` — see the column. */
  emailNews: boolean;
  dailyDigest: boolean;
  digestHour: number;
  lastDigestAt: Date | null;
  quietHoursStart: number | null;
  quietHoursEnd: number | null;
  /** IANA. §1.13/QN3: the zone `digestHour` and the quiet hours are read in. */
  timezone: string;
}

/**
 * One per-group override, with the group it names.
 *
 * `groupId` is always the real id; the three GROUP columns are `null` together
 * when the LEFT JOIN found nothing, which means the group was deleted or has
 * become SECRET and the viewer is no longer in it. The row is still listed —
 * see `listGroupOverrides` — precisely so it can still be removed.
 */
/**
 * The four tri-states, as a SELECT fragment. Spread into every read of an
 * override row so the settings document, the per-recipient delivery lookup and
 * the batch lookup cannot end up asking for different subsets of the same row.
 */
const overrideTriStateColumns = {
  postsOverride: groupNotificationOverrides.postsOverride,
  commentsOverride: groupNotificationOverrides.commentsOverride,
  eventsOverride: groupNotificationOverrides.eventsOverride,
  digestOverride: groupNotificationOverrides.digestOverride,
  aboutMeOverride: groupNotificationOverrides.aboutMeOverride,
};

/**
 * One override as the DELIVERY path needs it: no group summary, because
 * `notify()` is deciding whether to wake a phone and has no screen to draw.
 * Structurally `OverrideValues` in src/modules/notifications/policy.ts, which
 * is the module that reads it.
 */
export interface DeliveryOverride {
  muted: boolean;
  pushOverride: boolean | null;
  emailOverride: boolean | null;
  postsOverride: boolean | null;
  commentsOverride: boolean | null;
  eventsOverride: boolean | null;
  digestOverride: boolean | null;
  aboutMeOverride: boolean | null;
}

export interface GroupOverrideRow {
  groupId: number;
  groupName: string | null;
  muted: boolean;
  pushOverride: boolean | null;
  emailOverride: boolean | null;
  /** The four tri-states the group header's bell writes. `null` = inherit. */
  postsOverride: boolean | null;
  commentsOverride: boolean | null;
  eventsOverride: boolean | null;
  digestOverride: boolean | null;
  aboutMeOverride: boolean | null;
}

export interface WebPushTarget {
  id: number;
  endpoint: string;
  p256dhKey: string;
  authKey: string;
  errorCount: number;
}

export interface ExpoPushTarget {
  id: number;
  expoToken: string;
  /** `Platform.OS` as the app registered it; `null` for a token from before it said. */
  platform: "ios" | "android" | null;
  /** What the build said it can draw when it registered (OSO-1028); `[]` before it said. */
  capabilities: string[];
}

const notificationColumns = {
  id: notifications.id,
  userId: notifications.userId,
  notificationType: notifications.notificationType,
  read: notifications.read,
  actorId: notifications.actorId,
  groupId: notifications.groupId,
  rootPostId: notifications.rootPostId,
  postId: notifications.postId,
  data: notifications.data,
  createdAt: notifications.createdAt,
  inBell: notifications.inBell,
  actorName: users.name,
  actorAvatarUploadId: users.avatarUploadId,
  /** Read for the identity resolution below, never returned. */
  subjectPostAnonymous: posts.isAnonymous,
};

/** The same row for a reader that already holds the subject post's facts. */
const { subjectPostAnonymous: _joinsPosts, ...notificationColumnsWithoutPost } = notificationColumns;

/* Identity is resolved when the notification is READ, not when it is written */

/**
 * Anonymity is a property of the post, asked at read time.
 *
 * A post can become anonymous AFTER the notifications about it were written:
 * `POST /theta/posts/:id/set-anonymous` gives the author five minutes to
 * change their mind, and a mention notification is delivered in milliseconds.
 * So a notification that copied the author's identity in at write time named
 * the real author on a post the platform now shows as "Anonym" — actor_id
 * pointed at them (the bell joins `users` on it and renders the display name
 * AND the avatar), and the payload spelled the name out a second time (F-4).
 *
 * There is one source of truth for "is this author hidden" —
 * `posts.is_anonymous` — and every reader gets the CURRENT answer. It also
 * self-heals: a row written before this rule existed is resolved correctly the
 * next time it is read.
 *
 * IT IS APPLIED IN THE REPOSITORY, not by the callers, for the same reason
 * every other rule in this layer is: three read paths lead to a user's eyes —
 * the bell, the push job and the email bundle — and a rule three callers have
 * to remember is a rule that will be forgotten by the fourth.
 *
 * WHICH TYPES: see POST_AUTHOR_IDENTITY_TYPE_IDS. A reaction names the
 * reactor, not the post's author, and must NOT be scrubbed.
 */
function identityIsHidden(row: {
  notificationType: number;
  postId: number | null;
  subjectPostAnonymous: boolean | null;
  data?: Record<string, unknown>;
  sharedByHand?: boolean;
}): boolean {
  if (!POST_AUTHOR_IDENTITY_TYPE_IDS.has(row.notificationType)) return false;
  /**
   * A CARD SHARED BY HAND (OSO-1634) names its sharer, not the post's author:
   * "Rie delte et opslag". `shared` is only ever written with a sharer who is
   * not the anonymous author (drizzle/0162 stores no sharer then, and the
   * push falls back to the author's own, anonymised). That leans on
   * `posts.is_anonymous` never changing after the post is made: should it
   * ever, the sharer may be the author and this must check.
   */
  if (
    row.notificationType === NOTIFICATION_TYPES.postCreated &&
    (row.sharedByHand === true || row.data?.["shared"] === true)
  ) {
    return false;
  }
  if (row.postId == null) return false;
  /**
   * FAILS CLOSED. `posts.is_anonymous` is NOT NULL and the notification's
   * `post_id` is a foreign key with ON DELETE CASCADE, so the row is always
   * there — a null here means the LEFT JOIN found nothing, which under RLS
   * means the READER may no longer see the post (they left the group). We
   * cannot check the anonymity, so we do not vouch for the name: showing
   * "Anonym" to somebody who has lost access is a cosmetic loss, showing the
   * author of a post that may since have been anonymised is the bug.
   */
  return row.subjectPostAnonymous !== false;
}

/** The `data` payload with every trace of the author replaced. */
function anonymiseData(
  data: Record<string, unknown>,
): Record<string, unknown> {
  return { ...data, display_name: ANONYMOUS_DISPLAY_NAME };
}

/**
 * One row, with the author's identity removed if the post is anonymous now.
 *
 * `actorId` goes to null as well as the join columns: it is the key the bell
 * renders the avatar from, and leaving it while blanking the name would put
 * the author's face on an anonymous post.
 */
function resolveIdentity(
  row: NotificationRow & { subjectPostAnonymous: boolean | null },
): NotificationRow {
  const { subjectPostAnonymous, ...rest } = row;
  if (!identityIsHidden(row)) return rest;
  return {
    ...rest,
    actorId: null,
    actorName: null,
    actorAvatarUploadId: null,
    data: anonymiseData(rest.data),
  };
}

const preferenceColumns = {
  userId: notificationPreferences.userId,
  pushActivity: notificationPreferences.pushActivity,
  pushReactions: notificationPreferences.pushReactions,
  pushMentions: notificationPreferences.pushMentions,
  pushGroups: notificationPreferences.pushGroups,
  pushEvents: notificationPreferences.pushEvents,
  pushModeration: notificationPreferences.pushModeration,
  pushMessages: notificationPreferences.pushMessages,
  pushPosts: notificationPreferences.pushPosts,
  pushInvites: notificationPreferences.pushInvites,
  pushThetaNews: sql<boolean>`COALESCE(${notificationPreferences.pushThetaNews}, true)`,
  inAppActivity: notificationPreferences.inAppActivity,
  inAppReactions: notificationPreferences.inAppReactions,
  inAppMentions: notificationPreferences.inAppMentions,
  inAppGroups: notificationPreferences.inAppGroups,
  inAppEvents: notificationPreferences.inAppEvents,
  inAppModeration: notificationPreferences.inAppModeration,
  inAppPosts: notificationPreferences.inAppPosts,
  inAppInvites: notificationPreferences.inAppInvites,
  emailActivity: notificationPreferences.emailActivity,
  emailReactions: notificationPreferences.emailReactions,
  emailMentions: notificationPreferences.emailMentions,
  emailGroups: notificationPreferences.emailGroups,
  emailEvents: notificationPreferences.emailEvents,
  emailModeration: notificationPreferences.emailModeration,
  emailMessages: notificationPreferences.emailMessages,
  emailPosts: notificationPreferences.emailPosts,
  emailInvites: notificationPreferences.emailInvites,
  emailNews: sql<boolean>`${notificationPreferences.newsEmailOptInAt} IS NOT NULL`,
  dailyDigest: notificationPreferences.dailyDigest,
  digestHour: notificationPreferences.digestHour,
  lastDigestAt: notificationPreferences.lastDigestAt,
  quietHoursStart: notificationPreferences.quietHoursStart,
  quietHoursEnd: notificationPreferences.quietHoursEnd,
  timezone: notificationPreferences.timezone,
  staffReports: notificationPreferences.staffReports,
};

// The bell

/**
 * `GET /theta/notifications`. The viewer's own, newest first, bell types only.
 *
 * The 60-row cap is the old controller's (`.limit(60)`) and it is a real
 * constraint of the contract: the frontend does no paging here, computes its
 * unread badge from `notifications.filter(n => !n.read).length`, and polls
 * this endpoint every five seconds while the tab is visible.
 */
/**
 * ⚠ Test-only, and NOT a live reader — do not wire a new surface to this.
 *
 * Its production consumer was `aggregateBellItems`, which went with the
 * legacy bell in cc6a7bf. The live read is `notificationCollapsedPage`
 * (below), which is cursor-paged; this one is an UNCURSORED sixty-row scan,
 * and a reader who trusts an exported repository function to be current could
 * reintroduce that on a surface polled every few seconds.
 *
 * It survives for exactly one caller: the at-rest anonymity regression in
 * test/notification-producers.test.ts, which needs the RAW per-viewer rows to
 * assert that a resolved notification carries no trace of an author who has
 * since anonymised. The collapsed reader cannot express that assertion.
 * If that test is ever rewritten against the live reader, delete this.
 */
export async function listBellNotifications(
  ctx: DataContext,
  opts: { types: number[]; limit: number },
): Promise<NotificationRow[]> {
  const viewerId = ctx.viewer.id;
  if (viewerId == null) return [];

  const rows = await ctx.tx
    .select(notificationColumns)
    .from(notifications)
    .leftJoin(users, eq(users.id, notifications.actorId))
    // One primary-key lookup per row, for the anonymity re-check above. The
    // bell is polled every five seconds, so this join is on the hot path — it
    // is 60 index probes into a table the same request has already touched,
    // which is the price of not shipping a name the post no longer carries.
    .leftJoin(posts, eq(posts.id, notifications.postId))
    .where(
      and(
        eq(notifications.userId, viewerId),
        inArray(notifications.notificationType, opts.types),
        eq(notifications.inBell, true),
      ),
    )
    .orderBy(desc(notifications.createdAt), desc(notifications.id))
    .limit(opts.limit);

  return openDmExcerpts(
    ctx,
    rows.map((row) => resolveIdentity(row as NotificationRow & { subjectPostAnonymous: boolean | null })),
    (row) => row.id,
    "drop",
  );
}


/**
 * The bell, collapsed in SQL and paged honestly — spec §2.12 #114 / D4.
 *
 * `listBellNotifications` above is the LEGACY read and stays exactly as it is
 * until §4.1 Step 4 deletes `/theta/*`: sixty rows, no cursor, and the
 * collapsing done afterwards in memory by `aggregateBellItems`.
 *
 * That shape cannot be paged. The collapse key groups rows that are not
 * adjacent in time — ten replies to one post can be spread across a week — so
 * a page boundary drawn over the RAW rows falls INSIDE collapsed groups, and
 * then `page.limit`, `page.hasMore` and `page.nextCursor` all describe a
 * document nobody receives. A client asking for 20 rows would get anywhere
 * between 1 and 20 and have no way to know which. D4 calls that dishonest and
 * it is the concrete reason the collapse moves into the database here.
 *
 * Dropping the collapse instead was the other option, and it is a product
 * REGRESSION: the avatar stack, `otherActors`, `uniqueActorCount` and the
 * Danish "Ada, Bo og 3 andre" all exist because ten reactions to one post is
 * one line in a bell, not ten. OSO-382 is the bug the reaction-specific half
 * of the key exists to prevent (reactions to three different comments
 * collapsing into a single row that showed only the newest).
 *
 * THE KEY, and it is `bell.ts#groupKey` moved into SQL rather than restated:
 *
 *     by_root     = root_post_id IS NOT NULL AND type IN (GROUPABLE)
 *     by_event    = data.event_id IS NOT NULL AND type IN (BY_EVENT)   -- OSO-991
 *     key         = by_root  ? (root_post_id, type, type IN (BY_POST) ? post_id : NULL)
 *                 : by_event ? (type, data.event_id)
 *                 :            (id)            -- its own group of one
 *
 * The GROUP BY expresses that as five expressions whose FIRST component is the
 * row's own id for an uncollapsible row and NULL for a collapsible one, so the
 * two families can never collide.
 *
 * THE KEYSET IS `(max(created_at), primaryId)` DESC, where `primaryId` is the
 * NEWEST member — the same row `aggregateBellItems` promotes to be the group's
 * representative, chosen by the same `(created_at DESC, id DESC)` ordering. It
 * is not `max(id)`: for a group whose newest row is not its highest id (the
 * ETL copies ids and created_at independently) those differ, and an ORDER BY
 * that disagrees with its own tiebreak is a pager that repeats or skips rows.
 *
 * `max(created_at)::text` — NOT the `timestamptz` — because `src/http/cursor.ts`
 * documents the bug at length: a `Date` is milliseconds, the column is
 * microseconds, and truncating the bound drops every row that shares a
 * millisecond with the page boundary. Postgres renders the full precision; the
 * string travels through the cursor blob unchanged and goes back in as
 * `::timestamptz`.
 *
 * What paging over an aggregate still cannot promise: a group's position is
 * its NEWEST member, so a notification arriving mid-scroll moves its whole
 * group to the top and a reader who has already passed it may see it twice.
 * That is the same property `bumpedAt` gives the feed, it is inherent to
 * keyset paging over a mutable sort key, and it is the honest trade against
 * an offset that silently drops rows instead.
 */

/**
 * How many member ids one collapsed row carries.
 *
 * `groupedIds` is what a client hands back to `POST /notifications/read`, so
 * the cap here and `MAX_MARK_READ_IDS` on that body are deliberately the SAME
 * number, and neither moves without the other: a row up to the cap is cleared
 * in exactly one request.
 *
 * A BIGGER ROW IS NOT CLEARABLE FROM THE ROW AT ALL, and that is accepted
 * rather than fixed (OSO-536): these are the NEWEST 104 members, read or
 * not, so asking again sends the same 104 back. What is left over is
 * cleared by `{all: true}` — the list's "marker alle som læst". Resolving the
 * whole collapse key here instead would make this an operation bounded by a
 * query, which §1.8 refuses. It takes one (root post, type) gathering more
 * than 104 notifications for one member to reach — rare, but a popular post
 * does it (a hundred reactions after the signup flood, December 2026).
 *
 * The aggregates it does NOT bound — `notificationCount`, `unreadCount` and
 * `allRead` — are computed over every member, and that is what lets a client
 * see the row was not cleared: `unreadCount` still exceeds the ids it sent, so
 * the row keeps its unread marker (`setUnreadCount`,
 * next-app/lib/hooks/useNotifications.ts) instead of going quiet — and the
 * badge, which counts such a row as one (`unreadNotificationCount`), keeps
 * counting it. The number and the mark say the same thing about the same row.
 */
/*
 * 104 rather than 100 is history (#229, briefly a "mere end 100" sentence);
 * nothing depends on the exact number but `MAX_MARK_READ_IDS` equalling it.
 * A row past it is still COUNTED exactly: see `exactPersonCounts`.
 */
export const NOTIFICATION_GROUP_MEMBER_LIMIT = 104;

export interface NotificationGroupRow {
  /** The newest member: the row whose text, link and actor the group renders. */
  primaryId: number;
  /** Newest first, capped at NOTIFICATION_GROUP_MEMBER_LIMIT. */
  memberIds: number[];
  /** Every member, uncapped. */
  notificationCount: number;
  /**
   * The UNREAD members of this row, uncapped.
   *
   * NOT A CONTRIBUTION TO THE BADGE ANY MORE (OSO-586): a row with unread
   * members contributes ONE, whether it holds two or two hundred, because
   * `unreadNotificationCount` counts rows now. What this number is still for
   * is the read-state bookkeeping the client cannot do without — it is how a
   * partly-cleared row knows it is still unread (`setUnreadCount`,
   * next-app/lib/hooks/useNotifications.ts), and `> 0` is exactly `!allRead`.
   *
   * `notificationCount` is every member, read or not — the number a reader of
   * the list wants ("ten replies to this post").
   *
   * Under `?unreadOnly=true` the two are equal by construction, because the
   * filter runs before the grouping.
   */
  unreadCount: number;
  /** True only when EVERY member is read — an unread row must not look read. */
  allRead: boolean;
  /** `max(created_at)` at the column's own precision. The cursor key. */
  maxCreatedAt: string;
  /**
   * The row's distinct PEOPLE, primary included, counted over EVERY member —
   * set only when the row has more members than `memberIds` carries. Below
   * the cap the serializer's fold over `memberIds` is already exact, and the
   * page does not pay for this. See `exactPersonCounts`.
   */
  personCount?: number;
}

export interface NotificationPage {
  rows: NotificationGroupRow[];
  hasMore: boolean;
  last: CursorPosition | null;
}

// The GROUPABLE sets of ./types.ts as arrays, bound as one parameter each
// (`= ANY(...)`). An empty set would match nothing (`= ANY('{}')` is false),
// so an empty classification list degrades to "nothing collapses", the safe
// direction.
const GROUPABLE_LIST = [...GROUPABLE_TYPE_IDS];
const GROUPABLE_BY_POST_LIST = [...GROUPABLE_BY_POST_TYPE_IDS];
const GROUPABLE_BY_EVENT_LIST = [...GROUPABLE_BY_EVENT_TYPE_IDS];
const GROUPABLE_BY_TYPE_LIST = [...GROUPABLE_BY_TYPE_TYPE_IDS];
const GROUPABLE_BY_GROUP_LIST = [...GROUPABLE_BY_GROUP_TYPE_IDS];

/**
 * THE COLLAPSE KEY — WHAT MAKES TWO NOTIFICATIONS ONE ROW, IN ONE PLACE
 *
 * Two readers group by this and they must group by exactly the same thing:
 * `notificationCollapsedPage`, which builds the list, and
 * `unreadNotificationCount`, which counts the badge. The badge is a count of
 * ROWS the list would show, so the day these two expressions differ is the day
 * the bell says three and shows two — the bug the number was changed to fix.
 * Hence one function and no second copy of the five `CASE`s — and no
 * parameters: both read the same GROUPABLE sets from ./types.ts.
 *
 * The first component is the row's OWN id for an uncollapsible row and NULL
 * for a collapsible one, so the two families can never collide; the other
 * five are the group identity (root post, type, the specific post for
 * reactions, the event for an event's sign-ups, and for the by-type rows the
 * read state). See the header above `NOTIFICATION_GROUP_MEMBER_LIMIT`.
 *
 * WHY READ IS IN THE KEY FOR THE BY-TYPE ROWS (OSO-1271): their type is
 * their whole identity, so without it every signup the member ever had is one
 * row, and one new signup after old read ones would read "Ny, Gammel og 1
 * anden …" and link to /inviter, not to the newcomer. Unread ones form one
 * row, read ones another. `read` is still the row's own column, so the rule
 * below holds. Contact requests are grouped by type too (OSO-2339, R17), and
 * for them read is what makes an ANSWERED request leave the waiting row
 * (`markContactRequestNotificationsRead`): "og 4 andre" becomes "og 3 andre",
 * and the last one left is a single request again.
 *
 * IT IS A KEY OVER ROWS, NOT OVER THE SET, which is why the badge may filter
 * `read = false` BEFORE grouping and still get the same groups: every
 * component is derived from the row alone, so dropping rows can empty a group
 * but can never merge or split one.
 */
function collapseKey(q: Sql) {
  const byRoot = q`(n.root_post_id IS NOT NULL AND n.notification_type = ANY(${GROUPABLE_LIST}))`;
  const byPost = q`(n.notification_type = ANY(${GROUPABLE_BY_POST_LIST}))`;
  // OSO-991: an event's sign-ups have no root post; their event is in `data`.
  const byEvent = q`(n.data->>'event_id' IS NOT NULL AND n.notification_type = ANY(${GROUPABLE_BY_EVENT_LIST}))`;
  // OSO-1271: invite signups have neither; the type alone is the identity.
  const byType = q`(n.notification_type = ANY(${GROUPABLE_BY_TYPE_LIST}))`;
  // OSO-1495: joins through sub-groups, one row per parent group.
  const byGroup = q`(n.group_id IS NOT NULL AND n.notification_type = ANY(${GROUPABLE_BY_GROUP_LIST}))`;
  const collapsible = q`(${byRoot} OR ${byEvent} OR ${byType} OR ${byGroup})`;
  return q`
        CASE WHEN ${collapsible} THEN NULL ELSE n.id END,
        CASE WHEN ${byRoot} THEN n.root_post_id END,
        CASE WHEN ${collapsible} THEN n.notification_type END,
        CASE WHEN ${byRoot} AND ${byPost} THEN n.post_id END,
        CASE WHEN ${byEvent} THEN n.data->>'event_id' END,
        CASE WHEN ${byType} THEN n.read END,
        CASE WHEN ${byGroup} THEN n.group_id END,
        CASE WHEN ${byGroup} THEN n.read END`;
}

/**
 * One page of the bell, collapsed, newest first.
 *
 * `unreadOnly` filters BEFORE the grouping, which is the only coherent place
 * for it: a collapsed row's members would otherwise be a mix of read and
 * unread and `groupedIds` would name rows the filter said to leave out. The
 * consequence is stated rather than hidden — under `?unreadOnly=true` a
 * collapsed row's `notificationCount` counts its UNREAD members only, and the
 * same row read without the filter can report a larger number.
 */
export async function notificationCollapsedPage(
  ctx: DataContext,
  opts: {
    types: readonly number[];
    unreadOnly: boolean;
    limit: number;
    after: CursorPosition | null;
  },
): Promise<NotificationPage> {
  const viewerId = ctx.viewer.id;
  if (viewerId == null || opts.types.length === 0) {
    return { rows: [], hasMore: false, last: null };
  }

  const fetch = opts.limit + 1;

  // RAW postgres.js, NOT DRIZZLE: the bell polls this, and building it with
  // Drizzle's `sql` (the collapse key is 40-odd fragments) cost more Node CPU
  // than Postgres spent running it: 339 µs of Node CPU per call through
  // Drizzle, 118 µs raw (perf review, 2026-12-03). Same transaction, viewer
  // and RLS as every other read here: see `txSql`. test/hot-statements-raw.test.ts keeps the Drizzle version
  // and holds this one to it row for row; change both together.
  const q = txSql(ctx);
  const raw = await q`
    SELECT g.primary_id, g.member_ids, g.notification_count, g.unread_count,
           g.all_read, g.max_created_at_text
    FROM (
      SELECT
        max(n.created_at)                                            AS max_created_at,
        max(n.created_at)::text                                      AS max_created_at_text,
        (array_agg(n.id ORDER BY n.created_at DESC, n.id DESC))[1]   AS primary_id,
        (array_agg(n.id ORDER BY n.created_at DESC, n.id DESC))[1:${NOTIFICATION_GROUP_MEMBER_LIMIT}]
                                                                     AS member_ids,
        count(*)::int                                                AS notification_count,
        count(*) FILTER (WHERE NOT n.read)::int                      AS unread_count,
        bool_and(n.read)                                             AS all_read
      FROM notifications n
      WHERE n.user_id = ${viewerId}
        AND n.notification_type = ANY(${[...opts.types]})
        AND n.in_bell
        ${opts.unreadOnly ? q`AND n.read = false` : q``}
      GROUP BY ${collapseKey(q)}
    ) g
    ${
      opts.after
        ? q`WHERE (g.max_created_at, g.primary_id) < (${opts.after.key}::timestamptz, ${opts.after.id})`
        : q``
    }
    ORDER BY g.max_created_at DESC, g.primary_id DESC
    LIMIT ${fetch}
  `;

  const all = (raw as unknown as Record<string, unknown>[]).map(
    (row): NotificationGroupRow => ({
      primaryId: Number(row["primary_id"]),
      memberIds: ((row["member_ids"] as unknown[]) ?? []).map(Number),
      notificationCount: Number(row["notification_count"]),
      unreadCount: Number(row["unread_count"]),
      allRead: row["all_read"] === true,
      // A raw statement: postgres.js hands back exactly the text
      // Postgres rendered, which is the point — see the header.
      maxCreatedAt: String(row["max_created_at_text"]),
    }),
  );

  const hasMore = all.length > opts.limit;
  const rows = hasMore ? all.slice(0, opts.limit) : all;
  const tail = rows.at(-1);

  const truncated = rows.filter((r) => r.notificationCount > r.memberIds.length);
  if (truncated.length > 0) {
    const counts = await exactPersonCounts(ctx, {
      types: opts.types,
      unreadOnly: opts.unreadOnly,
      primaryIds: truncated.map((r) => r.primaryId),
    });
    for (const row of truncated) {
      const count = counts.get(row.primaryId);
      if (count !== undefined) row.personCount = count;
    }
  }

  return {
    rows,
    hasMore,
    last: tail
      ? { unpinned: true, key: timestampKey(tail.maxCreatedAt), id: tail.primaryId }
      : null,
  };
}

/**
 * HOW MANY PEOPLE A COLLAPSED ROW STANDS FOR, over every member — for the rows
 * too big for `memberIds` to carry (more than `NOTIFICATION_GROUP_MEMBER_LIMIT`).
 *
 * The serializer counts people by folding the actors of `memberIds`
 * (`foldActors`), which is exact up to the cap and an undercount past it: a
 * post with 350 reactions read "Christine, Eva, Winnie og 97 andre". This is
 * the same count over the whole row, run only for those rows, so the bell's
 * every-five-seconds page query and every ordinary row are untouched.
 *
 * THE SAME ROW, BY CONSTRUCTION. Members are matched on `collapseKey` itself —
 * the expression the page groups by — with the page's own filters, not on a
 * restatement of it that could drift.
 *
 * THE SAME PEOPLE AS `foldActors`. A member whose identity is hidden counts as
 * one person of its own and is never de-duplicated against a named actor —
 * otherwise "og 3 andre" against "og 4 andre" would tell the reader whether
 * the anonymous author also commented under their name. A member with no actor
 * (a system row) is one person too. The `hidden` expression below is
 * `identityIsHidden` in SQL and MUST KEEP MATCHING IT: post-author types only,
 * not a card shared by hand, and failing closed when the reader can no longer
 * see the post (`p.is_anonymous` NULL under RLS).
 *
 * Returns primary id → people, primary included.
 */
export async function exactPersonCounts(
  ctx: DataContext,
  opts: { types: readonly number[]; unreadOnly: boolean; primaryIds: readonly number[] },
): Promise<Map<number, number>> {
  const viewerId = ctx.viewer.id;
  const out = new Map<number, number>();
  if (viewerId == null || opts.primaryIds.length === 0 || opts.types.length === 0) return out;

  const q = txSql(ctx);
  const raw = await q`
    WITH keyed AS (
      SELECT n.id, n.actor_id, n.notification_type, n.post_id, n.data,
             ROW(${collapseKey(q)}) AS k
        FROM notifications n
       WHERE n.user_id = ${viewerId}
         AND n.notification_type = ANY(${[...opts.types]})
         AND n.in_bell
         ${opts.unreadOnly ? q`AND n.read = false` : q``}
    ), targets AS (
      SELECT id, k FROM keyed WHERE id = ANY(${[...opts.primaryIds]})
    ), members AS (
      SELECT t.id AS primary_id, m.actor_id, m.post_id, m.notification_type, m.data
        FROM targets t
        JOIN keyed m ON m.k IS NOT DISTINCT FROM t.k
    ), judged AS (
      SELECT m.primary_id, m.actor_id,
             (m.notification_type = ANY(${[...POST_AUTHOR_IDENTITY_TYPE_IDS]})
               AND NOT (m.notification_type = ${NOTIFICATION_TYPES.postCreated}
                        AND coalesce((m.data->>'shared')::boolean, false))
               AND m.post_id IS NOT NULL
               AND p.is_anonymous IS DISTINCT FROM false) AS hidden
        FROM members m
        LEFT JOIN posts p ON p.id = m.post_id
    )
    SELECT primary_id,
           (count(DISTINCT actor_id) FILTER (WHERE NOT hidden AND actor_id IS NOT NULL)
            + count(*) FILTER (WHERE hidden OR actor_id IS NULL))::int AS people
      FROM judged
     GROUP BY primary_id
  `;
  for (const row of raw as unknown as Record<string, unknown>[]) {
    out.set(Number(row["primary_id"]), Number(row["people"]));
  }
  return out;
}

/**
 * The RAW rows behind a page of collapsed groups, with the anonymity re-check
 * applied to each one.
 *
 * IT MUST BE THE RAW ROWS AND NOT THE AGGREGATE, and that is the whole reason
 * this function exists rather than the page above returning everything it
 * needs. `resolveIdentity` asks the SPECIFIC post whether its author is hidden
 * NOW (F-4), and the members of one collapsed group point at DIFFERENT posts:
 * three replies in one thread are three posts, and one of them may have been
 * anonymised inside its five-minute window while the other two were not.
 * Resolving on the group would either name an author the platform is hiding or
 * blank two authors who never asked to be.
 *
 * The rule stays in the repository for the reason the file header gives: four
 * read paths now lead to a user's eyes (the bell, this, the push job and the
 * email bundle) and a rule four callers have to remember is a rule the fifth
 * will forget.
 *
 * `members`, from `notificationMemberActorsByIds` over (at least) the same ids,
 * spares this read its `posts` join: see there for what one costs. An id
 * missing from it is treated as a post the reader cannot see, which hides the
 * author.
 */
export async function notificationsByIds(
  ctx: DataContext,
  ids: readonly number[],
  members?: ReadonlyMap<number, NotificationMemberActor>,
): Promise<NotificationRow[]> {
  const viewerId = ctx.viewer.id;
  const unique = [...new Set(ids)].filter((id) => Number.isInteger(id) && id > 0);
  if (viewerId == null || unique.length === 0) return [];

  const mine = and(eq(notifications.userId, viewerId), inArray(notifications.id, unique));
  const rows = members
    ? (
        await ctx.tx
          .select(notificationColumnsWithoutPost)
          .from(notifications)
          .leftJoin(users, eq(users.id, notifications.actorId))
          .where(mine)
      ).map((row) => {
        const post = members.get(row.id)?.subjectPost;
        return {
          ...row,
          subjectPostAnonymous: post?.anonymous ?? null,
          ...(post ? { subjectEventId: post.eventId } : {}),
        };
      })
    : await ctx.tx
        .select(notificationColumns)
        .from(notifications)
        .leftJoin(users, eq(users.id, notifications.actorId))
        .leftJoin(posts, eq(posts.id, notifications.postId))
        .where(mine);

  return openDmExcerpts(
    ctx,
    rows.map((row) => resolveIdentity(row as NotificationRow & { subjectPostAnonymous: boolean | null })),
    (row) => row.id,
    "drop",
  );
}

export interface NotificationMemberActor {
  id: number;
  /**
   * After the anonymity re-check: `null` when the platform is hiding this
   * post's author right now, exactly as `notificationsByIds` would report it.
   */
  actorId: number | null;
  /** The comment this member is about — a grouped row links to all of them. */
  postId: number | null;
  /** A reply to one of the viewer's comments, not a comment on their post. */
  replyToComment: boolean;
  read: boolean;
  /** What `postId` says about itself; `null` when the viewer cannot read it. */
  subjectPost: {
    anonymous: boolean;
    /** The event whose discussion it is in. */
    eventId: number | null;
    /** Its reactions may be shown. Asked for `reactionsOf` only, else `false`. */
    reactionsReadable: boolean;
  } | null;
}

/**
 * THE ACTOR OF EACH MEMBER OF A COLLAPSED ROW — plus the two facts the row's
 * sentence and link need about every member (OSO-646): which comment, and
 * whether it answered the viewer's comment or their post.
 *
 * A page of the bell is at most `limit` collapsed rows, but each row names up
 * to `NOTIFICATION_GROUP_MEMBER_LIMIT` members — so `limit = 100` fans out to
 * ten thousand notifications. `notificationsByIds` would fetch all ten
 * thousand as FULL rows, joined to `users` and to `posts`, and hand them to a
 * serializer that reads exactly one field off the non-primary ones: who the
 * actor is, for the avatar stack and the person count. On a read whose own
 * response advertises `pollAfterMs: 5000`.
 *
 * This is that one field. A few scalars per member, one join (`posts`, for the
 * anonymity re-check, which cannot be skipped — see `resolveIdentity`) and no
 * `users` join at all, because the names are fetched in one batch afterwards
 * for the two actors a row actually renders.
 *
 * IT APPLIES THE SAME RULE AS `notificationsByIds` AND MUST KEEP DOING SO. If
 * these two ever disagree about whether an author is hidden, a collapsed row
 * counts a person its avatar stack refuses to show, or worse.
 *
 * THE PAGE'S ONE READ OF `posts`. Its RLS policy builds the list of every group
 * the viewer may read, once per mention of `posts` in a statement and however
 * few rows are asked for, so each extra read costs the polled bell that list
 * again. What the page needs from its posts is therefore answered here, for the
 * primaries too: anonymity, the event, and (for `reactionsOf`, the primaries)
 * whether the post's reactions may be shown, by the rule `visiblePost` in
 * `data/reactions.ts` applies.
 */
export async function notificationMemberActorsByIds(
  ctx: DataContext,
  ids: readonly number[],
  reactionsOf: readonly number[] = [],
): Promise<NotificationMemberActor[]> {
  const viewerId = ctx.viewer.id;
  const unique = [...new Set(ids)].filter((id) => Number.isInteger(id) && id > 0);
  if (viewerId == null || unique.length === 0) return [];

  const rows = await ctx.tx
    .select({
      id: notifications.id,
      actorId: notifications.actorId,
      notificationType: notifications.notificationType,
      postId: notifications.postId,
      replyToComment: sql<boolean>`coalesce((${notifications.data}->>'is_reply_to_comment')::boolean, false)`,
      read: notifications.read,
      subjectPostAnonymous: posts.isAnonymous,
      sharedByHand: sql<boolean>`coalesce((${notifications.data}->>'shared')::boolean, false)`,
      containerType: posts.containerType,
      containerId: posts.containerId,
      reactionsReadable: sql<boolean>`CASE
        WHEN "notifications"."notification_type" = ${NOTIFICATION_TYPES.reaction}
         AND "notifications"."id" = ANY(${sql.param([...reactionsOf])}::bigint[])
        THEN "posts"."deleted_at" IS NULL
         AND ${publishedRow(sql`"posts"."published_at"`, sql`"posts"."author_id"`, ctx.viewer)}
         AND ${postReadable(
           sql`"posts"."group_id"`,
           sql`"posts"."container_type"`,
           sql`"posts"."container_id"`,
           viewerId,
           sql`"posts"."id"`,
         )}
        ELSE false END`,
    })
    .from(notifications)
    .leftJoin(posts, eq(posts.id, notifications.postId))
    .where(
      and(eq(notifications.userId, viewerId), inArray(notifications.id, unique)),
    );

  return rows.map((row) => ({
    id: row.id,
    actorId: identityIsHidden(row) ? null : row.actorId,
    postId: row.postId,
    replyToComment: row.replyToComment === true,
    read: row.read,
    subjectPost:
      row.subjectPostAnonymous == null
        ? null
        : {
            anonymous: row.subjectPostAnonymous,
            eventId: row.containerType === "event" ? Number(row.containerId) : null,
            reactionsReadable: row.reactionsReadable === true,
          },
  }));
}

/**
 * WHICH OF THESE ROOT POSTS LIVE IN AN EVENT'S DISCUSSION, and which event.
 *
 * A post in an event has no group-post page: `/grupper/{g}/opslag/{id}`
 * answers "findes ikke" for it. Its page is `/begivenheder/{event}/opslag/
 * {id}`, and `notificationHref` can only build that with the event's id —
 * which `notify` stores as `data.event_id`, and the bell looks up here for
 * rows written before it did. A comment's container is its root's, so the
 * root answers for the whole thread.
 */
export async function eventIdsByRootPostIds(
  ctx: DataContext,
  rootPostIds: readonly number[],
): Promise<Map<number, number>> {
  const ids = [...new Set(rootPostIds)];
  if (ids.length === 0) return new Map();
  const rows = await ctx.tx
    .select({ id: posts.id, eventId: posts.containerId })
    .from(posts)
    .where(and(inArray(posts.id, ids), eq(posts.containerType, "event")));
  return new Map(rows.map((r) => [Number(r.id), Number(r.eventId)]));
}

/** OSO-1640: the viewer's own mute on a (root) post, switched on or off. Idempotent. */
export async function setPostMuted(ctx: DataContext, postId: number, muted: boolean): Promise<void> {
  const viewer = ctx.viewer.id;
  if (viewer == null) return;
  if (muted) {
    await ctx.tx.insert(postMutes).values({ postId, userId: viewer }).onConflictDoNothing();
  } else {
    await ctx.tx.delete(postMutes).where(and(eq(postMutes.postId, postId), eq(postMutes.userId, viewer)));
  }
}

/**
 * Everybody who muted any of `postIds`, as `"post:user"` keys: the
 * chokepoint's one read for a whole audience, as `eventMuteKeys` is for events.
 */
export async function postMuteKeys(ctx: DataContext, postIds: number[]): Promise<Set<string>> {
  if (postIds.length === 0) return new Set();
  const rows = await ctx.tx
    .select({ postId: postMutes.postId, userId: postMutes.userId })
    .from(postMutes)
    .where(inArray(postMutes.postId, [...new Set(postIds)]));
  return new Set(rows.map((r) => `${r.postId}:${r.userId}`));
}

/**
 * OSO-1640: a mark that moves whenever the viewer mutes or unmutes a post,
 * for the polled feeds' state tokens: every card renders
 * `notificationsMuted`, and a mute moves nothing on `posts`. The count sees
 * an unmute, the newest `created_at` a mute after one. Viewer-wide, so a mute
 * elsewhere re-sends a group's feed once; one index probe.
 */
export async function postMuteMark(ctx: DataContext): Promise<string> {
  const viewerId = ctx.viewer.id;
  if (viewerId == null) return "";
  const [row] = await ctx.tx
    .select({
      mark: sql<string>`count(*) || ':' || coalesce(max(${postMutes.createdAt})::text, '')`,
    })
    .from(postMutes)
    .where(eq(postMutes.userId, viewerId));
  return row?.mark ?? "";
}

/**
 * `GroupSummary` for the groups a page of notifications names, under the
 * EXISTENCE rule.
 *
 * Why the group is resolved live and not read out of `data.group_slug`:
 * `payload.ts#notificationUrl` builds its link from the slug that was written
 * into `data` at notification time, so renaming a group breaks every link in
 * every bell older than the rename — silently, because the URL still looks
 * like a URL. Asking the table gives the current answer.
 *
 * The cost is that the join is legitimately EMPTY for a group that has since
 * been deleted (since OSO-932 no live group is hidden by id), and the
 * serializer must degrade — `group: null` and an href
 * that goes to `/notifikationer` — rather than leak the name or 500. That is
 * the same trade `listGroupOverrides` already makes and for the same reason.
 *
 * `groupExists`, not `groupVisible`: a private group the viewer is not in is
 * still a group they may be told the name of (that is how they apply), and a
 * notification about it is one they were sent on purpose.
 */
export async function visibleGroupSummariesByIds(
  ctx: DataContext,
  ids: readonly number[],
): Promise<Map<number, { id: number; name: string; coverImageId: number | null }>> {
  const unique = [...new Set(ids)].filter((id) => Number.isInteger(id) && id > 0);
  if (unique.length === 0) return new Map();

  const rows = await ctx.tx
    .select({ id: groups.id, name: groups.name, coverImageId: groups.coverImageId })
    .from(groups)
    .where(
      and(
        inArray(groups.id, unique),
        isNull(groups.deletedAt),
        groupExists(groups.id, ctx.viewer.id),
      ),
    );

  return new Map(rows.map((row) => [row.id, row]));
}

/**
 * Everything unread, optionally scoped to a set of types.
 *
 * `POST /notifications/read {all: true}` passes `BELL_TYPE_IDS`, because the
 * screen that sends it lists bell types only and "mark all as read" must mean
 * the same set the badge counts (see `unreadNotificationCount`). The legacy
 * `PUT /notifications/mark-read` with an empty body passes nothing and keeps
 * meaning literally everything.
 *
 * RETURNS THE IDS, not a count. §2.12 #115/#116 answers per-item results, and
 * a count cannot be turned back into them. The legacy route reports whatever
 * this returns in a field its two callers document as ignored.
 */
export async function markAllNotificationsRead(
  ctx: DataContext,
  opts: { types?: readonly number[] } = {},
): Promise<number[]> {
  const viewerId = ctx.viewer.id;
  if (viewerId == null) return [];
  await lockActor(ctx, LockScope.notificationReads, viewerId);

  const updated = await ctx.tx
    .update(notifications)
    .set({ read: true })
    .where(
      and(
        eq(notifications.userId, viewerId),
        eq(notifications.read, false),
        ...(opts.types
          ? [inArray(notifications.notificationType, [...opts.types]), eq(notifications.inBell, true)]
          : []),
      ),
    )
    .returning({ id: notifications.id });

  return updated.map((row) => row.id);
}

/**
 * Mark many read, and tell the caller what happened to each — §1.8 / §2.12.
 *
 * The ONE bulk operation in the whole surface, and now the ONLY one: the
 * legacy `PUT /notifications/mark-read` took a single id and answered a count,
 * which cannot express the three outcomes `POST /notifications/read` has to
 * report per item:
 *
 *   marked        it was unread and is now read
 *   already_read  it was already read — a normal, frequent answer, because a
 *                 collapsed bell row is marked as a batch and the batches
 *                 overlap between polls
 *   not_found     no such row, or it belongs to somebody else
 *
 * TWO STATEMENTS, BOTH UNDER `user_id = viewer`, AND NEITHER IS AN ORACLE.
 * The UPDATE reports what it flipped; the SELECT reports which of the asked-for
 * ids are the VIEWER'S AT ALL. Subtracting gives `already_read`, and everything
 * in neither set is `not_found` — which is the same answer for "does not
 * exist" and "is not yours", so the endpoint cannot be walked to discover
 * whether an id exists (D7). The ownership SELECT never leaves this function;
 * only the three-way classification does.
 */
export async function markNotificationsRead(
  ctx: DataContext,
  ids: readonly number[],
): Promise<{ marked: number[]; known: number[] }> {
  const viewerId = ctx.viewer.id;
  const unique = [...new Set(ids)].filter((id) => Number.isInteger(id) && id > 0);
  if (viewerId == null || unique.length === 0) return { marked: [], known: [] };
  await lockActor(ctx, LockScope.notificationReads, viewerId);

  const known = await ctx.tx
    .select({ id: notifications.id })
    .from(notifications)
    .where(
      and(eq(notifications.userId, viewerId), inArray(notifications.id, unique)),
    );

  const updated = await ctx.tx
    .update(notifications)
    .set({ read: true })
    .where(
      and(
        eq(notifications.userId, viewerId),
        inArray(notifications.id, unique),
        eq(notifications.read, false),
      ),
    )
    .returning({ id: notifications.id });

  return { marked: updated.map((r) => r.id), known: known.map((r) => r.id) };
}

/**
 * AN ANSWERED CONTACT REQUEST IS A READ ONE (OSO-2340). Accepting or declining
 * the request from `fromUserId` — on Kontakter, a profile, the bell, or by
 * adding them back — reads the viewer's `contactRequest` rows from them, so
 * the bell does not keep counting a question already answered. Only the
 * viewer's own rows; read state is theirs alone, so it tells the sender
 * nothing.
 */
export async function markContactRequestNotificationsRead(
  ctx: DataContext,
  fromUserId: number,
): Promise<number[]> {
  const viewerId = ctx.viewer.id;
  if (viewerId == null) return [];
  await lockActor(ctx, LockScope.notificationReads, viewerId);
  const updated = await ctx.tx
    .update(notifications)
    .set({ read: true })
    .where(
      and(
        eq(notifications.userId, viewerId),
        eq(notifications.read, false),
        eq(notifications.notificationType, NOTIFICATION_TYPES.contactRequest),
        eq(notifications.actorId, fromUserId),
      ),
    )
    .returning({ id: notifications.id });
  return updated.map((row) => row.id);
}

/**
 * A CONTACT REQUEST THAT WENT TAKES ITS BELL ROW WITH IT (OSO-2339), read or
 * not, as a withdrawn ask to attend does (drizzle/0142): withdrawn by its
 * sender or by the 90-day expiry, it is no question any more. The rows are
 * the RECIPIENTS' and `notifications` is owner-only, so this runs on the
 * system context (`withdrawContactRequestNotifications`).
 *
 * The check is its own, like 0142's: only a row whose pair's request is
 * withdrawn goes (one request per directed pair), so a resend that made it
 * live again meanwhile keeps its row, and a cross pair the two lists happen to
 * name is touched only when it is withdrawn too. The recipients who lost an
 * UNREAD row, whose badge moved.
 */
export async function deleteWithdrawnContactRequestNotificationsForJob(
  ctx: DataContext,
  pairs: readonly { fromUserId: number; toUserId: number }[],
): Promise<number[]> {
  if (pairs.length === 0) return [];
  const rows = await ctx.tx
    .delete(notifications)
    .where(
      and(
        inArray(notifications.userId, [...new Set(pairs.map((p) => p.toUserId))]),
        inArray(notifications.actorId, [...new Set(pairs.map((p) => p.fromUserId))]),
        eq(notifications.notificationType, NOTIFICATION_TYPES.contactRequest),
        exists(
          ctx.tx
            .select({ one: sql`1` })
            .from(contactRequests)
            .where(
              and(
                eq(contactRequests.fromUserId, notifications.actorId),
                eq(contactRequests.toUserId, notifications.userId),
                isNotNull(contactRequests.withdrawnAt),
              ),
            ),
        ),
      ),
    )
    .returning({ userId: notifications.userId, read: notifications.read });
  return [...new Set(rows.filter((r) => !r.read).map((r) => r.userId))];
}

/**
 * A WAITING CONTACT REQUEST WITH NO BELL ROW (OSO-2339): the id of the
 * request from `fromUserId` to `toUserId` when it is live (not withdrawn, not
 * declined) and the recipient has no `contactRequest` row from the sender, or
 * null. A withdraw takes the row (above), so a resend within the 30 days that
 * pings nobody again leaves a live request with none; this finds it for
 * `retellContactRequestQuietly`. System context: the rows are the recipient's.
 *
 * The request row is locked (`FOR SHARE`) until the caller commits, so a
 * withdraw racing it either commits first, and this finds it withdrawn, or
 * waits, and its delete then takes the row written meanwhile.
 */
export async function liveContactRequestWithoutNotificationForJob(
  ctx: DataContext,
  pair: { fromUserId: number; toUserId: number },
): Promise<number | null> {
  const rows = await ctx.tx
    .select({ id: contactRequests.id })
    .from(contactRequests)
    .where(
      and(
        eq(contactRequests.fromUserId, pair.fromUserId),
        eq(contactRequests.toUserId, pair.toUserId),
        isNull(contactRequests.withdrawnAt),
        isNull(contactRequests.declinedAt),
        notExists(
          ctx.tx
            .select({ one: sql`1` })
            .from(notifications)
            .where(
              and(
                eq(notifications.userId, pair.toUserId),
                eq(notifications.actorId, pair.fromUserId),
                eq(notifications.notificationType, NOTIFICATION_TYPES.contactRequest),
              ),
            ),
        ),
      ),
    )
    .for("share");
  return rows[0]?.id ?? null;
}

/**
 * THE QUIET RESEND'S ROW READS AS THE FIRST NOTICE (OSO-2339): read, and
 * dated at request `requestId`'s `created_at` (when the recipient was told;
 * a resend inside the 30 days keeps it), so a withdraw-and-send loop neither
 * raises their badge nor lifts the row to the top of the bell. The date is
 * copied in SQL, not through a JS `Date`, which would drop its microseconds.
 * System context: the row is the recipient's.
 */
export async function backdateContactRequestNotificationForJob(
  ctx: DataContext,
  notificationId: number,
  requestId: number,
): Promise<void> {
  await ctx.tx
    .update(notifications)
    .set({
      read: true,
      createdAt: sql`(SELECT ${contactRequests.createdAt} FROM ${contactRequests} WHERE ${contactRequests.id} = ${requestId})`,
    })
    .where(and(eq(notifications.id, notificationId), eq(notifications.notificationType, NOTIFICATION_TYPES.contactRequest)));
}

/**
 * WHO MAY HOLD A CONTACT REQUEST ROW FROM `userId` (OSO-2339), read before
 * their account is deleted: everyone they sent a request to that is still on
 * record (waiting or declined) and everyone it made a contact of (an accepted
 * request leaves its read row). A withdrawn or expired one took its row
 * already. Both tables cascade with the account, so this is the only moment
 * to ask. System context: a staff deletion's viewer cannot read them.
 */
export async function contactRequestRecipientsForJob(ctx: DataContext, userId: number): Promise<number[]> {
  const rows = await ctx.tx.execute<{ id: string | number }>(sql`
    SELECT to_user_id AS id FROM contact_requests
     WHERE from_user_id = ${userId} AND withdrawn_at IS NULL
    UNION
    SELECT CASE WHEN user_a_id = ${userId} THEN user_b_id ELSE user_a_id END
      FROM contacts WHERE ${userId} IN (user_a_id, user_b_id)`);
  return [...rows].map((r) => Number(r.id));
}

/**
 * A DELETED ACCOUNT'S CONTACT REQUESTS LEAVE NO ROW (OSO-2339). Its rows'
 * `actor_id` went NULL with the account, so they would say "vil gerne være din
 * kontakt" forever, counted in the badge and linking to nobody, and neither a
 * withdraw nor the expiry can find them. Every `contactRequest` row of
 * `userIds` with no actor goes (any deleted account's: none means anything).
 * The recipients who lost an UNREAD row, whose badge moved.
 */
export async function deleteOrphanedContactRequestNotificationsForJob(
  ctx: DataContext,
  userIds: readonly number[],
): Promise<number[]> {
  if (userIds.length === 0) return [];
  const rows = await ctx.tx
    .delete(notifications)
    .where(
      and(
        inArray(notifications.userId, [...new Set(userIds)]),
        eq(notifications.notificationType, NOTIFICATION_TYPES.contactRequest),
        isNull(notifications.actorId),
      ),
    )
    .returning({ userId: notifications.userId, read: notifications.read });
  return [...new Set(rows.filter((r) => !r.read).map((r) => r.userId))];
}

/**
 * OPENING A POST READS EVERYTHING ABOUT IT — OSO-1051.
 *
 * A post: every unread row whose root post it is, whatever its type, so "3
 * reaktioner" and "2 kommentarer" clear together. An event: the rows about the
 * event itself (`data.event_id`, no root post) — its discussion posts are read
 * by opening them, since the event page shows only their cards.
 *
 * Moderation notices are left alone (`MODERATION_TYPE_IDS`). Every other type
 * is cleared, bell or not: reading only discharges state, and a read row is an
 * e-mail that no longer goes out. The post leg rides
 * `notifications_group_key_idx` (user, root post, type); the event leg the
 * viewer's unread partial index.
 */
export async function markThreadNotificationsRead(
  ctx: DataContext,
  target: { postId: number } | { eventId: number },
): Promise<number[]> {
  const viewerId = ctx.viewer.id;
  if (viewerId == null) return [];
  // Serialised with the bell's own mark-read calls: THETA-APP-6Y/7G (LockScope).
  await lockActor(ctx, LockScope.notificationReads, viewerId);

  const about =
    "postId" in target
      ? eq(notifications.rootPostId, target.postId)
      : and(
          isNull(notifications.rootPostId),
          sql`${notifications.data}->>'event_id' = ${String(target.eventId)}`,
        );
  const updated = await ctx.tx
    .update(notifications)
    .set({ read: true })
    .where(
      and(
        eq(notifications.userId, viewerId),
        eq(notifications.read, false),
        notInArray(notifications.notificationType, [...MODERATION_TYPE_IDS]),
        about,
      ),
    )
    .returning({ id: notifications.id });

  return updated.map((row) => row.id);
}

/**
 * Put them back — OSO-519, the inverse of `markNotificationsRead`.
 *
 * "Is it possible to mark a notification as unread?" A bell row is dismissed
 * by being looked at, so the one thing a member could not do was keep
 * something they had already glanced at.
 *
 * THE UNIT IS THE COLLAPSED ROW, BECAUSE THAT IS ALREADY THE UNIT OF READING.
 * `GET /notifications` returns rows collapsed by (root post, type), the client
 * sends `groupedIds` to mark one read, and this takes the same list back the
 * other way. Un-reading the PRIMARY member alone was the alternative and it is
 * worse in both directions: the row would come back showing one unread of ten
 * while the other nine stayed read forever, and read → unread → read would not
 * return to the state it started in.
 *
 * BELL TYPES ONLY, WHICH `markNotificationsRead` DELIBERATELY IS NOT.
 * Marking read can only ever discharge state, so letting it name a
 * `directMessage` (1016) costs nothing. This direction CREATES unread state,
 * and a 1016 made unread is a conversation the recipient has already read in
 * the app whose delayed e-mail is armed again — which is the whole of OSO-444
 * running backwards. An id outside `BELL_TYPE_IDS` is therefore in neither
 * returned set, so the route answers `not_found`: D7's single answer for "no
 * such row" and "not yours" already covers "not a row this surface lists", and
 * a fourth status would say more about the viewer's rows than the endpoint is
 * allowed to.
 *
 * The two statements mirror the read path exactly — the UPDATE reports what it
 * flipped, the SELECT reports which asked-for ids are the viewer's bell rows at
 * all, and subtracting gives `already_unread`.
 */
export async function markNotificationsUnread(
  ctx: DataContext,
  ids: readonly number[],
): Promise<{ marked: number[]; known: number[] }> {
  const viewerId = ctx.viewer.id;
  const unique = [...new Set(ids)].filter((id) => Number.isInteger(id) && id > 0);
  if (viewerId == null || unique.length === 0) return { marked: [], known: [] };

  const bellRow = and(
    eq(notifications.userId, viewerId),
    inArray(notifications.id, unique),
    inArray(notifications.notificationType, [...BELL_TYPE_IDS]),
    eq(notifications.inBell, true),
  );

  const known = await ctx.tx
    .select({ id: notifications.id })
    .from(notifications)
    .where(bellRow);

  const updated = await ctx.tx
    .update(notifications)
    .set({ read: false })
    .where(and(bellRow, eq(notifications.read, true)))
    .returning({ id: notifications.id });

  return { marked: updated.map((r) => r.id), known: known.map((r) => r.id) };
}

/**
 * Gone — OSO-822, the app's long-press "Slet notifikation".
 *
 * The collapsed row is the unit again, so this takes its `groupedIds`. Bell
 * types only, like `markNotificationsUnread`: an id the bell does not list is
 * not this surface's to remove, and answers `not_found`. A queued e-mail for a
 * deleted row goes with it (`pending_notification_emails` cascades). RLS
 * already limits DELETE to the viewer's rows; the `user_id` predicate says so
 * in the query too.
 */
export async function deleteNotifications(ctx: DataContext, ids: readonly number[]): Promise<number[]> {
  const viewerId = ctx.viewer.id;
  const unique = [...new Set(ids)].filter((id) => Number.isInteger(id) && id > 0);
  if (viewerId == null || unique.length === 0) return [];
  const deleted = await ctx.tx
    .delete(notifications)
    .where(
      and(
        eq(notifications.userId, viewerId),
        inArray(notifications.id, unique),
        inArray(notifications.notificationType, [...BELL_TYPE_IDS]),
        eq(notifications.inBell, true),
      ),
    )
    .returning({ id: notifications.id });
  return deleted.map((r) => r.id);
}

/**
 * The unread badge, for the OS badge count and for `GET /me`.
 *
 * IT COUNTS ROWS OF THE LIST, NOT RAW NOTIFICATIONS (OSO-586). The bell is
 * COLLAPSED — three people commenting on one post are one row — so counting
 * raw `notifications` put a 3 on a bell that opened onto a single line, and
 * the member counting what they could see concluded the badge was broken. It
 * was not: it was answering a different question from the one the list
 * answers. Now both answer "how many things are there to look at", by grouping
 * on the SAME `collapseKey`, and `?unreadOnly=true` returns exactly this many
 * rows.
 *
 * WHY THE FILTER MAY RUN BEFORE THE GROUPING. `read = false` first, then
 * group: the key is derived per row, so this is the set of groups holding at
 * least one unread member — which is exactly the set of rows the list draws an
 * unread mark on. A row mixing read and unread members counts once, and keeps
 * counting until its last member is read (OSO-536: a row bigger than
 * `NOTIFICATION_GROUP_MEMBER_LIMIT` that one request could only partly clear
 * therefore stays at 1, where it agrees with the mark still on the row).
 *
 * `types` IS NOT OPTIONAL DECORATION. Without it this counts EVERY unread row
 * — including `directMessage` (1016), which has its own inbox and its own
 * badge.
 * `GET /notifications` lists BELL types only, so an unscoped count is a badge
 * the notifications screen can never clear: the user reads everything the bell
 * can show them and the number stays at three.
 *
 * The frontend hid that until now by recomputing the badge from the 60-row
 * bell payload it was already polling. Paging killed that trick (§2.12 #114),
 * so the SCOPE has to be right on the server, and `POST /notifications/read
 * {all: true}` has to use the SAME set or the two disagree in the other
 * direction.
 *
 * SO THE DEFAULT IS THE BELL, NOT EVERYTHING. This used to be optional with
 * an unscoped default, on the reasoning that the scope is the caller's
 * decision — and the result was that the one caller that never got updated
 * (`buildMe`, and it is the only user-VISIBLE one) shipped the badge nobody
 * can discharge: a `directMessage` counted in the bell badge, absent from
 * `GET /notifications`, and deliberately untouched by `{all: true}`, so the
 * number sits at 1 with nothing on the notifications screen to clear it — and
 * the same DM is already counted in `unreadConversationCount`. A default that
 * is wrong for every caller is not a neutral default.
 *
 * `types: null` still asks for literally every unread row — collapsed the same
 * way. Nothing does today; it exists so that asking for it has to be written
 * down.
 *
 * THE GROUPING IS NOT A PARAMETER, and the type list is. Which types belong
 * in a badge is a policy the caller owns and has got wrong before; WHICH ROWS
 * ARE ONE ROW is not a policy at all — it is the list's own behaviour, and a
 * caller allowed to pass its own answer to that could only ever disagree with
 * the screen. So it is read from the same constants the route hands
 * `notificationCollapsedPage`, and there is no knob to turn.
 */
export async function unreadNotificationCount(
  ctx: DataContext,
  userId: number,
  opts: { types?: readonly number[] | null } = {},
): Promise<number> {
  const types = opts.types === undefined ? BELL_TYPE_IDS : opts.types;
  if (types !== null && types.length === 0) return 0;

  // RAW postgres.js, NOT DRIZZLE: every `/me` poll runs this, and building
  // it with Drizzle's `sql` cost more Node CPU than Postgres spent running
  // it: 442 µs of Node CPU per call through Drizzle, 162 µs raw (perf
  // review, 2026-12-03). Same transaction, viewer and RLS as every other read
  // here: see `txSql`.
  // test/hot-statements-raw.test.ts keeps the Drizzle version and holds this
  // one to it; change both together.
  const q = txSql(ctx);
  const raw = await q`
    SELECT count(*)::int AS count
    FROM (
      SELECT 1
      FROM notifications n
      WHERE n.user_id = ${userId}
        AND n.read = false
        ${types === null ? q`` : q`AND n.notification_type = ANY(${[...types]}) AND n.in_bell`}
      GROUP BY ${collapseKey(q)}
    ) g
  `;

  const row = (raw as unknown as Record<string, unknown>[])[0];
  return row ? Number(row["count"]) : 0;
}

/**
 * THE READ ONES AMONG A MEMBER'S LATEST PUSHED ROWS (OSO-1443): what an
 * Android phone may take out of its shade, by the `notification_id` each push
 * carries. A list of what IS read rather than what is not, so a row nobody can
 * read (a type the bell does not list) or one older than the window stays.
 * "Pushed" is `pushed_at`, which the push job stamps on every row it sends
 * (OSO-1485). Not `in_bell`: since the "I appen" switch (OSO-1298) a row can
 * be pushed and kept out of the bell, and still be read with its thread, and
 * a bell row need never have been pushed. A direct message goes by its
 * conversation instead.
 */
/**
 * How far back the shade sync looks. A push older than this is left to the
 * member's own swipe. It bounds the scan too: rows pushed before OSO-1485 have
 * no `pushed_at`, so without it a member with fewer than `window` stamped rows
 * would have every one of their rows read on each sync.
 */
const TRAY_SYNC_LOOKBACK = "30 days";

export async function readAmongLatestPushed(ctx: DataContext, userId: number, window: number): Promise<number[]> {
  const raw = await ctx.tx.execute(sql`
    SELECT w.id FROM (
      SELECT n.id, n.read FROM notifications n
      WHERE n.user_id = ${userId}
        AND n.created_at > now() - ${TRAY_SYNC_LOOKBACK}::interval
        AND n.pushed_at IS NOT NULL
        AND n.notification_type <> ${NOTIFICATION_TYPES.directMessage}
      ORDER BY n.created_at DESC
      LIMIT ${window}
    ) w
    WHERE w.read`);
  return (raw as unknown as { id: number | string }[]).map((r) => Number(r.id));
}

// Preferences

/**
 * One zone name, two engines, one meaning — §1.13 / quirk QN3.
 *
 * `notification_preferences.timezone` has TWO behavioural consumers and they
 * do not share a tz implementation:
 *
 *   * the hourly digest sweep      `EXTRACT(hour … AT TIME ZONE tz)` — POSTGRES
 *   * the quiet-hours predicate    `localHour()` → `Intl.DateTimeFormat` — NODE
 *
 * Validating the column against `Intl` — which is what this used to do — gets
 * BOTH of those wrong, in two different ways:
 *
 * 1. `Intl`'S ZONE SET IS STRICTLY LARGER THAN POSTGRES'. This deployment's
 *    `pg_timezone_names` holds 487 names; `Intl` additionally resolves every
 *    IANA backward link (`Asia/Calcutta`, `Japan`, `PRC`, `Egypt`, `W-SU`,
 *    `Universal`, `Mexico/BajaSur`, …) and every offset form. Store one of
 *    those and `AT TIME ZONE` RAISES — inside a single statement that spans
 *    every row of the sweep, so ONE member's saved settings stop the digest
 *    for the WHOLE PLATFORM, every hour, until an operator finds the row.
 *    Verified against this deployment's own Postgres, not inferred.
 *
 * 2. FOR OFFSET FORMS THE TWO ENGINES DISAGREE ABOUT THE SIGN. Postgres reads
 *    `AT TIME ZONE '+05:30'` as POSIX (UTC−5:30); `Intl` reads it as ISO
 *    (UTC+5:30). `2026-08-20 12:00Z` is 06:30 to the digest query and 17:30 to
 *    the quiet-hours predicate — eleven hours apart, on one column, with no
 *    error anywhere to notice it by.
 *
 * THE RULE, THEREFORE: the only values this column may hold are the names in
 * `pg_timezone_names` — asked of the database, not of a list compiled into the
 * server. On the intersection of that set with the names `Intl` resolves, the
 * two engines agree on the hour for EVERY name (checked for all 487 against
 * this deployment), and no offset form is in `pg_timezone_names` at all. So
 * the intersection is exactly the set on which the two consumers cannot
 * disagree, and it is enforced at the write boundary where a bad value can
 * still be reported to whoever typed it.
 *
 * A check constraint would not do: the zone set is a property of the server's
 * tzdata, not of the schema, so naming it in a migration freezes it; and
 * `pg_timezone_names` is a view over that live data, which is precisely the
 * thing being asked.
 *
 * IT LIVES IN THE REPOSITORY, not beside the policy in
 * src/modules/notifications/, because it reads a table — `test/chokepoint`
 * keeps every `drizzle-orm` import inside src/data and src/db, and it is right
 * to: this is a database question with an `Intl` step in front of it, not the
 * other way round.
 *
 * The name the database will accept for `input`, or `null` if there is none.
 *
 * TWO CANDIDATES, ONE LOOKUP, AND THE DATABASE DECIDES BETWEEN THEM.
 *
 *   * the name as WRITTEN, which is what a client that already reads its zone
 *     out of `Intl.DateTimeFormat().resolvedOptions().timeZone` sends, and
 *   * the name `Intl` CANONICALISES it to, which folds most legacy aliases
 *     (`Japan` → `Asia/Tokyo`, `W-SU` → `Europe/Moscow`) onto a modern name.
 *
 * Neither alone is enough: the two canonicalisation
 * tables disagree in BOTH directions. `Intl` alone accepts names Postgres has
 * never heard of — that is the outage this check exists to prevent. But
 * canonicalising first and looking up only the result is just as wrong: ICU 77
 * maps `Asia/Kolkata` (which this Postgres HAS) onto `Asia/Calcutta` (which it
 * has NOT), so an unmodified, perfectly ordinary IANA name would be refused,
 * and WHICH names those are changes with the Node build. Offering both and
 * letting `pg_timezone_names` pick is stable under either table moving.
 *
 * The raw spelling WINS when both match, so a member who sends the name their
 * platform uses gets it back unchanged.
 *
 * The name RETURNED is the database's own spelling, so what lands on the
 * column is always something `AT TIME ZONE` recognises verbatim — case
 * included, which is why `europe/lisbon` comes back as `Europe/Lisbon`.
 *
 * A few links (`Asia/Calcutta` itself is the one real phones still report)
 * match neither and are refused. That is a `422` a client can act on, and the
 * alternative is a platform-wide outage, so it is the right end of the trade.
 */
export async function canonicalTimeZone(
  ctx: DataContext,
  input: string,
): Promise<string | null> {
  const written = input.trim();
  if (written.length === 0 || written.length > 64) return null;

  let canonical = written;
  try {
    canonical = new Intl.DateTimeFormat("en-GB", {
      timeZone: written,
    }).resolvedOptions().timeZone;
  } catch {
    // Not a zone by any reading. The lookup below would answer the same, but
    // there is no reason to ask.
    return null;
  }

  const rows = (await ctx.tx.execute(sql`
    SELECT name
      FROM pg_timezone_names
     WHERE lower(name) = lower(${written})
        OR lower(name) = lower(${canonical})
     ORDER BY (lower(name) = lower(${written})) DESC
     LIMIT 1
  `)) as unknown as { name: string }[];

  return rows[0]?.name ?? null;
}

/** The viewer's row, or null when they have never saved settings. */
export async function findPreferences(
  ctx: DataContext,
): Promise<PreferencesRow | null> {
  const viewerId = ctx.viewer.id;
  if (viewerId == null) return null;

  const rows = await ctx.tx
    .select(preferenceColumns)
    .from(notificationPreferences)
    .where(eq(notificationPreferences.userId, viewerId))
    .limit(1);

  return (rows[0] as PreferencesRow | undefined) ?? null;
}

export type PreferencesPatch = Partial<{
  pushActivity: boolean;
  pushReactions: boolean;
  pushMentions: boolean;
  pushGroups: boolean;
  pushEvents: boolean;
  pushModeration: boolean;
  pushMessages: boolean;
  pushPosts: boolean;
  pushInvites: boolean;
  inAppActivity: boolean;
  inAppReactions: boolean;
  inAppMentions: boolean;
  inAppGroups: boolean;
  inAppEvents: boolean;
  inAppModeration: boolean;
  inAppPosts: boolean;
  inAppInvites: boolean;
  emailActivity: boolean;
  emailReactions: boolean;
  emailMentions: boolean;
  emailGroups: boolean;
  emailEvents: boolean;
  emailModeration: boolean;
  emailMessages: boolean;
  emailPosts: boolean;
  emailInvites: boolean;
  emailNews: boolean;
  dailyDigest: boolean;
  digestHour: number;
  quietHoursStart: number | null;
  quietHoursEnd: number | null;
  /**
   * NOT nullable in the patch, unlike the quiet hours. The column is NOT NULL
   * with a real default (drizzle/0016), so "clear my timezone" is not a state
   * that exists — a caller who wants the default sends the default.
   */
  timezone: string;
  staffReports: boolean;
}>;

/**
 * `PUT /theta/notification-preferences`. Creates the row on first save, which
 * is why most members have none — the plugin's `find_or_initialize_by` did the
 * same, and the digest scheduler has to account for it (see
 * `usersDueForDigestForJob`).
 */
export async function upsertPreferences(
  ctx: DataContext,
  patch: PreferencesPatch,
): Promise<PreferencesRow | null> {
  const viewerId = ctx.viewer.id;
  if (viewerId == null) return null;

  // `emailNews` is stored as the time of consent: ticking it again keeps the
  // first time, unticking clears it.
  const { emailNews, ...columns } = patch;
  // One clock for the consent time on both paths: the database's.
  const optIn = (kept: SQL) =>
    emailNews === undefined ? {} : { newsEmailOptInAt: emailNews ? kept : null };

  const rows = await ctx.tx
    .insert(notificationPreferences)
    .values({ userId: viewerId, ...columns, ...optIn(sql`now()`) })
    .onConflictDoUpdate({
      target: notificationPreferences.userId,
      // `updatedAt` is always set, so the SET clause is never empty even for a
      // no-op PUT — which the settings page does send, one field at a time.
      set: {
        ...columns,
        ...optIn(sql`coalesce(${notificationPreferences.newsEmailOptInAt}, now())`),
        updatedAt: new Date(),
      },
    })
    .returning(preferenceColumns);

  return (rows[0] as PreferencesRow | undefined) ?? null;
}

/**
 * "Slå alle emails fra" (OSO-924): every account-wide email switch and the
 * digest off, and "E-mail: Fra" on every group override — which
 * `shouldSendEmail` reads before a group's "Alle nye opslag", so the groups
 * the member asked to hear from go quiet too. Push is untouched.
 */
export async function turnOffAllEmails(ctx: DataContext): Promise<void> {
  const viewerId = ctx.viewer.id;
  if (viewerId == null) return;
  await upsertPreferences(
    ctx,
    Object.fromEntries(EMAIL_PREFERENCE_FIELDS.map((field) => [field, false])),
  );
  await ctx.tx
    .update(groupNotificationOverrides)
    .set({ emailOverride: false, updatedAt: new Date() })
    .where(eq(groupNotificationOverrides.userId, viewerId));
}

/**
 * The viewer's per-group overrides, with the group's name.
 *
 * `groupExists` on the join, not `groupVisible`: the override names a group the
 * viewer chose to mute, and they must keep being able to see and remove it. If
 * the group has since been deleted, the name comes back null (the LEFT JOIN drops it) rather than leaking it — which is
 * exactly what the old `o.group&.name` produced when the association was gone.
 */
export async function listGroupOverrides(
  ctx: DataContext,
): Promise<GroupOverrideRow[]> {
  const viewerId = ctx.viewer.id;
  if (viewerId == null) return [];

  const rows = await ctx.tx
    .select({
      groupId: groupNotificationOverrides.groupId,
      groupName: groups.name,
      // The name rides a groupExists-guarded LEFT JOIN, so a group that has
      // been deleted comes back with a null name rather than failing.
      muted: groupNotificationOverrides.muted,
      pushOverride: groupNotificationOverrides.pushOverride,
      emailOverride: groupNotificationOverrides.emailOverride,
      ...overrideTriStateColumns,
    })
    .from(groupNotificationOverrides)
    .leftJoin(
      groups,
      and(
        eq(groups.id, groupNotificationOverrides.groupId),
        isNull(groups.deletedAt),
        groupExists(groups.id, viewerId),
      ),
    )
    .where(eq(groupNotificationOverrides.userId, viewerId))
    .orderBy(asc(groupNotificationOverrides.groupId));

  return rows as GroupOverrideRow[];
}

export async function findGroupOverride(
  ctx: DataContext,
  groupId: number,
): Promise<GroupOverrideRow | null> {
  const viewerId = ctx.viewer.id;
  if (viewerId == null) return null;

  const rows = await ctx.tx
    .select({
      groupId: groupNotificationOverrides.groupId,
      groupName: groups.name,
      // v1's GroupSummary is {id, slug, name}; the slug rides the same
      // groupExists-guarded LEFT JOIN as the name, so a group that has been
      // deleted comes back with BOTH null (as on `listGroupOverrides`).
      muted: groupNotificationOverrides.muted,
      pushOverride: groupNotificationOverrides.pushOverride,
      emailOverride: groupNotificationOverrides.emailOverride,
      ...overrideTriStateColumns,
    })
    .from(groupNotificationOverrides)
    .leftJoin(
      groups,
      and(
        eq(groups.id, groupNotificationOverrides.groupId),
        isNull(groups.deletedAt),
        groupExists(groups.id, viewerId),
      ),
    )
    .where(
      and(
        eq(groupNotificationOverrides.userId, viewerId),
        eq(groupNotificationOverrides.groupId, groupId),
      ),
    )
    .limit(1);

  return (rows[0] as GroupOverrideRow | undefined) ?? null;
}

/**
 * A WHOLE ROW, not a patch, whatever the name says — see the PUT's schema
 * comment. `upsertGroupOverride` writes every key it is given and the route
 * always gives it all seven, so an omission is a CLEAR rather than a keep.
 */
export interface OverridePatch {
  muted?: boolean;
  pushOverride?: boolean | null;
  emailOverride?: boolean | null;
  postsOverride?: boolean | null;
  commentsOverride?: boolean | null;
  eventsOverride?: boolean | null;
  digestOverride?: boolean | null;
  aboutMeOverride?: boolean | null;
}

export async function upsertGroupOverride(
  ctx: DataContext,
  groupId: number,
  patch: OverridePatch,
): Promise<GroupOverrideRow | null> {
  const viewerId = ctx.viewer.id;
  if (viewerId == null) return null;

  await ctx.tx
    .insert(groupNotificationOverrides)
    .values({ userId: viewerId, groupId, ...patch })
    .onConflictDoUpdate({
      target: [
        groupNotificationOverrides.userId,
        groupNotificationOverrides.groupId,
      ],
      set: { ...patch, updatedAt: new Date() },
    });

  return findGroupOverride(ctx, groupId);
}

export async function deleteGroupOverride(
  ctx: DataContext,
  groupId: number,
): Promise<number> {
  const viewerId = ctx.viewer.id;
  if (viewerId == null) return 0;

  const deleted = await ctx.tx
    .delete(groupNotificationOverrides)
    .where(
      and(
        eq(groupNotificationOverrides.userId, viewerId),
        eq(groupNotificationOverrides.groupId, groupId),
      ),
    )
    .returning({ id: groupNotificationOverrides.id });

  return deleted.length;
}

/**
 * Is the viewer an ACTIVE member? `pending`/`invited`/`banned` are not.
 *
 * The override routes' OTHER repository read used to live here — a
 * `findGroupShell` that resolved a group under `groupExists` so a secret group
 * read as absent. `requireGroupScope` does that at the route now, from the
 * `group:exists` declaration, and the shell reader lost its last caller with
 * `/theta`. `authRepo` carried an identically-named twin, which is why a name
 * grep found "callers" for both and neither had one.
 */
export async function isActiveMember(
  ctx: DataContext,
  groupId: number,
): Promise<boolean> {
  const viewerId = ctx.viewer.id;
  if (viewerId == null) return false;

  const rows = await ctx.tx
    .select({ ok: sql<boolean>`true` })
    .from(memberships)
    .where(
      and(
        eq(memberships.userId, viewerId),
        eq(memberships.groupId, groupId),
        eq(memberships.status, "active"),
      ),
    )
    .limit(1);

  return rows.length > 0;
}

/**
 * Which of these groups is the viewer an ACTIVE member of, in one statement.
 *
 * `isActiveMember` above answers for one group and is what the override WRITE
 * checks. `GET /me/notification-preferences` embeds every override the viewer
 * has and each one carries `can.update`, which is that same predicate — so
 * asking it per override would be an N+1 over a list the viewer grew by
 * joining groups. Same predicate, same three excluded statuses
 * (`pending` / `invited` / `banned` are not membership), one query.
 */
export async function activeMembershipsAmong(
  ctx: DataContext,
  groupIds: readonly number[],
): Promise<Set<number>> {
  const viewerId = ctx.viewer.id;
  const unique = [...new Set(groupIds)].filter((id) => Number.isInteger(id) && id > 0);
  if (viewerId == null || unique.length === 0) return new Set();

  const rows = await ctx.tx
    .select({ groupId: memberships.groupId })
    .from(memberships)
    .where(
      and(
        eq(memberships.userId, viewerId),
        inArray(memberships.groupId, unique),
        eq(memberships.status, "active"),
      ),
    );

  return new Set(rows.map((r) => r.groupId));
}

// Push subscriptions

/**
 * `POST /theta/push-subscriptions` (web).
 *
 * Keyed on the ENDPOINT, not on (user, endpoint): an endpoint identifies one
 * browser profile, and if a different account signs in there the subscription
 * moves with it. Two users sharing an endpoint would mean one of them getting
 * the other's notifications.
 *
 * Re-subscribing resets the error counters — a fresh subscription is not
 * responsible for the dead one's failures.
 */
export async function upsertWebPushSubscription(
  ctx: DataContext,
  input: {
    endpoint: string;
    p256dhKey: string;
    authKey: string;
    userAgent: string | null;
  },
  /**
   * RETURNS THE ROW ID, not a boolean.
   *
   * `POST /me/push-subscriptions` answers 201 with a `Location`, and both need
   * the id of the row this upsert claimed — which may be a row that already
   * existed under a DIFFERENT user, because that is exactly what claiming an
   * endpoint means. The legacy route ignores the return value.
   */
): Promise<{ id: number } | null> {
  const viewerId = ctx.viewer.id;
  if (viewerId == null) return null;

  // This write CLAIMS a row that may belong to somebody else, and that is why
  // `push_subscriptions` is the one table in this domain with no RLS policy —
  // see the note at the end of drizzle/0002_notifications_rls.sql and quirk
  // QN7. Ownership here is enforced by the `user_id = viewer` predicate on
  // every read and delete below, and nowhere else.
  const rows = await ctx.tx
    .insert(pushSubscriptions)
    .values({
      userId: viewerId,
      endpoint: input.endpoint,
      p256dhKey: input.p256dhKey,
      authKey: input.authKey,
      userAgent: input.userAgent,
    })
    .onConflictDoUpdate({
      target: pushSubscriptions.endpoint,
      set: {
        userId: viewerId,
        p256dhKey: input.p256dhKey,
        authKey: input.authKey,
        userAgent: input.userAgent,
        // Re-subscribing is a fresh start: a new subscription is not
        // responsible for the dead one's failures.
        errorCount: 0,
        firstErrorAt: null,
        lastErrorAt: null,
        updatedAt: new Date(),
      },
    })
    .returning({ id: pushSubscriptions.id });

  return rows[0] ?? null;
}

/** `POST /theta/push-subscriptions` (Expo, from the React Native shell). */
export async function upsertExpoPushSubscription(
  ctx: DataContext,
  input: { expoToken: string; platform: "ios" | "android" | null; capabilities: string[] },
  /** The id, for the same reason the web upsert returns one. */
): Promise<{ id: number } | null> {
  const viewerId = ctx.viewer.id;
  if (viewerId == null) return null;

  // Same claim, same reason as the web subscription above: an app install
  // re-registers under whoever is signed in on it.
  const rows = await ctx.tx
    .insert(expoPushSubscriptions)
    .values({
      userId: viewerId,
      expoToken: input.expoToken,
      platform: input.platform,
      capabilities: input.capabilities,
    })
    .onConflictDoUpdate({
      target: expoPushSubscriptions.expoToken,
      set: {
        userId: viewerId,
        platform: input.platform,
        capabilities: input.capabilities,
        updatedAt: new Date(),
      },
    })
    .returning({ id: expoPushSubscriptions.id });

  return rows[0] ?? null;
}

/**
 * One collection over two tables — spec §2.12 #119.
 *
 * `push_subscriptions` (a browser's PushManager endpoint) and
 * `expo_push_subscriptions` (the React Native shell's token) are two tables
 * because they are two transports with two credentials, and they are ONE
 * collection on the wire because they are one thing to the person reading the
 * screen: "the devices that can wake me up". `GET /me/push-subscriptions`
 * discriminates them with `kind`.
 *
 * QN7, AND IT IS THE REASON THIS FUNCTION CARRIES ITS OWN PREDICATE. These are
 * the ONLY two tables in the domain with no RLS policy, and that is deliberate
 * rather than an oversight: claiming an endpoint means WRITING A ROW THE
 * WRITER MAY NOT READ (a device changes hands when a second account signs in
 * on it), and no SELECT policy can express that — Postgres applies the read
 * policy to any statement that has to find rows first. So `user_id = viewer`
 * in the WHERE clause below is not belt-and-braces, it is the ONLY thing
 * standing between one member and another member's devices.
 * `test/chokepoint.test.ts` cannot catch its absence. A per-principal negative
 * test can, and there is one.
 *
 * THE `…/check` ENDPOINT IS GONE AND IS A FILTER HERE. The legacy
 * `GET /theta/push-subscriptions/check?endpoint=` answered
 * `{subscribed: boolean}`; `?endpoint=` / `?deviceToken=` on this collection
 * answers the 0-or-1 matching row, and `usePushSubscription`'s boolean becomes
 * `page.data.length > 0` — with the row itself in hand, which is what the
 * unsubscribe button needs anyway.
 *
 * THE SORT IS `(created_at, kind, id)` DESC. `kind` is in the key because the
 * two tables have SEPARATE SEQUENCES: `web` 12 and `expo` 12 are two different
 * devices sharing one number, so the id alone cannot break a tie across the
 * union. It is packed into the cursor's single key slot with `packKey`, which
 * is the one composite-key convention (src/http/cursor.ts) — and the id slot
 * carries the per-table id, which is why the kind has to be in the key rather
 * than derived from it.
 */

export type PushSubscriptionKind = "web" | "expo" | "voip";

export interface PushSubscriptionRow {
  kind: PushSubscriptionKind;
  /** The per-table id. `web` 12, `expo` 12 and `voip` 12 are different devices. */
  id: number;
  /** The endpoint (web), the Expo device token or the VoIP token. */
  handle: string;
  userAgent: string | null;
  platform: "ios" | "android" | null;
  /** Web only; always 0 for Expo and VoIP, which have no per-device error counter. */
  errorCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface PushSubscriptionPage {
  rows: PushSubscriptionRow[];
  hasMore: boolean;
  last: CursorPosition | null;
}

export async function listPushSubscriptionsPage(
  ctx: DataContext,
  opts: {
    kind?: PushSubscriptionKind;
    /** The web endpoint to match exactly — the old `…/check?endpoint=`. */
    endpoint?: string;
    /** The Expo or VoIP token to match exactly — the old `…/check?expo_token=`. */
    deviceToken?: string;
    /**
     * A per-table id. NOT reachable from the wire — `GET /me/push-subscriptions`
     * has no `?id=` filter, because a collection filtered to one id is a
     * resource and `DELETE …/{id}` already addresses one. It exists so
     * `findPushSubscriptionById` can share this function's one `user_id =
     * viewer` predicate (QN7) instead of writing a second copy of it.
     */
    byId?: number;
    limit: number;
    after: { createdAt: string; kind: string; id: number } | null;
  },
): Promise<PushSubscriptionPage> {
  const viewerId = ctx.viewer.id;
  if (viewerId == null) return { rows: [], hasMore: false, last: null };

  /**
   * A filter that names the OTHER transport's handle excludes the whole arm
   * rather than being ignored (§1.4: a filter that silently means "no filter"
   * is how a list shows everything). `?endpoint=` therefore returns no Expo
   * rows even without `?kind=web`, which is what the caller meant.
   */
  const wantWeb = (opts.kind ?? "web") === "web" && opts.deviceToken === undefined;
  const wantExpo = (opts.kind ?? "expo") === "expo" && opts.endpoint === undefined;
  // OSO-1655: an iPhone's VoIP token (experiment `calls`), listed as an Expo row.
  const wantVoip = (opts.kind ?? "voip") === "voip" && opts.endpoint === undefined;
  if (!wantWeb && !wantExpo && !wantVoip) return { rows: [], hasMore: false, last: null };

  const fetch = opts.limit + 1;

  const webArm = sql`
    SELECT 'web'::text AS kind, ps.id AS id, ps.endpoint AS handle,
           ps.user_agent AS user_agent, NULL::text AS platform,
           ps.error_count AS error_count,
           ps.created_at AS created_at, ps.created_at::text AS created_at_text,
           ps.updated_at::text AS updated_at_text
    FROM push_subscriptions ps
    WHERE ps.user_id = ${viewerId}
      ${opts.endpoint === undefined ? sql`` : sql`AND ps.endpoint = ${opts.endpoint}`}
      ${opts.byId === undefined ? sql`` : sql`AND ps.id = ${opts.byId}`}`;

  const expoArm = sql`
    SELECT 'expo'::text AS kind, es.id AS id, es.expo_token AS handle,
           NULL::text AS user_agent, es.platform::text AS platform,
           0 AS error_count,
           es.created_at AS created_at, es.created_at::text AS created_at_text,
           es.updated_at::text AS updated_at_text
    FROM expo_push_subscriptions es
    WHERE es.user_id = ${viewerId}
      ${opts.deviceToken === undefined ? sql`` : sql`AND es.expo_token = ${opts.deviceToken}`}
      ${opts.byId === undefined ? sql`` : sql`AND es.id = ${opts.byId}`}`;

  const voipArm = sql`
    SELECT 'voip'::text AS kind, v.id AS id, v.token AS handle,
           NULL::text AS user_agent, 'ios'::text AS platform,
           0 AS error_count,
           v.created_at AS created_at, v.created_at::text AS created_at_text,
           v.updated_at::text AS updated_at_text
    FROM apns_voip_tokens v
    WHERE v.user_id = ${viewerId}
      ${opts.deviceToken === undefined ? sql`` : sql`AND v.token = ${opts.deviceToken}`}
      ${opts.byId === undefined ? sql`` : sql`AND v.id = ${opts.byId}`}`;

  const arms = [wantWeb && webArm, wantExpo && expoArm, wantVoip && voipArm].filter(
    (arm): arm is SQL => arm !== false,
  );
  const union = sql.join(arms, sql` UNION ALL `);

  const raw = await ctx.tx.execute(sql`
    SELECT * FROM (${union}) d
    ${
      opts.after
        ? sql`WHERE (d.created_at, d.kind, d.id) < (${opts.after.createdAt}::timestamptz, ${opts.after.kind}, ${opts.after.id})`
        : sql``
    }
    ORDER BY d.created_at DESC, d.kind DESC, d.id DESC
    LIMIT ${fetch}
  `);

  const all = (raw as unknown as Record<string, unknown>[]).map(
    (row): PushSubscriptionRow => ({
      kind: row["kind"] === "expo" ? "expo" : row["kind"] === "voip" ? "voip" : "web",
      id: Number(row["id"]),
      handle: String(row["handle"]),
      userAgent: (row["user_agent"] as string | null) ?? null,
      platform: (row["platform"] as "ios" | "android" | null) ?? null,
      errorCount: Number(row["error_count"] ?? 0),
      createdAt: String(row["created_at_text"]),
      updatedAt: String(row["updated_at_text"]),
    }),
  );

  const hasMore = all.length > opts.limit;
  const rows = hasMore ? all.slice(0, opts.limit) : all;
  const tail = rows.at(-1);

  return {
    rows,
    hasMore,
    last: tail
      ? {
          unpinned: true,
          // The composite key, packed by the one convention. The components
          // are in ORDER BY order, which is what makes the keyset predicate
          // above and the cursor agree.
          key: packKey([timestampKey(tail.createdAt), tail.kind]),
          id: tail.id,
        }
      : null,
  };
}

/**
 * ONE device, by table and per-table id, scoped to the viewer.
 *
 * `POST /me/push-subscriptions` reads the row back through this rather than
 * echoing the request: the upsert may have CLAIMED a row that already existed
 * under another account, so `createdAt`, `errorCount` and the stored
 * `platform` are facts about a row this request did not necessarily create.
 *
 * It is a keyed lookup and not a filtered page, so a member with more devices
 * than one page holds still gets the one they just registered.
 */
export async function findPushSubscriptionById(
  ctx: DataContext,
  kind: PushSubscriptionKind,
  id: number,
): Promise<PushSubscriptionRow | null> {
  const page = await listPushSubscriptionsPage(ctx, {
    kind,
    limit: 1,
    after: null,
    byId: id,
  });
  return page.rows[0] ?? null;
}

/**
 * Delete one device, by table and per-table id, scoped to the viewer.
 *
 * The legacy DELETE keyed on the HANDLE, because that is what it carried in
 * its body; its two readers are gone with it.
 * `DELETE /me/push-subscriptions/{id}` addresses the row instead, and answers
 * 204 whether or not anything was deleted — a status that differed would be a
 * device oracle over two id spaces the caller can walk.
 *
 * The `user_id` predicate is, again, the only ownership check there is (QN7).
 */
export async function deletePushSubscriptionById(
  ctx: DataContext,
  kind: PushSubscriptionKind,
  id: number,
): Promise<number> {
  const viewerId = ctx.viewer.id;
  if (viewerId == null) return 0;

  if (kind === "web") {
    const deleted = await ctx.tx
      .delete(pushSubscriptions)
      .where(and(eq(pushSubscriptions.userId, viewerId), eq(pushSubscriptions.id, id)))
      .returning({ id: pushSubscriptions.id });
    return deleted.length;
  }
  if (kind === "voip") return deleteVoipToken(ctx, id);

  const deleted = await ctx.tx
    .delete(expoPushSubscriptions)
    .where(
      and(eq(expoPushSubscriptions.userId, viewerId), eq(expoPushSubscriptions.id, id)),
    )
    .returning({ id: expoPushSubscriptions.id });
  return deleted.length;
}

// Writing a notification (the producer side, used by every other domain)

export interface NewNotification {
  userId: number;
  notificationType: number;
  actorId?: number | null;
  groupId?: number | null;
  rootPostId?: number | null;
  postId?: number | null;
  data?: Record<string, unknown>;
  /** Listed in the 🔔 list. Absent = true. See drizzle/0095. */
  inBell?: boolean;
  /**
   * A DM notification's conversation key, when the caller already holds it —
   * `notifyDirectMessage` fetches it once for the whole fan-out instead of
   * once per recipient. Absent: fetched here.
   */
  dmKey?: Buffer;
}

/**
 * Has this actor's reaction to this post ALREADY produced an unread bell row
 * for its author? — OSO-603
 *
 * Asked by `notifyReaction` from the REACTOR's transaction, about a row that
 * belongs to the RECIPIENT, which `notifications_select` (drizzle/0004) hides
 * from it. So it goes through `app_unread_reaction_notification_exists`,
 * a SECURITY DEFINER function that answers a boolean and is pinned to
 * notification type 1001 — drizzle/0048 says why that, and not the BYPASSRLS
 * connection `test/chokepoint.test.ts` keeps out of the request path.
 */
export async function unreadReactionNotificationExists(
  ctx: DataContext,
  input: { userId: number; postId: number; actorId: number },
): Promise<boolean> {
  const rows = (await ctx.tx.execute(sql`
    SELECT app_unread_reaction_notification_exists(
      ${input.userId}, ${input.postId}, ${input.actorId}
    ) AS exists
  `)) as unknown as Array<{ exists: boolean }>;
  return rows[0]?.exists === true;
}

/**
 * Point the caller's own reaction notifications on this post at `emoji` —
 * OSO-907. Same wall as above, so the same way past it: drizzle/0078.
 */
export async function setReactionNotificationEmoji(
  ctx: DataContext,
  input: { userId: number; postId: number; emoji: string },
): Promise<void> {
  await ctx.tx.execute(sql`
    SELECT app_set_reaction_notification_emoji(
      ${input.userId}, ${input.postId}, ${input.emoji}
    )
  `);
}

/**
 * Delete the caller's own reaction notifications on this post, read or not —
 * OSO-1470, through drizzle/0139. True when an unread one went.
 */
export async function withdrawReactionNotification(
  ctx: DataContext,
  input: { userId: number; postId: number },
): Promise<boolean> {
  const rows = (await ctx.tx.execute(sql`
    SELECT app_withdraw_reaction_notification(
      ${input.userId}, ${input.postId}
    ) AS unread
  `)) as unknown as Array<{ unread: boolean }>;
  return rows[0]?.unread === true;
}

/**
 * Delete the organisers' "asks to attend" rows from these requesters once
 * their request no longer pends — OSO-1305, through drizzle/0142. The
 * organisers who lost an unread row.
 */
export async function withdrawAttendanceRequestNotifications(
  ctx: DataContext,
  eventId: number,
  requesterIds: number[],
): Promise<number[]> {
  if (requesterIds.length === 0) return [];
  const rows = (await ctx.tx.execute(sql`
    SELECT app_withdraw_attendance_request_notifications(
      ${eventId}, ${`{${requesterIds.join(",")}}`}::bigint[]
    ) AS user_id
  `)) as unknown as Array<{ user_id: string | number }>;
  return rows.map((r) => Number(r.user_id));
}

/**
 * Delete the organisers' "deltager" rows from these actors once they are no
 * longer going — through drizzle/0203, which checks that for itself. The
 * organisers who lost an unread row.
 */
export async function withdrawEventRsvpNotifications(
  ctx: DataContext,
  eventId: number,
  actorIds: number[],
): Promise<number[]> {
  if (actorIds.length === 0) return [];
  const rows = (await ctx.tx.execute(sql`
    SELECT app_withdraw_event_rsvp_notifications(
      ${eventId}, ${`{${actorIds.join(",")}}`}::bigint[]
    ) AS user_id
  `)) as unknown as Array<{ user_id: string | number }>;
  return rows.map((r) => Number(r.user_id));
}

/**
 * Delete the caller's own push-only row for this message and emoji — the DM
 * half of OSO-1470, through drizzle/0140.
 */
export async function withdrawMessageReactionNotification(
  ctx: DataContext,
  input: { userId: number; messageId: number; emoji: string },
): Promise<void> {
  await ctx.tx.execute(sql`
    SELECT app_withdraw_message_reaction_notification(
      ${input.userId}, ${input.messageId}, ${input.emoji}
    )
  `);
}

/**
 * Which of `userIds` were already mentioned in, or replied to by, this post — OSO-788.
 * The caller must be the post's author; drizzle/0072 says why it is a
 * SECURITY DEFINER function and not a SELECT.
 */
export async function usersNotifiedAboutPost(
  ctx: DataContext,
  postId: number,
  userIds: readonly number[],
): Promise<Set<number>> {
  if (userIds.length === 0) return new Set();
  const rows = (await ctx.tx.execute(sql`
    SELECT app_users_notified_about_post(
      ${postId}, ${`{${userIds.join(",")}}`}::bigint[]
    ) AS id
  `)) as unknown as Array<{ id: string | number }>;
  return new Set(rows.map((r) => Number(r.id)));
}

/**
 * A DM NOTIFICATION'S EXCERPT IS DM TEXT (DM spec §2, E2): the first 100
 * characters of a message, stored for the push and the mail. Sealed under the
 * conversation's key with the notification's own id in the AAD. `''` (the
 * closed accept gate, an "added you" row) is left as it is.
 */
async function sealDmExcerpt(
  ctx: DataContext,
  id: number,
  notificationType: number,
  data: Record<string, unknown>,
  dmKey: Buffer | undefined,
  /** A batch's keys by conversation, so each is fetched once (`insertNotificationsForJob`). */
  keys?: Map<number, Buffer>,
): Promise<Record<string, unknown>> {
  const text = data["excerpt"];
  const conversationId = Number(data["conversation_id"]);
  if (
    notificationType !== NOTIFICATION_TYPES.directMessage ||
    typeof text !== "string" ||
    text === "" ||
    !Number.isInteger(conversationId)
  ) {
    return data;
  }
  const key = dmKey ?? keys?.get(conversationId) ?? (await ensureConversationKey(ctx, conversationId));
  keys?.set(conversationId, key);
  return { ...data, excerpt: sealText(key, excerptRef(id, conversationId), text) };
}

/**
 * OPEN THE DM EXCERPTS ON A PAGE OF NOTIFICATIONS, in one key fetch.
 *
 * `onUnavailable: "drop"` is the bell's: OpenBao being down must not take the
 * bell with it (DM spec §5, "the rest of Theta works"), so a sealed excerpt
 * is left out and the row renders without a preview. The push and mail jobs
 * and the data export pass "throw" — they fail and are retried.
 *
 * A row whose excerpt will not open (tamper, a shredded conversation) gets
 * `''`: no preview, never ciphertext in a push or a mail.
 *
 * A row whose CONVERSATION IS GONE (a deleted group chat, OSO-1983) gets `''`
 * too, but is not an open failure: the key went with the row on purpose. Asked
 * only about the conversations no key came back for, so a page of readable
 * DMs costs no extra query.
 */
export async function openDmExcerpts<T extends { notificationType: number; data: Record<string, unknown> }>(
  ctx: DataContext,
  rows: T[],
  idOf: (row: T) => number,
  onUnavailable: "drop" | "throw",
): Promise<T[]> {
  const sealed = new Set(
    rows.filter(
      (r) =>
        r.notificationType === NOTIFICATION_TYPES.directMessage &&
        typeof r.data["excerpt"] === "string" &&
        isSealed(r.data["excerpt"] as string),
    ),
  );
  if (sealed.size === 0) return rows;

  let keys: Map<number, Buffer>;
  try {
    keys = await conversationKeys(ctx, [...sealed].map((r) => Number(r.data["conversation_id"])));
  } catch (err) {
    if (onUnavailable === "throw" || !(err instanceof DmKeysUnavailableError)) throw err;
    return rows.map((r) => {
      if (!sealed.has(r)) return r;
      const { excerpt: _dropped, ...rest } = r.data;
      return { ...r, data: rest };
    });
  }

  const keyless = [...sealed].map((r) => Number(r.data["conversation_id"])).filter((id) => !keys.has(id));
  const gone = keyless.length === 0 ? new Set<number>() : await goneConversations(ctx, keyless);

  return rows.map((r) => {
    if (!sealed.has(r)) return r;
    const conversationId = Number(r.data["conversation_id"]);
    if (gone.has(conversationId)) return { ...r, data: { ...r.data, excerpt: "" } };
    const excerpt = openText(
      keys.get(conversationId),
      excerptRef(idOf(r), conversationId),
      r.data["excerpt"] as string,
      "",
    );
    return { ...r, data: { ...r.data, excerpt } };
  });
}

/**
 * Insert one notification. The caller has already decided WHO gets it; this
 * decides nothing.
 *
 * It takes `ctx` like everything else, so a domain that creates a notification
 * inside its own request transaction gets it committed or rolled back with the
 * thing that caused it — no notification about a post that was never saved.
 */
export async function insertNotification(
  ctx: DataContext,
  input: NewNotification,
): Promise<NotificationRow> {
  /**
   * THE ID IS TAKEN FROM THE SEQUENCE FIRST, AND THERE IS NO `RETURNING`.
   *
   * That is not a style choice. PostgreSQL applies the SELECT policy to an
   * `INSERT … RETURNING`, and this row belongs to the RECIPIENT while the
   * transaction belongs to the ACTOR — so `RETURNING` fails with 42501 on
   * exactly the notifications the platform exists to send. Drawing the id
   * (`gen_public_id`, the column's own default — OSO-883) costs one round trip and keeps the insert inside the caller's
   * transaction, which is what makes "no notification about a post that was
   * never saved" true.
   */
  const id = await reservePublicId(ctx, "notifications");

  const createdAt = new Date();
  await ctx.tx.insert(notifications).values({
    id,
    userId: input.userId,
    notificationType: input.notificationType,
    actorId: input.actorId ?? null,
    groupId: input.groupId ?? null,
    rootPostId: input.rootPostId ?? null,
    postId: input.postId ?? null,
    inBell: input.inBell ?? true,
    // The RETURNED row below keeps the plaintext: it is the caller's own copy.
    data: await sealDmExcerpt(ctx, id, input.notificationType, input.data ?? {}, input.dmKey),
    createdAt,
  });

  return {
    id,
    userId: input.userId,
    notificationType: input.notificationType,
    read: false,
    actorId: input.actorId ?? null,
    groupId: input.groupId ?? null,
    rootPostId: input.rootPostId ?? null,
    postId: input.postId ?? null,
    data: input.data ?? {},
    createdAt,
    inBell: input.inBell ?? true,
    actorName: null,
    actorAvatarUploadId: null,
  };
}

/**
 * The same write, n times, in a fixed number of round trips.
 *
 * `insertNotification` + `deliveryContextForJob` is four statements per
 * recipient. That is right for a comment (three recipients) and wrong for a
 * fan-out: a broadcast into 300 sub-groups, or an event in a group with two
 * thousand members, turns it into thousands of round trips inside one job.
 *
 * These four functions are the batched forms `notifyBatch()` in
 * `modules/notifications/service.ts` composes. Each is ONE statement per
 * `ROWS_PER_STATEMENT` recipients, not per recipient — so a fan-out is a
 * handful of statements per five thousand people, plus the queue sends.
 *
 * WHY NOT ONE STATEMENT FOR ANY AUDIENCE (OSO-943). postgres.js refuses a
 * statement with 65,534 or more bind parameters (`MAX_PARAMETERS_EXCEEDED`),
 * and a notification row is ten of them: an @alle to ~6,600 members, or an
 * `inArray` over ~65,000 of them, made the post's own request fail and roll
 * back. Five thousand rows is 50,000 parameters, under the limit with room
 * for the few a statement adds of its own.
 *
 * The ids are allocated the same way and for the same reason as in
 * `insertNotification`: `INSERT ... RETURNING` has to satisfy the SELECT
 * policy, and these rows belong to their recipients.
 */
export async function allocateNotificationIdsForJob(
  ctx: DataContext,
  count: number,
): Promise<number[]> {
  if (count <= 0) return [];
  const rows = await ctx.tx.execute<{ id: string }>(
    sql`SELECT gen_public_id('notifications'::regclass) AS id
          FROM generate_series(1, ${count})`,
  );
  const ids = [...rows].map((r) => Number(r.id));
  if (ids.length !== count || ids.some((id) => !Number.isFinite(id))) {
    throw new Error("could not allocate notification ids");
  }
  return ids;
}

const ROWS_PER_STATEMENT = 5_000;

/** `items` in slices a statement can carry — see above. */
function* slices<T>(items: readonly T[]): Generator<T[]> {
  for (let i = 0; i < items.length; i += ROWS_PER_STATEMENT) {
    yield items.slice(i, i + ROWS_PER_STATEMENT);
  }
}

/** One statement per slice. Ids come from `allocateNotificationIdsForJob`. */
export async function insertNotificationsForJob(
  ctx: DataContext,
  rows: (NewNotification & { id: number; createdAt: Date })[],
): Promise<void> {
  const keys = new Map<number, Buffer>();
  for (const slice of slices(rows)) {
    const values = [];
    for (const row of slice) {
      const data = row.data ?? {};
      values.push({
        id: row.id,
        userId: row.userId,
        notificationType: row.notificationType,
        actorId: row.actorId ?? null,
        groupId: row.groupId ?? null,
        rootPostId: row.rootPostId ?? null,
        postId: row.postId ?? null,
        // A DM's excerpt is sealed as `insertNotification` seals it, each
        // conversation's key fetched once at most (OSO-1035).
        data:
          row.notificationType === NOTIFICATION_TYPES.directMessage
            ? await sealDmExcerpt(ctx, row.id, row.notificationType, data, row.dmKey, keys)
            : data,
        inBell: row.inBell ?? true,
        createdAt: row.createdAt,
      });
    }
    await ctx.tx.insert(notifications).values(values);
  }
}

/** Queue many notifications for their recipients' next bundle, one insert per slice. */
export async function queuePendingEmailsForJob(
  ctx: DataContext,
  rows: { userId: number; notificationId: number }[],
): Promise<void> {
  for (const slice of slices(rows)) {
    await ctx.tx.insert(pendingNotificationEmails).values(slice);
  }
}

/**
 * Preferences, per-group overrides and which of them are bots, for a whole audience.
 *
 * The three reads `deliveryContextForJob` does per recipient, done once for
 * all of them. A user with no preferences row is simply absent from the map —
 * `notify()` and `notifyBatch()` both read that as "the defaults", which is
 * the behaviour most members actually get.
 */
export async function deliveryContextsForJob(
  ctx: DataContext,
  input: { userIds: number[]; groupIds: number[] },
): Promise<{
  preferences: Map<number, PreferencesRow>;
  overrides: Map<string, DeliveryOverride>;
  /** Which of them are group bots — the singular read's `isBot`, batched. */
  bots: Set<number>;
}> {
  const userIds = [...new Set(input.userIds)];
  const groupIds = [...new Set(input.groupIds)];

  const preferences = new Map<number, PreferencesRow>();
  const overrides = new Map<string, DeliveryOverride>();
  const bots = new Set<number>();
  // A slice at a time: `groupFanoutAudience` hands over every active member
  // of the group, before the opt-in filter (OSO-943).
  for (const slice of slices(userIds)) {
    await readDeliveryContexts(ctx, slice, groupIds, { preferences, overrides, bots });
  }
  return { preferences, overrides, bots };
}

async function readDeliveryContexts(
  ctx: DataContext,
  userIds: number[],
  groupIds: number[],
  { preferences, overrides, bots }: {
    preferences: Map<number, PreferencesRow>;
    overrides: Map<string, DeliveryOverride>;
    bots: Set<number>;
  },
): Promise<void> {
  for (const row of await ctx.tx
    .select(preferenceColumns)
    .from(notificationPreferences)
    .where(inArray(notificationPreferences.userId, userIds))) {
    preferences.set(row.userId, row as PreferencesRow);
  }

  if (groupIds.length > 0) {
    for (const row of await ctx.tx
      .select({
        userId: groupNotificationOverrides.userId,
        groupId: groupNotificationOverrides.groupId,
        muted: groupNotificationOverrides.muted,
        pushOverride: groupNotificationOverrides.pushOverride,
        emailOverride: groupNotificationOverrides.emailOverride,
        ...overrideTriStateColumns,
      })
      .from(groupNotificationOverrides)
      .where(
        and(
          inArray(groupNotificationOverrides.userId, userIds),
          inArray(groupNotificationOverrides.groupId, groupIds),
        ),
      )) {
      const { userId, groupId, ...values } = row;
      overrides.set(`${userId}:${groupId}`, values);
    }
  }

  for (const row of await ctx.tx
    .select({ id: users.id, isBot: users.isBot })
    .from(users)
    .where(inArray(users.id, userIds))) {
    if (row.isBot) bots.add(row.id);
  }
}

/** Queue one notification for the recipient's next email bundle. */
export async function queuePendingEmail(
  ctx: DataContext,
  input: { userId: number; notificationId: number },
): Promise<void> {
  /**
   * A PLAIN INSERT, deliberately — no `ON CONFLICT DO NOTHING`.
   *
   * PostgreSQL requires the proposed row to be visible under the SELECT policy
   * before it will run an `ON CONFLICT` clause at all (otherwise the clause is
   * an oracle for rows you cannot see). This row belongs to the RECIPIENT and
   * the transaction belongs to the ACTOR, so the swallow-the-duplicate form
   * fails with 42501 on every real notification.
   *
   * Nothing is lost: `notification_id` is unique, and it is always a
   * just-allocated id, so a duplicate means a genuine double-queue bug and
   * raising is the right answer. The old system needed the swallow because its
   * queue row was written by a retryable Sidekiq hook.
   */
  await ctx.tx
    .insert(pendingNotificationEmails)
    .values({ userId: input.userId, notificationId: input.notificationId });
}

// The system context: what a background job runs in

/**
 * A job has no viewer, so it runs on the ADMIN connection (table owner,
 * BYPASSRLS). This is the one place `withData()` is not the entry point, and
 * it is why the admin connection exists at all.
 *
 * DECLARED AS A CONST, NOT A `function`, on purpose: `test/chokepoint.test.ts`
 * requires every exported `function` in `src/data` to take `ctx` first, and
 * this one PRODUCES a context rather than consuming one — the same reason
 * `withData()` in `context.ts` is exempt (the test skips that file). It
 * belongs next to `withData()` in `src/data/context.ts`; it is here only
 * because `context.ts` is a shared file this domain does not own. REPORTED for
 * integration.
 *
 * Everything it hands out is UNFILTERED. Job functions are suffixed `ForJob`
 * so that is visible at every call site, and none of them applies a viewer
 * predicate — a predicate with a null viewer would silently restrict the job
 * to public groups, which is how a digest quietly stops mentioning the private
 * group somebody actually reads.
 */
const SYSTEM_VIEWER: Viewer = Object.freeze({ id: null, isStaff: true });

let adminHandle: ReturnType<typeof adminClient> | null = null;

function admin(): ReturnType<typeof adminClient> {
  adminHandle ??= adminClient();
  return adminHandle;
}

export const withSystemData = async <T>(
  fn: (ctx: DataContext) => Promise<T>,
): Promise<T> => {
  return withAfterCommit(
    (body) => admin().db.transaction(body),
    async (tx) => fn({ viewer: SYSTEM_VIEWER, tx: tx as DataContext["tx"] }),
  );
};

/** Close the admin pool. Process shutdown and test teardown only. */
export const closeSystemData = async (): Promise<void> => {
  if (!adminHandle) return;
  const handle = adminHandle;
  adminHandle = null;
  await handle.sql.end();
};

// Job reads and writes

/**
 * One notification, unfiltered, for the push job.
 *
 * The push is enqueued after the request commits (`enqueuePush` in
 * service.ts), so the row is normally here. A MISSING row still stops the job:
 * a caller whose transaction has no after-commit list enqueues inside it,
 * with the old two-second delay, and a rollback there would otherwise push a
 * notification that never existed.
 */
export async function findNotificationForJob(
  ctx: DataContext,
  id: number,
): Promise<NotificationRow | null> {
  const rows = await ctx.tx
    .select(notificationColumns)
    .from(notifications)
    .leftJoin(users, eq(users.id, notifications.actorId))
    .leftJoin(posts, eq(posts.id, notifications.postId))
    .where(eq(notifications.id, id))
    .limit(1);

  const row = rows[0] as
    | (NotificationRow & { subjectPostAnonymous: boolean | null })
    | undefined;
  // Re-read means re-resolved: the identity is answered from the post as it
  // is now.
  if (!row) return null;
  const [opened] = await openDmExcerpts(ctx, [resolveIdentity(row)], (r) => r.id, "throw");
  return opened ?? null;
}

// The signup push hold (OSO-1271 §3, modules/notifications/push-hold.ts)

/** The rows of one hold key: the member's rows of the type, and of the event when it has one. */
function holdKeyRows(key: HoldKey): SQL {
  return and(
    eq(notifications.userId, key.userId),
    eq(notifications.notificationType, key.notificationType),
    key.eventId == null ? undefined : sql`${notifications.data}->>'event_id' = ${String(key.eventId)}`,
  )!;
}

/**
 * Serialise the "was there a push this hour? then stamp" decision for one key
 * until the transaction ends. Without it two signups pushed together both see
 * no recent push and both send.
 */
export async function lockHoldKeyForJob(ctx: DataContext, key: HoldKey): Promise<void> {
  await ctx.tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${holdLockId(key)}))`);
}

/**
 * When a push last went out for this key: the hour the next one waits out. A
 * stamp from a push that was not sent (a "not-now" summary, a first push to a
 * member with no device) counts too, so the next hour may be measured from it:
 * a delay of at most an hour, never a loss.
 */
export async function lastPushedAtForJob(ctx: DataContext, key: HoldKey): Promise<Date | null> {
  const [row] = await ctx.tx
    .select({ at: max(notifications.pushedAt) })
    .from(notifications)
    .where(holdKeyRows(key));
  return row?.at ?? null;
}

/** This row's own `pushed_at`: set means its push job already decided once (a retry). */
export async function pushedAtForJob(ctx: DataContext, id: number): Promise<Date | null> {
  const [row] = await ctx.tx
    .select({ at: notifications.pushedAt })
    .from(notifications)
    .where(eq(notifications.id, id));
  return row?.at ?? null;
}

/** These rows went out in a push (or were settled without one): they start the key's hour. */
export async function markPushedForJob(
  ctx: DataContext,
  ids: readonly number[],
  at: Date,
): Promise<void> {
  if (ids.length === 0) return;
  // The first stamp stays: a pg-boss retry of a sent push is not a new push.
  await ctx.tx
    .update(notifications)
    .set({ pushedAt: at })
    .where(and(inArray(notifications.id, [...ids]), isNull(notifications.pushedAt)));
}

/** A push job held this row back: only rows stamped here are a summary's to send. */
export async function markHeldForJob(ctx: DataContext, id: number, at: Date): Promise<void> {
  await ctx.tx.update(notifications).set({ pushHeldAt: at }).where(eq(notifications.id, id));
}

/**
 * TAKE A SUMMARY'S SEND, ONCE (OSO-1616): true for the first caller, false for
 * every later one. The summary is named by its newest row, which the summary
 * job stamped `pushed_at` and left held; taking it clears `push_held_at`, in
 * the caller's own commit. No other reader minds: `heldRowsForJob` wants
 * `pushed_at` empty, which it no longer is.
 *
 * So `push_held_at` set beside `pushed_at` set does NOT mean "a send is
 * waiting". It is cleared only here, and only on a summary's newest row. It
 * stays for good on the summary's other rows, on a summary that was settled
 * without a push (quiet hours) or whose send ended without one (no device,
 * read, not now), and on every row summarised before OSO-1616.
 */
export async function takeSummarySendForJob(ctx: DataContext, id: number): Promise<boolean> {
  const taken = await ctx.tx
    .update(notifications)
    .set({ pushHeldAt: null })
    .where(
      and(
        eq(notifications.id, id),
        isNotNull(notifications.pushHeldAt),
        isNotNull(notifications.pushedAt),
      ),
    )
    .returning({ id: notifications.id });
  return taken.length > 0;
}

/**
 * What a summary push has to say: the key's rows a push job held and nothing
 * has pushed since, unread, newest first, read as `findNotificationForJob`
 * reads one. A row written while no push was wanted (quiet hours) was never
 * held, so it is never swept in.
 */
export async function heldRowsForJob(ctx: DataContext, key: HoldKey): Promise<NotificationRow[]> {
  const rows = await ctx.tx
    .select(notificationColumns)
    .from(notifications)
    .leftJoin(users, eq(users.id, notifications.actorId))
    .leftJoin(posts, eq(posts.id, notifications.postId))
    .where(
      and(
        holdKeyRows(key),
        isNotNull(notifications.pushHeldAt),
        isNull(notifications.pushedAt),
        eq(notifications.read, false),
      ),
    )
    .orderBy(desc(notifications.createdAt), desc(notifications.id));
  return openDmExcerpts(
    ctx,
    (rows as (NotificationRow & { subjectPostAnonymous: boolean | null })[]).map(resolveIdentity),
    (r) => r.id,
    "throw",
  );
}

/** Preferences + the group override, in the shape the policy module wants. */
export async function deliveryContextForJob(
  ctx: DataContext,
  input: { userId: number; groupId: number | null },
): Promise<{
  preferences: PreferencesRow | null;
  override: DeliveryOverride | null;
  /**
   * The daily digest's window start, and the email job's "they have been on
   * the platform since" (`jobs.ts`). Not a push decision any more (OSO-842).
   */
  lastSeenAt: Date | null;
  email: string | null;
  name: string | null;
  /**
   * A GROUP'S BOT, WHICH HAS NO INBOX. Read here because this is the one
   * place every delivery decision already asks about the recipient — see the
   * guard in `notifications/service.ts` for what it is for.
   */
  isBot: boolean;
  /** The UI language mail to them is written in; `null` = Danish. */
  locale: Locale | null;
}> {
  const [prefs] = await ctx.tx
    .select(preferenceColumns)
    .from(notificationPreferences)
    .where(eq(notificationPreferences.userId, input.userId))
    .limit(1);

  let override: DeliveryOverride | null = null;

  if (input.groupId != null) {
    const [row] = await ctx.tx
      .select({
        muted: groupNotificationOverrides.muted,
        pushOverride: groupNotificationOverrides.pushOverride,
        emailOverride: groupNotificationOverrides.emailOverride,
        ...overrideTriStateColumns,
      })
      .from(groupNotificationOverrides)
      .where(
        and(
          eq(groupNotificationOverrides.userId, input.userId),
          eq(groupNotificationOverrides.groupId, input.groupId),
        ),
      )
      .limit(1);
    override = row ?? null;
  }

  const [user] = await ctx.tx
    .select({
      lastSeenAt: users.lastSeenAt,
      email: users.email,
      name: users.name,
      isBot: users.isBot,
      locale: users.locale,
    })
    .from(users)
    .where(eq(users.id, input.userId))
    .limit(1);

  return {
    preferences: (prefs as PreferencesRow | undefined) ?? null,
    override,
    lastSeenAt: user?.lastSeenAt ?? null,
    email: user?.email ?? null,
    name: user?.name ?? null,
    isBot: user?.isBot ?? false,
    locale: user?.locale ?? null,
  };
}

/** Every live device for one user. */
export async function pushTargetsForJob(
  ctx: DataContext,
  userId: number,
): Promise<{ web: WebPushTarget[]; expo: ExpoPushTarget[]; locale: Locale | null }> {
  const web = await ctx.tx
    .select({
      id: pushSubscriptions.id,
      endpoint: pushSubscriptions.endpoint,
      p256dhKey: pushSubscriptions.p256dhKey,
      authKey: pushSubscriptions.authKey,
      errorCount: pushSubscriptions.errorCount,
    })
    .from(pushSubscriptions)
    .where(eq(pushSubscriptions.userId, userId));

  // From `users`, so the language the push is written in comes back on the
  // same round-trip even when the user has no Expo device.
  const rows = await ctx.tx
    .select({
      locale: users.locale,
      id: expoPushSubscriptions.id,
      expoToken: expoPushSubscriptions.expoToken,
      platform: expoPushSubscriptions.platform,
      capabilities: expoPushSubscriptions.capabilities,
    })
    .from(users)
    .leftJoin(expoPushSubscriptions, eq(expoPushSubscriptions.userId, users.id))
    .where(eq(users.id, userId));
  const expo = rows.flatMap(({ id, expoToken, platform, capabilities }) =>
    id != null && expoToken != null
      ? [{ id, expoToken, platform, capabilities: capabilities ?? [] }]
      : [],
  );

  return { web, expo, locale: rows[0]?.locale ?? null };
}

/**
 * The covers a push may show (OSO-1028): the notification's group's and its
 * event's, as upload ids. Two scalar subqueries, one round-trip; either is
 * `null` when there is no such row or it has no cover.
 */
export async function pushCoversForJob(
  ctx: DataContext,
  input: { groupId: number | null; eventId: number | null },
): Promise<{ group: number | null; event: number | null }> {
  const rows = (await ctx.tx.execute(sql`
    SELECT (SELECT g.cover_image_id FROM groups g WHERE g.id = ${input.groupId}) AS "group",
           (SELECT e.cover_image_id FROM events e WHERE e.id = ${input.eventId}) AS "event"`)) as unknown as {
    group: string | number | null;
    event: string | number | null;
  }[];
  const row = rows[0];
  return {
    group: row?.group == null ? null : Number(row.group),
    event: row?.event == null ? null : Number(row.event),
  };
}

/** A delivery worked: forget the error history. */
export async function recordPushSuccessForJob(
  ctx: DataContext,
  subscriptionId: number,
): Promise<void> {
  await ctx.tx
    .update(pushSubscriptions)
    .set({ errorCount: 0, firstErrorAt: null, lastErrorAt: null })
    .where(eq(pushSubscriptions.id, subscriptionId));
}

/**
 * A delivery failed. Returns true when the subscription was PRUNED.
 *
 * Prune after 10 consecutive failures spanning at least a day: a push service
 * having a bad afternoon must not cost every member their subscription, but an
 * endpoint that has been failing for a day is gone.
 */
export async function recordPushErrorForJob(
  ctx: DataContext,
  subscriptionId: number,
  now: Date,
): Promise<boolean> {
  const [current] = await ctx.tx
    .select({
      errorCount: pushSubscriptions.errorCount,
      firstErrorAt: pushSubscriptions.firstErrorAt,
    })
    .from(pushSubscriptions)
    .where(eq(pushSubscriptions.id, subscriptionId))
    .limit(1);

  if (!current) return false;

  const errorCount = current.errorCount + 1;
  const firstErrorAt = current.firstErrorAt ?? now;

  await ctx.tx
    .update(pushSubscriptions)
    .set({ errorCount, firstErrorAt, lastErrorAt: now })
    .where(eq(pushSubscriptions.id, subscriptionId));

  const old = now.getTime() - firstErrorAt.getTime() >= 24 * 3600_000;
  if (errorCount < 10 || !old) return false;

  await ctx.tx
    .delete(pushSubscriptions)
    .where(eq(pushSubscriptions.id, subscriptionId));
  return true;
}

/** 404/410 from the push service: the browser dropped it for good. */
export async function deleteWebPushSubscriptionForJob(
  ctx: DataContext,
  subscriptionId: number,
): Promise<void> {
  await ctx.tx
    .delete(pushSubscriptions)
    .where(eq(pushSubscriptions.id, subscriptionId));
}

/** Expo answered DeviceNotRegistered. */
export async function deleteExpoPushSubscriptionForJob(
  ctx: DataContext,
  expoToken: string,
): Promise<void> {
  await ctx.tx
    .delete(expoPushSubscriptions)
    .where(eq(expoPushSubscriptions.expoToken, expoToken));
}

export interface PendingEmailRow {
  notificationId: number;
  notificationType: number;
  actorId: number | null;
  read: boolean;
  /** The NOTIFICATION's, not the queue row's — compared to `last_seen_at`. */
  createdAt: Date;
  rootPostId: number | null;
  postId: number | null;
  /** The row's own group — what the email's links are built from (OSO-883). */
  groupId: number | null;
  data: Record<string, unknown>;
  /** Listed in the bell: only then can a visit have shown it (OSO-1298). */
  inBell: boolean;
}

/** One bundle a run of the send job holds. `attempts` is its fencing token. */
export interface EmailBatch {
  id: number;
  notificationIds: number[];
  attempts: number;
  /**
   * Taken over from an earlier run, with rows queued since then still waiting.
   * The run that takes it may have been their only job.
   */
  leavesQueued: boolean;
}

/**
 * How long after a failed attempt the next one may start: 1, 5 and 15 minutes,
 * so four attempts span about 21 minutes. Long enough to sit out a database
 * failover or a key store restart, and well inside the hour, so a bundle is
 * settled before the job of anything queued after it comes due.
 */
export const EMAIL_BATCH_RETRY_SECONDS = [60, 300, 900] as const;
/** Runs that may work on one bundle before it is given up. */
export const EMAIL_BATCH_MAX_ATTEMPTS = EMAIL_BATCH_RETRY_SECONDS.length + 1;
/**
 * How long a run may hold a bundle it has not yet handed to the transport.
 * Short on purpose: the reads and the build take a second or two. A run that
 * outlives it may still send if nobody took the bundle meanwhile; if somebody
 * did, `attempts` has moved and its stamp fails (`markEmailBatchSendingForJob`).
 */
export const EMAIL_BATCH_LEASE_SECONDS = 60;
/** The same once the transport has it: past its 30 s ceiling and any rate-limit wait. */
export const EMAIL_BATCH_SENDING_LEASE_SECONDS = 600;
/** How long a bundle's row is kept. It holds ids, no text. */
export const EMAIL_BATCH_RETENTION_DAYS = 30;

/**
 * TAKE one user's bundle to send, or say there is none (OSO-1616 #14).
 *
 * A NEW bundle is the user's whole queue, if and only if its OLDEST row has
 * waited `minAgeMinutes`; otherwise nothing is taken, and `nextDueInSeconds`
 * says when it will be: the caller queues the run for then, because that
 * row's own send may have been dropped for this run (`QUEUES.emailFlush`). Everything queued is taken, young rows included: the email is
 * about what is waiting NOW, and the next one can then only be triggered by a
 * row queued after this one, an hour later at the earliest.
 *
 * Taking still clears the queue, in one DELETE ... RETURNING, but the ids now
 * land in `notification_email_batches` in the same transaction. A run that
 * stops or throws after this commits leaves the bundle `pending`, and the next
 * run for the user finds it here FIRST:
 *
 *   - held (`locked_until` ahead: another run has it, or its next attempt
 *     is not due yet): `busyForSeconds`, and nothing new is taken beside it;
 *   - `sending` with its lease run out: the worker died in or around the
 *     transport call. It may have been delivered, so it is closed as `failed`
 *     (`send_interrupted`) and never sent again;
 *   - `pending` and out of attempts: closed as `failed`
 *     (`attempts_exhausted`), so a bundle that cannot be built does not hold
 *     up the user's later mail;
 *   - otherwise it is taken again, AS IT WAS. What has been queued since
 *     stays queued (`leavesQueued`), and the caller queues a run for it an
 *     hour on: folded in, it would be lost with a bundle that fails.
 *
 * The queue row no longer copies `notification_type`/`data` (quirk Q9): it is a
 * real foreign key now, so the copy could only ever disagree with the original.
 */
export async function takeEmailBatchForJob(
  ctx: DataContext,
  userId: number,
  minAgeMinutes: number,
): Promise<{
  taken: EmailBatch | { busyForSeconds: number } | null;
  /** An earlier bundle this take closed unsent. Committed with it; the caller reports it. */
  gaveUp: { batchId: number; reason: "send_interrupted" | "attempts_exhausted" } | null;
  /**
   * Nothing taken but rows still queued, none of them due: the seconds until
   * the oldest is. The caller queues the next run for then, because the job
   * those rows' own sends would have made may have been dropped for this one
   * (`QUEUES.emailFlush`). Absent when nothing is queued.
   */
  nextDueInSeconds?: number;
}> {
  // One take per user at a time, and the lock the previous build's claim takes
  // too. Without it two runs racing on replicas both see the due row in their
  // snapshot, and the second takes whatever was queued in between and mails it
  // seconds after the first. After the lock the snapshot is fresh.
  await ctx.tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended('email_claim:' || ${userId}::text, 0))`,
  );
  const lease = sql`now() + make_interval(secs => ${EMAIL_BATCH_LEASE_SECONDS})`;

  const [open] = await ctx.tx
    .select({
      id: notificationEmailBatches.id,
      status: notificationEmailBatches.status,
      attempts: notificationEmailBatches.attempts,
      heldForSeconds: sql<number>`coalesce(ceil(extract(epoch FROM ${notificationEmailBatches.lockedUntil} - now())), 0)::int`,
    })
    .from(notificationEmailBatches)
    .where(
      and(
        eq(notificationEmailBatches.userId, userId),
        inArray(notificationEmailBatches.status, ["pending", "sending"]),
      ),
    )
    .for("update");

  let gaveUp: { batchId: number; reason: "send_interrupted" | "attempts_exhausted" } | null = null;
  if (open) {
    if (open.heldForSeconds > 0) {
      return { taken: { busyForSeconds: open.heldForSeconds }, gaveUp: null };
    }
    const giveUp =
      open.status === "sending"
        ? "send_interrupted"
        : open.attempts >= EMAIL_BATCH_MAX_ATTEMPTS
          ? "attempts_exhausted"
          : null;
    if (giveUp == null) {
      const [taken] = await ctx.tx
        .update(notificationEmailBatches)
        .set({ attempts: sql`${notificationEmailBatches.attempts} + 1`, lockedUntil: lease })
        .where(eq(notificationEmailBatches.id, open.id))
        .returning({
          id: notificationEmailBatches.id,
          notificationIds: notificationEmailBatches.notificationIds,
          attempts: notificationEmailBatches.attempts,
        });
      const [beside] = await ctx.tx
        .select({ id: pendingNotificationEmails.id })
        .from(pendingNotificationEmails)
        .where(eq(pendingNotificationEmails.userId, userId))
        .limit(1);
      return { taken: { ...taken!, leavesQueued: beside != null }, gaveUp: null };
    }
    await ctx.tx
      .update(notificationEmailBatches)
      .set({ status: "failed", reason: giveUp, lockedUntil: null })
      .where(eq(notificationEmailBatches.id, open.id));
    gaveUp = { batchId: open.id, reason: giveUp };
  }

  const claimed = await ctx.tx
    .delete(pendingNotificationEmails)
    .where(
      and(
        eq(pendingNotificationEmails.userId, userId),
        sql`EXISTS (SELECT 1 FROM pending_notification_emails due
                     WHERE due.user_id = ${userId}
                       AND due.created_at <= now() - make_interval(mins => ${minAgeMinutes}))`,
      ),
    )
    .returning({ notificationId: pendingNotificationEmails.notificationId });
  if (claimed.length === 0) {
    const [oldest] = await ctx.tx
      .select({
        // NULL when nothing is queued (min() of no rows); kept NULL here,
        // where `greatest(0, …)` would make it 0 and a run that loops.
        dueInSeconds: sql<number | null>`ceil(extract(epoch FROM
          min(${pendingNotificationEmails.createdAt}) + make_interval(mins => ${minAgeMinutes}) - now()))::int`,
      })
      .from(pendingNotificationEmails)
      .where(eq(pendingNotificationEmails.userId, userId));
    const dueIn = oldest?.dueInSeconds;
    return dueIn == null
      ? { taken: null, gaveUp }
      : { taken: null, gaveUp, nextDueInSeconds: Math.max(0, dueIn) };
  }

  const [created] = await ctx.tx
    .insert(notificationEmailBatches)
    .values({
      userId,
      notificationIds: claimed.map((c) => c.notificationId),
      lockedUntil: lease,
    })
    .returning({
      id: notificationEmailBatches.id,
      notificationIds: notificationEmailBatches.notificationIds,
      attempts: notificationEmailBatches.attempts,
    });
  return { taken: { ...created!, leavesQueued: false }, gaveUp };
}

/**
 * THE MEMBERS A FLUSH MAY HAVE BEEN LOST FOR: a queued row past its hour and
 * younger than `maxAgeHours`. `runEmailFlushSweepJob` queues a flush for each;
 * a member who already has one waiting costs nothing, pg-boss drops the send.
 * The upper bound keeps rows stranded before this sweep existed out of it: a
 * mail about something from weeks ago would be news to nobody. No index on
 * `created_at`: a scan of this table every ten minutes is cheaper than an
 * index written on every notification.
 */
export async function overdueEmailMembersForJob(
  ctx: DataContext,
  minAgeMinutes: number,
  maxAgeHours: number,
): Promise<number[]> {
  const rows = await ctx.tx
    .selectDistinct({ userId: pendingNotificationEmails.userId })
    .from(pendingNotificationEmails)
    .where(
      and(
        sql`${pendingNotificationEmails.createdAt} <= now() - make_interval(mins => ${minAgeMinutes})`,
        sql`${pendingNotificationEmails.createdAt} > now() - make_interval(hours => ${maxAgeHours})`,
      ),
    );
  return rows.map((r) => Number(r.userId));
}

/** This run's hold on `batch`: the row as it took it, and still open. */
const heldEmailBatch = (batch: EmailBatch, status: "pending" | "sending") =>
  and(
    eq(notificationEmailBatches.id, batch.id),
    eq(notificationEmailBatches.attempts, batch.attempts),
    eq(notificationEmailBatches.status, status),
  );

/**
 * The notifications of a bundle, as the mail is built from them. A deleted
 * one is not found. A DM key that cannot be had throws, and the caller counts
 * that as a failed attempt.
 */
export async function emailBatchRowsForJob(
  ctx: DataContext,
  notificationIds: number[],
): Promise<PendingEmailRow[]> {
  if (notificationIds.length === 0) return [];
  const rows = await ctx.tx
    .select({
      notificationId: notifications.id,
      notificationType: notifications.notificationType,
      actorId: notifications.actorId,
      read: notifications.read,
      createdAt: notifications.createdAt,
      rootPostId: notifications.rootPostId,
      postId: notifications.postId,
      groupId: notifications.groupId,
      data: notifications.data,
      inBell: notifications.inBell,
      subjectPostAnonymous: posts.isAnonymous,
    })
    .from(notifications)
    .leftJoin(posts, eq(posts.id, notifications.postId))
    .where(inArray(notifications.id, notificationIds))
    // Oldest first — by id until OSO-883 made ids random.
    .orderBy(asc(notifications.createdAt), asc(notifications.id));

  // The bundling window is an HOUR (EMAIL_DELAY_MINUTES) and the anonymise
  // window is five minutes, so an email about a post that was anonymised after
  // the notification is the NORMAL case, not the edge case.
  const resolved = rows.map(({ subjectPostAnonymous, ...row }) =>
    identityIsHidden({ ...row, subjectPostAnonymous })
      ? { ...row, data: anonymiseData(row.data) }
      : row,
  ) as PendingEmailRow[];
  return openDmExcerpts(ctx, resolved, (row) => row.notificationId, "throw");
}

/**
 * Stamp the bundle `sending`, committed BEFORE the transport is called. False
 * when this run no longer holds it (its lease ran out and another run took
 * it): the caller must not send.
 */
export async function markEmailBatchSendingForJob(
  ctx: DataContext,
  batch: EmailBatch,
): Promise<boolean> {
  const rows = await ctx.tx
    .update(notificationEmailBatches)
    .set({
      status: "sending",
      lockedUntil: sql`now() + make_interval(secs => ${EMAIL_BATCH_SENDING_LEASE_SECONDS})`,
    })
    .where(heldEmailBatch(batch, "pending"))
    .returning({ id: notificationEmailBatches.id });
  return rows.length === 1;
}

/** Close the bundle this run holds. `reason` says why it was skipped or failed. */
export async function finishEmailBatchForJob(
  ctx: DataContext,
  batch: EmailBatch,
  from: "pending" | "sending",
  outcome: { status: "sent" } | { status: "skipped" | "failed"; reason: string },
): Promise<void> {
  await ctx.tx
    .update(notificationEmailBatches)
    .set({
      status: outcome.status,
      reason: outcome.status === "sent" ? null : outcome.reason,
      lockedUntil: null,
    })
    .where(heldEmailBatch(batch, from));
}

/**
 * An attempt threw before anything was sent. Not the last one: the bundle is
 * held until its next attempt is due, and that wait in seconds is returned for
 * the follow-up job. The last one: it is closed as `failed`, and `wait` is
 * `null`. `held` is false when this run no longer had the bundle (another
 * took it): nothing was changed, and it is not this run's to retry or report.
 */
export async function releaseEmailBatchForJob(
  ctx: DataContext,
  batch: EmailBatch,
): Promise<{ held: boolean; wait: number | null }> {
  const wait = EMAIL_BATCH_RETRY_SECONDS[batch.attempts - 1] ?? null;
  const rows = await ctx.tx
    .update(notificationEmailBatches)
    .set(
      wait == null
        ? { status: "failed", reason: "attempts_exhausted", lockedUntil: null }
        : { lockedUntil: sql`now() + make_interval(secs => ${wait})` },
    )
    .where(heldEmailBatch(batch, "pending"))
    .returning({ id: notificationEmailBatches.id });
  return { held: rows.length === 1, wait };
}

/** The nightly purge: bundles past their retention, whatever became of them. */
export async function deleteOldEmailBatchesForJob(
  ctx: DataContext,
  cutoff: Date,
  limit: number,
): Promise<number> {
  const rows = await ctx.tx.execute(sql`
    DELETE FROM notification_email_batches
     WHERE id IN (
       SELECT id FROM notification_email_batches
        WHERE created_at < ${cutoff.toISOString()}::timestamptz
        LIMIT ${limit})
    RETURNING 1`);
  return rows.length;
}

/**
 * Who gets a digest this hour.
 *
 * Two populations, and the second one is the one that is easy to forget: a
 * member who has never opened the settings page has NO preferences row, so
 * they inherit the defaults and must be included at the default hour. The
 * plugin had the same union and the same comment.
 *
 * A GROUP'S BOT IS IN NEITHER. It is `active = true` (deliberately — see
 * `modules/bots/lifecycle.ts`) and never opens a settings page, so it landed
 * squarely in the implicit population and got a digest mailed to its
 * `@bots.theta.invalid` address every single day, which the relay answered
 * with `421 4.4.0 Unable to lookup DNS`. Excluded in BOTH arms, not just the
 * implicit one: a preferences row for a bot should be impossible, and this is
 * not the query to find out it was not.
 */
export async function usersDueForDigestForJob(
  ctx: DataContext,
  input: {
    /**
     * THE INSTANT, NOT AN HOUR — and that is the change §1.13 forces.
     *
     * This used to take one `hour`, computed once in `jobs.ts` from the
     * PLATFORM zone, and compared to every user's `digest_hour`. With a
     * per-user `timezone` column that predicate is wrong for everyone who is
     * not in the platform's zone, and the column would be a field the API
     * advertises and the only job that reads the hour silently ignores.
     *
     * So the hour is derived PER ROW, inside the query, from each user's own
     * zone. `timezone` is NOT NULL with a real default (drizzle/0016), so
     * there is no COALESCE and no row that cannot be evaluated.
     *
     * It is bound as an ISO STRING and cast, not as a `Date`: postgres.js
     * refuses a Date in a raw `sql` fragment's parameter list (a typed drizzle
     * column knows to serialize it; a hand-written fragment does not).
     */
    now: Date;
    /** For the implicit population below: the platform's own local hour. */
    defaultHourNow: number;
    defaultHour: number;
    defaultDigestOn: boolean;
    /**
     * THE ZONE A ROW WHOSE OWN ZONE THIS SERVER DOES NOT RECOGNISE FALLS BACK
     * TO — the platform zone. See the query for why a fallback exists at all.
     */
    fallbackZone: string;
  },
): Promise<number[]> {
  /**
   * `AT TIME ZONE` is only ever handed a name `pg_timezone_names` contains.
   *
   * `AT TIME ZONE 'nonsense'` does not return NULL — it RAISES, and this is a
   * single statement over every preferences row on the platform, so one
   * unrecognised value takes the whole hourly sweep down and NOBODY gets a
   * digest. The write boundary (`canonicalTimeZone`, called by
   * `PATCH /me/notification-preferences`) is what stops such a value being
   * stored; this is the second line, for the value that got in anyway — a row
   * written before the check existed, a direct SQL fix by an operator, or a
   * server whose tzdata shrank under a running database.
   *
   * The LEFT JOIN makes the recognition a JOIN rather than a predicate, so the
   * argument to `AT TIME ZONE` is either a name Postgres just read out of its
   * own catalogue or the fallback — never the raw column. That holds whatever
   * order the planner evaluates the WHERE clause in, which an `IN (SELECT name
   * FROM pg_timezone_names)` guard would not.
   *
   * The fallback is resolved through the SAME catalogue and degrades to `UTC`,
   * so a misconfigured `THETA_LOCAL_TIME_ZONE` cannot reintroduce the raise it
   * is here to prevent. A member with an unrecognised zone gets their digest
   * at the platform's hour rather than not at all.
   *
   * `zones` IS MATERIALIZED so the 487-row catalogue is scanned once and hash
   * joined, not re-read per preferences row.
   *
   * `now` is bound as an ISO STRING and cast: postgres.js refuses a `Date` in
   * a raw fragment's parameter list (a typed drizzle column knows how to
   * serialize one; a hand-written fragment does not).
   */
  const raw = await ctx.tx.execute(sql`
    WITH zones AS MATERIALIZED (
      SELECT name FROM pg_timezone_names
    ),
    fallback AS (
      SELECT COALESCE(max(name), 'UTC') AS name
        FROM zones
       WHERE lower(name) = lower(${input.fallbackZone})
    )
    SELECT np.user_id
      FROM notification_preferences np
      JOIN users u ON u.id = np.user_id AND u.is_bot = false
                  AND u.active AND NOT u.staged AND u.deleted_at IS NULL
      CROSS JOIN fallback f
      LEFT JOIN zones z ON lower(z.name) = lower(np.timezone)
     WHERE np.daily_digest = true
       AND EXTRACT(
             hour FROM ${input.now.toISOString()}::timestamptz
                       AT TIME ZONE COALESCE(z.name, f.name)
           )::int = np.digest_hour
  `);

  const ids = (raw as unknown as Record<string, unknown>[]).map((r) =>
    Number(r["user_id"]),
  );

  if (input.defaultDigestOn && input.defaultHourNow === input.defaultHour) {
    const implicit = await ctx.tx
      .select({ id: users.id })
      .from(users)
      .where(
        and(
          eq(users.active, true),
          eq(users.staged, false),
          eq(users.isBot, false),
          isNull(users.deletedAt),
          sql`NOT EXISTS (
            SELECT 1 FROM notification_preferences np WHERE np.user_id = ${users.id}
          )`,
        ),
      );
    ids.push(...implicit.map((r) => r.id));
  }

  return [...new Set(ids)];
}

/** When this user last got a digest — the double-send guard reads it. */
export async function lastDigestAtForJob(
  ctx: DataContext,
  userId: number,
): Promise<Date | null> {
  const [row] = await ctx.tx
    .select({ lastDigestAt: notificationPreferences.lastDigestAt })
    .from(notificationPreferences)
    .where(eq(notificationPreferences.userId, userId))
    .limit(1);
  return row?.lastDigestAt ?? null;
}

/** Record a digest send, creating the preferences row if there is none. */
export async function markDigestSentForJob(
  ctx: DataContext,
  userId: number,
  at: Date,
): Promise<void> {
  await ctx.tx
    .insert(notificationPreferences)
    .values({ userId, lastDigestAt: at })
    .onConflictDoUpdate({
      target: notificationPreferences.userId,
      set: { lastDigestAt: at, updatedAt: new Date() },
    });
}

/**
 * Groups this user's digest leaves out: the ones they MUTED, and the ones they
 * ticked out of the digest specifically (`digest_override = false`).
 *
 * TWO REASONS, ONE LIST, because the digest has one question to ask. They are
 * genuinely independent settings — the case `digest_override` exists for is the
 * reverse of muting, staying in the summary while the pings for a busy group
 * are switched off — but `muted` still wins outright, which is what putting
 * them in the same list says.
 */
export async function digestExcludedGroupIdsForJob(
  ctx: DataContext,
  userId: number,
): Promise<number[]> {
  const rows = await ctx.tx
    .select({ groupId: groupNotificationOverrides.groupId })
    .from(groupNotificationOverrides)
    .where(
      and(
        eq(groupNotificationOverrides.userId, userId),
        or(
          eq(groupNotificationOverrides.muted, true),
          eq(groupNotificationOverrides.digestOverride, false),
        ),
      ),
    );
  return rows.map((r) => r.groupId);
}

export interface DigestPostRow {
  id: number;
  rootId: number;
  groupId: number | null;
  groupName: string | null;
  authorId: number | null;
  authorName: string | null;
  /** The author's photo, for the card's face (OSO-1130). Avatars are public tier. */
  authorAvatarUploadId: number | null;
  isAnonymous: boolean;
  bodyRaw: string;
  isComment: boolean;
  createdAt: Date;
  /** `posts.reply_count`: the comment count the feed's card carries. */
  replyCount: number;
}

/**
 * The predicate ALL THREE digest post reads share: alive, in a group the
 * viewer is an active member of, and readable by them — group AND container.
 *
 * Written once because `digestRootPostsFor` and `digestClusterCommentsFor` run
 * SECOND and THIRD, over ids the first read handed them — and a later query
 * that forgot one of these clauses is exactly how the root of a comment comes
 * to quote a body out of a group the reader may not see.
 *
 * `postReadable`, NOT `groupVisible` — the container half is not optional here
 * `posts` holds `container_type = 'event'` rows carrying a denormalised
 * `group_id`, and the `posts_all` RLS policy underneath is group-only
 * (`USING app_can_see_group_content(group_id)`), so there is no backstop: a
 * reader that keys on `group_id` alone admits an event discussion on the
 * GROUP's terms rather than the EVENT's. `src/data/content.ts` (see the header
 * on `feedContainerSql`) describes the same omission as a measured leak, and
 * `postReadable` — `postVisible` AND `postContainerVisible`, so `eventVisible`
 * for the container — is the predicate `src/db/visibility.ts` says every
 * reader that resolves a post row must carry.
 *
 * The membership clause above narrows this a long way already, so the two
 * cases it really closes are an event the discussion's group has since been
 * removed from, and an event that has been deleted out from under a
 * discussion that deletes did not cascade to. Both mail a body from a
 * container `/events/*` answers 404 for, which is enough.
 */
function digestReadable(viewerId: number): SQL[] {
  return [
    isNull(posts.deletedAt),
    isNull(posts.hiddenAt),
    /**
     * AND PUBLISHED (OSO-490). The digest mails bodies out of the app, where
     * nothing can dim a post or say "videoen kommer om lidt": a row still
     * waiting on its transcode would arrive in somebody's inbox as an ordinary
     * post, linking to an address that answers 404 for them until the job
     * lands. `publishedRow` admits the AUTHOR's own row, and the three digest
     * reads exclude those anyway (`ne(posts.authorId, viewerId)`) — the digest
     * is about what other people wrote — so in practice this is the bare
     * `IS NOT NULL`, spelled through the one predicate rather than by hand so
     * it cannot drift from every other reader's.
     */
    publishedRow(posts.publishedAt, posts.authorId, { id: viewerId }),
    // Only groups the user actually belongs to: the digest is about "your
    // groups", not about every public group on the platform.
    sql`EXISTS (
      SELECT 1 FROM memberships m
      WHERE m.group_id = ${posts.groupId}
        AND m.user_id = ${viewerId}
        AND m.status = 'active'
    )`,
    postReadable(posts.groupId, posts.containerType, posts.containerId, viewerId),
  ];
}

/**
 * NOTHING BY SOMEBODY THE VIEWER BLOCKED (OSO-2231). The digest is built from
 * posts and events, not from notification rows, so the chokepoint's block
 * filter (`withoutBlocked`, modules/notifications/service.ts) never sees it:
 * the same rule, here. An anonymous post stays in: leaving it out would say
 * who wrote it.
 */
function digestNotBlocked(viewerId: number, authorId: SQLWrapper, isAnonymous?: SQLWrapper): SQL {
  const notBlocked = sql`NOT EXISTS (SELECT 1 FROM dm_blocks b
                                      WHERE b.user_id = ${viewerId} AND b.blocked_user_id = ${authorId})`;
  return isAnonymous ? sql`(${isAnonymous} OR ${notBlocked})` : notBlocked;
}

/**
 * What has happened in the viewer's groups since `since`.
 *
 * Runs as the USER (`withData({id: userId})`), not as the system — so the
 * digest is filtered by the very same visibility predicate and the very same
 * RLS policies as the feed the user would see if they opened the app. That is
 * the property the old digest achieved by routing through `Theta::FeedQuery`,
 * stated here as a rule rather than as a happy accident of which query object
 * got reused.
 */
export async function digestPostsFor(
  ctx: DataContext,
  input: { since: Date; limit: number; excludedGroupIds: number[] },
): Promise<DigestPostRow[]> {
  const viewerId = ctx.viewer.id;
  if (viewerId == null) return [];

  const conditions = [
    ...digestReadable(viewerId),
    gt(posts.createdAt, input.since),
    ne(posts.authorId, viewerId),
    digestNotBlocked(viewerId, posts.authorId, posts.isAnonymous),
    // OSO-1209: an event's feed card is not news of its own; the event was
    // announced by its own notification.
    isNull(posts.eventId),
  ];
  if (input.excludedGroupIds.length > 0) {
    conditions.push(notInArray(posts.groupId, input.excludedGroupIds));
  }
  /**
   * A THREAD THE MEMBER MUTED IS NOT NEWS TO THEM EITHER (OSO-1640): neither
   * the post nor anything new under it, so its cluster never forms — the root
   * strip and the cluster's comments are reached only through these rows. No
   * mention exception here: the digest has no mention section, and being
   * named still arrives as its own notification. Asked only of somebody with
   * a post mute, so nobody else pays the walk to the root per row.
   */
  const [anyMute] = await ctx.tx
    .select({ one: sql<number>`1` })
    .from(postMutes)
    .where(eq(postMutes.userId, viewerId))
    .limit(1);
  if (anyMute) {
    conditions.push(
      sql`NOT EXISTS (SELECT 1 FROM post_mutes pmu
                       WHERE pmu.user_id = ${viewerId} AND pmu.post_id = ${rootPostIdSql(posts.id)})`,
    );
  }

  const rows = await ctx.tx
    .select({
      id: posts.id,
      /**
       * THE FULL UPWARD WALK, not `coalesce(parent_id, id)`.
       *
       * That two-level unroll was bug F-5 (see the header on
       * `src/data/thread.ts`), and it was harmless here only for as long as
       * `rootId` was interpolated into a URL and nothing else. The digest now
       * CLUSTERS on it and hands it to `digestRootPostsFor`, and the corpus
       * really contains depth 3, 4 and 5 — so a reply to a comment either
       * formed a cluster of its own with no lead and no context, or drew a
       * context strip quoting A COMMENT as though it were the post, linking to
       * `/grupper/{slug}/opslag/{commentId}` for an id that is not a post.
       *
       * `rootPostIdSql` carries its own `.mapWith(Number)`, which is the other
       * half of the same class of bug: a raw `sql` fragment has no column type
       * for drizzle to decode with, so an unmapped one comes back as text and
       * `"12" !== 12` puts every comment in a cluster of its own.
       */
      rootId: rootPostIdSql(posts.id),
      groupId: posts.groupId,
      groupName: groups.name,
      authorId: posts.authorId,
      authorName: users.name,
      authorAvatarUploadId: users.avatarUploadId,
      isAnonymous: posts.isAnonymous,
      bodyRaw: posts.bodyRaw,
      isComment: sql<boolean>`${posts.parentId} IS NOT NULL`,
      createdAt: posts.createdAt,
      replyCount: posts.replyCount,
    })
    .from(posts)
    .leftJoin(groups, eq(groups.id, posts.groupId))
    .leftJoin(users, eq(users.id, posts.authorId))
    .where(and(...conditions))
    .orderBy(desc(posts.createdAt))
    .limit(input.limit);

  return rows as DigestPostRow[];
}

/** The root of a cluster whose comments are new but whose post is not. */
export interface DigestRootRow {
  id: number;
  groupId: number | null;
  groupName: string | null;
  authorId: number | null;
  authorName: string | null;
  isAnonymous: boolean;
  bodyRaw: string;
}

/**
 * The posts named by `ids`, for the muted context strip above a cluster of
 * comments on an OLDER post.
 *
 * A SECOND BATCHED READ, not a self-join on `digestPostsFor`
 * (`discourse-plugin/lib/theta/digest_mailer.rb:71` did the same thing with
 * `Post.where(topic_id: orphan_topic_ids, post_number: 1)`). Joining the root
 * onto that query would put a second copy of every new post's own body on its
 * own row, and it would mean editing the most delicate predicate in this file
 * — membership, group visibility, excluded groups — to serve a case that
 * only applies to the rows it does NOT return.
 *
 * NO EXCLUDED-GROUP CLAUSE, and it is not an omission (OSO-395). A root is
 * reached only through a NEW COMMENT, and `digestPostsFor` has already put
 * that comment through `excludedGroupIds` — which a comment answers for its
 * root, because it carries the root's `group_id`: `POST /posts` writes a
 * reply with `parent.groupId`, and the one place that ever changes it,
 * `replaceEventGroups`, re-points a whole container in a single statement.
 * A root in a muted group, or in one ticked out of the digest, therefore has
 * no comment here to be reached by.
 *
 * NO AUTHOR EXCLUSION, deliberately: `digestPostsFor` skips the viewer's own
 * writing, but "somebody commented on YOUR post" is the single most
 * interesting line a digest can carry, and its context strip is the viewer's
 * own post.
 */
export async function digestRootPostsFor(
  ctx: DataContext,
  ids: number[],
): Promise<DigestRootRow[]> {
  const viewerId = ctx.viewer.id;
  if (viewerId == null || ids.length === 0) return [];

  const rows = await ctx.tx
    .select({
      id: posts.id,
      groupId: groups.id,
      groupName: groups.name,
      authorId: posts.authorId,
      authorName: users.name,
      isAnonymous: posts.isAnonymous,
      bodyRaw: posts.bodyRaw,
    })
    .from(posts)
    .leftJoin(groups, eq(groups.id, posts.groupId))
    .leftJoin(users, eq(users.id, posts.authorId))
    .where(
      and(
        ...digestReadable(viewerId),
        inArray(posts.id, ids),
        // Not as context either (OSO-2231): the builder drops a cluster with no root.
        digestNotBlocked(viewerId, posts.authorId, posts.isAnonymous),
      ),
    );

  return rows as DigestRootRow[];
}

/** A new comment in a cluster, carrying that cluster's TRUE total. */
export interface DigestClusterCommentRow extends DigestPostRow {
  /**
   * How many new comments the cluster has ALTOGETHER — not how many of them
   * this row set contains. It is what "+ N kommentarer mere" subtracts from.
   */
  clusterTotal: number;
}

/**
 * THE FIRST `perRoot` NEW COMMENTS OF EACH CLUSTER, AND HOW MANY THERE REALLY
 * are — a THIRD batched read, and the reason it exists.
 *
 * `digestPostsFor` answers "what happened", newest first, capped. The clusters
 * and their ordering come from it and it is the right read for that. It is the
 * WRONG read to split three-and-the-rest from, and the split used to be taken
 * off it anyway:
 *
 *   · the rows it returns for a busy post are the NEWEST comments on it, so
 *     "the first three" were three from the middle of the conversation,
 *     presented as its opening; and
 *   · the remainder was `fetched - 3` rather than `all - 3`, so "+ N
 *     kommentarer mere" undercounted the tail by however much the fetch cap
 *     had already swallowed — the exact silent truncation OSO-451 claimed not
 *     to do.
 *
 * COUNT PER ROOT, rather than fetch more and hope. `count(*) OVER (PARTITION
 * BY root)` is the whole cluster by construction, so the number is honest at
 * any volume and there is no cap to tune.
 *
 * WALKS DOWN, not up. The comments of a cluster are the descendants of its
 * root, and `src/data/thread.ts` measured the two directions: one walk over a
 * thread beats a walk per row of the corpus by three orders of magnitude. The
 * recursive term descends THROUGH hidden and deleted comments and filters only
 * the rows it returns, exactly as `threadAuthorIds` does — a live reply under
 * a hidden comment is still new activity on the post.
 *
 * NO EXCLUDED-GROUP CLAUSE, and it is not an omission: a comment carries its
 * parent's `group_id`, and the roots this is called with have already been
 * through that filter in `digestPostsFor` — directly when the root is itself
 * new, and through the comment `digestRootPostsFor` found it from when it is
 * not. Muted and ticked-out-of-the-digest are one list there (OSO-395), so
 * this inheritance honours both.
 */
export async function digestClusterCommentsFor(
  ctx: DataContext,
  input: { rootIds: number[]; since: Date; perRoot: number },
): Promise<DigestClusterCommentRow[]> {
  const viewerId = ctx.viewer.id;
  if (viewerId == null || input.rootIds.length === 0) return [];

  const rows = await ctx.tx.execute<{
    root_id: string | number;
    id: string | number;
    group_id: string | number | null;
    group_name: string | null;
    author_id: string | number | null;
    author_name: string | null;
    author_avatar_upload_id: string | number | null;
    is_anonymous: boolean;
    body_raw: string;
    reply_count: number;
    /** A raw `execute` bypasses drizzle's column mapping: this is a string. */
    created_at: string;
    cluster_total: string | number;
  }>(sql`
    WITH RECURSIVE thread AS (
      SELECT c.id, c.parent_id AS root_id
        FROM posts c
       WHERE c.parent_id IN (${sql.join(
         input.rootIds.map((id) => sql`${id}`),
         sql`, `,
       )})
      UNION ALL
      SELECT c.id, t.root_id
        FROM posts c JOIN thread t ON c.parent_id = t.id
    ),
    new_comments AS (
      SELECT t.root_id,
             posts.id,
             posts.group_id,
             dg.name AS group_name,
             posts.author_id,
             du.name AS author_name,
             du.avatar_upload_id AS author_avatar_upload_id,
             posts.is_anonymous,
             posts.body_raw,
             posts.reply_count,
             posts.created_at,
             row_number() OVER (PARTITION BY t.root_id
                                    ORDER BY posts.created_at, posts.id) AS rn,
             count(*) OVER (PARTITION BY t.root_id) AS cluster_total
        FROM thread t
        JOIN posts ON posts.id = t.id
        LEFT JOIN groups dg ON dg.id = posts.group_id
        LEFT JOIN users du ON du.id = posts.author_id
       WHERE ${sql.join(digestReadable(viewerId), sql` AND `)}
         AND posts.created_at > ${input.since.toISOString()}::timestamptz
         AND posts.author_id <> ${viewerId}
         AND ${digestNotBlocked(viewerId, posts.authorId, posts.isAnonymous)}
    )
    SELECT * FROM new_comments
     WHERE rn <= ${input.perRoot}
     ORDER BY root_id, rn`);

  return [...rows].map((r) => ({
    id: Number(r.id),
    rootId: Number(r.root_id),
    groupId: r.group_id == null ? null : Number(r.group_id),
    groupName: r.group_name,
    authorId: r.author_id == null ? null : Number(r.author_id),
    authorName: r.author_name,
    authorAvatarUploadId: r.author_avatar_upload_id == null ? null : Number(r.author_avatar_upload_id),
    isAnonymous: r.is_anonymous,
    bodyRaw: r.body_raw,
    isComment: true,
    createdAt: new Date(r.created_at),
    replyCount: Number(r.reply_count),
    clusterTotal: Number(r.cluster_total),
  }));
}
/**
 * `"events"."id"` WRITTEN OUT, BECAUSE A COLUMN IN A `sql` TEMPLATE LOSES ITS
 * table in the SELECT list of a join-free query.
 *
 * Drizzle rewrites every column chunk of a `sql` template in the SELECT LIST
 * to a bare identifier when the query has no joins (`buildSelection`,
 * `isSingleTable`). `${events.id}` therefore renders as `"id"` — and a bare
 * identifier inside a correlated subquery binds to the SUBQUERY's scope first,
 * wherever that scope has an `id` of its own:
 *
 *     SELECT array_agg(r.user_id) FROM event_rsvps r
 *     WHERE r.event_id = "id"              -- r.id, not events.id
 *
 *     SELECT g.name FROM event_groups eg JOIN groups g ON g.id = eg.group_id
 *     WHERE eg.event_id = "id"             -- g.id, not events.id
 *
 * Both compile. Both answer correctly only when the two ids coincide, which
 * in a test with one event and one RSVP they do — `r.event_id = r.id` is
 * 1 = 1 — and in production they do not: the reminder job named no group and
 * reached nobody. `event_groups` was unaffected only because it has no `id`.
 *
 * This is the same trap `findLiveGroupInviteLink` documents in `./auth.ts`,
 * where the count silently read zero. The rule from both: in the SELECT LIST
 * of a query with no joins, spell the outer column out. A WHERE clause is
 * safe — drizzle qualifies columns everywhere except here.
 */
const EVENTS_ID = sql`"events"."id"`;

export interface DigestEventRow {
  id: number;
  title: string;
  startsAt: Date;
  location: string | null;
  createdAt: Date;
}

/**
 * New and upcoming events in the viewer's groups. Same viewer rule as above.
 *
 * TWO LOWER BOUNDS, AND THEY ARE NOT THE SAME DATE (OSO-391). `created` is
 * "what appeared since the member last looked", so it takes the digest's
 * `since` — the same value `digestPostsFor` gets. `upcoming` is "what is
 * ahead of them", so it takes `now`. Collapsing the two — which is what
 * passing `now` for both did — made `created` a window from now to now, i.e.
 * always empty, so a new event three weeks out reached nobody: too far off
 * for the 14-day `upcoming` window, and silent on push and e-mail since
 * `eventCreated` became opt-in. Passing `since` for both instead would fix
 * that and file an event that started yesterday under "Kommende".
 *
 * BOTH BUCKETS ARE STILL BOUNDED BELOW BY `now` ON `starts_at`. "New" is about
 * when the row appeared, but a digest section is a list of things to go to:
 * somebody entering last Tuesday's meeting into the calendar today would
 * otherwise be announced under "Nye begivenheder". The mail now names the
 * date, so it would at least read as past rather than as an invitation — but
 * an event that has already STARTED is still out of both buckets, which is the
 * rule `upcoming` has always had.
 */
export async function digestEventsFor(
  ctx: DataContext,
  input: { since: Date; now: Date; until: Date; limit: number; excludedGroupIds: number[] },
): Promise<{ created: DigestEventRow[]; upcoming: DigestEventRow[] }> {
  const viewerId = ctx.viewer.id;
  if (viewerId == null) return { created: [], upcoming: [] };

  const inMyGroups = sql`EXISTS (
    SELECT 1 FROM event_groups eg
    JOIN memberships m ON m.group_id = eg.group_id
    WHERE eg.event_id = ${events.id}
      AND m.user_id = ${viewerId}
      AND m.status = 'active'
      ${
        input.excludedGroupIds.length > 0
          ? sql`AND eg.group_id NOT IN (${sql.join(
              input.excludedGroupIds.map((id) => sql`${id}`),
              sql`, `,
            )})`
          : sql``
      }
  )`;

  const base = [
    isNull(events.deletedAt),
    isNull(events.cancelledAt),
    inMyGroups,
    eventListed(events.id, events.isPrivate, viewerId, EVENT_ROW),
    // OSO-1228: an event the member switched off is not listed to them either.
    sql`NOT EXISTS (SELECT 1 FROM event_mutes dmu
                     WHERE dmu.event_id = ${events.id} AND dmu.user_id = ${viewerId})`,
    digestNotBlocked(viewerId, events.authorId),
  ];

  const columns = {
    id: events.id,
    title: events.title,
    startsAt: events.startsAt,
    location: events.location,
    createdAt: events.createdAt,
  };

  const created = await ctx.tx
    .select(columns)
    .from(events)
    .where(
      and(
        ...base,
        gt(events.createdAt, input.since),
        gte(events.startsAt, input.now),
        ne(events.authorId, viewerId),
      ),
    )
    .orderBy(desc(events.createdAt))
    .limit(input.limit);

  const upcoming = await ctx.tx
    .select(columns)
    .from(events)
    .where(
      and(...base, gte(events.startsAt, input.now), lte(events.startsAt, input.until)),
    )
    .orderBy(asc(events.startsAt))
    .limit(input.limit);

  return { created, upcoming };
}

/**
 * THE INVITE LIST OUTLIVES ITS EVENT BY 30 DAYS, NOT FOREVER — invite-only
 * events (theta-internal/plans/superpowers/specs/2026-10-30-invite-only-events.md). Deletes up
 * to `limit` `event_invitees` rows whose event ENDED before `cutoff`
 * (`coalesce(ends_at, starts_at)`, the end when it has one) or was soft-deleted
 * (a hard delete cascades). Returns how many went, so the nightly
 * `runPurgeExpiredDataJob` can loop until a short batch. The e-mails are a
 * copy of a list kept outside Theta; nothing reads them after the event.
 *
 * Raw SQL by `ctid`: the table has no surrogate id, and the batch must be a
 * bounded subquery so the first run over a backlog holds no lock for long.
 */
export async function deleteExpiredEventInviteesForJob(
  ctx: DataContext,
  cutoff: Date,
  limit: number,
): Promise<number> {
  const rows = await ctx.tx.execute(sql`
    DELETE FROM event_invitees
    WHERE ctid IN (
      SELECT ei.ctid
        FROM event_invitees ei
        JOIN events e ON e.id = ei.event_id
       WHERE (e.deleted_at IS NOT NULL
              OR coalesce(e.ends_at, e.starts_at) < ${cutoff.toISOString()}::timestamptz)
         -- A day's invites by name stay for the 30-a-day cap that counts them (OSO-2342).
         AND (ei.user_id IS NULL OR ei.created_at < now() - interval '1 day')
       LIMIT ${limit}
    )
    RETURNING 1
  `);
  return (rows as unknown as unknown[]).length;
}

export interface DueEventRow {
  id: number;
  title: string;
  groupId: number | null;
  groupName: string | null;
  recipientIds: number[];
}

export interface ReminderWindow {
  from: Date;
  to: Date;
}

/**
 * WHAT MAKES AN EVENT DUE A REMINDER: live, not cancelled, not reminded yet,
 * and starting inside the window. One predicate for the read that lists the
 * events and for the claim of each, so the claim cannot take an event the
 * read would no longer list.
 */
function reminderDue(window: ReminderWindow): SQL {
  return and(
    isNull(events.deletedAt),
    isNull(events.cancelledAt),
    isNull(events.remindedAt),
    gte(events.startsAt, window.from),
    lte(events.startsAt, window.to),
  )!;
}

/** The events due a reminder, soonest first. Only their ids: see the claim. */
export async function dueEventReminderIdsForJob(
  ctx: DataContext,
  input: ReminderWindow & { limit: number },
): Promise<number[]> {
  const rows = await ctx.tx
    .select({ id: events.id })
    .from(events)
    .where(reminderDue(input))
    .orderBy(asc(events.startsAt))
    .limit(input.limit);
  return rows.map((r) => r.id);
}

/**
 * Stamp the event as reminded and say whom to remind, or null when it is no
 * longer due: somebody else got there first, or it was cancelled, deleted or
 * moved since the run listed it. The `reminded_at IS NULL` in `reminderDue` is
 * the whole idempotency guarantee, so two overlapping runs cannot
 * double-remind.
 *
 * THE ATTENDEES ARE READ AFTER THE STAMP, in a statement of their own. The
 * stamp takes the event's row lock, which a sign-up also takes, so it waits
 * for one in flight; a statement that starts after that sees its row, where
 * the stamp's own RETURNING would not.
 *
 * `group_*` is the event's FIRST group — the one linked earliest; by id until
 * OSO-883 made ids random — which is what the plugin used for the
 * notification's group name, slug and override lookup. An event in two groups
 * therefore honours the first group's mute setting only; that is existing
 * behaviour and is recorded as quirk QN6 rather than silently changed.
 */
export async function claimEventReminderForJob(
  ctx: DataContext,
  eventId: number,
  window: ReminderWindow,
  at: Date,
): Promise<DueEventRow | null> {
  const claimed = await ctx.tx
    .update(events)
    .set({ remindedAt: at })
    .where(and(eq(events.id, eventId), reminderDue(window)))
    .returning({ id: events.id });
  if (claimed.length === 0) return null;

  const [row] = await ctx.tx
    .select({
      id: events.id,
      title: events.title,
      groupId: sql<number | null>`(
        SELECT eg.group_id FROM event_groups eg
        WHERE eg.event_id = ${EVENTS_ID}
        ORDER BY eg.created_at, eg.group_id LIMIT 1
      )`,
      groupName: sql<string | null>`(
        SELECT g.name FROM event_groups eg JOIN groups g ON g.id = eg.group_id
        WHERE eg.event_id = ${EVENTS_ID}
        ORDER BY eg.created_at, eg.group_id LIMIT 1
      )`,
      recipientIds: sql<number[]>`coalesce((
        SELECT array_agg(r.user_id) FROM event_rsvps r
        WHERE r.event_id = ${EVENTS_ID} AND r.status IN ('going','interested')
      ), '{}')`,
    })
    .from(events)
    .where(eq(events.id, eventId));
  // Returning null here would commit the stamp with nobody reminded.
  if (!row) throw new Error(`event ${eventId} was stamped as reminded and then could not be read`);
  return { ...row, recipientIds: (row.recipientIds ?? []).map(Number) };
}

/**
 * Nobody is banned past their ban's end.
 *
 * IT RESTORES; IT DOES NOT ADMIT (OSO-558). The sweep used to set every lapsed
 * row to `active` unconditionally, and `canBan` has no status precondition on
 * purpose — an applicant and an `invited` placeholder are as bannable as a
 * member — so a temporary ban was a way THROUGH the approval queue: apply, get
 * temp-banned, and an hour after it lapses be a full member of a private group
 * nobody approved you for. The join path has guarded exactly this since it was
 * written (`PUT /groups/{ref}/membership`, the `admit` branch); the sweep is
 * that same decision on a schedule, and now actually makes it.
 *
 * `joined_at` is the only admission this table records — set on a join and on
 * an approval, never on a pending row, cleared by expel and reject — so it is
 * what decides. Someone the group never admitted goes back to the QUEUE, where
 * an admin answers for them; someone it did keeps the date they joined.
 *
 * They go back as `pending` rather than `invited` even where an invitation is
 * what they had: the row does not record which it was, and the queue is the
 * answer that cannot admit anybody by accident. No notification goes out — the
 * pending badge is a count of the queue and picks them up on its own, and an
 * admin being paged at 03:05 for a ban they set themselves is noise.
 *
 * THE ONE PLACE THIS IS STRICTER THAN THE JOIN PATH is deliberate. There,
 * `admit` is `joined_at IS NOT NULL || !wantsApproval`, because a group that
 * asks nobody's permission has nothing to admit somebody THROUGH — but the
 * join path is holding the person's own request when it decides that. A sweep
 * holds nothing. Putting a never-admitted row into an open group's queue costs
 * them one click on a group they can join freely; the other way round writes
 * somebody into a member list who never asked to be in it.
 */
export async function expireTempBansForJob(
  ctx: DataContext,
  now: Date,
): Promise<{
  restored: number;
  requeued: number;
  /** Members who left while suspended, whose row is now simply gone. */
  released: number;
  /** Suspensions that ran out — the job tells each of these members. */
  ended: { userId: number; groupId: number }[];
}> {
  const admitted = sql`${memberships.joinedAt} IS NOT NULL`;

  /**
   * OSO-1105: somebody who left while suspended kept a `banned` row so that
   * rejoining could not cut the suspension short (drizzle/0107). Once it has
   * run out they are just somebody who left — no row, not `active`: they did
   * not ask to come back.
   */
  const released = await ctx.tx
    .delete(memberships)
    .where(
      and(
        eq(memberships.status, "banned"),
        isNotNull(memberships.suspendedUntil),
        lte(memberships.suspendedUntil, now),
      ),
    )
    .returning({ id: memberships.id });

  // Enforcement already reads `suspended_until > now()`; this only clears
  // the columns and finds the members to tell.
  const ended = await ctx.tx
    .update(memberships)
    .set({ suspendedUntil: null, suspensionReason: null })
    .where(
      and(
        eq(memberships.status, "active"),
        isNotNull(memberships.suspendedUntil),
        lte(memberships.suspendedUntil, now),
      ),
    )
    .returning({ userId: memberships.userId, groupId: memberships.groupId });

  /**
   * OSO-1452 (P5): a temp ban that runs out in a MEMBERS-ONLY sub-group whose
   * holder is no longer a member of its parent is released (deleted), never
   * restored: `active` or `pending` there would break the members-only guard
   * (drizzle/0135), which would roll back this whole sweep for every group,
   * every hour. They may come back through the parent like anybody else.
   */
  const orphaned = (await ctx.tx.execute(sql`
    DELETE FROM memberships m
     USING groups g
     WHERE g.id = m.group_id
       AND g.parent_id IS NOT NULL
       AND g.audience = 'members_only'
       AND m.status = 'banned'
       AND m.banned_until IS NOT NULL
       AND m.banned_until <= ${now.toISOString()}::timestamptz
       AND m.suspended_until IS NULL
       AND NOT EXISTS (SELECT 1 FROM users u WHERE u.id = m.user_id AND u.is_bot)
       AND NOT EXISTS (
         SELECT 1 FROM effective_memberships pem
          WHERE pem.group_id = g.parent_id
            AND pem.user_id = m.user_id
            AND pem.is_content_visible)
    RETURNING m.id
  `)) as unknown as unknown[];

  const restored = await ctx.tx
    .update(memberships)
    .set({
      status: sql`(CASE WHEN ${admitted} THEN 'active' ELSE 'pending' END)::membership_status`,
      bannedUntil: null,
      banReason: null,
    })
    .where(
      and(
        eq(memberships.status, "banned"),
        isNotNull(memberships.bannedUntil),
        lte(memberships.bannedUntil, now),
        // A departure, deleted above — never restored to `active`.
        isNull(memberships.suspendedUntil),
      ),
    )
    .returning({ status: memberships.status });

  return {
    restored: restored.filter((row) => row.status === "active").length,
    requeued: restored.filter((row) => row.status === "pending").length,
    released: released.length + [...orphaned].length,
    ended: ended.map((row) => ({ userId: Number(row.userId), groupId: Number(row.groupId) })),
  };
}

/**
 * The monthly member-count snapshot: rows in `memberships` with
 * `status = 'active'`, group bots excluded (OSO-886) like the statistics
 * page beside it. The group header's `app_group_member_count` still counts
 * the bot.
 *
 * It used to record `max(live, groups.fb_member_count)` so that an imported
 * group's series did not crash to three the month it was imported. That is no
 * longer the headline number, and a series drawn on a different rule from the
 * label above it is the disagreement this issue was about. The historical
 * imported series is preserved as its own `source = 'import'` rows, which the
 * chart already sums alongside these.
 *
 * One statement, so the snapshot is a single consistent read rather than a
 * per-group loop that can straddle a membership change.
 */
export async function snapshotGroupMembersForJob(
  ctx: DataContext,
  capturedOn: string,
): Promise<number> {
  // Written as one INSERT … SELECT rather than a per-group loop: the snapshot
  // is then a single consistent read that cannot straddle somebody joining
  // halfway through. Raw SQL because the query builder's INSERT-from-SELECT
  // insists the projection match the table's full column list.
  const rows = await ctx.tx.execute<{ id: string }>(sql`
    INSERT INTO group_stat_snapshots (group_id, captured_on, members, source)
    SELECT g.id,
           ${capturedOn}::date,
           (SELECT count(*)::int FROM memberships m JOIN users u ON u.id = m.user_id
             WHERE m.group_id = g.id AND m.status = 'active' AND NOT u.is_bot),
           'live'::stat_snapshot_source
      FROM groups g
     WHERE g.deleted_at IS NULL
       AND EXISTS (SELECT 1 FROM memberships m JOIN users u ON u.id = m.user_id
                    WHERE m.group_id = g.id AND m.status = 'active' AND NOT u.is_bot)
    ON CONFLICT (group_id, captured_on, source)
    DO UPDATE SET members = excluded.members
    RETURNING id
  `);

  return (rows as unknown as { id: string }[]).length;
}

// Broadcast fan-out

export interface BroadcastRow {
  id: number;
  parentGroupId: number;
  authorId: number | null;
  title: string | null;
  bodyRaw: string;
  status: "pending" | "processing" | "completed" | "failed";
}

export async function findBroadcastForJob(
  ctx: DataContext,
  id: number,
): Promise<BroadcastRow | null> {
  const [row] = await ctx.tx
    .select({
      id: broadcasts.id,
      parentGroupId: broadcasts.parentGroupId,
      authorId: broadcasts.authorId,
      title: broadcasts.title,
      bodyRaw: broadcasts.bodyRaw,
      status: broadcasts.status,
    })
    .from(broadcasts)
    .where(eq(broadcasts.id, id))
    .limit(1);
  return (row as BroadcastRow | undefined) ?? null;
}

export async function setBroadcastStatusForJob(
  ctx: DataContext,
  id: number,
  status: "pending" | "processing" | "completed" | "failed",
): Promise<void> {
  await ctx.tx
    .update(broadcasts)
    .set({ status, updatedAt: new Date() })
    .where(eq(broadcasts.id, id));
}

/**
 * One post per target group, authored by the broadcaster.
 *
 * Idempotent per (broadcast, group) through the partial unique index
 * `posts_broadcast_id_group_id_key`, so a retried job cannot double-post. The
 * old system needed a separate `theta_broadcast_topics` table to answer the
 * same question (quirk Q3).
 */
export async function createBroadcastPostForJob(
  ctx: DataContext,
  input: {
    broadcastId: number;
    groupId: number;
    authorId: number | null;
    title: string | null;
    bodyRaw: string;
    bodyHtml: string;
    bodyBlocks: Block[];
  },
): Promise<number | null> {
  const rows = await ctx.tx
    .insert(posts)
    .values({
      containerType: "group",
      containerId: input.groupId,
      groupId: input.groupId,
      authorId: input.authorId,
      title: input.title,
      bodyRaw: input.bodyRaw,
      bodyHtml: input.bodyHtml,
      bodyBlocks: input.bodyBlocks,
      broadcastId: input.broadcastId,
      // BORN PUBLISHED (OSO-490): a mass-post carries no attachments, so
      // it can never be pending on a transcode. Stamped here because this
      // insert does not go through `publishPost` — its fan-out
      // notification is `notifyBroadcastPosts`, which is not the same
      // audience and must not be run twice.
      publishedAt: sql`now()`,
    })
    .onConflictDoNothing()
    .returning({ id: posts.id });

  return rows[0]?.id ?? null;
}

/** Which of the requested groups are real, live groups BELOW the parent, at any depth (D14). */
export async function broadcastTargetsForJob(
  ctx: DataContext,
  input: { parentGroupId: number; groupIds: number[] },
): Promise<number[]> {
  if (input.groupIds.length === 0) return [];
  const rows = await ctx.tx
    .select({ id: groups.id })
    .from(groups)
    .where(
      and(
        inArray(groups.id, input.groupIds),
        sql`${groups.id} IN ${descendantIds(sql`${input.parentGroupId}::bigint`)}`,
        isNull(groups.deletedAt),
      ),
    );
  return rows.map((r) => r.id);
}
