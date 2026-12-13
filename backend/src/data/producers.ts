import { and, eq, inArray, isNotNull, isNull, ne, not, or, sql } from "drizzle-orm";
import {
  conversationParticipants,
  conversations,
  dmBlocks,
  dmReports,
  eventGroups,
  eventRsvps,
  events,
  groups,
  memberships,
  messages,
  postMentions,
  posts,
  users,
} from "../db/schema/index.ts";
import { messageRef, openText } from "../modules/dms/sealed.ts";
import type { DataContext } from "./context.ts";
import { rootPostIdSql } from "./thread.ts";
import { mutedNow } from "../db/seat-mute.ts";
import { ancestorIds } from "../db/tree.ts";

/**
 * WHO HEARS ABOUT IT — the recipient side of every notification producer
 *
 * `notify()` decides whether ONE named user is told. This file decides WHICH
 * users are named. It is a repository like any other — every function takes
 * the viewer's context first and every read runs inside the caller's
 * transaction — and it exists as its own module for two reasons:
 *
 *  1. The producers span six route modules (content, reactions, groups, dms,
 *     events, auth). Scattering "who is in this thread" into whichever
 *     repository happened to be nearest is how the plugin ended up resolving
 *     the same recipient set three different ways.
 *  2. These reads run in the ACTOR's transaction and are therefore subject to
 *     the actor's row-level security. For a recipient set DERIVED FROM CONTENT
 *     — thread authors, mentions, RSVPs — that is correct and load-bearing: a
 *     producer must not be able to name a recipient by reading a row the actor
 *     could not otherwise see.
 *
 *     IT IS NOT UNIVERSALLY TRUE, and believing it was is blocker F-2. A
 *     ROUTING lookup — "whose bell does a join request ring" — asks about
 *     people the actor is by definition not entitled to see: an applicant to a
 *     private group is not a member, `memberships_select` correctly hides its
 *     admins from them, and `groupAdminIds` therefore returned an empty list
 *     and NOBODY was told. `memberships` gained that policy in drizzle/0006;
 *     the sentence that used to stand here — "membership tables carry no
 *     policy" — was true when it was written and had silently stopped being
 *     true. The one lookup that needs it now says so, at the function, and
 *     goes through a named SECURITY DEFINER function rather than a widened
 *     policy (drizzle/0013).
 *
 * WHAT IS DELIBERATELY NOT HERE: any decision about preferences, mutes,
 * overrides, quiet hours or self-notification. All of that lives in
 * `src/modules/notifications/policy.ts` and is applied by `notify()` for every
 * recipient this file returns — which is why a producer cannot forget it.
 */

/* Shared shapes                                                              */

export interface ActorRef {
  id: number;
  name: string | null;
  /**
   * A group bot's account and not a person's (OSO-597). Carried here because
   * `notify()` treats a bot's message differently from a person's on the push
   * path — see `shouldPushNow` in modules/notifications/policy.ts — and the
   * producer already holds this row.
   */
  isBot: boolean;
}

export interface GroupRef {
  id: number;
  name: string;
  slug: string;
  privacyLevel: "public_group" | "private_group" | "secret_group";
}

/**
 * Which of `userIds` blocked `actorId`, or were blocked by them: a block
 * either way, for a notification that skips the pair whoever blocked whom
 * (OSO-2342). The chokepoint asks only the recipient's side.
 */
export async function blockedEitherWayAmong(
  ctx: DataContext,
  actorId: number,
  userIds: number[],
): Promise<Set<number>> {
  if (userIds.length === 0) return new Set();
  const rows = await ctx.tx
    .select({ userId: dmBlocks.userId, blockedUserId: dmBlocks.blockedUserId })
    .from(dmBlocks)
    .where(
      or(
        and(eq(dmBlocks.blockedUserId, actorId), inArray(dmBlocks.userId, userIds)),
        and(eq(dmBlocks.userId, actorId), inArray(dmBlocks.blockedUserId, userIds)),
      ),
    );
  return new Set(rows.map((r) => (r.userId === actorId ? r.blockedUserId : r.userId)));
}

/** The acting user's public identity, for the notification's `data`. */
export async function actorRef(
  ctx: DataContext,
  userId: number,
): Promise<ActorRef | null> {
  const rows = await ctx.tx
    .select({ id: users.id, name: users.name, isBot: users.isBot })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  return rows[0] ?? null;
}

/** Name and slug for the `group` / `group_slug` keys every payload carries. */
export async function groupRef(
  ctx: DataContext,
  groupId: number,
): Promise<GroupRef | null> {
  const rows = await ctx.tx
    .select({
      id: groups.id,
      name: groups.name,
      privacyLevel: groups.privacyLevel,
    })
    .from(groups)
    .where(eq(groups.id, groupId))
    .limit(1);
  return (rows[0] as GroupRef | undefined) ?? null;
}

/* Posts and comments                                                         */

export interface PostNotificationContext {
  postId: number;
  /**
   * The event whose discussion the post is in, or null for a group post. An
   * event post's audiences are every group the event is shared in, not the
   * one group it is filed under (2026-10-07).
   */
  eventId: number | null;
  /** The top-level post of the thread. Equals `postId` for a top-level post. */
  rootPostId: number;
  /**
   * The post this one replies to. In this schema a comment straight onto a
   * post carries the ROOT as its parent, so this one column answers both of
   * the plugin's branches ("reply_to_post_number present" vs "post_number 1").
   */
  parentPostId: number | null;
  parentAuthorId: number | null;
  rootAuthorId: number | null;
  /**
   * The root is hidden (by a moderator or held for approval) or not yet
   * published: only its author and the group's moderators can open it
   * (OSO-843).
   */
  rootWithdrawn: boolean;
  /**
   * OSO-2326: the thread is a "Nyheder fra Theta" post's. Its group has no
   * members, so the producers take their audience from the thread itself.
   */
  inThetaNews: boolean;
  authorId: number | null;
  /** The AUTHOR's identity must not travel when this is true. */
  isAnonymous: boolean;
  bodyRaw: string;
  /**
   * The RENDERED body, for exactly one read: `htmlMentionsEveryone` — the
   * write-time record that `@[alle]` was authorized (OSO-681, see
   * src/lib/markdown.ts#MENTION_EVERYONE_MARKER). Everything textual a
   * notification carries still comes from `bodyRaw`.
   */
  bodyHtml: string;
  /** Its attachments' kinds, one per attachment (OSO-1203: "Delte 3 billeder"). */
  attachmentKinds: string[];
  /** The optional user-supplied heading of the thread; never a UUID (quirk Q1). */
  rootTitle: string | null;
  groupId: number | null;
  groupName: string | null;
  groupPrivacy: GroupRef["privacyLevel"] | null;
}

/**
 * Everything the reply / mention / group-comment producers need about a post
 * that was just written, in one round trip.
 *
 * The root comes from `rootPostIdSql` — the SAME helper `findPostForWrite`
 * uses, which is the point of `src/data/thread.ts`: no two readers can
 * disagree about which thread a post is in, at any depth.
 */
export async function postNotificationContext(
  ctx: DataContext,
  postId: number,
): Promise<PostNotificationContext | null> {
  const rows = await ctx.tx
    .select({
      postId: posts.id,
      parentPostId: posts.parentId,
      authorId: posts.authorId,
      isAnonymous: posts.isAnonymous,
      bodyRaw: posts.bodyRaw,
      bodyHtml: posts.bodyHtml,
      groupId: posts.groupId,
      eventId: sql<number | null>`CASE WHEN ${posts.containerType} = 'event' THEN ${posts.containerId} END`,
      groupName: groups.name,
      groupPrivacy: groups.privacyLevel,
      inThetaNews: sql<boolean>`COALESCE(${posts.groupId} = (SELECT app_theta_news_group_id()), false)`,
      rootPostId: rootPostIdSql(posts.id),
      parentAuthorId: sql<number | null>`(
        SELECT pp.author_id FROM posts pp WHERE pp.id = ${posts.parentId})`,
      attachmentKinds: sql<string[]>`ARRAY(
        SELECT pa.kind::text FROM post_attachments pa WHERE pa.post_id = ${posts.id})`,
    })
    .from(posts)
    .leftJoin(groups, eq(groups.id, posts.groupId))
    .where(eq(posts.id, postId))
    .limit(1);

  const row = rows[0];
  if (!row) return null;

  // The root's author, heading and state, read separately from the row above.
  const root = await ctx.tx
    .select({
      authorId: posts.authorId,
      title: posts.title,
      withdrawn: sql<boolean>`(${posts.hiddenAt} IS NOT NULL OR ${posts.publishedAt} IS NULL)`,
    })
    .from(posts)
    .where(eq(posts.id, row.rootPostId))
    .limit(1);

  return {
    postId: row.postId,
    eventId: row.eventId == null ? null : Number(row.eventId),
    rootPostId: row.rootPostId,
    parentPostId: row.parentPostId,
    parentAuthorId: row.parentAuthorId == null ? null : Number(row.parentAuthorId),
    rootAuthorId: root[0]?.authorId ?? null,
    rootWithdrawn: root[0]?.withdrawn === true,
    inThetaNews: row.inThetaNews === true,
    authorId: row.authorId,
    isAnonymous: row.isAnonymous,
    bodyRaw: row.bodyRaw,
    bodyHtml: row.bodyHtml,
    attachmentKinds: row.attachmentKinds,
    rootTitle: root[0]?.title ?? null,
    groupId: row.groupId,
    groupName: row.groupName ?? null,
    groupPrivacy: (row.groupPrivacy as GroupRef["privacyLevel"] | null) ?? null,
  };
}

/**
 * The users a post mentions — READ FROM `post_mentions`, the rows the same
 * parser wrote when it rendered the body.
 *
 * DIVERGENCE (quirk NP2). `on_mention` re-scanned the RAW markdown with
 * `/@(\w+)/` at notification time, so the notification list and the rendered
 * links could disagree — and did, for any handle the renderer refused to
 * resolve. There is one answer now and it is a table.
 */
export async function mentionedUserIds(
  ctx: DataContext,
  postId: number,
): Promise<number[]> {
  const rows = await ctx.tx
    .select({ userId: postMentions.userId })
    .from(postMentions)
    .where(eq(postMentions.postId, postId));
  return rows.map((r) => r.userId);
}

/**
 * Who has commented DIRECTLY on a post and is still an active member of its
 * group — the audience of `coComment`.
 *
 * Only rows whose parent IS the root: a reply to a comment is a conversation
 * with that comment's author, and replying there does not sign anybody up to
 * the post. Only comments others can see: not deleted, not hidden, and
 * published (`published_at` is NULL while a comment's video transcodes, and
 * for good if it failed) — a comment nobody else can see is not a reason to be
 * told about the next one. The root's own author is not in here unless they
 * also commented; they are the `reply` recipient.
 */
export async function topLevelCommenterIds(
  ctx: DataContext,
  rootPostId: number,
  groupId: number,
): Promise<number[]> {
  const rows = await ctx.tx
    .selectDistinct({ userId: memberships.userId })
    .from(posts)
    .innerJoin(
      memberships,
      and(
        eq(memberships.userId, posts.authorId),
        eq(memberships.groupId, groupId),
        eq(memberships.status, "active"),
      ),
    )
    .where(
      and(
        eq(posts.parentId, rootPostId),
        isNull(posts.deletedAt),
        isNull(posts.hiddenAt),
        isNotNull(posts.publishedAt),
      ),
    );
  return rows.map((r) => r.userId);
}

/**
 * The authors of a post's visible top-level comments, with no membership
 * filter — for an EVENT post, whose caller narrows them to the members of any
 * group the event is shared in (`membersAmong` in producers.ts).
 */
export async function topLevelCommentAuthorIds(
  ctx: DataContext,
  rootPostId: number,
): Promise<number[]> {
  const rows = await ctx.tx
    .selectDistinct({ userId: posts.authorId })
    .from(posts)
    .where(
      and(
        eq(posts.parentId, rootPostId),
        isNull(posts.deletedAt),
        isNull(posts.hiddenAt),
        isNotNull(posts.publishedAt),
        isNotNull(posts.authorId),
      ),
    );
  return rows.map((r) => Number(r.userId));
}

/** Which of `userIds` are active members of `groupId`. Order is not preserved. */
export async function activeMembersAmong(
  ctx: DataContext,
  groupId: number,
  userIds: number[],
): Promise<number[]> {
  const unique = [...new Set(userIds)];
  if (unique.length === 0) return [];
  const rows = await ctx.tx
    .select({ userId: memberships.userId })
    .from(memberships)
    .where(
      and(
        eq(memberships.groupId, groupId),
        eq(memberships.status, "active"),
        inArray(memberships.userId, unique),
      ),
    );
  return rows.map((r) => r.userId);
}

/**
 * `activeMembersAmong`, asked about MANY groups at once.
 *
 * The broadcast fan-out needs "which of these mentioned people are in which of
 * these 300 sub-groups" and the answer must not be 300 queries. Same
 * predicate, same `status = 'active'` guard, one statement.
 */
export async function activeMembersAmongByGroup(
  ctx: DataContext,
  groupIds: number[],
  userIds: number[],
): Promise<{ groupId: number; userId: number }[]> {
  const groups_ = [...new Set(groupIds)];
  const users_ = [...new Set(userIds)];
  if (groups_.length === 0 || users_.length === 0) return [];

  return ctx.tx
    .select({ groupId: memberships.groupId, userId: memberships.userId })
    .from(memberships)
    .where(
      and(
        inArray(memberships.groupId, groups_),
        inArray(memberships.userId, users_),
        eq(memberships.status, "active"),
      ),
    );
}

/**
 * EVERY active member of these groups — the raw audience of a group-wide
 * notification (`postCreated`, `groupComment`).
 *
 * `activeMembersAmong*` above answer "which of THESE people are in the group",
 * which is a filter over a list the caller already has. This one has no such
 * list: the whole point of the new types is that the audience IS the
 * membership. One statement whatever the fan-out, for the same reason
 * `activeMembersAmongByGroup` exists.
 *
 * IT IS A RECIPIENT SET AND NOTHING ELSE. The caller narrows it down to the
 * members who actually asked to hear about this (policy.ts's
 * `wantsNotification`) before a single row is written — no preference decision
 * is taken here, per this file's own rule.
 */
export async function activeMemberIdsByGroup(
  ctx: DataContext,
  groupIds: number[],
): Promise<{ groupId: number; userId: number }[]> {
  const unique = [...new Set(groupIds)];
  if (unique.length === 0) return [];

  return ctx.tx
    .select({ groupId: memberships.groupId, userId: memberships.userId })
    .from(memberships)
    .where(
      and(
        inArray(memberships.groupId, unique),
        eq(memberships.status, "active"),
      ),
    );
}

/* Groups                                                                     */

/**
 * Active ADMINS of a group — who a membership request goes to.
 *
 * READS BEYOND THE VIEWER, ON PURPOSE (blocker F-2). The one caller is
 * `notifyMembershipRequested`, and its actor is the APPLICANT: someone who by
 * definition holds no active membership, so `memberships_select` hides every
 * admin row from their transaction. Selecting `memberships` here returned an
 * empty list, and a join request to a private or secret group notified nobody
 * — silently, because "no admins" and "no visible admins" look identical.
 *
 * `app_group_admin_ids` (drizzle/0013) is a SECURITY DEFINER function that
 * returns USER IDS AND NOTHING ELSE. It still runs inside the caller's
 * transaction, so a rolled-back join still takes its notifications with it.
 *
 * NEVER SERIALIZE THE RESULT. These ids are a routing decision, not a member
 * list; a route that wants to SHOW a group's admins must read `memberships`
 * through the policy and get the empty answer a non-member is owed.
 */
export async function groupAdminIds(
  ctx: DataContext,
  groupId: number,
): Promise<number[]> {
  const rows = await ctx.tx.execute<{ user_id: string }>(
    sql`SELECT user_id FROM app_group_admin_ids(${groupId}) AS user_id`,
  );
  return [...rows].map((r) => Number(r.user_id));
}

/**
 * The membership rows that may moderate `groupId`: its own admins and
 * moderators, plus the ADMINS OF ITS PARENT. `Theta::GroupAccess.moderator_user_ids`.
 *
 * Written once because the two callers below must not drift: a spam report and
 * a flag go to the same people, and they differ only in whether
 * `notify_on_flags` is allowed to subtract from the list.
 */
function moderatesGroup(groupId: number) {
  // OSO-1375 (D6): an admin of ANY ancestor, not only the parent.
  return sql`(
    (${memberships.groupId} = ${groupId} AND ${memberships.role} IN ('admin','moderator'))
    OR (${memberships.role} = 'admin'
        AND ${memberships.groupId} IN ${ancestorIds(sql`${groupId}::bigint`)})
  )`;
}

/**
 * Everyone who may moderate a group and has not silenced its queue.
 *
 * OPT-OUT since `drizzle/0036`: `notify_on_flags` defaults to TRUE, so a group
 * where nobody has touched the switch is paged. It was an opt-in defaulting to
 * false, inherited from the plugin's `on_content_flagged`, and the result was
 * that the recipient list came back empty for very nearly every group — a
 * report reaching nobody, and a post held by `approval_mode` waiting on a
 * decision nobody had been asked to make. An empty list here is now a real
 * answer ("they all switched it off"), not the default one.
 *
 * SAME AUDIENCE AS `groupModeratorIds`, INCLUDING PARENT-GROUP ADMINS, with
 * the switch applied on top. Selecting only the group's OWN membership rows
 * reopened the same hole one level down: the last-admin guard is waived for a
 * sub-group whose admins are inherited from its parent (`memberships.ts`), so
 * a sub-group can legitimately have zero own-row admins — and a hold there
 * paged nobody, which is the exact bug the default flip exists to close.
 *
 * A parent admin's switch lives on their PARENT membership row, which is the
 * only row they have; `0036` backfilled it with every other admin row.
 */
export async function flagNotifyRecipientIds(
  ctx: DataContext,
  groupId: number,
): Promise<number[]> {
  const rows = await ctx.tx
    .select({ userId: memberships.userId })
    .from(memberships)
    .where(
      and(
        eq(memberships.status, "active"),
        eq(memberships.notifyOnFlags, true),
        moderatesGroup(groupId),
      ),
    );
  return [...new Set(rows.map((r) => r.userId))];
}

/**
 * Everyone who may moderate a group: its own active admins and moderators,
 * plus the active admins of its PARENT group.
 *
 * `Theta::GroupAccess.moderator_user_ids`, and it is the same audience as
 * `flagNotifyRecipientIds` MINUS the switch — a spam report ignores
 * `notify_on_flags` on purpose, because a report must not be silenceable by a
 * preference somebody may never have looked at.
 */
export async function groupModeratorIds(
  ctx: DataContext,
  groupId: number,
): Promise<number[]> {
  const rows = await ctx.tx
    .select({ userId: memberships.userId })
    .from(memberships)
    .where(and(eq(memberships.status, "active"), moderatesGroup(groupId)));
  return [...new Set(rows.map((r) => r.userId))];
}

/* Events                                                                     */

export interface EventNotificationContext {
  id: number;
  title: string;
  authorId: number | null;
  capacity: number | null;
  /** The event's first group — the one whose name and slug the payload uses. */
  groupId: number | null;
  groupName: string | null;
}

export async function eventNotificationContext(
  ctx: DataContext,
  eventId: number,
): Promise<EventNotificationContext | null> {
  const rows = await ctx.tx
    .select({
      id: events.id,
      title: events.title,
      authorId: events.authorId,
      capacity: events.capacity,
      groupId: groups.id,
      groupName: groups.name,
    })
    .from(events)
    .leftJoin(
      eventGroups,
      and(
        eq(eventGroups.eventId, events.id),
        // The FIRST group, decided by id so it is stable across calls — the
        // plugin's `event_groups.first` was ordered by nothing at all.
        sql`${eventGroups.groupId} = (
          SELECT MIN(eg.group_id) FROM event_groups eg WHERE eg.event_id = ${events.id})`,
      ),
    )
    .leftJoin(groups, eq(groups.id, eventGroups.groupId))
    .where(eq(events.id, eventId))
    .limit(1);

  const row = rows[0];
  if (!row) return null;
  return {
    id: row.id,
    title: row.title,
    authorId: row.authorId,
    capacity: row.capacity,
    groupId: row.groupId ?? null,
    groupName: row.groupName ?? null,
  };
}

/** Active members of every group the event appears in. */
export async function eventAudienceIds(
  ctx: DataContext,
  eventId: number,
): Promise<number[]> {
  const rows = await ctx.tx
    .selectDistinct({ userId: memberships.userId })
    .from(memberships)
    .innerJoin(eventGroups, eq(eventGroups.groupId, memberships.groupId))
    .where(and(eq(eventGroups.eventId, eventId), eq(memberships.status, "active")));
  return rows.map((r) => r.userId);
}

/** Who answered the event with one of `statuses`. */
export async function eventRsvpUserIds(
  ctx: DataContext,
  eventId: number,
  // `requested` is accepted for a producer that wants to reach a waiting
  // requester (a cancellation); `declined` is deliberately not.
  statuses: ("going" | "interested" | "not_going" | "requested")[],
): Promise<number[]> {
  if (statuses.length === 0) return [];
  const rows = await ctx.tx
    .select({ userId: eventRsvps.userId })
    .from(eventRsvps)
    .where(and(eq(eventRsvps.eventId, eventId), inArray(eventRsvps.status, statuses)));
  return rows.map((r) => r.userId);
}

/** How many people said they are going — the capacity check. */
export async function eventGoingCount(
  ctx: DataContext,
  eventId: number,
): Promise<number> {
  const rows = await ctx.tx
    .select({ count: sql<number>`count(*)`.mapWith(Number) })
    .from(eventRsvps)
    .where(and(eq(eventRsvps.eventId, eventId), eq(eventRsvps.status, "going")));
  return rows[0]?.count ?? 0;
}

/* Direct messages                                                            */

export interface DmRecipient {
  userId: number;
  /**
   * The accept gate is still closed for this person: they are told SOMEBODY
   * wrote to them, and the payload must carry no excerpt. Decided per
   * recipient because in a group conversation one participant may have
   * accepted while another has not.
   */
  gated: boolean;
}

/**
 * Who to tell about a new message, and whether they may be shown its text.
 *
 * Subtracted, in the plugin's order: the author, anyone who has LEFT, anyone
 * who MUTED the conversation, anyone who DECLINED it, and anyone who has
 * BLOCKED the author. What is NOT subtracted is a pending recipient — an
 * unaccepted conversation still notifies, because the gate withholds the
 * message text, not the fact that somebody wrote.
 *
 * AND BOTS (OSO-597). A group bot is a seated participant, so every message in
 * a conversation it sits in used to mint it a bell row and a `theta.push` job
 * — for an account with no bell, no device and no inbox. Harmless and pure
 * waste, straight into `theta.pgboss`. What the bot IS told about is its own
 * queue: `publishMessage` enqueues `theta.botReply` from `botToReply`, which
 * has nothing to do with this list.
 */
export async function dmRecipients(
  ctx: DataContext,
  conversationId: number,
  authorId: number,
): Promise<DmRecipient[]> {
  const rows = await ctx.tx
    .select({
      userId: users.id,
      state: conversationParticipants.state,
    })
    .from(conversationParticipants)
    .innerJoin(users, eq(users.id, conversationParticipants.userId))
    .where(
      and(
        eq(conversationParticipants.conversationId, conversationId),
        ne(conversationParticipants.userId, authorId),
        ne(conversationParticipants.state, "left"),
        ne(conversationParticipants.state, "declined"),
        not(mutedNow()),
        eq(users.isBot, false),
      ),
    );
  if (rows.length === 0) return [];

  const blocked = new Set(
    (
      await ctx.tx
        .select({ userId: dmBlocks.userId })
        .from(dmBlocks)
        .where(
          and(
            eq(dmBlocks.blockedUserId, authorId),
            inArray(
              dmBlocks.userId,
              rows.map((r) => r.userId),
            ),
          ),
        )
    ).map((r) => r.userId),
  );

  return rows
    .filter((r) => !blocked.has(r.userId))
    .map((r) => ({ userId: r.userId, gated: r.state !== "accepted" }));
}

/** Who shared this card by hand and is named on it (OSO-1634, drizzle/0162); null for any other card. */
export async function postCardSharer(ctx: DataContext, messageId: number): Promise<number | null> {
  const rows = await ctx.tx
    .select({ sharedById: messages.sharedById })
    .from(messages)
    .where(eq(messages.id, messageId))
    .limit(1);
  return rows[0]?.sharedById ?? null;
}

/**
 * Who gets the push for a post's card in the group chat (OSO-1610), by the
 * card's message id: `app_post_card_push_audience` (drizzle/0156, 0162), which
 * is the seat rules above plus "the card counts for them" and their own
 * "Notifikationer om nye opslag" switch. A function because the publisher
 * need not hold a seat, and seats are readable by participants only.
 * `byHand` (OSO-1634): a share from the post's menu, which also pushes the
 * members the group's own notification covered when the post was new.
 */
export async function postCardPushAudience(ctx: DataContext, messageId: number, byHand = false): Promise<number[]> {
  const rows = await ctx.tx.execute<{ id: string }>(
    sql`SELECT app_post_card_push_audience(${messageId}::bigint, ${byHand}::boolean)::text AS id`,
  );
  return [...rows].map((r) => Number(r.id));
}

/**
 * Is there ALREADY an open report by this person about this person in this
 * group?
 *
 * A second, still-unhandled report is recorded — the moderators may want the
 * newer evidence — but it does not fan out again, or every extra report is
 * another push and another email to every moderator about a case they already
 * have open. The plugin's `already_pending` guard, and its dedupe key: the
 * conversation is deliberately NOT part of it, because the same harasser
 * opening a second thread is the same case.
 */
export async function openDmReportExists(
  ctx: DataContext,
  input: { reporterId: number; reportedUserId: number; groupId: number | null },
): Promise<boolean> {
  const rows = await ctx.tx
    .select({ one: sql<number>`1` })
    .from(dmReports)
    .where(
      and(
        eq(dmReports.reportedById, input.reporterId),
        eq(dmReports.reportedUserId, input.reportedUserId),
        // `null` is Theta's staff queue (OSO-1341).
        input.groupId == null ? isNull(dmReports.groupId) : eq(dmReports.groupId, input.groupId),
        eq(dmReports.status, "pending"),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

/**
 * The raw body of the message a reaction is on, for the push to quote
 * (OSO-950). `null` for a message that is gone or was deleted — its words were
 * scrubbed, and a reaction must not bring them back.
 *
 * THE BODY IS SEALED (DM encryption): it is opened here with the
 * conversation's key, which the caller fetched once and seals the quote under
 * too. A body that will not open — no key, tampered, shredded — quotes
 * nothing: `null`, never the placeholder and never ciphertext.
 */
export async function reactedMessageBody(
  ctx: DataContext,
  messageId: number,
  key: Buffer | undefined,
): Promise<string | null> {
  const rows = await ctx.tx
    .select({ bodyRaw: messages.bodyRaw, conversationId: messages.conversationId })
    .from(messages)
    .where(and(eq(messages.id, messageId), isNull(messages.deletedAt)))
    .limit(1);
  const row = rows[0];
  if (!row || row.bodyRaw == null) return null;
  const opened = openText(
    key,
    messageRef(messageId, Number(row.conversationId), "body_raw"),
    row.bodyRaw,
    "",
  );
  return opened === "" ? null : opened;
}

/** `conversations.is_group`: a DM that is a group conversation however few are seated now (OSO-1713). */
export async function dmIsGroup(ctx: DataContext, conversationId: number): Promise<boolean> {
  const rows = await ctx.tx
    .select({ isGroup: conversations.isGroup })
    .from(conversations)
    .where(eq(conversations.id, conversationId))
    .limit(1);
  return rows[0]?.isGroup ?? false;
}

/** Everyone still seated, including the author — the `participant_count`. */
export async function dmParticipantCount(
  ctx: DataContext,
  conversationId: number,
): Promise<number> {
  const rows = await ctx.tx
    .select({ count: sql<number>`count(*)`.mapWith(Number) })
    .from(conversationParticipants)
    .where(
      and(
        eq(conversationParticipants.conversationId, conversationId),
        ne(conversationParticipants.state, "left"),
      ),
    );
  return rows[0]?.count ?? 0;
}
