import { and, asc, desc, eq, gte, inArray, isNull, lt, ne, or, sql, type SQL } from "drizzle-orm";
import { thetaVerifiedAtOf } from "../db/verified.ts";
import { mutedNow, mutedUntilNow } from "../db/seat-mute.ts";
import { alias, type PgColumn } from "drizzle-orm/pg-core";
import {
  conversationParticipants,
  conversations,
  dmBlocks,
  dmReports,
  groups,
  memberships,
  messageAttachments,
  messageReactions,
  messages,
  notifications,
  uploads,
  userEmojiFrequencies,
  users,
} from "../db/schema/index.ts";
import {
  conversationPreviewable,
  conversationReadable,
  conversationVisible,
  eventVisible,
  groupVisible,
  heldPostVisible,
  moderatesGroup,
  publishedRow,
  publishedSql,
  suspensionInForce,
  eventRowSql,
} from "../db/visibility.ts";
import { timestampKey, type CursorPosition } from "../http/cursor.ts";
import { isSealed } from "../crypto/dm/cipher.ts";
import { conversationKeys, ensureConversationKey, newConversationKey, reportKeys } from "../crypto/dm/keys.ts";
import {
  attachmentAltRef,
  messageRef,
  nameRef,
  openMessageText,
  openName,
  openNullable,
  openText,
  sealJson,
  sealMessageBody,
  sealName,
  sealText,
  snapshotPictureRef,
  snapshotRef,
  type MessageField,
  type StoredBlocks,
} from "../modules/dms/sealed.ts";
import { escapeLike } from "../modules/discovery/tsquery.ts";
import { excerpt as postExcerpt } from "../modules/content/excerpt.ts";
import { displayName } from "../modules/users/display-name.ts";
import { NOTIFICATION_TYPES } from "../modules/notifications/types.ts";
import type { Block } from "../lib/body-blocks.ts";
import type { DataContext } from "./context.ts";
import type { IllegalContentCategory } from "./content-reports.ts";
import { revokeLinks } from "./conversation-invites.ts";
import { activeCallsFor, callableOthersFor, callsForMessages, type ActiveCallView, type CallRow } from "./calls.ts";
import { reservePublicId } from "./public-ids.ts";
import { customEmojiMap } from "./reactions.ts";
import type { UploadHost, UploadStatus } from "./uploads.ts";
import { featureOnSql } from "../db/feature-flags.ts";
import { Problem } from "../http/problems.ts";

/**
 * DIRECT MESSAGES — the repository.
 *
 * Every function takes `ctx: DataContext` first and every read that touches a
 * conversation applies `conversationVisible()` from src/db/visibility.ts. RLS
 * on `conversations` and `messages` says the same thing underneath.
 *
 * Two things the old system derived that are now columns, and are read rather
 * than recomputed:
 *
 *  1. `conversation_participants.state`. The plugin stored only
 *     accepted/declined, recomputed "pending" from a four-clause SQL predicate
 *     on every inbox render, and inferred "left" from a core system post
 *     (`lib/theta/direct_messages.rb#request_sql_for`). Nothing here re-derives
 *     any of the four. The predicate survives in exactly ONE place —
 *     `usersWithPriorContact()` — where it decides the state of a NEW participant
 *     row once, at write time. See quirk Q19.
 *
 *  2. "Has this viewer left?" A `left` participant row still satisfies
 *     `conversationVisible` (and the RLS policy), because the row is kept so
 *     the thread history stays attributable. Every read below therefore adds
 *     `state <> 'left'`: in the old system leaving DELETED the
 *     `topic_allowed_users` row and every subsequent request 404'd, and that is
 *     the behaviour the frontend has. See `viewerParticipation`.
 */

/** Hard cap on participants in one conversation, counting the creator. */
export const MAX_PARTICIPANTS = 100;
/** At most this many of the reported user's messages are frozen into a report. */
const MAX_SNAPSHOT_MESSAGES = 10;

export type ConversationState = "pending" | "accepted" | "declined" | "left";

export interface UserRef {
  id: number;
  name: string | null;
  avatarUploadId: number | null;
  isBot: boolean;
  nameVerified: boolean;
}

const userRefColumns = {
  id: users.id,
  name: users.name,
  avatarUploadId: users.avatarUploadId,
  isBot: users.isBot,
  nameVerified: users.nameVerified,
};

export interface GroupRef {
  id: number;
  name: string;
}

export interface ReactionTotal {
  emoji: string;
  count: number;
  mine: boolean;
  url: string | null;
}

/**
 * The viewer's own seat, or null.
 *
 * `state <> 'left'` is the whole reason this is not just `conversationVisible`:
 * see the file header.
 */
export interface ViewerParticipation {
  state: ConversationState;
  /** In force now: see `mutedNow`. */
  muted: boolean;
  mutedUntil: Date | null;
  /** `/theta/*` only — `seq` is off the v1 wire (§2.14, SQ 3). */
  lastReadSeq: number;
  /**
   * WIDENED ADDITIVELY FOR v1. `PATCH /conversations/{id}/participation`
   * answers a `Participation` resource, which is the viewer's own seat at a
   * fixed address (D10b) and needs the marker as an ID, plus the two audit
   * timestamps. Nothing above was removed — the legacy routes destructure
   * `state`/`muted`/`lastReadSeq` and are unaffected.
   */
  lastReadMessageId: number | null;
  stateChangedAt: Date | null;
  leftAt: Date | null;
}

export async function viewerParticipation(
  ctx: DataContext,
  conversationId: number,
): Promise<ViewerParticipation | null> {
  const viewer = ctx.viewer.id;
  if (viewer == null) return null;

  const rows = await ctx.tx
    .select({
      state: conversationParticipants.state,
      muted: mutedNow(),
      mutedUntil: mutedUntilNow(),
      lastReadSeq: lastReadSeqSql(),
      lastReadMessageId: conversationParticipants.lastReadMessageId,
      stateChangedAt: conversationParticipants.stateChangedAt,
      leftAt: conversationParticipants.leftAt,
    })
    .from(conversationParticipants)
    .where(
      and(
        eq(conversationParticipants.conversationId, conversationId),
        eq(conversationParticipants.userId, viewer),
        ne(conversationParticipants.state, "left"),
        conversationVisible(conversationParticipants.conversationId, viewer),
        // OSO-1722: the conversation itself, under RLS: a closed group's chat
        // keeps its seats but is no conversation of anybody's. Without this a
        // send got as far as the key and answered 503.
        sql`EXISTS (SELECT 1 FROM conversations vpc WHERE vpc.id = ${conversationParticipants.conversationId})`,
      ),
    )
    .limit(1);

  return (rows[0] as ViewerParticipation | undefined) ?? null;
}

/**
 * Why the correlations below are `sql.raw` and not `${table.column}`.
 *
 * Drizzle renders a column reference inside a SELECT **projection** as a BARE
 * name — `"conversation_id"`, not `"conversation_participants"."conversation_id"`
 * (it qualifies correctly in WHERE, which is why this only bites here). Inside a
 * correlated subquery that name then resolves against the SUBQUERY's table if
 * that table happens to have a column of the same name, and the correlation
 * silently becomes a self-comparison:
 *
 *     (SELECT count(*) FROM messages m WHERE m.conversation_id = "conversation_id")
 *
 * reads as `m.conversation_id = m.conversation_id` — always true — so every
 * unread count was the total across ALL conversations. It is not a syntax
 * error and no test of a single conversation can see it; it took two threads
 * between the same pair to show up.
 *
 * Every correlated projection here therefore names its table explicitly. The
 * `.from()` is always the bare table (never aliased), so a qualified literal is
 * exact.
 */
const CP_CONVERSATION_ID = sql.raw("conversation_participants.conversation_id");
const CP_LAST_READ = sql.raw("conversation_participants.last_read_message_id");

function lastReadSeqSql() {
  return sql<number>`COALESCE((
    SELECT m.seq FROM messages m
    WHERE m.id = ${CP_LAST_READ}
  ), 0)::int`.as("last_read_seq");
}

/**
 * THE SYSTEM LINES THAT ARE NEWS LIKE A MESSAGE (2026-10-21): someone leaving
 * or coming back, and a missed call (OSO-1655, spec §8.3). They count as
 * unread, are the inbox row's last message and notify like one
 * (`notifyConversationMembership`, `notifyMissedCall`) — a person back who has
 * not written a word is still something the others must see. Every other
 * system line (a rename, someone added, a call that was answered) stays out of
 * the count. Unread is "by somebody else", so a missed call is unread for the
 * callee only: the caller is its author.
 */
export const NEWS_SYSTEM_CODES = ["user_left", "user_rejoined", "call_missed"] as const;

/** A person's message: a regular one, or a line in `NEWS_SYSTEM_CODES`. */
function personMessage(alias: string): SQL {
  // nosemgrep: theta-drizzle-sql-raw-dynamic -- `alias` is a table alias; the callers are countsAsMessage and listedAsLastMessage below, whose own callers in this file pass the literals "m", "m2" and "messages"
  const a = sql.raw(alias);
  const codes = sql.join(NEWS_SYSTEM_CODES.map((code) => sql`${code}`), sql`, `);
  return sql`(${a}.kind = 'regular' OR (${a}.kind = 'system' AND ${a}.action_code IN (${codes})))`;
}

/**
 * A POST'S CARD (OSO-1610) IS A ROW WITH `post_id`, AND TWO THINGS ARE ASKED
 * OF ONE. (In the table it is a `system` row with no action code and no
 * author, drizzle/0156; `personMessage` above therefore never admits it.)
 *
 * VISIBLE: the viewer may see the card's post, by the rule the feed applies
 * to a post in a group the viewer is in: not deleted, and not held unless the
 * viewer wrote it or moderates the group (`heldPostVisible`). A card that is
 * not visible is in no thread, no count and no inbox row. Nothing is written
 * to the card when its post is hidden or deleted; these read the post.
 *
 * COUNTS: visible, NOT THE VIEWER'S OWN POST, and the viewer does not already
 * get the post's own notification for this group
 * (`app_wants_post_notification`: the one definition of "the bell covers
 * it", shared with the push audience). Such a card is unread like a message;
 * for a bell member it is in the thread and silent. The card row has no
 * author (the post may be anonymous), so "own" is asked of the post here and
 * the count sites' `author_id IS DISTINCT FROM viewer` is always true for it.
 *
 * The alias inside is `pcp`, used nowhere else in this file.
 */
function cardPostSql(alias: string, viewer: number, extra: SQL): SQL {
  // nosemgrep: theta-drizzle-sql-raw-dynamic -- `alias` is a table alias; reached only through cardVisible and cardCounts below, from callers in this file that pass the literals "m", "m2" and "messages"; `viewer` is bound
  const a = sql.raw(alias);
  return sql`(${a}.post_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM posts pcp
     WHERE pcp.id = ${a}.post_id
       AND pcp.deleted_at IS NULL
       AND ${heldPostVisible(sql`pcp.hidden_at`, sql`pcp.staff_hidden_at`, sql`pcp.author_id`, sql`pcp.group_id`, { id: viewer })}
       ${extra}))`;
}

function cardVisible(alias: string, viewer: number): SQL {
  return cardPostSql(alias, viewer, sql``);
}

function cardCounts(alias: string, viewer: number): SQL {
  return cardPostSql(
    alias,
    viewer,
    sql`AND pcp.author_id IS DISTINCT FROM ${viewer}
       AND NOT app_wants_post_notification(${viewer}::bigint, pcp.group_id, pcp.event_id IS NOT NULL)`,
  );
}

/** `alias` is unread-able for `viewer`: a person's message, or a card that counts for them. */
function countsAsMessage(alias: string, viewer: number): SQL {
  return sql`(${personMessage(alias)} OR ${cardCounts(alias, viewer)})`;
}

/** `alias` may be the inbox row's last message: a person's message, or a card the viewer can see. */
function listedAsLastMessage(alias: string, viewer: number): SQL {
  return sql`(${personMessage(alias)} OR ${cardVisible(alias, viewer)})`;
}

/**
 * WHO MAY READ THE THREAD: a live seat (`conversationReadable`), or — for a
 * group's chat the viewer previews without one (drizzle/0193) — an active
 * membership of its group (`conversationPreviewable`). The thread's readers
 * take `preview` from the route, which decided it once (`requireSeatOrPreview`);
 * nothing a preview reads is the viewer's own, and nothing it reads writes.
 */
function threadReadable(column: PgColumn | SQL, viewer: number, preview: boolean | undefined): SQL {
  return preview ? conversationPreviewable(column, viewer) : conversationReadable(column, viewer);
}

/** `alias` is in the thread `viewer` reads: anything but a card whose post they may not see. */
function inThread(alias: string, viewer: number): SQL {
  // nosemgrep: theta-drizzle-sql-raw-dynamic -- `alias` is a table alias; the three callers in this file pass the literals "m" and "messages"
  return sql`(${sql.raw(alias)}.post_id IS NULL OR ${cardVisible(alias, viewer)})`;
}

/**
 * Unread messages per conversation: real messages by somebody else, newer than
 * the viewer's read marker.
 *
 * Counting rows rather than `highest_seq - last_read_seq` is deliberate and
 * carried over: `seq` counts system lines too, so "Niels forlod samtalen"
 * would otherwise read as an unread message.
 *
 * `published_at IS NOT NULL` and not `publishedSql` (OSO-490 §4): an
 * unpublished message is never unread FOR ANYONE — the author's own message is
 * already excluded by `author_id IS DISTINCT FROM viewer`, so the author arm of
 * the predicate could only ever admit a row this count has thrown away. The
 * bare form is the same answer and one comparison cheaper.
 */
async function unreadRows(
  ctx: DataContext,
  conversationIds: number[],
): Promise<Map<number, number>> {
  const viewer = ctx.viewer.id;
  if (viewer == null || conversationIds.length === 0) return new Map();

  const rows = await ctx.tx
    .select({
      conversationId: conversationParticipants.conversationId,
      unread: sql<number>`(
        SELECT count(*) FROM messages m
        WHERE m.conversation_id = ${CP_CONVERSATION_ID}
          AND ${countsAsMessage("m", viewer)}
          AND m.deleted_at IS NULL
          AND m.published_at IS NOT NULL
          AND m.author_id IS DISTINCT FROM ${viewer}
          AND m.seq > COALESCE((
            SELECT m2.seq FROM messages m2
            WHERE m2.id = ${CP_LAST_READ}
          ), 0)
      )::int`.as("unread"),
    })
    .from(conversationParticipants)
    .where(
      and(
        inArray(conversationParticipants.conversationId, conversationIds),
        eq(conversationParticipants.userId, viewer),
        conversationVisible(conversationParticipants.conversationId, viewer),
      ),
    );

  return new Map(rows.map((r) => [r.conversationId, r.unread]));
}

/**
 * The header badge: how many inbox conversations have unread messages, and how
 * many messages that is in total. Muted conversations are excluded here (they
 * still show their true count in the inbox), so the badge is always one the
 * user can actually clear.
 *
 * The same `published_at IS NOT NULL` as `unreadRows`, for the same reason and
 * with the same argument for the bare form — and it has to be here too, or the
 * header badge counts a message the inbox row does not and the badge never
 * clears.
 *
 * `activity` IS A BOOLEAN AND NOT A THIRD NUMBER — OSO-549/550. A rename or a
 * reaction is something that happened, not something unread, and folding it
 * into `messages` would make the badge count things that are not messages
 * (the exact confusion `unreadRows` exists to prevent). Same mute rule as the
 * counts, for the same reason: a badge you cannot clear is a badge you learn
 * to ignore.
 *
 * `conversations` DOES COUNT A FLAGGED ONE — OSO-847. The product decision is
 * that a reaction on your message raises the Beskeder badge the way a new
 * message does, and the badge number is conversations, not messages, so the
 * conversation is counted while `messages` stays a count of messages.
 */
export async function unreadSummary(
  ctx: DataContext,
): Promise<{ conversations: number; messages: number; activity: boolean }> {
  const viewer = ctx.viewer.id;
  if (viewer == null) return { conversations: 0, messages: 0, activity: false };

  const result = await ctx.tx.execute<{
    rows: number;
    total: number;
    activity: boolean;
  }>(sql`
    SELECT count(*) FILTER (WHERE x.unread > 0 OR x.has_unseen_activity)::int AS rows,
           COALESCE(sum(x.unread), 0)::int                AS total,
           bool_or(x.has_unseen_activity)                 AS activity
    FROM ${unreadSeats(viewer)} AS x`);

  const row = (
    result as unknown as { rows: number; total: number; activity: boolean | null }[]
  )[0];
  return {
    conversations: Number(row?.rows ?? 0),
    messages: Number(row?.total ?? 0),
    activity: row?.activity === true,
  };
}

/**
 * The conversations `unreadSummary` counts, by id (OSO-1443): an Android phone
 * takes a conversation's notifications out of the shade once it is not among
 * them. `null` when there are more than `limit`, so a capped list is never
 * read as "the rest are read".
 */
export async function unreadConversationIds(ctx: DataContext, limit: number): Promise<number[] | null> {
  const viewer = ctx.viewer.id;
  if (viewer == null) return [];
  const result = await ctx.tx.execute(sql`
    SELECT x.conversation_id AS id FROM ${unreadSeats(viewer)} AS x
    WHERE x.unread > 0 OR x.has_unseen_activity
    LIMIT ${limit + 1}`);
  const ids = (result as unknown as { id: number | string }[]).map((r) => Number(r.id));
  return ids.length > limit ? null : ids;
}

/** Each of the viewer's counted seats with its unread messages: one predicate for both of the above. */
function unreadSeats(viewer: number): SQL {
  return sql`(
      SELECT cp.conversation_id, cp.has_unseen_activity, (
        SELECT count(*) FROM messages m
        WHERE m.conversation_id = cp.conversation_id
          AND ${countsAsMessage("m", viewer)}
          AND m.deleted_at IS NULL
          AND m.published_at IS NOT NULL
          AND m.author_id IS DISTINCT FROM ${viewer}
          AND m.seq > COALESCE(
            (SELECT m2.seq FROM messages m2 WHERE m2.id = cp.last_read_message_id), 0)
      ) AS unread
      FROM conversation_participants cp
      WHERE cp.user_id = ${viewer}
        AND cp.state IN ('pending', 'accepted')
        AND NOT (cp.muted AND (cp.muted_until IS NULL OR cp.muted_until > now()))
        -- OSO-1722: not the chat of a closed group. Asked positively, so it
        -- holds under the viewer's RLS (the row is hidden) and on the system
        -- connection the badge job reads on (the group is closed).
        AND EXISTS (SELECT 1 FROM conversations uc
                     WHERE uc.id = cp.conversation_id
                       AND (uc.group_id IS NULL
                            OR EXISTS (SELECT 1 FROM groups ug WHERE ug.id = uc.group_id AND ug.deleted_at IS NULL)))
    )`;
}

/** Identity lookup for a set of ids, as a map. */
async function loadUserRefs(
  ctx: DataContext,
  ids: number[],
): Promise<Map<number, UserRef>> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Map();
  const rows = await ctx.tx
    .select(userRefColumns)
    .from(users)
    .where(inArray(users.id, unique));
  return new Map(rows.map((r) => [r.id, r]));
}

// Messages

async function reactionTotals(
  ctx: DataContext,
  messageIds: number[],
  opts: {
    /** A group chat's preview (`threadReadable`): membership, not a seat, admits the rows. */
    preview?: boolean;
    /**
     * The one conversation every id is in, when the caller knows it. Without
     * it a previewer's plan started from their memberships and read every
     * message of all their groups' chats (627 ms on a 17k-message chat);
     * with it, the one chat's rows.
     */
    conversationId?: number;
  } = {},
): Promise<Map<number, ReactionTotal[]>> {
  const { preview = false, conversationId } = opts;
  const viewer = ctx.viewer.id;
  if (viewer == null || messageIds.length === 0) return new Map();

  const rows = await ctx.tx
    .select({
      messageId: messageReactions.messageId,
      emoji: messageReactions.emoji,
      customEmojiUrl: messageReactions.customEmojiUrl,
      userId: messageReactions.userId,
      createdAt: messageReactions.createdAt,
    })
    .from(messageReactions)
    .innerJoin(messages, eq(messages.id, messageReactions.messageId))
    .where(
      and(
        inArray(messageReactions.messageId, messageIds),
        conversationId === undefined ? undefined : eq(messages.conversationId, conversationId),
        preview
          ? conversationPreviewable(messages.conversationId, viewer)
          : conversationVisible(messages.conversationId, viewer),
      ),
    )
    .orderBy(asc(messageReactions.createdAt));

  const grouped = new Map<number, Map<string, ReactionTotal & { firstAt: Date }>>();
  for (const row of rows) {
    const perMessage = grouped.get(row.messageId) ?? new Map();
    const bucket = perMessage.get(row.emoji) ?? {
      emoji: row.emoji,
      count: 0,
      mine: false,
      url: row.customEmojiUrl,
      firstAt: row.createdAt,
    };
    bucket.count += 1;
    bucket.mine = bucket.mine || row.userId === viewer;
    perMessage.set(row.emoji, bucket);
    grouped.set(row.messageId, perMessage);
  }

  const out = new Map<number, ReactionTotal[]>();
  for (const [messageId, perEmoji] of grouped) {
    const list = [...perEmoji.values()]
      .sort((a, b) => b.count - a.count || a.firstAt.getTime() - b.firstAt.getTime())
      .map(({ emoji, count, mine, url }) => ({ emoji, count, mine, url }));
    out.set(messageId, list);
  }
  return out;
}

// Writing

/**
 * Reserve a conversation id BEFORE the row exists.
 *
 * `INSERT INTO conversations ... RETURNING id` cannot work under RLS: Postgres
 * applies the SELECT policy to a RETURNING clause, and `conversations_select`
 * requires a participant row that, by definition, cannot exist yet. Drawing the
 * id first (`gen_public_id`, the column's own default — OSO-883) turns the
 * insert into a plain INSERT, which the
 * (deliberately permissive) `conversations_insert` policy admits. Reported to
 * integration; see the return note on drizzle/0001.
 */
const reserveConversationId = (ctx: DataContext) => reservePublicId(ctx, "conversations");

/**
 * THE MESSAGE ID COMES FIRST, for the same reason as the conversation's
 * above, and a second one: every sealed field's AAD names its row
 * (`messages:<id>:body_raw:c=…`), so the id must exist before the values do.
 * Drawn from the column's own default (`gen_time_public_id`, drizzle/0076),
 * immediately before the insert, so the time-ordering the thread pages on is
 * the same as if the default had fired.
 */
const reserveMessageId = (ctx: DataContext) => reservePublicId(ctx, "messages", { timeOrdered: true });

export interface NewMessageInput {
  bodyRaw: string;
  bodyHtml: string;
  bodyBlocks: Block[];
  replyToMessageId?: number | null;
}

export async function createConversation(
  ctx: DataContext,
  input: {
    creatorId: number;
    recipientIds: number[];
    /** `null`: a group started for its invite link to fill, with nothing said in it yet (OSO-1713). */
    message: NewMessageInput | null;
    /** Recipients who have blocked the creator: seated, but silently declined. */
    blockedByIds: number[];
    /** Set: a GROUP conversation from the start, called this (`is_group`, OSO-1713). */
    name?: string | null;
    /** A group from the start whatever its seats and name (`startAsGroup`, OSO-1713). */
    isGroup?: boolean;
  },
): Promise<{ conversationId: number; messageId: number | null }> {
  const conversationId = await reserveConversationId(ctx);
  const now = new Date();
  // BORN WITH ITS KEY (DM spec §3): the first message below seals under it,
  // and `newConversationKey` has already cached it, so no unwrap follows.
  const key = await newConversationKey();

  await ctx.tx.insert(conversations).values({
    id: conversationId,
    createdById: input.creatorId,
    lastMessageAt: now,
    messageCount: 0,
    dekWrapped: key.wrapped,
    // Named at the start is a group at the start; otherwise the seat trigger
    // (drizzle/0179) decides, once the seats below are in.
    ...(input.isGroup ? { isGroup: true } : {}),
    ...(input.name != null
      ? { isGroup: true, name: sealName(key.key, conversationId, input.name) }
      : {}),
  });

  const blocked = new Set(input.blockedByIds);
  const priorContact = await usersWithPriorContact(ctx, input.creatorId, input.recipientIds);

  await ctx.tx.insert(conversationParticipants).values([
    {
      conversationId,
      userId: input.creatorId,
      state: "accepted" as const,
      stateChangedAt: now,
    },
    ...input.recipientIds.map((userId) => ({
      conversationId,
      userId,
      // Brought in by the creator: whom a request is from (drizzle/0160).
      addedById: input.creatorId,
      // A block is SILENT: the sender gets a 201 and the conversation simply
      // lands nowhere. A 403 would confirm to a spammer that the target is a
      // live account.
      state: blocked.has(userId)
        ? ("declined" as const)
        : priorContact.has(userId)
          ? ("accepted" as const)
          : ("pending" as const),
      stateChangedAt: now,
    })),
  ]);

  if (!input.message) return { conversationId, messageId: null };

  const { id: messageId } = await insertMessage(ctx, {
    conversationId,
    authorId: input.creatorId,
    kind: "regular",
    bodyRaw: input.message.bodyRaw,
    bodyHtml: input.message.bodyHtml,
    bodyBlocks: input.message.bodyBlocks,
    replyToMessageId: null,
    // `modules/dms/publish.ts` stamps it, in this same transaction.
    published: false,
  });

  await ctx.tx
    .update(conversationParticipants)
    .set({ lastReadMessageId: messageId })
    .where(
      and(
        eq(conversationParticipants.conversationId, conversationId),
        eq(conversationParticipants.userId, input.creatorId),
      ),
    );

  return { conversationId, messageId };
}

/**
 * THE PAIR'S UNTOUCHED LINK GROUP (OSO-1713), or null: "Del et link" pressed
 * in the same 1:1 again answers the group the first press made instead of
 * making another empty one. Untouched is strict: a group DM (no group's own
 * chat), no name, two seats EVER (the viewer's, accepted, and `otherId`'s,
 * not left and not removed) and nothing in the thread, not even a system
 * line. A third person who came and went leaves both a seat and a line, so
 * either test alone would catch them. The newest, if several.
 *
 * A `declined` SEAT COUNTS AS STILL THERE, and no block is read. A decline
 * and a block are never told to the sender; were either to turn the next
 * press into a new group, pressing twice would tell them. Read-only: the
 * other's seat is answered as it is and never changed.
 *
 * TAKES THE PAIR'S LOCK FIRST, held to the end of the transaction, so the
 * caller's create that follows a null cannot race a second press: that one
 * waits here and then finds the group the first one made.
 */
export async function findUntouchedPairGroup(
  ctx: DataContext,
  otherId: number,
): Promise<number | null> {
  const viewer = ctx.viewer.id;
  if (viewer == null || viewer === otherId) return null;
  const [low, high] = viewer < otherId ? [viewer, otherId] : [otherId, viewer];
  await ctx.tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended('dm_pair_group:' || ${low}::text || ':' || ${high}::text, 0))`,
  );

  const rows = await ctx.tx
    .select({ id: conversations.id })
    .from(conversations)
    .where(
      and(
        eq(conversations.isGroup, true),
        isNull(conversations.groupId),
        isNull(conversations.name),
        eq(conversations.messageCount, 0),
        conversationVisible(conversations.id, viewer),
        sql`NOT EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = ${conversations.id})`,
        sql`(
          SELECT count(*) = 2
             AND count(*) FILTER (WHERE seat.user_id = ${viewer} AND seat.state = 'accepted') = 1
             AND count(*) FILTER (
                   WHERE seat.user_id = ${otherId}
                     AND seat.state <> 'left'
                     AND seat.removed_at IS NULL
                 ) = 1
            FROM conversation_participants seat
           WHERE seat.conversation_id = ${conversations.id}
        )`,
      ),
    )
    .orderBy(desc(conversations.createdAt), desc(conversations.id))
    .limit(1);

  return rows[0]?.id ?? null;
}

/**
 * Append one message and bump the conversation's counters.
 *
 * `seq` is drawn by incrementing `conversations.message_count` in the same
 * statement, so the row lock that update takes is what serialises two people
 * sending at the same instant. `messages_conversation_id_seq_key` is the
 * backstop.
 */
async function insertMessage(
  ctx: DataContext,
  input: {
    conversationId: number;
    authorId: number | null;
    kind: "regular" | "system";
    actionCode?: string | null;
    /** The system line's one variable, frozen here — see the column. */
    actionText?: string | null;
    bodyRaw?: string | null;
    bodyHtml?: string | null;
    bodyBlocks?: Block[] | null;
    replyToMessageId?: number | null;
    /** A call item's call (OSO-1655): the row is `system` and holds no text. */
    callId?: number | null;
    /**
     * OSO-490. `false` leaves `published_at` NULL for
     * `modules/dms/publish.ts` to stamp — the only way a message can be
     * author-only while a video transcodes. Every other caller is BORN
     * PUBLISHED and says so explicitly, because a row that goes through
     * neither would be invisible to everyone once the `published` predicate
     * lands.
     */
    published: boolean;
    /**
     * Whether the line moves the thread to the top of everybody's inbox.
     *
     * `message_count` is the seq source and always advances; `last_message_at`
     * is the INBOX SORT KEY, and a line that is not news must not touch it. A
     * rename is the case: `lastRows` builds the row preview from `kind =
     * 'regular'` only, so bumping it put a fresh TimeAgo beside a stale
     * excerpt, re-sorted the keyset cursor under an open inbox page, and
     * jumped the thread for the RENAMER — the one seat the signal is careful
     * not to raise. Defaults to true for `invited_user`, which has to put the
     * thread in front of the newcomer; `user_left` passes false — a leave is
     * no more news than a rename.
     */
    bumpsThread?: boolean;
  },
): Promise<{ id: number; key: Buffer | null }> {
  /**
   * `last_message_at` MOVES AT PUBLISH, NOT AT INSERT (OSO-490 §2/§4). It is
   * the inbox's sort key (`inboxPage`) and it is serialised as
   * `lastMessageAt`, so bumping it here for a message that is still
   * transcoding would float the recipient's row to the top of their inbox with
   * a fresh timestamp and the PREVIOUS message's excerpt underneath — a row
   * that announces a message they cannot open.
   *
   * `seq` is still drawn here, from the same `message_count` increment: it is
   * the thread's ORDERING, not its clock, and a message that changed position
   * when its video landed would break paging for everyone reading the thread
   * (the same argument `claimMessageForPublish` makes for not touching `id`).
   *
   * A BORN-PUBLISHED line bumps here, because nothing will publish it later:
   * `appendSystemMessage` is the only such caller and it has nothing to wait
   * for. Everything else goes through `modules/dms/publish.ts`, which bumps
   * the column in the same statement that stamps `published_at` — including
   * the ordinary send with nothing pending, which publishes inline in this
   * same transaction and therefore still bumps exactly once.
   *
   * `bumpsThread: false` still wins over both: a rename is not news whether or
   * not it is born published (OSO-549/550), and only born-published lines can
   * carry the flag anyway — a pending row is always a member's own `regular`
   * message waiting on its video.
   */
  /**
   * SEALED UNDER THE CONVERSATION'S KEY (DM spec §2), fetched BEFORE the
   * counter bump below takes the conversation's row lock: a cache miss is an
   * OpenBao round trip (up to its 5 s timeout), and every other sender to
   * this conversation would queue behind it. Two first writers to a
   * conversation from before encryption are settled by
   * `setConversationKeyIfMissing` inside `ensureConversationKey` — one key
   * wins and both seal under it. A key that cannot be had throws
   * DmKeysUnavailableError before anything is written — the request answers
   * 503. Never a plaintext fallback.
   *
   * A LINE WITH NO TEXT AT ALL ("… forlod samtalen", "… blev tilføjet") needs
   * no key and asks for none: nothing on it is DM text, and the leave line is
   * written by a seat that is one statement from not being a participant.
   */
  const hasText =
    input.actionText != null ||
    input.bodyRaw != null ||
    input.bodyHtml != null ||
    input.bodyBlocks != null;
  const key = hasText ? await ensureConversationKey(ctx, input.conversationId) : null;
  // Only called for a field that has text, and then `hasText` fetched the key.
  const seal = (f: MessageField, text: string | null | undefined): string | null =>
    text == null ? null : sealText(key as Buffer, field(f), text);

  const bumped = await ctx.tx
    .update(conversations)
    .set({
      messageCount: sql`${conversations.messageCount} + 1`,
      ...(input.published && input.bumpsThread !== false
        ? { lastMessageAt: new Date() }
        : {}),
    })
    .where(eq(conversations.id, input.conversationId))
    .returning({ seq: conversations.messageCount });

  const seq = bumped[0]?.seq;
  if (seq == null) throw new Error("conversation vanished while appending a message");

  const id = await reserveMessageId(ctx);
  const field = (name: MessageField) => messageRef(id, input.conversationId, name);

  await ctx.tx.insert(messages).values({
    id,
    conversationId: input.conversationId,
    seq,
    authorId: input.authorId,
    kind: input.kind,
    actionCode: input.actionCode ?? null,
    actionText: seal("action_text", input.actionText),
    bodyRaw: seal("body_raw", input.bodyRaw),
    bodyHtml: seal("body_html", input.bodyHtml),
    bodyBlocks:
      input.bodyBlocks == null
        ? null
        : (sealJson(key as Buffer, field("body_blocks"), input.bodyBlocks) as StoredBlocks),
    replyToMessageId: input.replyToMessageId ?? null,
    callId: input.callId ?? null,
    ...(input.published ? { publishedAt: new Date() } : {}),
  });

  // The key goes back so the message's attachments seal under the same one.
  return { id, key };
}

/**
 * A POST'S CARD IN ITS GROUP'S CHAT (OSO-1610): a row that holds the post's
 * id and nothing else. `app_share_post_in_group_chat` (drizzle/0156) does
 * what `insertMessage` does for any other row (draws `seq` from
 * `message_count` under the conversation's lock, born published) and is
 * SECURITY DEFINER because the publisher need not hold a seat. It decides
 * from the post alone: a live, published, top-level post in a group that has
 * a chat and shares its posts (or its events, for an event's post; drizzle/0161).
 * `sharedBy` is a member's "Del i gruppechatten" (OSO-1634): no switch, but a
 * visible post, and the card keeps who shared it (drizzle/0162); the caller
 * has checked the seat. `null` when it wrote
 * nothing, a second call for the same post included.
 */
export async function insertPostCard(
  ctx: DataContext,
  postId: number,
  opts: { bumpsThread: boolean; sharedBy?: number | null },
): Promise<number | null> {
  const rows = await ctx.tx.execute<{ id: string | null }>(
    sql`SELECT app_share_post_in_group_chat(${postId}::bigint, ${opts.bumpsThread}::boolean, ${opts.sharedBy ?? null}::bigint)::text AS id`,
  );
  const id = [...rows][0]?.id;
  return id == null ? null : Number(id);
}

/**
 * Whether the group's chat already holds this post's card, as far as the
 * viewer's SEAT can see: a chat they hold no seat in reads as none. The
 * refusal `POST /posts/{id}/share-in-chat` names (OSO-1634). Asked of the
 * seat explicitly since drizzle/0193, whose preview policies let an active
 * member without one read the chat: they are refused for having no seat, not
 * told about a card.
 */
export async function groupChatHasPost(ctx: DataContext, groupId: number, postId: number): Promise<boolean> {
  const rows = await ctx.tx.execute(sql`
    SELECT 1 FROM messages m JOIN conversations c ON c.id = m.conversation_id
     WHERE c.group_id = ${groupId} AND m.post_id = ${postId}
       AND ${conversationReadable(sql`c.id`, ctx.viewer.id)}`);
  return [...rows].length > 0;
}

/**
 * THE MARK OF A THREAD PAGE'S CARDS, for its `?ifChanged=` token (OSO-1610).
 *
 * A card shows a post LIVE, and nothing in `messages` moves when somebody
 * reacts to that post, comments on it, signs up for its event or edits it.
 * `conversationMessagesFingerprint` reads `messages` only, so this is the
 * second half of the token: one statement over the posts behind the cards IN
 * THE PAGE THE CLIENT ASKED FOR (the same rows, bounds and order as
 * `messagesRange`), in the manner of the feed's fingerprints in
 * `data/content.ts`. It reads marks, never the payload: an unchanged poll
 * assembles nothing.
 *
 * What it watches is what `PostCard` (and the older clients' fallback line)
 * is built from: the post rows; their comments (the card previews them and
 * counts them); reactions on either; the viewer's own seen mark and
 * bookmarks; polls and their votes; the event and its answers; the group
 * (its name is in the fallback, its switches in `can`) and the viewer's
 * membership of it; and the people who wrote any of it.
 *
 * Wider than the payload on purpose (a held comment the viewer cannot see
 * still moves it): a token that moves once too often costs one refetch, and
 * one that moves once too seldom is a stale card.
 *
 * "" when the page holds no card. A conversation with no card at all (every
 * plain DM) is answered by the one index probe on the first line of `page`.
 */
export async function postCardsMark(
  ctx: DataContext,
  conversationId: number,
  opts: MessageRangeOpts,
): Promise<string> {
  const viewer = ctx.viewer.id;
  if (viewer == null) return "";
  const bounds = sql.join(
    [
      opts.after === undefined ? sql`TRUE` : sql`m.id > ${opts.after}`,
      opts.before === undefined ? sql`TRUE` : sql`m.id < ${opts.before}`,
    ],
    sql` AND `,
  );
  const order = opts.after !== undefined ? sql`ASC` : sql`DESC`;
  const rows = await ctx.tx.execute<{ mark: string | null }>(sql`
    WITH RECURSIVE page AS (
      SELECT m.post_id FROM messages m
       WHERE EXISTS (SELECT 1 FROM messages anycard
                      WHERE anycard.conversation_id = ${conversationId} AND anycard.post_id IS NOT NULL)
         AND m.conversation_id = ${conversationId}
         AND m.deleted_at IS NULL
         AND ${threadReadable(sql`m.conversation_id`, viewer, opts.preview)}
         AND ${publishedSql("m", viewer)}
         AND ${inThread("m", viewer)}
         AND ${bounds}
       ORDER BY m.id ${order}
       LIMIT ${opts.limit}
    ), roots AS (
      SELECT p.* FROM posts p
       WHERE p.id IN (SELECT page.post_id FROM page WHERE page.post_id IS NOT NULL)
    ), thread AS (
      SELECT r.id, r.author_id, false AS is_comment, r.created_at, r.edited_at, r.updated_at,
             r.hidden_at, r.deleted_at, r.published_at
        FROM roots r
      UNION ALL
      SELECT c.id, c.author_id, true, c.created_at, c.edited_at, c.updated_at,
             c.hidden_at, c.deleted_at, c.published_at
        FROM posts c JOIN thread t ON c.parent_id = t.id
    )
    SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM roots) THEN '' ELSE md5(concat_ws('|',
      (SELECT string_agg(concat(r.id, ':', r.edited_at, ':', r.updated_at, ':', r.bumped_at, ':',
                                r.reply_count, ':', r.hidden_at, ':', r.pinned_at, ':', r.is_public, ':',
                                r.published_at), ',' ORDER BY r.id) FROM roots r),
      (SELECT concat(count(*), ':', coalesce(sum(t.id), 0), ':',
                     max(coalesce(t.edited_at, t.created_at)), ':', max(t.updated_at), ':',
                     max(t.hidden_at), ':', count(t.hidden_at), ':', max(t.deleted_at), ':',
                     max(t.published_at))
         FROM thread t WHERE t.is_comment),
      (SELECT concat(count(*), ':', max(rx.created_at))
         FROM reactions rx WHERE rx.post_id IN (SELECT t.id FROM thread t)),
      (SELECT concat(count(*), ':', max(pr.last_seen_at))
         FROM post_reads pr
        WHERE pr.user_id = ${viewer} AND pr.post_id IN (SELECT r.id FROM roots r)),
      (SELECT count(*) FROM bookmarks bm
        WHERE bm.user_id = ${viewer} AND bm.post_id IN (SELECT r.id FROM roots r)),
      (SELECT string_agg(concat(pl.id, ':', pl.status, ':', pl.updated_at, ':',
                                (pl.close_at IS NOT NULL AND pl.close_at <= now())), ',' ORDER BY pl.id)
         FROM polls pl WHERE pl.post_id IN (SELECT r.id FROM roots r)),
      (SELECT concat(count(*), ':', max(pv.created_at))
         FROM poll_votes pv JOIN polls vpl ON vpl.id = pv.poll_id
        WHERE vpl.post_id IN (SELECT r.id FROM roots r)),
      (SELECT concat(count(*), ':', max(e.updated_at), ':', count(e.deleted_at))
         FROM events e WHERE e.id IN (SELECT r.event_id FROM roots r)),
      (SELECT concat(count(*), ':', max(er.updated_at))
         FROM event_rsvps er WHERE er.event_id IN (SELECT r.event_id FROM roots r)),
      (SELECT string_agg(concat(g.id, ':', g.updated_at, ':', g.name), ',' ORDER BY g.id)
         FROM groups g WHERE g.id IN (SELECT r.group_id FROM roots r)),
      (SELECT string_agg(concat(ms.role, ':', ms.status, ':', ms.updated_at, ':', ms.suspended_until), ',' ORDER BY ms.group_id)
         FROM memberships ms
        WHERE ms.user_id = ${viewer} AND ms.group_id IN (SELECT r.group_id FROM roots r)),
      (SELECT max(u.updated_at) FROM users u WHERE u.id IN (SELECT t.author_id FROM thread t))
    )) END AS mark`);
  return [...rows][0]?.mark ?? "";
}

/** Post a real message into an existing conversation. */
export async function appendMessage(
  ctx: DataContext,
  conversationId: number,
  authorId: number,
  message: NewMessageInput,
  /** Verified by the caller (`findAttachableUploads`); see `insertMessageAttachments`. */
  attachments: NewMessageAttachment[] = [],
): Promise<number> {
  const { id: messageId, key } = await insertMessage(ctx, {
    conversationId,
    authorId,
    kind: "regular",
    bodyRaw: message.bodyRaw,
    bodyHtml: message.bodyHtml,
    bodyBlocks: message.bodyBlocks,
    replyToMessageId: message.replyToMessageId ?? null,
    // `modules/dms/publish.ts` stamps it, in this same transaction.
    published: false,
  });

  // The sender's own message must never count as unread for them.
  const seat = await ctx.tx
    .update(conversationParticipants)
    .set({ lastReadMessageId: messageId })
    .where(
      and(
        eq(conversationParticipants.conversationId, conversationId),
        eq(conversationParticipants.userId, authorId),
      ),
    )
    .returning({ id: conversationParticipants.id });
  /**
   * NO SEAT ANY MORE: refused like a non-participant, and the message rolls
   * back with the transaction. The seat was there when the INSERT above
   * passed RLS, and went before this UPDATE could take it: the one-time
   * opt-in trim (drizzle/0194) held it locked and deleted it, and this
   * UPDATE waited, then found nothing. Committing would leave a message
   * from a member with no seat, who was just told the chat is optional.
   */
  if (seat.length === 0) throw new Problem("notFound");

  await insertMessageAttachments(ctx, messageId, conversationId, key, attachments);
  return messageId;
}

/**
 * A rendered system line ("… forlod samtalen"). `authorId` is the SUBJECT.
 *
 * `actionText` is the line's one variable and it is STORED, not looked up when
 * the line is rendered — OSO-549. "Niels ændrede samtalens navn til 'X'" is a
 * record of what happened, so X is frozen into the row that records it;
 * reading it off `conversations.name` instead would make a second rename
 * rewrite the first line as well. `null` is a legitimate value on
 * `renamed_conversation` and means the name was CLEARED.
 */
export async function appendSystemMessage(
  ctx: DataContext,
  conversationId: number,
  subjectId: number,
  actionCode: string,
  actionText: string | null = null,
  opts: { bumpsThread?: boolean } = {},
): Promise<number> {
  const { id } = await insertMessage(ctx, {
    conversationId,
    authorId: subjectId,
    kind: "system",
    actionCode,
    actionText,
    // BORN PUBLISHED: "Niels forlod samtalen" has no attachments and nothing
    // to wait for.
    published: true,
    ...(opts.bumpsThread === false ? { bumpsThread: false } : {}),
  });
  return id;
}

export type CallItemCode = "call_ended" | "call_missed" | "call_declined" | "call_group";

/**
 * A CALL'S ITEM IN THE THREAD (OSO-1655, spec §8.1): a born-published
 * `system` line that holds the call's id and NO TEXT, so nothing on it is
 * sealed; the client draws it from `Message.call`, read live. The author is
 * the caller. A missed call moves the thread up the inbox. A group call
 * starting does not: its push and the "Deltag" pill show it, and a bump would
 * put a fresh time beside the previous message's excerpt. Neither does an
 * answered or declined call.
 */
export async function appendCallItem(
  ctx: DataContext,
  input: { conversationId: number; callId: number; createdBy: number; actionCode: CallItemCode },
): Promise<number> {
  const { id } = await insertMessage(ctx, {
    conversationId: input.conversationId,
    authorId: input.createdBy,
    kind: "system",
    actionCode: input.actionCode,
    callId: input.callId,
    published: true,
    bumpsThread: input.actionCode === "call_missed",
  });
  return id;
}

/** Whether the call already has its item (`writeCallItem` writes one at most). */
export async function callItemExists(ctx: DataContext, callId: number): Promise<boolean> {
  const rows = await ctx.tx.execute(sql`SELECT 1 FROM messages WHERE call_id = ${callId} LIMIT 1`);
  return [...rows].length > 0;
}

/**
 * The DM inbox signal — "something happened here you have not seen".
 *
 * OSO-549 (a rename) and OSO-550 (a reaction on a message you sent) are the
 * same problem: an event in a conversation that is NOT a message, and that the
 * inbox therefore cannot show. Everything an inbox row renders is derived from
 * `messages`, and `unreadCount` counts `kind = 'regular'` rows only — for a
 * reason stated at `unreadRows` and not being relaxed here: a system line must
 * never read as an unread message. So this is a SECOND signal beside that
 * count, never an addition to it. The number keeps meaning "messages I have
 * not read"; the flag means "open this, something changed".
 *
 * NOT THE BELL, DELIBERATELY. `modules/notifications/types.ts` keeps
 * `directMessage` out of `BELL_TYPES` because DMs have their own inbox and
 * listing them twice double-counts every conversation. A rename and a reaction
 * are conversation events; routing them through the bell would break that rule
 * for the two smallest events the surface has. The signal lives where the
 * conversation lives, and clears when the conversation is read.
 *
 * NOBODY IS EVER SIGNALLED ABOUT THEIR OWN ACT, and that is enforced HERE
 * rather than at each call site — the same reason `notify()` returns null when
 * `actorId === userId`: handlers kept forgetting. `actorId` is subtracted from
 * the audience unconditionally, so the reactor who reacts to their own message
 * and the member who renames a thread they are sitting in both raise nothing.
 *
 * `onlyUserIds` narrows the audience to specific seats — a reaction concerns
 * the author of the message and nobody else. Omitted, the audience is every
 * listed seat, which is what a rename changes the label for. An EMPTY array
 * is a real answer and means nobody: a reaction to a message whose author has
 * since deleted their account has no seat to mark.
 *
 * THE AUDIENCE IS EXACTLY THE ONE THE READERS LIST — `state IN ('pending',
 * 'accepted')`, which is what `inboxPage`, `unreadSummary` and
 * `inboxFingerprint` all filter on. A flag no reader looks at is a flag
 * nothing can bring down: a `declined` or `left` seat is absent from every one
 * of those queries, so raising it there wrote a permanently-true column that
 * renders nowhere. PENDING IS IN, and deliberately: a group thread's seats are
 * pending until they reply, so excluding them would silence the rename case
 * for the newest members of the newest threads — and a pending seat's unread
 * MESSAGE count already reaches the same header badge, so this adds no surface
 * a message request did not already have.
 *
 * MUTED SEATS ARE NOT EXCLUDED — muting is subtracted from the HEADER badge
 * and from nothing else, exactly as it is for `unreadCount` (see
 * `unreadSummary`).
 *
 * The write bumps `conversation_participants.updated_at` through drizzle's
 * `$onUpdate`, which `inboxFingerprint` already reads as `max_seat_updated_at`
 * — so raising the flag moves the inbox's `?ifChanged=` token and the 5 s poll
 * cannot 304 past a signal it has not shown yet. That is why the flag is
 * stored on the seat rather than derived at read time.
 */
export async function signalConversationActivity(
  ctx: DataContext,
  conversationId: number,
  actorId: number,
  opts: { onlyUserIds?: number[]; bumpsThread?: boolean } = {},
): Promise<void> {
  const audience = opts.onlyUserIds;
  if (audience?.length === 0) return;

  const raised = await ctx.tx
    .update(conversationParticipants)
    .set({ hasUnseenActivity: true })
    .where(
      and(
        eq(conversationParticipants.conversationId, conversationId),
        // The one subtraction that is never the caller's to remember.
        ne(conversationParticipants.userId, actorId),
        inArray(conversationParticipants.state, ["pending", "accepted"]),
        ...(audience ? [inArray(conversationParticipants.userId, audience)] : []),
        // Already raised: writing it again would move `updated_at` and burn a
        // poll's worth of inbox assembly for every participant, for nothing.
        eq(conversationParticipants.hasUnseenActivity, false),
      ),
    )
    .returning({ id: conversationParticipants.id });

  /**
   * `bumpsThread` — OSO-908. The flag raises the header badge (OSO-847), and a
   * badge for a thread weeks down the inbox points at nothing on screen. So a
   * newly raised flag moves the thread the way a message would — a rename's
   * too (OSO-918).
   */
  if (opts.bumpsThread && raised.length > 0) {
    await ctx.tx
      .update(conversations)
      .set({ lastMessageAt: sql`now()` })
      .where(eq(conversations.id, conversationId));
  }
}

/**
 * Claim a message for publication — the DM half of `claimPostForPublish`.
 *
 * OSO-490. Same guarded test-and-set, same reason. `seq` and `id` are NOT
 * touched: they are the conversation's ordering and its cursor fingerprint,
 * and a message that changed position mid-page would break paging for
 * everyone reading the thread. Returns the body so the publisher can notify
 * without the author's original request still being in hand.
 *
 * IT ALSO MOVES `conversations.last_message_at`, and that is why the claim and
 * the bump are ONE STATEMENT rather than two. The column is the inbox's sort
 * key, `insertMessage` deliberately no longer touches it for a message that
 * has to wait, and the bump has to be as at-least-once-safe as the claim: the
 * second caller's UPDATE matches no row, so the CTE below returns nothing and
 * the conversation is not touched twice. `now()` is `transaction_timestamp()`,
 * so `messages.created_at` and `conversations.last_message_at` are stamped
 * with the SAME instant — the moment the message became visible.
 */
export async function claimMessageForPublish(
  ctx: DataContext,
  messageId: number,
): Promise<{ bodyRaw: string | null } | null> {
  const rows = await ctx.tx.execute<{ conversation_id: string | number; body_raw: string | null }>(sql`
    WITH claimed AS (
      UPDATE messages
         SET published_at = now(),
             created_at   = now()
       WHERE id = ${messageId}
         AND published_at IS NULL
      RETURNING conversation_id, body_raw
    ), bumped AS (
      UPDATE conversations
         SET last_message_at = now()
       WHERE id = (SELECT conversation_id FROM claimed)
      RETURNING id
    )
    SELECT conversation_id, body_raw FROM claimed
  `);
  const row = [...rows][0];
  if (!row) return null;
  // Opened here: the notifier and the bot trigger read the WORDS. The key is
  // fetched only for a body that is actually sealed: a video-only message
  // ('') opens without one, so a down OpenBao cannot stop the transcode
  // worker publishing it — nor roll back the other publishes in its batch.
  const conversationId = Number(row.conversation_id);
  const key =
    row.body_raw !== null && isSealed(row.body_raw)
      ? (await conversationKeys(ctx, [conversationId])).get(conversationId)
      : undefined;
  return {
    bodyRaw: openNullable(key, messageRef(messageId, conversationId, "body_raw"), row.body_raw),
  };
}

/**
 * The DM half of `contentRepo`'s two publish queries, and the header there is
 * the whole explanation: one SQL definition of "still waiting on a transcode",
 * asked by the write path about one message and by the job about one upload.
 *
 * `<> 'ready'` covers `failed` as well as `processing`, for the same reason.
 */
function pendingMessageAttachmentExists(messageIdSql: SQL): SQL {
  return sql`EXISTS (
    SELECT 1
      FROM message_attachments ma
      JOIN uploads u ON u.id = ma.upload_id
     WHERE ma.message_id = ${messageIdSql}
       AND u.status <> 'ready'
  )`;
}

/** Does this message still have an attachment the sender is waiting on? */
export async function hasPendingAttachments(
  ctx: DataContext,
  messageId: number,
): Promise<boolean> {
  const rows = await ctx.tx.execute<{ pending: boolean }>(sql`
    SELECT ${pendingMessageAttachmentExists(sql`${messageId}`)} AS pending`);
  return [...rows][0]?.pending === true;
}

/**
 * The messages waiting on one upload — `settleReferrers`' DM input.
 *
 * See `contentRepo.postsReferencingUpload` for what the two flags mean and why
 * both outcomes read the same rows. A deleted message is excluded here too:
 * publishing one would put it back in a thread its sender removed.
 */
export interface UploadReferrerMessage {
  id: number;
  conversationId: number;
  authorId: number;
  published: boolean;
  stillPending: boolean;
}

export async function messagesReferencingUpload(
  ctx: DataContext,
  uploadId: number,
): Promise<UploadReferrerMessage[]> {
  const rows = await ctx.tx.execute<{
    id: string | number;
    conversation_id: string | number;
    author_id: string | number;
    published: boolean;
    still_pending: boolean;
  }>(sql`
    SELECT DISTINCT
           m.id,
           m.conversation_id,
           m.author_id,
           (m.published_at IS NOT NULL) AS published,
           ${pendingMessageAttachmentExists(sql`m.id`)} AS still_pending
      FROM messages m
      JOIN message_attachments a ON a.message_id = m.id
     WHERE a.upload_id = ${uploadId}
       AND m.deleted_at IS NULL
  `);

  return [...rows].map((row) => ({
    id: Number(row.id),
    conversationId: Number(row.conversation_id),
    authorId: Number(row.author_id),
    published: row.published,
    stillPending: row.still_pending,
  }));
}

/**
 * The DM half of `contentRepo.unpublishedWithNothingPendingForJob`, and the
 * header there is the whole explanation: a message unpublished with nothing
 * pending is a message whose settlement was lost, and the repair job
 * publishes it as its author.
 */
export interface UnpublishedOrphanMessage {
  id: number;
  conversationId: number;
  authorId: number;
}

export async function unpublishedWithNothingPendingForJob(
  ctx: DataContext,
): Promise<UnpublishedOrphanMessage[]> {
  const rows = await ctx.tx.execute<{
    id: string | number;
    conversation_id: string | number;
    author_id: string | number;
  }>(sql`
    SELECT m.id, m.conversation_id, m.author_id
      FROM messages m
     WHERE m.published_at IS NULL
       AND m.deleted_at IS NULL
       AND NOT ${pendingMessageAttachmentExists(sql`m.id`)}
     ORDER BY m.id
  `);
  return [...rows].map((row) => ({
    id: Number(row.id),
    conversationId: Number(row.conversation_id),
    authorId: Number(row.author_id),
  }));
}

/**
 * Every unread `directMessage` notification for one conversation, marked read.
 *
 * OSO-444. `runEmailJob` drops a pending email whose notification is `read`
 * when the bundling window closes — that is what the hour's delay is FOR — but
 * nothing ever marked a 1016 row read: DMs are deliberately not in the bell, so
 * `POST /notifications/read` never names them.
 *
 * Two acts count as "I have dealt with this conversation", and both write it
 * here rather than leaving it to a caller to remember:
 *
 *   · READING it            — `markReadThrough`
 *   · DISMISSING it         — `setParticipantState` to `declined` or `left`,
 *                             which is the inbox's "Afvis", the block sweep in
 *                             `PUT /me/blocks/{userId}`, and leaving a thread
 *
 * ACCEPTING is deliberately NOT one of them: accepting opens the thread, and
 * the thread marks itself read a moment later through the path above. Adding
 * it here would mean a request accepted from a list and never opened counts as
 * read.
 *
 * The whole conversation, not a slice — a DM notification does not record
 * WHICH message it is about, and the argument is written out on
 * `markReadThrough`.
 */
export async function markDmNotificationsRead(
  ctx: DataContext,
  conversationId: number,
  userId: number,
): Promise<void> {
  await ctx.tx
    .update(notifications)
    .set({ read: true })
    .where(
      and(
        eq(notifications.userId, userId),
        eq(notifications.notificationType, NOTIFICATION_TYPES.directMessage),
        eq(notifications.read, false),
        sql`${notifications.data}->>'conversation_id' = ${String(conversationId)}`,
      ),
    );
}

export async function setParticipantState(
  ctx: DataContext,
  conversationId: number,
  userId: number,
  state: ConversationState,
): Promise<void> {
  /**
   * AN INVITE LINK STOPS WITH ITS CREATOR'S SEAT (OSO-1713), for good: on a
   * leave, and on a DECLINE too (a block declines the blocker's seat). The
   * token lookup refuses a creator who is not `accepted` anyway, but a reply
   * accepts a declined seat again, and without this stamp the link would
   * come back to life with it. Before the seat changes, while it may still
   * write the row.
   */
  if (state === "declined" || state === "left") {
    await revokeLinks(ctx, { conversationId, revokedById: userId, createdById: userId });
  }
  await ctx.tx
    .update(conversationParticipants)
    .set({
      state,
      stateChangedAt: new Date(),
      ...(state === "left" ? { leftAt: new Date() } : {}),
    })
    .where(
      and(
        eq(conversationParticipants.conversationId, conversationId),
        eq(conversationParticipants.userId, userId),
      ),
    );

  /**
   * DISMISSING IS DEALING WITH IT (OSO-444). Declining a request from the
   * inbox, or blocking the sender, never opens the thread — so nothing marked
   * the notification read and an hour later the mail went out about a
   * conversation that is no longer in the recipient's inbox at all. `left` is
   * the same act on a thread they were already in.
   */
  if (state === "declined" || state === "left") {
    await markDmNotificationsRead(ctx, conversationId, userId);
  }
}

/**
 * SOMEBODY ELSE ENDS A SEAT (OSO-1713, "Fjern fra samtalen"). The seat ends
 * like a leave (`left`, `left_at`, kept so the history stays attributable)
 * and is marked `removed_at`, which is what keeps its person from walking
 * back in through the invite link or `rejoin`. Only a live seat: answers
 * false for one that already left, and for nobody's.
 *
 * Their unread DM notifications for this conversation are marked read, as a
 * leave's are (OSO-444): they are the removed person's own rows, which the
 * remover's transaction cannot write (`notifications_update`), so a narrow
 * definer function does it (drizzle/0179), for a removed seat only.
 */
export async function removeParticipant(
  ctx: DataContext,
  conversationId: number,
  userId: number,
): Promise<boolean> {
  const now = new Date();
  const rows = await ctx.tx
    .update(conversationParticipants)
    .set({ state: "left", stateChangedAt: now, leftAt: now, removedAt: now })
    .where(
      and(
        eq(conversationParticipants.conversationId, conversationId),
        eq(conversationParticipants.userId, userId),
        ne(conversationParticipants.state, "left"),
      ),
    )
    .returning({ id: conversationParticipants.id });
  if (rows.length === 0) return false;
  await ctx.tx.execute(
    sql`SELECT app_mark_removed_participant_notifications_read(${conversationId}, ${userId})`,
  );
  return true;
}

/**
 * Replying implicitly accepts. A single UPDATE rather than a read-then-write:
 * "pending" is now a stored column, so accepting is a write like any other.
 */
export async function acceptIfNotLeft(
  ctx: DataContext,
  conversationId: number,
  userId: number,
): Promise<void> {
  await ctx.tx
    .update(conversationParticipants)
    .set({ state: "accepted", stateChangedAt: new Date() })
    .where(
      and(
        eq(conversationParticipants.conversationId, conversationId),
        eq(conversationParticipants.userId, userId),
        inArray(conversationParticipants.state, ["pending", "declined"]),
      ),
    );
}

export async function setMuted(
  ctx: DataContext,
  conversationId: number,
  userId: number,
  /** Either or both of the seat's two switches; an absent one is left as it is. */
  seat: { muted?: boolean | undefined; mutedUntil?: Date | null; postCardPush?: boolean | undefined },
): Promise<void> {
  const set = {
    // Any `muted` write sets the end too: none given is "until I turn it back
    // on" (what the installed apps send), and unmuting clears it.
    ...(seat.muted === undefined ? {} : { muted: seat.muted, mutedUntil: seat.muted ? (seat.mutedUntil ?? null) : null }),
    ...(seat.postCardPush === undefined ? {} : { postCardPush: seat.postCardPush }),
  };
  if (Object.keys(set).length === 0) return;
  await ctx.tx
    .update(conversationParticipants)
    .set(set)
    .where(
      and(
        eq(conversationParticipants.conversationId, conversationId),
        eq(conversationParticipants.userId, userId),
      ),
    );
}

/**
 * Rename the conversation — the whole event, not just the column (OSO-549).
 *
 * A rename is THREE writes that only make sense together: the name, the system
 * line that records it, and the seat flags that tell the other members it
 * happened. They lived in the route, which left `setConversationName` a bare
 * column write — and a second caller finding it would get a rename with no
 * history line and no signal, silently. `addParticipants` already keeps its
 * `invited_user` line for the same reason; this is that shape.
 *
 * The caller has already trimmed and folded blank to `null`
 * (`PATCH /conversations/{id}`). The name is SEALED (DM spec §2), so
 * `conversations_name_shape` can no longer see its length — the route's
 * validation is now the only place that shape is enforced.
 *
 * NOTHING HAPPENS FOR A NO-OP, DECIDED UNDER THE ROW LOCK. Comparing a name
 * read earlier against the new one is a read-then-write with no lock, so two
 * overlapping PATCHes carrying the same new name both passed the guard and
 * both appended a line — reachable from a double Enter in the rename field,
 * where `onKeyDown` fires again before `isPending` has re-rendered. Reading
 * the current name `FOR UPDATE` and comparing it in TypeScript (see below for
 * why not in SQL) keeps the second PATCH waiting until the first has
 * committed. The comparison is NULL-safe: clearing an already-cleared name is
 * a no-op too.
 *
 * `updated_at` moves with the name through drizzle's `$onUpdate`, which is what
 * `inboxFingerprint`'s `max_conversation_at` reads — without that a rename
 * would be invisible to every other participant's five-second poll until some
 * unrelated write happened to move the token.
 *
 * Returns whether the rename happened, so the route can tell a real change
 * from a retry.
 */
export async function renameConversation(
  ctx: DataContext,
  conversationId: number,
  actorId: number,
  name: string | null,
): Promise<boolean> {
  /**
   * THE NO-OP TEST MOVED OUT OF SQL, UNDER THE SAME LOCK. A sealed name is
   * different bytes every time (random nonce), so `name IS DISTINCT FROM`
   * would call every rename a change and append a line per PATCH. `FOR
   * UPDATE` serialises two overlapping PATCHes exactly as the UPDATE's own
   * row lock did: the second waits, then reads — and opens — the name the
   * first one wrote, and finds nothing to do.
   *
   * THE KEY IS FETCHED BEFORE THE LOCK, for the reason `insertMessage` gives:
   * an OpenBao round trip must not happen while the row is held.
   */
  const key = await ensureConversationKey(ctx, conversationId);
  const locked = await ctx.tx.execute<{ name: string | null }>(sql`
    SELECT name FROM conversations WHERE id = ${conversationId} FOR UPDATE
  `);
  const row = [...locked][0];
  if (!row) return false;
  /**
   * A STORED NAME THAT WILL NOT OPEN IS NOT EQUAL TO ANYTHING. `openName`
   * shows it as NULL (the participant names), but comparing that NULL would
   * make clearing a broken name a no-op and leave the broken value stored.
   * NUL cannot occur in a Postgres text value, so no name opens to it.
   */
  const BROKEN = "\u0000";
  const current = row.name === null ? null : openText(key, nameRef(conversationId), row.name, BROKEN);
  if (current !== BROKEN && current === name) return false;

  await ctx.tx.execute(sql`
    UPDATE conversations
       SET name = ${sealName(key, conversationId, name)}, updated_at = now()
     WHERE id = ${conversationId}
  `);

  /**
   * THE NEW NAME TRAVELS ON THE LINE, frozen here — see `appendSystemMessage`.
   * `null` is the CLEAR, so one action code covers both directions.
   *
   * THE LINE DOES NOT MOVE THE THREAD. A rename changes the label on a
   * conversation; it adds nothing to read, so the line is not the inbox's
   * newest message.
   *
   * THE SIGNAL DOES — OSO-918. A rename is news to the others (OSO-549), and
   * that flag raises the Beskeder badge (OSO-847); a badge for a thread weeks
   * down the inbox pointed at nothing on screen. So it moves the thread the
   * way a reaction does (OSO-908): only for a newly raised flag.
   */
  await appendSystemMessage(
    ctx,
    conversationId,
    actorId,
    "renamed_conversation",
    name,
    { bumpsThread: false },
  );
  await signalConversationActivity(ctx, conversationId, actorId, { bumpsThread: true });
  return true;
}

export async function inRolledBackSavepoint<T>(
  ctx: DataContext,
  fn: () => Promise<T>,
): Promise<T> {
  await ctx.tx.execute(sql`SAVEPOINT silent_refusal`);
  const result = await fn();
  await ctx.tx.execute(sql`ROLLBACK TO SAVEPOINT silent_refusal`);
  await ctx.tx.execute(sql`RELEASE SAVEPOINT silent_refusal`);
  return result;
}

/**
 * HOLD THE CONVERSATION ROW for the rest of the transaction: THE CAP RACE.
 * An add reads the roster, checks it against `MAX_PARTICIPANTS` and seats the
 * newcomers; two adds side by side both read the same roster, so together
 * they could seat past the cap (and, before `addParticipants` counted only
 * the seats it wrote, add the same person twice, line and push included).
 * Taken BEFORE the roster is read, so the second add reads the first one's
 * seats. Rejoining takes it too, so both lock the conversation before a
 * seat: in the other order the two could deadlock.
 *
 * THE KEY IS FETCHED BEFORE THE LOCK, as `ensureConversationKey` asks: the
 * reads after it open the name and the last message, and an OpenBao round
 * trip must not happen while the row is held. Read-only, so an add to a
 * conversation from before encryption still mints no key.
 */
export async function lockConversation(ctx: DataContext, conversationId: number): Promise<void> {
  await conversationKeys(ctx, [conversationId]);
  await ctx.tx.execute(sql`SELECT id FROM conversations WHERE id = ${conversationId} FOR UPDATE`);
}

/**
 * Seat `userIds`, brought in by `adderId`. Returns who was actually seated —
 * new, or back after leaving — and only they get a system line; the caller
 * notifies only them.
 */
export async function addParticipants(
  ctx: DataContext,
  conversationId: number,
  adderId: number,
  userIds: number[],
  blockedByIds: number[],
): Promise<number[]> {
  const now = new Date();
  const blocked = new Set(blockedByIds);
  /**
   * THE ADDER'S OWN PRIOR CONTACT DECIDES (OSO-1630), not the creator's. Any
   * participant may add, so keying this on the creator would let one invited
   * stranger seat accounts of their choosing as `accepted` on the creator's
   * standing: a transitive vouch. Keyed on the adder, a newcomer skips the
   * request only for somebody who has already accepted a 1:1 with them,
   * exactly as a 1:1 from the adder would.
   */
  const priorContact = await usersWithPriorContact(ctx, adderId, userIds);

  /**
   * `ON CONFLICT`, because a seat is never deleted — quirk D11.
   *
   * `POST /conversations/{id}/leave` KEEPS the row and flips it to `left`, so
   * the history stays attributable. Every read then filters `state <> 'left'`,
   * which means a person who left is absent from the roster the route computes
   * its newcomer list from — and re-inviting them is a plain INSERT straight
   * into `conversation_participants_conversation_id_user_id_key`. Postgres
   * raises 23505, nothing in the service maps that code, and the caller gets a
   * 500 that rolls back the system lines with it.
   *
   * So: re-seat them. `setWhere` restricts the update to a `left` row, which
   * makes the statement a no-op — rather than a state reset — for a seat that
   * is somehow already live, and `left_at` is cleared because they are back.
   * `updated_at` is written explicitly: drizzle's `$onUpdate` fills it for an
   * `.update()`, not for the DO UPDATE arm of an upsert, and it is the mark
   * `inboxFingerprint` reads for a seat change.
   */
  const seated = await ctx.tx
    .insert(conversationParticipants)
    .values(
      userIds.map((userId) => ({
        conversationId,
        userId,
        state: blocked.has(userId)
          ? ("declined" as const)
          : priorContact.has(userId)
            ? ("accepted" as const)
            : ("pending" as const),
        stateChangedAt: now,
        // Who brought them in: whom a request is from (drizzle/0160).
        addedById: adderId,
      })),
    )
    .onConflictDoUpdate({
      target: [conversationParticipants.conversationId, conversationParticipants.userId],
      set: {
        state: sql`excluded.state`,
        stateChangedAt: sql`excluded.state_changed_at`,
        addedById: sql`excluded.added_by_id`,
        leftAt: sql`NULL`,
        // Added back by hand: a removal no longer stands (OSO-1713).
        removedAt: sql`NULL`,
        // A new seating: a yes from the last one is not contact (drizzle/0213).
        // The trigger sets it again when this one is accepted.
        everAccepted: false,
        updatedAt: now,
      },
      setWhere: eq(conversationParticipants.state, "left"),
    })
    // A seat that was already live matches neither arm and is not returned.
    // RETURNING consults `conversation_participants_select` on the way out
    // (drizzle/0006 says neither insert uses it; this one now does): every
    // row passes, because the adder is a participant of this conversation.
    .returning({ userId: conversationParticipants.userId });
  const seatedIds = seated.map((r) => r.userId!);

  // One system line per newcomer, whose SUBJECT is the newcomer — the thread
  // renders "<name> blev tilføjet til samtalen". See quirk Q20.
  for (const userId of seatedIds) {
    await appendSystemMessage(ctx, conversationId, userId, "invited_user");
  }
  return seatedIds;
}

/**
 * Who in `userIds` does `senderId` have PRIOR CONTACT with? The ONE
 * definition, for seating a new participant, for the silent-group refusal and
 * for `firstMessageIsRequest`: a 1:1 with the sender in which they said yes
 * (`ever_accepted`, drizzle/0213), and whose seat is still accepted or
 * declined: not left, not removed.
 *
 * ONLY A 1:1 COUNTS: no group conversation (`is_group`) and no group's own
 * chat (`group_id`). Sitting in the same group conversation is not having
 * said yes to this person: a group's chat seated every member before 0193,
 * and anyone in a large group conversation could otherwise write to everyone
 * else in it past the request queue.
 *
 * A YES IS KEPT, SO NO ANSWER MOVES WHEN SOMEBODY BLOCKS OR DECLINES. A block
 * declines the blocker's 1:1 seat and is never told to the sender; had the
 * seat stopped counting, the sender's next create (refused, or a request
 * where there was none) would tell them. The trigger only ever sets the flag,
 * and no block is read here, so unblocking changes nothing either.
 *
 * WRITTEN IN THIS SEATING, NOT AN EARLIER ONE: `addParticipants` clears the
 * flag when it seats somebody again (a left seat still counts as a seat, so
 * adding the other person back keeps a 1:1 a 1:1). A yes from before would
 * make a blocker's re-seated `declined` seat contact where a non-blocker's
 * `pending` one is none: the block, told.
 *
 * This is the ONE surviving piece of the plugin's four-clause request
 * predicate, and it now runs once — when a participant row is written — rather
 * than on every inbox render. See quirk Q19.
 */
export async function usersWithPriorContact(
  ctx: DataContext,
  senderId: number,
  userIds: number[],
): Promise<Set<number>> {
  const unique = [...new Set(userIds)];
  if (unique.length === 0) return new Set();

  const mine = alias(conversationParticipants, "mine");
  const theirs = alias(conversationParticipants, "theirs");

  const rows = await ctx.tx
    .selectDistinct({ userId: mine.userId })
    .from(mine)
    .innerJoin(
      theirs,
      and(eq(theirs.conversationId, mine.conversationId), eq(theirs.userId, senderId)),
    )
    .innerJoin(conversations, eq(conversations.id, mine.conversationId))
    .where(
      and(
        inArray(mine.userId, unique),
        isNull(conversations.groupId),
        eq(conversations.isGroup, false),
        eq(mine.everAccepted, true),
        inArray(mine.state, ["accepted", "declined"]),
        isNull(mine.removedAt),
      ),
    );

  // `inArray` matched every row, so none is a deleted account's nameless seat.
  return new Set(rows.map((r) => r.userId!));
}

// Blocks

/** Which of `candidateIds` have blocked `authorId`? */
export async function blockedByIds(
  ctx: DataContext,
  authorId: number,
  candidateIds: number[],
): Promise<number[]> {
  const unique = [...new Set(candidateIds)];
  if (unique.length === 0) return [];
  const rows = await ctx.tx
    .select({ userId: dmBlocks.userId })
    .from(dmBlocks)
    .where(and(inArray(dmBlocks.userId, unique), eq(dmBlocks.blockedUserId, authorId)));
  return rows.map((r) => r.userId);
}

/**
 * Everyone who has blocked `userId`. Asked from the blocked side, so it is one
 * bind parameter whatever the audience (`dm_blocks_blocked_user_id_idx`): the
 * notification chokepoint asks it for fan-outs of thousands (OSO-2231).
 */
export async function blockersOf(ctx: DataContext, userId: number): Promise<number[]> {
  const rows = await ctx.tx
    .select({ userId: dmBlocks.userId })
    .from(dmBlocks)
    .where(eq(dmBlocks.blockedUserId, userId));
  return rows.map((r) => r.userId);
}

// People

/**
 * Groups the viewer shares with each of `otherUserIds`, ordered by name.
 *
 * `groupVisible` is redundant here — an active membership already implies it —
 * and applied anyway, so a future change to the predicate reaches this read
 * too rather than quietly missing it.
 */
export async function sharedGroupsFor(
  ctx: DataContext,
  otherUserIds: number[],
): Promise<Map<number, GroupRef[]>> {
  const viewer = ctx.viewer.id;
  const unique = [...new Set(otherUserIds)].filter((id) => id !== viewer);
  if (viewer == null || unique.length === 0) return new Map();

  const rows = await ctx.tx
    .select({
      userId: memberships.userId,
      id: groups.id,
      name: groups.name,
    })
    .from(memberships)
    .innerJoin(groups, eq(groups.id, memberships.groupId))
    .where(
      and(
        inArray(memberships.userId, unique),
        eq(memberships.status, "active"),
        isNull(groups.deletedAt),
        groupVisible(groups.id, viewer),
        sql`EXISTS (
          SELECT 1 FROM memberships mine
          WHERE mine.group_id = ${memberships.groupId}
            AND mine.user_id = ${viewer}
            AND mine.status = 'active'
        )`,
      ),
    )
    .orderBy(asc(groups.name));

  const out = new Map<number, GroupRef[]>();
  for (const row of rows) {
    const list = out.get(row.userId) ?? [];
    list.push({ id: row.id, name: row.name });
    out.set(row.userId, list);
  }
  return out;
}

export interface TenuredGroup extends GroupRef {
  members: {
    userId: number;
    name: string | null;
    /** Additive, for the v1 `UserSummary` avatar (ruling O-21). */
    avatarUploadId: number | null;
    nameVerified: boolean;
    joinedAt: Date | null;
  }[];
}

/**
 * The newest 1:1 conversation between the viewer and `targetId` — or, when
 * `targetId` IS the viewer, their note-to-self conversation (see
 * `findSelfConversationId`).
 *
 * TWO PEOPLE HAVE ONE 1:1 (2026-10-21). One that either of them LEFT is still
 * theirs: the one who stayed goes on writing in it, and the one who left is
 * offered it back (`leftConversationId`, `POST /conversations/{id}/rejoin`) rather than a
 * second one beside it. "1:1": no group's chat, and these two seats are the
 * only ones it has ever had.
 */
export async function findDirectConversationId(
  ctx: DataContext,
  targetId: number,
): Promise<{ id: number; isRequest: boolean; hasLeft: boolean } | null> {
  const viewer = ctx.viewer.id;
  if (viewer == null) return null;
  if (viewer === targetId) {
    const id = await findSelfConversationId(ctx);
    return id == null ? null : { id, isRequest: false, hasLeft: false };
  }

  const rows = await ctx.tx
    .select({ id: conversations.id, state: conversationParticipants.state })
    .from(conversations)
    .innerJoin(
      conversationParticipants,
      and(
        eq(conversationParticipants.conversationId, conversations.id),
        eq(conversationParticipants.userId, viewer),
      ),
    )
    .where(
      and(
        // A declined thread must not be reopened by the profile's "Send
        // besked" button; a still-PENDING one is returned, because replying
        // there is the accept path.
        inArray(conversationParticipants.state, ["pending", "accepted", "left"]),
        conversationVisible(conversations.id, viewer),
        // A two-member group's chat has exactly two seats too, and "Send
        // besked" to the other member must not land in it (OSO-1017).
        isNull(conversations.groupId),
        // Nor is a group conversation that holds two people (OSO-1713).
        eq(conversations.isGroup, false),
        sql`EXISTS (
          SELECT 1 FROM conversation_participants other
          WHERE other.conversation_id = ${conversations.id}
            AND other.user_id = ${targetId}
        )`,
        sql`(
          SELECT count(*) FROM conversation_participants seat
          WHERE seat.conversation_id = ${conversations.id}
        ) = 2`,
      ),
    )
    // A live one before one the viewer left: two people who already had a
    // second conversation, from before leaving stopped making room for one,
    // are sent to the one they are both in.
    .orderBy(
      sql`${conversationParticipants.state} = 'left'`,
      desc(conversations.lastMessageAt),
    )
    .limit(1);

  const row = rows[0];
  return row
    ? { id: row.id, isRequest: row.state === "pending", hasLeft: row.state === "left" }
    : null;
}

/**
 * BACK IN A CONVERSATION THE VIEWER LEFT, as if they never had: the seat
 * accepted again, and the "har forladt samtalen" the others saw is gone with
 * the `left` state it was read from. RLS lets a left seat be changed: it is
 * still a seat.
 *
 * False — nothing changed — when the viewer has no left seat there, when it
 * is a group's own chat (its seats follow membership), and when it is a group
 * conversation somebody in it has blocked the viewer from: that one is not
 * theirs to walk back into. A 1:1 with somebody who has blocked them is
 * rejoined, and that person's seat is DECLINED, silently, exactly as a new
 * conversation with them would be — the block is not confirmed to the person
 * it was placed against.
 */
export async function rejoinConversation(
  ctx: DataContext,
  conversationId: number,
): Promise<boolean> {
  const viewer = ctx.viewer.id;
  if (viewer == null) return false;

  const shape = await ctx.tx.execute<{ group_id: string | null; is_group: boolean; seats: number }>(sql`
    SELECT c.group_id, c.is_group,
           (SELECT count(*) FROM conversation_participants s WHERE s.conversation_id = c.id)::int AS seats
      FROM conversations c
     WHERE c.id = ${conversationId}`);
  const conversation = [...shape][0];
  if (!conversation || conversation.group_id != null) return false;
  const others = (
    await ctx.tx
      .select({ userId: conversationParticipants.userId })
      .from(conversationParticipants)
      .where(
        and(
          eq(conversationParticipants.conversationId, conversationId),
          ne(conversationParticipants.state, "left"),
        ),
      )
  )
    .map((r) => r.userId)
    .filter((id): id is number => id != null && id !== viewer);
  const blockers = await blockedByIds(ctx, viewer, others);
  const direct = conversation.seats === 2 && !conversation.is_group;
  if (blockers.length > 0 && !direct) return false;

  const rows = await ctx.tx
    .update(conversationParticipants)
    .set({ state: "accepted", leftAt: null, stateChangedAt: new Date() })
    .where(
      and(
        eq(conversationParticipants.conversationId, conversationId),
        eq(conversationParticipants.userId, viewer),
        eq(conversationParticipants.state, "left"),
        // Somebody REMOVED does not walk back in (OSO-1713): they are added
        // back by hand, or not at all.
        isNull(conversationParticipants.removedAt),
      ),
    )
    .returning({ id: conversationParticipants.conversationId });
  if (rows.length === 0) return false;
  if (blockers.length > 0) {
    await ctx.tx
      .update(conversationParticipants)
      .set({ state: "declined", stateChangedAt: new Date() })
      .where(
        and(
          eq(conversationParticipants.conversationId, conversationId),
          inArray(conversationParticipants.userId, blockers),
        ),
      );
  }
  return true;
}

/**
 * THE VIEWER'S NOTE-TO-SELF CONVERSATION — the newest one whose only seat,
 * ever, is the viewer's own. "Ever": a `left` seat counts here, unlike in
 * `findDirectConversationId`, so a 1:1 whose other half walked out is not
 * mistaken for one (`isSelfConversation` in `modules/dms/serialize.ts` draws
 * the same line). `POST /conversations` does not de-duplicate, exactly as it
 * does not for a 1:1: the clients ask this first (`GET /users/{me}/messaging`)
 * and open what it finds.
 */
async function findSelfConversationId(ctx: DataContext): Promise<number | null> {
  const viewer = ctx.viewer.id;
  if (viewer == null) return null;

  const rows = await ctx.tx
    .select({ id: conversations.id })
    .from(conversations)
    .innerJoin(
      conversationParticipants,
      and(
        eq(conversationParticipants.conversationId, conversations.id),
        eq(conversationParticipants.userId, viewer),
      ),
    )
    .where(
      and(
        inArray(conversationParticipants.state, ["pending", "accepted"]),
        conversationVisible(conversations.id, viewer),
        isNull(conversations.groupId),
        // A group nobody has joined yet is not a note to yourself (OSO-1713).
        eq(conversations.isGroup, false),
        sql`NOT EXISTS (
          SELECT 1 FROM conversation_participants other
          WHERE other.conversation_id = ${conversations.id}
            AND other.user_id IS DISTINCT FROM ${viewer}
        )`,
      ),
    )
    .orderBy(desc(conversations.lastMessageAt))
    .limit(1);

  return rows[0]?.id ?? null;
}

/**
 * The newest live conversation whose seats are EXACTLY the viewer and
 * `otherIds` (OSO-1047) — `findDirectConversationId`'s rule for any number of
 * people: the viewer's seat pending or accepted, every other seat not `left`
 * counted, no group's own chat.
 */
export async function findConversationWith(
  ctx: DataContext,
  otherIds: number[],
): Promise<number | null> {
  const viewer = ctx.viewer.id;
  if (viewer == null) return null;
  const everyone = [...new Set([...otherIds, viewer])];
  if (everyone.length < 2) return null;

  const rows = await ctx.tx
    .select({ id: conversations.id })
    .from(conversations)
    .innerJoin(
      conversationParticipants,
      and(
        eq(conversationParticipants.conversationId, conversations.id),
        eq(conversationParticipants.userId, viewer),
      ),
    )
    .where(
      and(
        inArray(conversationParticipants.state, ["pending", "accepted"]),
        conversationVisible(conversations.id, viewer),
        isNull(conversations.groupId),
        sql`(
          SELECT count(*) FILTER (WHERE seat.user_id IN ${everyone}) = ${everyone.length}
             AND count(*) = ${everyone.length}
            FROM conversation_participants seat
           WHERE seat.conversation_id = ${conversations.id} AND seat.state <> 'left'
        )`,
      ),
    )
    .orderBy(desc(conversations.lastMessageAt))
    .limit(1);

  return rows[0]?.id ?? null;
}

/**
 * THE CONVERSATION WITH EXACTLY THE VIEWER AND `otherIds` THAT THE VIEWER LEFT
 * — the newest. "Ny besked" to the same people offers it back (`rejoin`)
 * rather than starting a second one beside it. "Exactly": every seat it has
 * ever had, left ones too, is one of these people, and each has one. No
 * group's own chat: that one follows membership.
 */
export async function findLeftConversationWith(
  ctx: DataContext,
  otherIds: number[],
): Promise<number | null> {
  const viewer = ctx.viewer.id;
  if (viewer == null) return null;
  const everyone = [...new Set([...otherIds, viewer])];
  if (everyone.length < 2) return null;

  const rows = await ctx.tx
    .select({ id: conversations.id })
    .from(conversations)
    .innerJoin(
      conversationParticipants,
      and(
        eq(conversationParticipants.conversationId, conversations.id),
        eq(conversationParticipants.userId, viewer),
      ),
    )
    .where(
      and(
        eq(conversationParticipants.state, "left"),
        // Removed is not left: there is nothing to offer back (OSO-1713).
        isNull(conversationParticipants.removedAt),
        isNull(conversations.groupId),
        sql`(
          SELECT count(*) FILTER (WHERE seat.user_id IN ${everyone}) = ${everyone.length}
             AND count(*) = ${everyone.length}
            FROM conversation_participants seat
           WHERE seat.conversation_id = ${conversations.id}
        )`,
        // Not one somebody in it has blocked the viewer from: a new one with
        // these people is started instead, and seats them as blocks decide.
        sql`NOT EXISTS (
          SELECT 1 FROM dm_blocks b
           WHERE b.blocked_user_id = ${viewer} AND b.user_id IN ${otherIds}
        )`,
      ),
    )
    .orderBy(desc(conversations.lastMessageAt))
    .limit(1);

  return rows[0]?.id ?? null;
}

// Reactions

/**
 * WHOSE EMOJI A DM SPEAKS — asked once, here, for reactions AND message bodies.
 *
 * A conversation has no group of its own, so the vocabulary has to come from
 * somewhere, and there is only one honest answer: the groups the viewer and
 * EVERY other seated participant are all active members of — the INTERSECTION
 * of `sharedGroupsFor`'s per-participant lists, not their union. In a 1:1 the
 * two are the same set; in a group DM they are not, and the union was what
 * this read (and DM reactions before it) used until OSO-513: A and B share a
 * secret group C cannot see, A writes `:its_emoji:`, and C — who cannot see
 * the group — is handed a signed, fetchable URL to its picture plus its name.
 * The frontend picker (`EmojiReactionPicker.tsx`) applies the same rule, so
 * a shortcode it offers is one this read resolves. Message bodies (OSO-476)
 * and reactions resolve through this one function; never trust the client's
 * claim that a shortcode belongs to a group they share.
 *
 * A shortcode defined in TWO shared groups resolves to whichever the group
 * ordering reaches first. That is arbitrary and it is fine: it was arbitrary
 * before (`LIMIT 1` on an unordered query), the collision needs the same name
 * in two of the viewer's groups, and the alternative — refusing to render — is
 * worse for the reader than showing one of two pictures.
 *
 * It returns a media URL, and it used to return `uploads.url`.
 * `uploads.url` is the STORAGE PATH — `/uploads/default/original/1X/<sha>.png`
 * — and this value is written into `message_reactions.custom_emoji_url`, from
 * where BOTH surfaces serve it: `/theta` as `custom_emoji_url` and `/api/v1`
 * as `Message.reactions[].url`. Three things were wrong with that, and they
 * are the three this scheme exists to fix:
 *
 *   it encodes WHERE THE BYTES LIVE (cutover blocker F-1), which is exactly
 *     what `src/modules/media/url.ts` exists to stop putting on a wire;
 *   it carries no TIER, so the `/api/v1` serializer that republished it could
 *     not sign it — a DM emoji from a secret group came out as the same
 *     unsigned, CDN-cacheable address as a public avatar, which is the whole
 *     distinction D16 exists to draw;
 *   and `GET /uploads/*` is a legacy compatibility route that §2.14 deletes,
 *     so it was a countdown on both surfaces.
 *
 * WHAT THIS IS *NOT*, and an earlier draft of this comment said it was:
 * `GET /uploads/*` is NOT unauthorized on this tree. `src/routes/uploads.ts`
 * resolves the key through `mediaRepo.resolveMediaByUrl` and hands it to
 * `serveLegacy`, whose first line is
 * `if (!resolved || !resolved.verdict.visible) throw notFound()` — an
 * anonymous GET of a private group's storage path answers 404, not bytes.
 * Quirk U2 describes PRE-PORT Discourse, which that route already closed. The
 * change above stands on the other two bullets; do not delete `/uploads/*` on
 * the strength of a security claim that is not true of this codebase.
 *
 * `mediaUrl(uploadId)` is what `data/reactions.ts#customEmojiMap` returns —
 * this reader delegates to it rather than minting its own — and it names the
 * ROW: authorized on read, and relocatable onto the signed `/api/v1` builder
 * by `modules/media/relocate.ts` when a v1 serializer reads the stored
 * snapshot back. Rows written BEFORE this change still hold a storage path;
 * `relocateEmojiUrl` now publishes `null` for one rather than putting F-1's
 * shape on the v1 wire, and the complete repair is a backfill of the three
 * `custom_emoji_url` columns.
 */
export async function sharedCustomEmoji(
  ctx: DataContext,
  otherUserIds: number[],
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const others = [...new Set(otherUserIds)].filter((id) => id !== ctx.viewer.id);
  if (others.length === 0) {
    // NOBODY ELSE IN THE ROOM — a note to yourself, or a thread everybody
    // else has left. The only reader is the viewer, so the vocabulary is
    // every group THEY are in: no picture reaches anybody who cannot see it.
    const mine = await ownGroupIds(ctx);
    for (const perGroup of (await customEmojiMap(ctx, mine)).values()) {
      for (const [shortcode, url] of perGroup) {
        if (!out.has(shortcode)) out.set(shortcode, url);
      }
    }
    return out;
  }
  const shared = await sharedGroupsFor(ctx, others);
  // Intersection: a group counts only if EVERY other participant has it. A
  // participant absent from the map shares nothing, which empties the set.
  const lists = others.map((id) => shared.get(id) ?? []);
  const groupIds = [...new Set(lists[0]!.map((g) => g.id))].filter((id) =>
    lists.every((list) => list.some((g) => g.id === id)),
  );
  if (groupIds.length === 0) return out;

  for (const perGroup of (await customEmojiMap(ctx, groupIds)).values()) {
    for (const [shortcode, url] of perGroup) {
      if (!out.has(shortcode)) out.set(shortcode, url);
    }
  }
  return out;
}

/** The viewer's active, undeleted groups, by name — `sharedCustomEmoji`'s room-of-one arm. */
async function ownGroupIds(ctx: DataContext): Promise<number[]> {
  const viewer = ctx.viewer.id;
  if (viewer == null) return [];
  const rows = await ctx.tx
    .select({ id: groups.id })
    .from(memberships)
    .innerJoin(groups, eq(groups.id, memberships.groupId))
    .where(
      and(
        eq(memberships.userId, viewer),
        eq(memberships.status, "active"),
        isNull(groups.deletedAt),
      ),
    )
    .orderBy(asc(groups.name));
  return rows.map((r) => r.id);
}

/**
 * The other people in the room, for `sharedCustomEmoji`. `left` is excluded
 * for the reason it always is: somebody who walked out is not who a shortcode
 * is being resolved against.
 */
export async function otherParticipantIds(
  ctx: DataContext,
  conversationId: number,
): Promise<number[]> {
  const viewer = ctx.viewer.id;
  if (viewer == null) return [];

  const rows = await ctx.tx
    .select({ userId: conversationParticipants.userId })
    .from(conversationParticipants)
    .where(
      and(
        eq(conversationParticipants.conversationId, conversationId),
        ne(conversationParticipants.userId, viewer),
        ne(conversationParticipants.state, "left"),
        conversationVisible(conversationParticipants.conversationId, viewer),
      ),
    );
  // Not `left`, so not nameless: `conversation_participants_nameless_left`.
  return rows.map((r) => r.userId!);
}

export interface SeatedParticipantsForBot {
  /** Every seated (not `left`) participant, humans and bots alike. */
  participantCount: number;
  /** The seated bots, with the name a greeting has to match. */
  bots: { userId: number; name: string | null }[];
}

/**
 * The seats a bot trigger decides from — `modules/llm-bot/address.ts`
 * `botToReply` makes the decision, `modules/dms/publish.ts` asks it, and
 * `modules/llm-bot/job.ts` reads the count again at reply time to tell the
 * model whether it is in a 1:1 or a room. `left` is excluded for the reason
 * it always is: somebody who walked out is not being written to. No
 * visibility predicate on purpose — the caller is publishing a message it
 * just wrote into this conversation, or the bot answering one.
 */
export async function seatedParticipantsForBot(
  ctx: DataContext,
  conversationId: number,
): Promise<SeatedParticipantsForBot> {
  // ONE STATEMENT, counted and filtered in SQL rather than read seat by seat:
  // a group's chat can seat thousands of members, and this runs on every message sent
  // (OSO-1035). `publishMessage` hands the count on to the notification, so
  // a 1:1 pays for one seat read, not two.
  const [row] = await ctx.tx
    .select({
      participantCount: sql<number>`count(*)`.mapWith(Number),
      bots: sql<{ userId: number; name: string | null }[]>`coalesce(
        json_agg(json_build_object('userId', ${users.id}, 'name', ${users.name}))
          FILTER (WHERE ${users.isBot}),
        '[]'::json)`,
    })
    .from(conversationParticipants)
    .innerJoin(users, eq(users.id, conversationParticipants.userId))
    .where(
      and(
        eq(conversationParticipants.conversationId, conversationId),
        ne(conversationParticipants.state, "left"),
      ),
    );
  return {
    participantCount: row?.participantCount ?? 0,
    bots: (row?.bots ?? []).map((b) => ({ userId: Number(b.userId), name: b.name })),
  };
}

export interface RecentDmTurn {
  authorId: number | null;
  authorName: string | null;
  authorIsBot: boolean;
  bodyRaw: string;
}

/**
 * The `limit` most recent regular messages of a conversation, OLDEST FIRST —
 * the bot's DM reply context (`modules/llm-bot/context.ts`, which applies
 * its own character-budget truncation on top of this message-count cap).
 * `body_raw`, not `body_html`: an LLM prompt has no use for markup.
 */
export async function recentMessagesForBot(
  ctx: DataContext,
  conversationId: number,
  opts: { limit: number },
): Promise<RecentDmTurn[]> {
  const rows = await ctx.tx
    .select({
      id: messages.id,
      bodyRaw: messages.bodyRaw,
      authorId: messages.authorId,
      name: users.name,
      isBot: users.isBot,
    })
    .from(messages)
    .leftJoin(users, eq(users.id, messages.authorId))
    .where(
      and(
        eq(messages.conversationId, conversationId),
        isNull(messages.deletedAt),
        eq(messages.kind, "regular"),
      ),
    )
    .orderBy(desc(messages.id))
    .limit(opts.limit);

  const key = (await conversationKeys(ctx, [conversationId])).get(conversationId);
  return rows.reverse().map((row) => ({
    authorId: row.authorId,
    authorName: row.name,
    authorIsBot: row.isBot ?? false,
    bodyRaw: openNullable(key, messageRef(row.id, conversationId, "body_raw"), row.bodyRaw) ?? "",
  }));
}

/** One shortcode out of the map above — what a reaction PUT asks. */
export async function resolveCustomEmojiUrl(
  ctx: DataContext,
  conversationId: number,
  shortcode: string,
): Promise<string | null> {
  const map = await sharedCustomEmoji(
    ctx,
    await otherParticipantIds(ctx, conversationId),
  );
  return map.get(shortcode) ?? null;
}

export async function reactionTotalsFor(
  ctx: DataContext,
  messageId: number,
): Promise<ReactionTotal[]> {
  const map = await reactionTotals(ctx, [messageId]);
  return map.get(messageId) ?? [];
}

export interface ReactorRow {
  id: number;
  userId: number;
  name: string | null;
  /** For the v1 `UserSummary` stanza (ruling O-21). */
  avatarUploadId: number | null;
  nameVerified: boolean;
  emoji: string;
  customEmojiUrl: string | null;
  createdAt: Date;
}

export interface ReactorsPage {
  rows: ReactorRow[];
  hasMore: boolean;
  last: CursorPosition | null;
}

/**
 * WHO REACTED, AND WITH WHAT — the per-reactor list behind a reaction pill,
 * KEYSET-PAGED (ruling D-B).
 *
 * D4 is "one cursor scheme on every collection, no exceptions", and it extends
 * to twelve-row lists on purpose: retrofitting paging is the one thing that
 * cannot be added later without breaking every client that already reads the
 * bare array. `GET /messages/{id}/reactions` shipped as a frozen array on the
 * strength of `GET /posts/{id}/reactions` having done so first; the ruling
 * corrects the precedent rather than extending it, because two answers in one
 * surface are worse than either.
 *
 * A FLAT `listReactors` stood next to this one until the `/theta/*` route that
 * wanted the un-paged wire format was deleted (cc6a7bf); this is the only
 * reactor read now.
 *
 * `conversationReadable`, NOT `conversationVisible`. The permissive predicate
 * admits a participant who has LEFT — quirk D11 — and the only reason that was
 * never a leak in the flat version is that its one caller checked the seat
 * first. This route resolves the conversation FROM the message and has no such
 * caller-side check to rely on.
 *
 * ASCENDING `(created_at, id)` — QR7: with `created_at` alone two reactions
 * written in one transaction have no defined order, so the sheet reshuffles
 * between polls. The cursor must walk the way the list does.
 */
export async function listReactorsPage(
  ctx: DataContext,
  messageId: number,
  opts: { limit: number; after: CursorPosition | null },
): Promise<ReactorsPage> {
  const viewer = ctx.viewer.id;
  if (viewer == null) return { rows: [], hasMore: false, last: null };

  const conditions = [
    eq(messageReactions.messageId, messageId),
    conversationReadable(messages.conversationId, viewer),
  ];
  if (opts.after) {
    conditions.push(
      sql`(
        ${messageReactions.createdAt} > ${opts.after.key}::timestamptz
        OR (${messageReactions.createdAt} = ${opts.after.key}::timestamptz
            AND ${messageReactions.id} > ${opts.after.id})
      )`,
    );
  }

  const rows = await ctx.tx
    .select({
      id: messageReactions.id,
      userId: messageReactions.userId,
      name: users.name,
      avatarUploadId: users.avatarUploadId,
      nameVerified: users.nameVerified,
      emoji: messageReactions.emoji,
      customEmojiUrl: messageReactions.customEmojiUrl,
      createdAt: messageReactions.createdAt,
      sortKey: sql<string>`${messageReactions.createdAt}::text`.as("sort_key"),
    })
    .from(messageReactions)
    .innerJoin(users, eq(users.id, messageReactions.userId))
    .innerJoin(messages, eq(messages.id, messageReactions.messageId))
    .where(and(...conditions))
    .orderBy(asc(messageReactions.createdAt), asc(messageReactions.id))
    .limit(opts.limit + 1);

  const hasMore = rows.length > opts.limit;
  const page = hasMore ? rows.slice(0, opts.limit) : rows;
  const tail = page[page.length - 1];

  return {
    rows: page.map(({ sortKey: _sortKey, ...rest }) => rest as ReactorRow),
    hasMore,
    last:
      tail === undefined
        ? null
        : { unpinned: false, key: timestampKey(tail.sortKey), id: tail.id },
  };
}

// Reports

/** Did `userId` write anything in this conversation, or are they still seated? */
export async function isReportable(
  ctx: DataContext,
  conversationId: number,
  userId: number,
): Promise<boolean> {
  const viewer = ctx.viewer.id;
  if (viewer == null) return false;

  const seated = await ctx.tx
    .select({ one: sql<number>`1` })
    .from(conversationParticipants)
    .where(
      and(
        eq(conversationParticipants.conversationId, conversationId),
        eq(conversationParticipants.userId, userId),
        conversationVisible(conversationParticipants.conversationId, viewer),
      ),
    )
    .limit(1);
  if (seated.length > 0) return true;

  // Someone who has LEFT is still reportable — otherwise a spammer escapes
  // review by leaving.
  const wrote = await ctx.tx
    .select({ one: sql<number>`1` })
    .from(messages)
    .where(
      and(
        eq(messages.conversationId, conversationId),
        eq(messages.authorId, userId),
        eq(messages.kind, "regular"),
        isNull(messages.deletedAt),
        conversationVisible(messages.conversationId, viewer),
      ),
    )
    .limit(1);
  return wrote.length > 0;
}

/** The reported user's OWN messages, newest last, at most MAX_SNAPSHOT_MESSAGES. */
export async function evidenceMessages(
  ctx: DataContext,
  conversationId: number,
  targetId: number,
): Promise<{ createdAt: Date; bodyHtml: string | null; pictures: string[] }[]> {
  const viewer = ctx.viewer.id;
  if (viewer == null) return [];

  const rows = await ctx.tx
    .select({ id: messages.id, createdAt: messages.createdAt, bodyHtml: messages.bodyHtml })
    .from(messages)
    .where(
      and(
        eq(messages.conversationId, conversationId),
        eq(messages.authorId, targetId),
        eq(messages.kind, "regular"),
        isNull(messages.deletedAt),
        conversationVisible(messages.conversationId, viewer),
      ),
    )
    .orderBy(desc(messages.seq))
    .limit(MAX_SNAPSHOT_MESSAGES);

  const key = (await conversationKeys(ctx, [conversationId])).get(conversationId);
  // The pictures' descriptions go with the words (OSO-1339), opened with the
  // same key, in the pictures' order.
  const described =
    rows.length === 0
      ? []
      : await ctx.tx
          .select({ messageId: messageAttachments.messageId, uploadId: messageAttachments.uploadId, altText: messageAttachments.altText })
          .from(messageAttachments)
          .where(and(inArray(messageAttachments.messageId, rows.map((r) => r.id)), sql`${messageAttachments.altText} IS NOT NULL`))
          .orderBy(asc(messageAttachments.messageId), asc(messageAttachments.position));
  const pictures = new Map<number, string[]>();
  for (const a of described) {
    const words = openNullable(key, attachmentAltRef(a.messageId, a.uploadId, conversationId), a.altText, "");
    if (words) pictures.set(a.messageId, [...(pictures.get(a.messageId) ?? []), words]);
  }
  return rows.reverse().map((row) => ({
    createdAt: row.createdAt,
    bodyHtml: openNullable(key, messageRef(row.id, conversationId, "body_html"), row.bodyHtml),
    pictures: pictures.get(row.id) ?? [],
  }));
}

/**
 * Which of the two routes this person has already used here (OSO-1594): a
 * report with no category (a group's admins, or plain spam to Theta) and a
 * report of illegal content are one each, `dm_reports_unique` and
 * `dm_reports_illegal_unique`.
 */
export async function reportsFiled(
  ctx: DataContext,
  conversationId: number,
  reportedById: number,
  reportedUserId: number,
): Promise<{ plain: boolean; illegal: boolean }> {
  const rows = await ctx.tx
    .select({ illegal: sql<boolean>`${dmReports.category} IS NOT NULL` })
    .from(dmReports)
    .where(
      and(
        eq(dmReports.conversationId, conversationId),
        eq(dmReports.reportedById, reportedById),
        eq(dmReports.reportedUserId, reportedUserId),
      ),
    );
  return { plain: rows.some((r) => !r.illegal), illegal: rows.some((r) => r.illegal) };
}

export async function createReport(
  ctx: DataContext,
  input: {
    conversationId: number;
    reportedUserId: number;
    reportedById: number;
    /** `null` is Theta's staff (OSO-1341). */
    groupId: number | null;
    reason: string | null;
    /** Set on an illegal-content report, which is always the staff's (OSO-1594). */
    category?: IllegalContentCategory | null;
    messagesSnapshot: { created_at: string; text: string; pictures?: string[] }[];
  },
): Promise<number> {
  /**
   * THE SNAPSHOT IS DM TEXT (DM spec §2, E4): each line sealed under the
   * conversation's key with the report's id and the line's position in the
   * AAD, so the moderators read it through `app_dm_report_keys`. The id is
   * drawn first for that reason, from the column's own default
   * (`gen_public_id`, OSO-883). `created_at` stays readable — it is when,
   * not what.
   */
  const id = await reservePublicId(ctx, "dm_reports");
  const key = await ensureConversationKey(ctx, input.conversationId);

  // The id goes back so the report's notification can carry `report_id`.
  await ctx.tx.insert(dmReports).values({
    ...input,
    id,
    messagesSnapshot: input.messagesSnapshot.map((line, n) => ({
      created_at: line.created_at,
      text: sealText(key, snapshotRef(id, n, input.conversationId), line.text),
      // Sealed like the text (OSO-1339); absent on a line without any.
      ...(line.pictures?.length
        ? { pictures: line.pictures.map((p, k) => sealText(key, snapshotPictureRef(id, n, k, input.conversationId), p)) }
        : {}),
    })),
  });
  return id;
}

export interface ReportRow {
  id: number;
  status: "pending" | "handled" | "dismissed";
  createdAt: Date;
  reason: string | null;
  category: IllegalContentCategory | null;
  /** NULL once that account is deleted (OSO-1614); so is the reporter. */
  reportedUserId: number | null;
  reportedById: number | null;
  handledById: number | null;
  handledAt: Date | null;
  note: string | null;
  messagesSnapshot: { created_at: string; text: string; pictures?: string[] }[];
}

/**
 * The group predicate for the report queue.
 *
 * `groupVisible` alone is wrong here, and the reason is worth stating: a report
 * is filed into a PRIVATE group by two of its members, and platform staff — who
 * are not members — are exactly who has to be able to read it when the group's
 * own admins are the problem. The plugin's `can_moderate?` short-circuits on
 * `user.admin?` for the same reason. Every caller has already passed
 * `canModerateGroup`, which encodes the full rule; this keeps the *read* from
 * silently returning nothing for the one role that is allowed everything.
 */
function reportGroupGate(ctx: DataContext) {
  return ctx.viewer.isStaff ? sql`true` : groupVisible(dmReports.groupId, ctx.viewer.id);
}

/**
 * One queue: a group's (`groupId`), or Theta's staff's (`null`, OSO-1341 — a
 * report filed where the two share no group). The staff queue's caller has
 * passed the `STAFF` guard, and `reportGroupGate` admits only staff to a
 * row with no group.
 */
function reportQueue(groupId: number | null) {
  return groupId == null ? isNull(dmReports.groupId) : eq(dmReports.groupId, groupId);
}

/**
 * "Never a report about its reader". NULL-safe: the reported person's account
 * may be deleted (OSO-1614), and `<>` would then hide the report from everybody.
 */
function notAboutViewer(viewer: number) {
  return sql`${dmReports.reportedUserId} IS DISTINCT FROM ${viewer}`;
}

/** Pending reports in Theta's staff queue, never one about the viewer. */
export async function staffPendingReportCount(ctx: DataContext): Promise<number> {
  const viewer = ctx.viewer.id;
  if (viewer == null) return 0;
  const rows = await ctx.tx
    .select({ n: sql<number>`count(*)::int` })
    .from(dmReports)
    .where(
      and(
        reportQueue(null),
        eq(dmReports.status, "pending"),
        notAboutViewer(viewer),
        reportGroupGate(ctx),
      ),
    );
  return rows[0]?.n ?? 0;
}

const reportColumns = {
  id: dmReports.id,
  status: dmReports.status,
  createdAt: dmReports.createdAt,
  reason: dmReports.reason,
  category: dmReports.category,
  reportedUserId: dmReports.reportedUserId,
  reportedById: dmReports.reportedById,
  handledById: dmReports.handledById,
  handledAt: dmReports.handledAt,
  note: dmReports.note,
  messagesSnapshot: dmReports.messagesSnapshot,
};

/**
 * Open the frozen snapshots on a page of reports. The moderators are not
 * participants, so the keys come through `app_dm_report_keys` (drizzle/0092)
 * — for exactly the reports the viewer moderates. Legacy plaintext lines
 * pass through (Release A); a line that will not open is the placeholder.
 */
async function openReportSnapshots(ctx: DataContext, rows: ReportRow[]): Promise<ReportRow[]> {
  const sealed = rows.filter((r) =>
    r.messagesSnapshot.some((line) => isSealed(line.text) || (line.pictures?.length ?? 0) > 0),
  );
  if (sealed.length === 0) return rows;
  const keys = await reportKeys(ctx, sealed.map((r) => r.id));
  return rows.map((r) => {
    const found = keys.get(r.id);
    // Both accounts are deleted and the conversation's key went with the last
    // of them (OSO-1614): the report stays, its copy is gone for good. Shown
    // empty, and not counted as an open failure, which is for what should open.
    if (!found && r.reportedUserId == null && r.reportedById == null) return { ...r, messagesSnapshot: [] };
    return {
      ...r,
      messagesSnapshot: r.messagesSnapshot.map((line, n) => ({
        ...line,
        text: openText(found?.key, snapshotRef(r.id, n, found?.conversationId ?? 0), line.text),
        // A description that will not open is left out, not a placeholder:
        // "[Beskeden kunne ikke vises]" would read as the picture's words.
        ...(line.pictures
          ? {
              pictures: line.pictures
                .map((p, k) => openText(found?.key, snapshotPictureRef(r.id, n, k, found?.conversationId ?? 0), p, ""))
                .filter(Boolean),
            }
          : {}),
      })),
    };
  });
}

export async function findReport(
  ctx: DataContext,
  groupId: number | null,
  reportId: number,
): Promise<ReportRow | null> {
  const viewer = ctx.viewer.id;
  if (viewer == null) return null;
  const rows = await ctx.tx
    .select(reportColumns)
    .from(dmReports)
    .where(
      and(
        eq(dmReports.id, reportId),
        reportQueue(groupId),
        notAboutViewer(viewer),
        reportGroupGate(ctx),
      ),
    )
    .limit(1);
  const row = rows[0];
  if (!row) return null;
  return (await openReportSnapshots(ctx, [row]))[0] ?? null;
}

export async function resolveReport(
  ctx: DataContext,
  reportId: number,
  reviewerId: number,
  status: "handled" | "dismissed",
  note: string | null,
): Promise<void> {
  await ctx.tx
    .update(dmReports)
    .set({ status, handledById: reviewerId, handledAt: new Date(), note })
    .where(eq(dmReports.id, reportId));
}

/**
 * Empty up to `limit` frozen snapshots past their retention (OSO-699) — the
 * report row stays as the record of what was decided, or of a report still
 * waiting on a decision.
 *
 * The clock is `handled_at`, and where that is NULL it is `created_at` — a
 * FIXED anchor, deliberately not `updated_at`: `$onUpdate` re-stamps that on
 * ANY touch of the row, so measuring from it would re-arm the whole
 * retention window on an incidental update. `handled_at` is NULL on two
 * kinds of row and `created_at` is the honest bound for both: a report
 * still `pending` (`resolveReport` is the only closer, so one nobody ever
 * rules on would otherwise keep its copy of somebody's messages for ever),
 * and a CLOSED row the Discourse import left without a handled time (filing
 * precedes handling, so this empties the copy no LATER than a true handled
 * clock would — possibly a little earlier, which is the right side of a
 * privacy bound to miss on). See `runPurgeExpiredDataJob`.
 */
export async function clearClosedReportSnapshotsForJob(
  ctx: DataContext,
  cutoff: Date,
  limit: number,
): Promise<number> {
  const batch = ctx.tx
    .select({ id: dmReports.id })
    .from(dmReports)
    .where(
      and(
        or(
          lt(dmReports.handledAt, cutoff),
          and(isNull(dmReports.handledAt), lt(dmReports.createdAt, cutoff)),
        ),
        sql`${dmReports.messagesSnapshot} <> '[]'::jsonb`,
      ),
    )
    .limit(limit);
  const rows = await ctx.tx
    .update(dmReports)
    .set({ messagesSnapshot: [] })
    .where(inArray(dmReports.id, batch))
    .returning({ id: dmReports.id });
  return rows.length;
}

/** Identity stanzas for a batch of reports. */
export async function loadReportUsers(
  ctx: DataContext,
  reports: ReportRow[],
): Promise<Map<number, UserRef>> {
  const ids = reports.flatMap((r) => [r.reportedUserId, r.reportedById, r.handledById]);
  return loadUserRefs(ctx, ids.filter((id): id is number => id != null));
}

/**
 * May the viewer read this group's DM-report queue? Platform staff, an active
 * admin/moderator of the group, or an active admin of any ANCESTOR group —
 * which is the same inheritance `app_is_group_admin` encodes in the RLS helper.
 */
export async function canModerateGroup(
  ctx: DataContext,
  groupId: number,
): Promise<boolean> {
  const viewer = ctx.viewer.id;
  if (viewer == null) return false;
  if (ctx.viewer.isStaff) return true;

  const rows = await ctx.tx
    .select({ one: sql<number>`1` })
    .from(groups)
    .where(
      and(
        eq(groups.id, groupId),
        isNull(groups.deletedAt),
        // OSO-1375 (D6): the effective role, which carries every ANCESTOR's
        // admin, exactly as `app_dm_report_keys` reads it (drizzle/0135).
        moderatesGroup(groups.id, { id: viewer }),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

/**
 * THE /api/v1 SURFACE — additive only
 *
 * Everything above this line still serves `/theta/*` and must keep its exact
 * shape until §4.1 Step 4 deletes those routes. Everything below is the v1
 * repository: keyset pages instead of offsets, ids instead of `seq`, and
 * `conversationReadable` instead of the permissive `conversationVisible` on
 * every read that decides whether the VIEWER may see something (quirk D11 —
 * "a left participant is still admitted by RLS and stopped only by the
 * repository", which is the same omission that leaked DM attachments through
 * `/theta/media/:id`).
 *
 * `messages.seq` LEAVES THE WIRE (§2.14, SQ 3) BUT NOT THE TABLE, and the
 * distinction is load-bearing in two places:
 *
 *  - the unread count still compares `seq`, not `id`. Ids are monotonic per
 *    conversation for rows this service writes (the row lock `insertMessage`
 *    takes on `conversations` serialises the counter draw and the insert), but
 *    the ETL loads messages too and nothing guarantees the same ordering
 *    there. `seq` is the column with a UNIQUE (conversation_id, seq) index and
 *    it is what the existing counter is correct against, so it stays the
 *    internal ordering key.
 *  - the read marker moves forward by `seq` and is STORED as a message id, so
 *    `markReadThrough` resolves an id to a seq, compares, and writes the id.
 *
 * The wire never sees either.
 */

export interface ReplyPreviewV1Row {
  id: number;
  userId: number | null;
  name: string | null;
  avatarUploadId: number | null;
  isBot: boolean | null;
  nameVerified: boolean | null;
  bodyHtml: string | null;
  /** A Messenger name with no account behind it yet (OSO-1016). */
  importedAuthorName: string | null;
  /**
   * What the quoted message carries first, for a quote with no words: the
   * preview names it ("🎵 Lyd", not "📷 Billede" for every file). The inbox
   * row's rule (`attachmentKind` there): the first the reader would be shown.
   */
  attachmentKind: MessageAttachmentRow["kind"] | null;
}

/** The bounds a caller may name on a stable message range. */
export interface MessageRangeOpts {
  limit: number;
  /** Strictly OLDER than this message id. */
  before?: number;
  /** Strictly NEWER than this message id. */
  after?: number;
  /**
   * A group's chat, read by an active member WITHOUT a seat (drizzle/0193):
   * every row is admitted by `conversationPreviewable` instead of
   * `conversationReadable`. Set by the route only, once it has decided the
   * viewer previews (`requireSeatOrPreview`).
   */
  preview?: boolean;
}

/** A card's sharer (OSO-1634), joined beside the row's author. */
const sharers = alias(users, "sharers");

export interface MessageV1Row {
  id: number;
  conversationId: number;
  kind: "regular" | "system" | "post_card";
  /** The post a card shows (OSO-1610); null on every other kind. */
  postId: number | null;
  /** A call item's call id (OSO-1655); null on every other line. */
  callId: number | null;
  /**
   * The call itself, as the viewer may see it (`callsForMessages`): `null`
   * on every other line, and on a call item whose call the calls RLS hides.
   */
  call: CallRow | null;
  actionCode: string | null;
  /** The system line's one variable, frozen at write time. See the column. */
  actionText: string | null;
  /** For a system line this is the SUBJECT of the action — quirk Q20. */
  author: UserRef | null;
  /** Who shared a card's post by hand (OSO-1634); null on every other row. */
  sharedBy: UserRef | null;
  /** The Messenger name an imported message was written under (OSO-1016). */
  importedAuthorName: string | null;
  bodyHtml: string | null;
  bodyBlocks: Block[] | null;
  /**
   * The unrendered source. The serializer hands it out ONLY to an author who
   * may edit the message (OSO-607); it is read here rather than through a
   * second route because there is no `GET /messages/{id}` to ask.
   */
  bodyRaw: string | null;
  createdAt: Date;
  updatedAt: Date;
  editedAt: Date | null;
  /** The raw column: it survives the target being deleted. */
  replyToMessageId: number | null;
  /**
   * NULL while the message waits on a video transcode (OSO-490 §4). Only its
   * SENDER can ever read such a row — `messagesRange` filters it out for
   * everybody else — so this is the flag that tells THEIR client to render the
   * line as still encoding rather than as delivered.
   */
  publishedAt: Date | null;
  /** Resolved LIVE; `null` when the target is gone or not readable. */
  replyPreview: ReplyPreviewV1Row | null;
  reactions: ReactionTotal[];
}

export interface MessageRangePage {
  items: MessageV1Row[];
  /**
   * The key the page's text was opened with, by conversation, so the
   * attachments' descriptions open with it too (`messageAttachmentsFor`)
   * rather than with a second lookup. Empty for an empty page.
   */
  keys: ReadonlyMap<number, Buffer>;
  /** Is there anything before the first row of this page? */
  hasOlder: boolean;
  /** Is there anything after the last row of this page? */
  hasNewer: boolean;
  /** Read as a preview (`MessageRangeOpts.preview`): the page's assembly reads the same way. */
  preview: boolean;
}

/**
 * A stable range of messages — §4.1's "single biggest correctness win".
 *
 * The legacy thread read (deleted with `/theta/*`) was "the newest `limit`,
 * or everything before `beforeSeq`". The first arm is a WINDOW THAT SLIDES:
 * two requests one second apart return two different ranges under the same
 * URL, which is the seam
 * `ConversationThread.tsx` reimplements conditional-GET in JavaScript to
 * survive.
 *
 * This is a RANGE. Every arm is anchored on a message id the caller named:
 *
 *   (nothing)   the newest `limit` — the only unanchored arm, and it is the
 *               FIRST request of a session, where there is nothing to anchor to
 *   before=X    the newest `limit` messages strictly older than X — scroll up
 *   after=X     the OLDEST `limit` messages strictly newer than X — the poll
 *
 * The poll arm is what makes consecutive polls overlap BY CONSTRUCTION: the
 * client asks for what is newer than the last id it holds, so no message can
 * fall between two polls however long the gap is. Under the sliding window a
 * burst longer than `limit` between two polls silently dropped messages.
 *
 * Rows come back ASCENDING by id in every arm, so the caller never reverses.
 *
 * `conversationReadable`, not `conversationVisible`: this reads message
 * BODIES, and a participant who has LEFT must not read them. The legacy
 * reader documented the same intent and then used the permissive predicate
 * for its `hasMoreBefore` probe — inconsistent within one function, and not
 * repeated here.
 */
export async function messagesRange(
  ctx: DataContext,
  conversationId: number,
  opts: MessageRangeOpts,
): Promise<MessageRangePage> {
  const viewer = ctx.viewer.id;
  const preview = opts.preview ?? false;
  if (viewer == null) return { items: [], keys: new Map(), hasOlder: false, hasNewer: false, preview };

  const readable = threadReadable(messages.conversationId, viewer, preview);
  const base = [
    eq(messages.conversationId, conversationId),
    isNull(messages.deletedAt),
    readable,
    // OSO-490 §4: a message waiting on its transcode is in its SENDER'S thread
    // and nowhere else. Beside `conversationReadable`, never instead of it.
    publishedRow(messages.publishedAt, messages.authorId, ctx.viewer),
    // A card whose post the viewer may not see is not in their thread (OSO-1610).
    inThread("messages", viewer),
  ];

  /** Ascending only for the `after` arm; every other arm reads newest-first. */
  const ascending = opts.after !== undefined;
  const conditions = [...base];
  if (opts.after !== undefined) conditions.push(sql`${messages.id} > ${opts.after}`);
  if (opts.before !== undefined) conditions.push(sql`${messages.id} < ${opts.before}`);

  const rows = await ctx.tx
    .select({
      id: messages.id,
      conversationId: messages.conversationId,
      kind: messages.kind,
      postId: messages.postId,
      callId: messages.callId,
      actionCode: messages.actionCode,
      actionText: messages.actionText,
      bodyHtml: messages.bodyHtml,
      bodyBlocks: messages.bodyBlocks,
      bodyRaw: messages.bodyRaw,
      createdAt: messages.createdAt,
      updatedAt: messages.updatedAt,
      editedAt: messages.editedAt,
      replyToMessageId: messages.replyToMessageId,
      authorId: messages.authorId,
      // Carried so the serializer can mark the sender's own held-back message
      // as still encoding — the ONE reader that ever sees an unpublished row.
      publishedAt: messages.publishedAt,
      importedAuthorName: messages.importedAuthorName,
      name: users.name,
      avatarUploadId: users.avatarUploadId,
      isBot: users.isBot,
      nameVerified: users.nameVerified,
      sharedById: messages.sharedById,
      sharerName: sharers.name,
      sharerAvatarUploadId: sharers.avatarUploadId,
      sharerIsBot: sharers.isBot,
      sharerNameVerified: sharers.nameVerified,
    })
    .from(messages)
    .leftJoin(users, eq(users.id, messages.authorId))
    .leftJoin(sharers, eq(sharers.id, messages.sharedById))
    .where(and(...conditions))
    .orderBy(ascending ? asc(messages.id) : desc(messages.id))
    .limit(opts.limit + 1);

  const overflow = rows.length > opts.limit;
  const kept = overflow ? rows.slice(0, opts.limit) : rows;
  if (!ascending) kept.reverse();

  const first = kept[0]?.id ?? null;
  const last = kept[kept.length - 1]?.id ?? null;

  /**
   * BOTH EDGES ARE ANSWERED HONESTLY, and neither is inferred from the arm.
   *
   * The overflow row answers the edge the query was ordered towards; the other
   * edge needs a probe, because "you asked for what is newer than X, so
   * something older obviously exists" is false when X was deleted or names a
   * message in another conversation. An empty page probes against the ANCHOR
   * instead of against a row it does not have.
   */
  const olderBound = first ?? (opts.after !== undefined ? opts.after + 1 : null);
  const newerBound = last ?? (opts.before !== undefined ? opts.before - 1 : null);

  const hasOlder = ascending
    ? olderBound == null
      ? false
      : await existsMessage(ctx, conversationId, sql`${messages.id} < ${olderBound}`, preview)
    : overflow;

  const hasNewer = ascending
    ? overflow
    : newerBound == null
      ? false
      : await existsMessage(ctx, conversationId, sql`${messages.id} > ${newerBound}`, preview);

  if (kept.length === 0) {
    return { items: [], keys: new Map(), hasOlder, hasNewer, preview };
  }

  const ids = kept.map((r) => r.id);
  const targets = kept
    .map((r) => r.replyToMessageId)
    .filter((v): v is number => v != null);

  // ONE key for the whole page — every row is this conversation's.
  const key = (await conversationKeys(ctx, [conversationId])).get(conversationId);
  const [reactions, previews, calls] = await Promise.all([
    reactionTotals(ctx, ids, { preview, conversationId }),
    replyPreviewsV1(ctx, conversationId, targets, key, preview),
    callsForMessages(
      ctx,
      kept.map((r) => r.callId).filter((v): v is number => v != null),
    ),
  ]);

  return {
    items: kept.map((r) => {
      const text = openMessageText(key, r.id, r.conversationId, r);
      return {
        id: r.id,
        conversationId: r.conversationId,
        // A card is the row with a post; in the table it is a bare system line.
        kind: r.postId != null ? ("post_card" as const) : r.kind,
        postId: r.postId,
        callId: r.callId,
        call: r.callId == null ? null : (calls.get(r.callId) ?? null),
        actionCode: r.actionCode,
        actionText: text.actionText,
        author:
          r.authorId == null
            ? null
            : {
                id: r.authorId,
                name: r.name,
                avatarUploadId: r.avatarUploadId,
                isBot: r.isBot ?? false,
                nameVerified: r.nameVerified ?? false,
              },
        sharedBy:
          r.sharedById == null
            ? null
            : {
                id: r.sharedById,
                name: r.sharerName,
                avatarUploadId: r.sharerAvatarUploadId,
                isBot: r.sharerIsBot ?? false,
                nameVerified: r.sharerNameVerified ?? false,
              },
        importedAuthorName: r.importedAuthorName,
        bodyHtml: text.bodyHtml,
        bodyBlocks: text.bodyBlocks,
        bodyRaw: text.bodyRaw,
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
        editedAt: r.editedAt,
        replyToMessageId: r.replyToMessageId,
        publishedAt: r.publishedAt,
        replyPreview: previews.get(r.replyToMessageId ?? -1) ?? null,
        reactions: reactions.get(r.id) ?? [],
      };
    }),
    keys: key ? new Map([[conversationId, key]]) : new Map(),
    hasOlder,
    hasNewer,
    preview,
  };
}

/**
 * One EXISTS probe under the READABLE predicate.
 *
 * It carries `publishedRow` for the same reason `messagesRange` does, and it
 * has to be the SAME set of rows: this probe answers `hasOlder`/`hasNewer`, so
 * a predicate here that admitted a row the page above filters out would offer
 * the recipient a scroll edge that pages to nothing.
 */
async function existsMessage(
  ctx: DataContext,
  conversationId: number,
  extra: SQL,
  preview: boolean,
): Promise<boolean> {
  const viewer = ctx.viewer.id;
  if (viewer == null) return false;
  const rows = await ctx.tx
    .select({ one: sql<number>`1` })
    .from(messages)
    .where(
      and(
        eq(messages.conversationId, conversationId),
        isNull(messages.deletedAt),
        threadReadable(messages.conversationId, viewer, preview),
        publishedRow(messages.publishedAt, messages.authorId, ctx.viewer),
        inThread("messages", viewer),
        extra,
      ),
    )
    .limit(1);
  return rows.length > 0;
}

/**
 * The v1 reply preview: id-keyed, no `seq`, under the READABLE predicate.
 *
 * `publishedRow` too: a reply preview quotes the target's BODY, and quoting a
 * message the reader is not shown in the thread would be the leak the thread
 * filter just closed, reopened one line further down. An unresolvable target
 * is already the normal case here — the preview is `null` and the client
 * renders a missing parent.
 */
async function replyPreviewsV1(
  ctx: DataContext,
  conversationId: number,
  targetIds: number[],
  key: Buffer | undefined,
  preview: boolean,
): Promise<Map<number, ReplyPreviewV1Row>> {
  const viewer = ctx.viewer.id;
  const unique = [...new Set(targetIds)];
  if (viewer == null || unique.length === 0) return new Map();

  const rows = await ctx.tx
    .select({
      id: messages.id,
      bodyHtml: messages.bodyHtml,
      userId: messages.authorId,
      name: users.name,
      avatarUploadId: users.avatarUploadId,
      isBot: users.isBot,
      nameVerified: users.nameVerified,
      importedAuthorName: messages.importedAuthorName,
      attachmentKind: sql<MessageAttachmentRow["kind"] | null>`(
        SELECT ma.kind FROM message_attachments ma
        JOIN uploads u ON u.id = ma.upload_id
        WHERE ma.message_id = ${messages.id}
          AND (u.status = 'ready' OR ${messages.authorId} = ${viewer})
        ORDER BY ma.position LIMIT 1
      )`,
    })
    .from(messages)
    .leftJoin(users, eq(users.id, messages.authorId))
    .where(
      and(
        eq(messages.conversationId, conversationId),
        inArray(messages.id, unique),
        isNull(messages.deletedAt),
        eq(messages.kind, "regular"),
        threadReadable(messages.conversationId, viewer, preview),
        publishedRow(messages.publishedAt, messages.authorId, ctx.viewer),
      ),
    );

  return new Map(
    rows.map((r) => [
      r.id,
      { ...r, bodyHtml: openNullable(key, messageRef(r.id, conversationId, "body_html"), r.bodyHtml) },
    ]),
  );
}

/**
 * The `?ifChanged=` fingerprint for one thread (§1.10, pollAfterMs 1000).
 *
 * Every element the thread RENDERS has to be in here or the screen quietly
 * stops updating — the failure mode §1.10 calls "the one that looks like
 * nothing".
 *
 * THE ENUMERATION IS OF WHAT `serializeMessage` WRITES, not of what the
 * `messages` table holds. Row counts are the easy half; the two that have no
 * mark on `messages` at all are the ones this used to miss:
 *
 *   PEOPLE. Every message renders `userSummary(author)` — a NAME and an
 *   avatar — and a system line renders its SUBJECT the same way, as does each
 *   `replyTo` preview. `users.updated_at` is the only thing that moves when
 *   somebody renames themselves or changes their picture; nothing on
 *   `messages` does. Without `max_person_at` an open thread renders the old
 *   name on every line until an unrelated insert, reaction or deletion happens
 *   to move some other mark. The set is every SEATED participant UNION every
 *   author who has ever written here, because a person who has LEFT still has
 *   their messages on screen (and is not seated any more), and a reply preview
 *   can name either.
 *
 *   ATTACHED FILES. An attachment renders `uploads.url`, the filename and the
 *   dimensions the renditions are computed from. `attachment_count` catches an
 *   attachment being added or removed; `max_upload_at` catches the row itself
 *   changing — which is what happens when processing fills in width/height
 *   after the message is already on screen.
 *
 * A DELETION is the one worth naming among the counts: it REMOVES a rendered
 * row while leaving `max(id)` and the surviving rows' `updated_at` exactly
 * where they were. `count` (filtered to live rows) is the primary mark for it
 * and is sufficient on its own; `max(deleted_at)` is here as the second, for
 * the window where a deletion and an insertion land between the same two polls
 * and the count comes back to where it started.
 *
 *   CALLS (OSO-1655). A call item renders its call LIVE (`Message.call`):
 *   a group call's item is written when the call starts and then shows it
 *   ringing, active, who is in it and that it ended, none of which touches
 *   `messages`. `calls_mark` is every live call that has an item, with its
 *   state, its joined count and whether the viewer is in it. An end needs no
 *   mark of its own: a group call's item leaves the mark when its call ends,
 *   and a direct call's item is written at the end, which moves `max_id` and
 *   the count (an ended call never changes again). Read under the calls RLS,
 *   as the page is.
 *
 * All of it is scalar subqueries on a query that was already running, keyed on
 * indexes that already exist — this read happens once a second per open
 * thread, so nothing here may be a join that fans out.
 */
export async function conversationMessagesFingerprint(
  ctx: DataContext,
  conversationId: number,
  /** A group chat's preview: see `MessageRangeOpts.preview`. */
  opts: { preview?: boolean } = {},
): Promise<{
  maxId: number;
  count: number;
  maxUpdated: string | null;
  maxDeleted: string | null;
  reactionCount: number;
  maxReaction: string | null;
  attachmentCount: number;
  maxUploadAt: string | null;
  maxPersonAt: string | null;
  maxPublishedAt: string | null;
  callsMark: string | null;
}> {
  const viewer = ctx.viewer.id;
  const empty = {
    maxId: 0,
    count: 0,
    maxUpdated: null,
    maxDeleted: null,
    reactionCount: 0,
    maxReaction: null,
    attachmentCount: 0,
    maxUploadAt: null,
    maxPersonAt: null,
    maxPublishedAt: null,
    callsMark: null,
  };
  if (viewer == null) return empty;

  const result = await ctx.tx.execute<{
    max_id: number | string | null;
    count: number | string;
    max_updated: string | null;
    max_deleted: string | null;
    reaction_count: number | string;
    max_reaction: string | null;
    attachment_count: number | string;
    max_upload_at: string | null;
    max_person_at: string | null;
    max_published_at: string | null;
    calls_mark: string | null;
  }>(sql`
    SELECT
      COALESCE(max(m.id), 0)                     AS max_id,
      count(*) FILTER (WHERE m.deleted_at IS NULL) AS count,
      max(m.updated_at)::text                    AS max_updated,
      max(m.deleted_at)::text                    AS max_deleted,
      -- The mark for the SENDER'S own held-back line going live. Their row is
      -- already inside every aggregate above (the author arm of the predicate
      -- on the FROM clause admits it) and updated_at need not move, so this is
      -- the only thing that says the video landed. For everybody else the row
      -- appears and max_id and the count move anyway.
      max(m.published_at)::text                  AS max_published_at,
      -- EVERY SIDE-TABLE MARK CARRIES THE PREDICATE TOO, through the message
      -- it hangs off. The attachment ones are not theoretical: a held-back
      -- message is held back BECAUSE it has a file, so an unfiltered
      -- attachment_count moves for the recipient the instant it is sent — and
      -- that is the whole failure this predicate exists to prevent.
      COALESCE((SELECT count(*) FROM message_reactions r
                 JOIN messages rm ON rm.id = r.message_id
                WHERE rm.conversation_id = ${conversationId}
                  AND ${publishedSql("rm", viewer)}), 0)          AS reaction_count,
      (SELECT max(r.created_at)::text FROM message_reactions r
         JOIN messages rm ON rm.id = r.message_id
        WHERE rm.conversation_id = ${conversationId}
          AND ${publishedSql("rm", viewer)})                      AS max_reaction,
      COALESCE((SELECT count(*) FROM message_attachments a
                 JOIN messages am ON am.id = a.message_id
                WHERE am.conversation_id = ${conversationId}
                  AND ${publishedSql("am", viewer)}), 0)          AS attachment_count,
      (SELECT max(up.updated_at)::text FROM uploads up
         JOIN message_attachments a2 ON a2.upload_id = up.id
         JOIN messages am2 ON am2.id = a2.message_id
        WHERE am2.conversation_id = ${conversationId}
          AND ${publishedSql("am2", viewer)})                     AS max_upload_at,
      (SELECT max(u.updated_at)::text FROM users u
        WHERE u.id IN (
          SELECT cp.user_id FROM conversation_participants cp
           WHERE cp.conversation_id = ${conversationId}
             AND cp.state <> 'left'
          UNION
          SELECT m3.author_id FROM messages m3
           WHERE m3.conversation_id = ${conversationId}
             AND m3.author_id IS NOT NULL))                        AS max_person_at,
      (SELECT string_agg(concat(c.id, ':', c.state, ':',
                (SELECT count(*) FROM call_participants p WHERE p.call_id = c.id AND p.state = 'joined'), ':',
                EXISTS (SELECT 1 FROM call_participants p
                         WHERE p.call_id = c.id AND p.user_id = ${viewer} AND p.state = 'joined')),
                ',' ORDER BY c.id)
         FROM calls c
        WHERE c.conversation_id = ${conversationId} AND c.state <> 'ended'
          AND EXISTS (SELECT 1 FROM messages cm WHERE cm.call_id = c.id)) AS calls_mark
      FROM messages m
     WHERE m.conversation_id = ${conversationId}
       AND ${threadReadable(sql`m.conversation_id`, viewer, opts.preview)}
       -- OSO-490 §4, on the FROM clause and not on one aggregate, so that
       -- max_id, the count and both max timestamps describe the same rows the
       -- thread RENDERS for this viewer. A predicate on the count alone would
       -- leave max_id moving the instant the sender hits send: the recipient
       -- polls, is told the thread changed, and the page comes back identical
       -- — the "changed, but nothing changed" loop §1.10 forbids. It is the
       -- same placement inboxFingerprint's msg CTE uses, so the two siblings
       -- cannot disagree about what is on the page.
       AND ${publishedSql("m", viewer)}
  `);

  const row = (result as unknown as Record<string, unknown>[])[0];
  if (!row) return empty;
  return {
    maxId: Number(row.max_id ?? 0),
    count: Number(row.count ?? 0),
    maxUpdated: (row.max_updated as string | null) ?? null,
    maxDeleted: (row.max_deleted as string | null) ?? null,
    reactionCount: Number(row.reaction_count ?? 0),
    maxReaction: (row.max_reaction as string | null) ?? null,
    attachmentCount: Number(row.attachment_count ?? 0),
    maxUploadAt: (row.max_upload_at as string | null) ?? null,
    maxPersonAt: (row.max_person_at as string | null) ?? null,
    maxPublishedAt: (row.max_published_at as string | null) ?? null,
    callsMark: (row.calls_mark as string | null) ?? null,
  };
}

/**
 * The inbox, keyset-paged — and the death of the zero-based page.
 *
 * The legacy inbox reader (deleted with `/theta/*`) took `PageParams` and did
 * `.limit()/.offset()`. It was the ONLY zero-based endpoint in the whole API
 * (quirk D4/I8, src/http/pagination.ts): the legacy route computes its own
 * `zeroBased` page and echoes the raw value back, because clamping it to 1
 * would make page two repeat page one.
 *
 * There is nothing here for that anomaly to attach to. The sort is
 * `(last_message_at DESC, id DESC)`, the position is a signed cursor, and
 * "which page number am I on" is not a question the contract can ask.
 *
 * `last_message_at` IS SELECTED `::text`. `timestamptz` stores microseconds
 * and a JavaScript `Date` holds milliseconds, so a bound rendered from a
 * `Date` silently drops every row sharing a millisecond with the page
 * boundary — see the header on `timestampKey` in src/http/cursor.ts.
 */
export interface InboxPage {
  ids: number[];
  hasMore: boolean;
  last: CursorPosition | null;
}

/** `state` absent = the inbox as it stands today: pending AND accepted. */
export type InboxFilter = "accepted" | "pending" | "all";

export async function inboxPage(
  ctx: DataContext,
  opts: {
    limit: number;
    state: InboxFilter;
    after: CursorPosition | null;
    /**
     * OSO-1280 Ulæste: the rows a client draws as unread — a message
     * `unreadRows` would count, or the activity flag. Mute is not subtracted,
     * as the row shows its dot muted or not.
     */
    unreadOnly?: boolean;
    /**
     * OSO-1280's search: the conversation's own name, its group's, and the
     * names of the OTHER people in it (the ones the row is titled by when it
     * has no name). Never message text: it is sealed at rest (OSO-935).
     */
    search?: string | null;
  },
): Promise<InboxPage> {
  const viewer = ctx.viewer.id;
  if (viewer == null) return { ids: [], hasMore: false, last: null };

  /**
   * `declined` and `left` are never listed, in any arm. The accept gate hides
   * the TEXT of a request, not the row; a declined thread is gone from the
   * inbox but still readable at its own URL, and a left one is gone entirely.
   */
  const stateFilter =
    opts.state === "all"
      ? sql`cp.state IN ('pending', 'accepted')`
      : opts.state === "pending"
        ? sql`cp.state = 'pending'`
        : sql`cp.state = 'accepted'`;

  const cursor =
    opts.after == null
      ? sql`TRUE`
      : sql`(
          c.last_message_at < ${opts.after.key}::timestamptz
          OR (c.last_message_at = ${opts.after.key}::timestamptz AND c.id < ${opts.after.id})
        )`;

  const unread = opts.unreadOnly
    ? sql`(cp.has_unseen_activity OR EXISTS (
          SELECT 1 FROM messages m
           WHERE m.conversation_id = c.id
             AND ${countsAsMessage("m", viewer)}
             AND m.deleted_at IS NULL
             AND m.published_at IS NOT NULL
             AND m.author_id IS DISTINCT FROM ${viewer}
             AND m.seq > COALESCE(
               (SELECT m2.seq FROM messages m2 WHERE m2.id = cp.last_read_message_id), 0)))`
    : sql`TRUE`;

  const pattern = opts.search ? `%${escapeLike(opts.search)}%` : null;
  const named = opts.search ? await namedConversationsMatching(ctx, viewer, opts.search) : [];
  const search =
    pattern == null
      ? sql`TRUE`
      : sql`(${named.length ? inArray(sql`c.id`, named) : sql`FALSE`}
          OR EXISTS (SELECT 1 FROM groups g WHERE g.id = c.group_id AND g.deleted_at IS NULL AND g.name ILIKE ${pattern})
          OR EXISTS (
            SELECT 1 FROM conversation_participants p
              JOIN users u ON u.id = p.user_id
             WHERE p.conversation_id = c.id
               AND p.user_id <> ${viewer}
               AND p.state <> 'left'
               AND u.name ILIKE ${pattern})
          -- Notes to yourself (OSO-815): the only person in it is you, so your
          -- own name finds it, as its title "<name> (dig)" says. Not a group's
          -- chat you are alone in: its title is the group's name. A deleted
          -- account's seat stays with no person (user_id NULL): still someone.
          OR (c.group_id IS NULL AND NOT EXISTS (
                SELECT 1 FROM conversation_participants p
                 WHERE p.conversation_id = c.id AND p.user_id IS DISTINCT FROM ${viewer})
              AND EXISTS (SELECT 1 FROM users u WHERE u.id = ${viewer} AND u.name ILIKE ${pattern})))`;

  const rows = await ctx.tx.execute<{ id: number | string; sort_key: string }>(sql`
    SELECT c.id, c.last_message_at::text AS sort_key
      FROM conversations c
      JOIN conversation_participants cp
        ON cp.conversation_id = c.id AND cp.user_id = ${viewer}
     WHERE ${stateFilter}
       AND ${conversationVisible(sql`c.id`, viewer)}
       AND ${unread}
       AND ${search}
       AND ${cursor}
     ORDER BY c.last_message_at DESC, c.id DESC
     LIMIT ${opts.limit + 1}
  `);

  const all = [...(rows as unknown as { id: number | string; sort_key: string }[])];
  const hasMore = all.length > opts.limit;
  const page = hasMore ? all.slice(0, opts.limit) : all;
  const tail = page[page.length - 1];

  return {
    ids: page.map((r) => Number(r.id)),
    hasMore,
    last:
      tail === undefined
        ? null
        : { unpinned: false, key: timestampKey(tail.sort_key), id: Number(tail.id) },
  };
}

/** One message a search may match, its text already opened (OSO-815). */
export interface SearchableMessage {
  id: number;
  conversationId: number;
  /** The opened `body_html`; "" when it would not open, so a placeholder never matches. */
  bodyHtml: string;
  createdAt: Date;
  author: { id: number; name: string | null; avatarUploadId: number | null; isBot: boolean; nameVerified: boolean } | null;
  importedAuthorName: string | null;
}

/**
 * A BATCH OF THE VIEWER'S MESSAGES FOR SEARCH, newest first, strictly older
 * than `beforeId` (OSO-815).
 *
 * Message text is sealed at rest (OSO-935), so SQL can only choose the rows;
 * the caller matches the opened text in memory and drops it. The rows are the
 * ones the viewer's thread shows them, narrowed:
 *
 *   - ACCEPTED seats only. `conversationReadable` admits `pending` too, but a
 *     request's text stays hidden until it is accepted, and a search must not
 *     be the way round that. `left` and `declined` are out as everywhere.
 *   - A person's regular message: no system lines, no post cards.
 *   - Not deleted, and published (`publishedRow`, as the thread).
 */
export async function searchableMessages(
  ctx: DataContext,
  opts: { beforeId: number | null; limit: number },
): Promise<SearchableMessage[]> {
  const viewer = ctx.viewer.id;
  if (viewer == null) return [];

  const rows = await ctx.tx
    .select({
      id: messages.id,
      conversationId: messages.conversationId,
      bodyHtml: messages.bodyHtml,
      createdAt: messages.createdAt,
      authorId: messages.authorId,
      name: users.name,
      avatarUploadId: users.avatarUploadId,
      isBot: users.isBot,
      nameVerified: users.nameVerified,
      importedAuthorName: messages.importedAuthorName,
    })
    .from(messages)
    .leftJoin(users, eq(users.id, messages.authorId))
    .where(
      and(
        sql`${messages.conversationId} IN (
          SELECT cp.conversation_id FROM conversation_participants cp
           WHERE cp.user_id = ${viewer} AND cp.state = 'accepted')`,
        isNull(messages.deletedAt),
        eq(messages.kind, "regular"),
        isNull(messages.postId),
        sql`${messages.bodyHtml} IS NOT NULL AND ${messages.bodyHtml} <> ''`,
        publishedRow(messages.publishedAt, messages.authorId, ctx.viewer),
        opts.beforeId == null ? undefined : lt(messages.id, opts.beforeId),
      ),
    )
    .orderBy(desc(messages.id))
    .limit(opts.limit);

  if (rows.length === 0) return [];
  const keys = await conversationKeys(ctx, [...new Set(rows.map((r) => r.conversationId))]);
  return rows.map((r) => ({
    id: r.id,
    conversationId: r.conversationId,
    bodyHtml: openText(keys.get(r.conversationId), messageRef(r.id, r.conversationId, "body_html"), r.bodyHtml ?? "", ""),
    createdAt: r.createdAt,
    author:
      r.authorId == null
        ? null
        : { id: r.authorId, name: r.name, avatarUploadId: r.avatarUploadId, isBot: r.isBot ?? false, nameVerified: r.nameVerified ?? false },
    importedAuthorName: r.importedAuthorName,
  }));
}

/**
 * The viewer's listed conversations whose OWN name contains `search` (OSO-1280).
 * A name is sealed at rest like the messages (`sealName`), so SQL cannot match
 * it: every named one is opened here and matched in JS, and the inbox query
 * takes the ids. Few rows — only a renamed group thread has a name — and their
 * keys come through the same cache the page's assembly uses.
 */
async function namedConversationsMatching(ctx: DataContext, viewer: number, search: string): Promise<number[]> {
  const rows = await ctx.tx.execute<{ id: number | string; name: string }>(sql`
    SELECT c.id, c.name
      FROM conversations c
      JOIN conversation_participants cp
        ON cp.conversation_id = c.id AND cp.user_id = ${viewer}
     WHERE cp.state IN ('pending', 'accepted')
       AND c.name IS NOT NULL
       AND ${conversationVisible(sql`c.id`, viewer)}
  `);
  const named = (rows as unknown as { id: number | string; name: string }[]).map((r) => ({ id: Number(r.id), name: r.name }));
  if (named.length === 0) return [];
  const keys = await conversationKeys(ctx, named.map((r) => r.id));
  const needle = search.toLocaleLowerCase("da");
  return named
    .filter((r) => openName(keys.get(r.id), r.id, r.name)?.toLocaleLowerCase("da").includes(needle))
    .map((r) => r.id);
}

/**
 * The `?ifChanged=` fingerprint for the inbox (§1.10, pollAfterMs 5000).
 *
 * §1.10's rule is that ANYTHING THE DOCUMENT RENDERS must move the token, and
 * an inbox row renders a great deal more than "a conversation". Walk
 * `serializeConversation` and this is the list, each with the mark that moves
 * for it:
 *
 *   THE ROW ITSELF — `seats`, `max_last_message_at`, `max_seat_updated_at`
 *   (mute, the read marker and the OSO-549/550 activity signal, all three
 *   bumped by drizzle's `$onUpdate` on the viewer's own seat row),
 *   `max_state_changed_at`, and the two unread totals the badge and the row
 *   both render.
 *
 *   That is also why the signal is a stored column rather than a derived
 *   predicate: a reaction on one of the viewer's messages writes only
 *   `message_reactions`, which nothing in this query looks at, so a derived
 *   form would need a mark of its own here — and the row it raises the flag on
 *   already has one.
 *
 *   THE CONVERSATION'S NAME — `max_conversation_at`. A rename (OSO-442) writes
 *   ONE column on `conversations` and touches no seat, no message and no
 *   membership, so every other mark here is blind to it: without this the new
 *   label would sit in the database while every other participant's inbox kept
 *   answering 304 with the old one. `conversations.updated_at` is what moves,
 *   and it moves for `last_message_at` too — which is redundant with
 *   `max_last_message_at` rather than wrong, and redundancy is the safe
 *   direction for a fingerprint.
 *
 *   THE ROSTER — `participants`, `participantCount` and `isGroup` are computed
 *   from OTHER people's seat rows, which the viewer's own `updated_at` knows
 *   nothing about. `roster_seats` (a count, so an added seat moves it) and
 *   `max_roster_at` (so a state change on somebody else's seat does).
 *
 *   THE PEOPLE — every stanza is `userSummary()`: a NAME and an avatar derived
 *   from it. `users.updated_at` is the only thing that moves for a rename, and
 *   the set is EVERY seat-holder regardless of state, because `createdBy` and
 *   `lastMessage.author` can both be somebody who has since LEFT.
 *
 *   THE LAST MESSAGE — `max_message_id` catches an insert, but the excerpt is
 *   rendered from `body_html` and the newest message can be EDITED
 *   (`max_message_at`) or SOFT-DELETED, which silently promotes the previous
 *   message into the row while `max(id)` and `last_message_at` both stay
 *   exactly where they were. `max_message_deleted_at` and `live_messages` are
 *   that deletion's only marks — the thread fingerprint guards it with the
 *   same pair, and the inbox had neither.
 *
 *   THE SHARED GROUPS — `sharedGroups` renders each group's name and slug and
 *   each co-participant's tenure in it, and it is the whole justification a
 *   message request shows for why a stranger may write (§2.14). A membership
 *   granted or revoked, or a group renamed, changes the row and moves nothing
 *   on `conversations`, `conversation_participants` or `messages`.
 *   `tenure_rows` and `max_tenure_at` are computed over exactly the rows
 *   `sharedGroupsWithTenureForConversations` renders from, under the same
 *   `status = 'active'` / mutual-membership predicate, so the two cannot
 *   disagree about what "a shared group" is.
 *
 * COST. This runs once every five seconds per signed-in client, so the four
 * message aggregates are ONE scan in a single CTE rather than four
 * subqueries — it replaces the `max(m.id)` subquery that was there and is
 * cheaper than the pair would have been.
 */
export async function inboxFingerprint(
  ctx: DataContext,
): Promise<{
  seats: number;
  maxLastMessageAt: string | null;
  maxMessageId: number;
  maxSeatUpdatedAt: string | null;
  maxStateChangedAt: string | null;
  maxConversationAt: string | null;
  maxParticipantNameAt: string | null;
  unreadConversations: number;
  unreadMessages: number;
  rosterSeats: number;
  maxRosterAt: string | null;
  liveMessages: number;
  maxMessageAt: string | null;
  maxMessageDeletedAt: string | null;
  maxMessagePublishedAt: string | null;
  tenureRows: number;
  maxTenureAt: string | null;
  liveCalls: string | null;
}> {
  const viewer = ctx.viewer.id;
  const empty = {
    seats: 0,
    maxLastMessageAt: null,
    maxMessageId: 0,
    maxSeatUpdatedAt: null,
    maxStateChangedAt: null,
    maxConversationAt: null,
    maxParticipantNameAt: null,
    unreadConversations: 0,
    unreadMessages: 0,
    rosterSeats: 0,
    maxRosterAt: null,
    liveMessages: 0,
    maxMessageAt: null,
    maxMessageDeletedAt: null,
    maxMessagePublishedAt: null,
    tenureRows: 0,
    maxTenureAt: null,
    liveCalls: null,
  };
  if (viewer == null) return empty;

  const result = await ctx.tx.execute<Record<string, unknown>>(sql`
    WITH mine AS (
      SELECT cp.conversation_id, cp.updated_at, cp.state_changed_at,
             cp.last_read_message_id
        FROM conversation_participants cp
       WHERE cp.user_id = ${viewer}
         AND cp.state IN ('pending', 'accepted')
    ), roster AS (
      SELECT other.user_id, other.state, other.updated_at,
             c.group_id IS NOT NULL AS in_group_chat
        FROM conversation_participants other
        JOIN conversations c ON c.id = other.conversation_id
       WHERE other.conversation_id IN (SELECT conversation_id FROM mine)
    ), msg AS (
      -- OSO-490 §4. The predicate is on the CTE's WHERE rather than on each
      -- aggregate, because every mark below describes what the inbox RENDERS
      -- and none of them may notice a message the reader is not shown: without
      -- it max_id moves the instant somebody sends a video, the recipient
      -- polls, and the page comes back byte-identical.
      --
      -- max_published is the mark for the SENDER'S own row going live. Their
      -- message was already inside every aggregate here (the author arm admits
      -- it), so publishing changes nothing else this CTE can see — and it is
      -- exactly the moment their inbox excerpt stops being a placeholder.
      SELECT COALESCE(max(m.id), 0)::bigint                  AS max_id,
             max(m.updated_at)::text                         AS max_updated,
             max(m.deleted_at)::text                         AS max_deleted,
             max(m.published_at)::text                       AS max_published,
             count(*) FILTER (
               WHERE m.kind = 'regular' AND m.deleted_at IS NULL)::int AS live
        FROM messages m
       WHERE m.conversation_id IN (SELECT conversation_id FROM mine)
         AND ${publishedSql("m", viewer)}
    ), tenure AS (
      SELECT ms.updated_at AS membership_at, g.updated_at AS group_at
        FROM memberships ms
        JOIN groups g ON g.id = ms.group_id
       -- Not a group's own chat's seats (OSO-1029): its payload carries no
       -- shared groups, and its whole membership is not this token's to join.
       WHERE ms.user_id IN (
               SELECT user_id FROM roster
                WHERE state <> 'left' AND user_id <> ${viewer} AND NOT in_group_chat)
         AND ms.status = 'active'
         AND g.deleted_at IS NULL
         AND EXISTS (
               SELECT 1 FROM memberships own
                WHERE own.group_id = ms.group_id
                  AND own.user_id = ${viewer}
                  AND own.status = 'active')
    ), counted AS (
      -- The token's copy of unreadRows/unreadSummary, and it carries the same
      -- bare IS NOT NULL those two do — the author is already excluded one
      -- line below, so the author arm of publishedSql could only admit a row
      -- this count has thrown away. Identical form, identical number: a
      -- fingerprint that counted unread differently from the payload would
      -- report a change the badge never shows.
      SELECT mine.conversation_id, (
        SELECT count(*) FROM messages m
         WHERE m.conversation_id = mine.conversation_id
           AND ${countsAsMessage("m", viewer)}
           AND m.deleted_at IS NULL
           AND m.published_at IS NOT NULL
           AND m.author_id IS DISTINCT FROM ${viewer}
           AND m.seq > COALESCE(
                 (SELECT m2.seq FROM messages m2 WHERE m2.id = mine.last_read_message_id), 0)
      ) AS unread
        FROM mine
    )
    SELECT
      (SELECT count(*) FROM mine)::int                                  AS seats,
      (SELECT max(c.last_message_at)::text FROM conversations c
         WHERE c.id IN (SELECT conversation_id FROM mine))              AS max_last_message_at,
      -- The NAME. A rename writes one column here and nothing else, so no
      -- other mark in this query would notice it. A group's own chat
      -- (OSO-1016) is named and pictured by its group: that row's too.
      (SELECT max(GREATEST(c.updated_at, g.updated_at))::text FROM conversations c
         LEFT JOIN groups g ON g.id = c.group_id AND g.deleted_at IS NULL
         WHERE c.id IN (SELECT conversation_id FROM mine))              AS max_conversation_at,
      (SELECT max_id FROM msg)                                          AS max_message_id,
      (SELECT max_updated FROM msg)                                     AS max_message_at,
      (SELECT max_deleted FROM msg)                                     AS max_message_deleted_at,
      (SELECT max_published FROM msg)                                   AS max_message_published_at,
      (SELECT live FROM msg)                                            AS live_messages,
      (SELECT max(updated_at)::text FROM mine)                          AS max_seat_updated_at,
      (SELECT max(state_changed_at)::text FROM mine)                    AS max_state_changed_at,
      (SELECT count(*) FROM roster)::int                                AS roster_seats,
      (SELECT max(updated_at)::text FROM roster)                        AS max_roster_at,
      -- EVERY seat-holder, LEFT ONES INCLUDED: createdBy and the last
      -- message author are both rendered as a person stanza and both can be
      -- somebody who has since left, so filtering on state would leave those
      -- two stanzas frozen.
      (SELECT max(u.updated_at)::text FROM users u
         WHERE u.id IN (SELECT user_id FROM roster))                    AS max_participant_name_at,
      (SELECT count(*) FROM tenure)::int                                AS tenure_rows,
      (SELECT max(greatest(membership_at, group_at))::text FROM tenure) AS max_tenure_at,
      (SELECT count(*) FROM counted WHERE unread > 0)::int              AS unread_conversations,
      COALESCE((SELECT sum(unread) FROM counted), 0)::int               AS unread_messages,
      -- THE LIVE CALLS (OSO-1655): what activeCall renders that can change,
      -- per ringing or active call. A call starting adds an entry, one ending
      -- (state = 'ended') drops it, and a join or leave changes its count
      -- or the viewer's own flag. None of it touches the rows above.
      (SELECT string_agg(lc.id::text || ':' || lc.joined_count::text || ':' || lc.me::text, ',' ORDER BY lc.id)
         FROM (SELECT c.id,
                      count(*) FILTER (WHERE p.state = 'joined') AS joined_count,
                      COALESCE(bool_or(p.user_id = ${viewer} AND p.state = 'joined'), false) AS me
                 FROM calls c
                 LEFT JOIN call_participants p ON p.call_id = c.id
                WHERE c.conversation_id IN (SELECT conversation_id FROM mine)
                  AND c.state <> 'ended'
                GROUP BY c.id) lc)                                      AS live_calls
  `);

  const row = (result as unknown as Record<string, unknown>[])[0];
  if (!row) return empty;
  return {
    seats: Number(row.seats ?? 0),
    maxLastMessageAt: (row.max_last_message_at as string | null) ?? null,
    maxMessageId: Number(row.max_message_id ?? 0),
    maxSeatUpdatedAt: (row.max_seat_updated_at as string | null) ?? null,
    maxStateChangedAt: (row.max_state_changed_at as string | null) ?? null,
    maxConversationAt: (row.max_conversation_at as string | null) ?? null,
    maxParticipantNameAt: (row.max_participant_name_at as string | null) ?? null,
    unreadConversations: Number(row.unread_conversations ?? 0),
    unreadMessages: Number(row.unread_messages ?? 0),
    rosterSeats: Number(row.roster_seats ?? 0),
    maxRosterAt: (row.max_roster_at as string | null) ?? null,
    liveMessages: Number(row.live_messages ?? 0),
    maxMessageAt: (row.max_message_at as string | null) ?? null,
    maxMessageDeletedAt: (row.max_message_deleted_at as string | null) ?? null,
    maxMessagePublishedAt: (row.max_message_published_at as string | null) ?? null,
    tenureRows: Number(row.tenure_rows ?? 0),
    maxTenureAt: (row.max_tenure_at as string | null) ?? null,
    liveCalls: (row.live_calls as string | null) ?? null,
  };
}

/**
 * THE v1 `Conversation`, ASSEMBLED FOR A WHOLE PAGE AT ONCE
 *
 * `/details` is folded in (§2.14): the resource carries `sharedGroups` WITH
 * TENURE, which the legacy inbox never did — its loader skipped the
 * shared-groups lookup entirely unless a row was pending, because it was "the
 * one lookup here that is not free".
 *
 * That optimisation is RE-EARNED BY BATCHING, not abandoned: one query for the
 * whole page instead of one per row. On a 5-second poll the difference between
 * those two is the difference between a constant and a linear cost per viewer.
 *
 * `state` on a seat is exposed rather than dropped, because `can.accept` and
 * `can.addParticipants` are decided from it and the roster renders it — the
 * legacy view returned bare `UserRef`s and every consumer had to guess.
 */
export interface SeatView {
  user: UserRef;
  state: ConversationState;
  joinedAt: Date | null;
}

export interface ViewerSeat {
  state: ConversationState;
  /**
   * NO SEAT AT ALL: a group's chat read by an active member of the group who
   * has not joined it (drizzle/0193), `findGroupChatPreviewV1`. The seat is
   * then synthetic — `left`, unmuted, nothing read — and every capability but
   * `join` is off.
   */
  preview: boolean;
  /** In force now: see `mutedNow`. */
  muted: boolean;
  /** When a timed mute ends (OSO-1640); `null` unmuted or muted indefinitely. */
  mutedUntil: Date | null;
  lastReadMessageId: number | null;
  /** Something that was not a message happened here — see `signalConversationActivity`. */
  hasUnseenActivity: boolean;
  stateChangedAt: Date | null;
  leftAt: Date | null;
  /**
   * Who brought this seat in (OSO-1630): the creator for a seat made at the
   * start, the adder for one added later. `null` for the creator's own seat,
   * a group's own chat, and once that account is gone. A request is from
   * `addedBy`, and from nobody nameable when it is `null`.
   */
  addedBy: UserRef | null;
  /**
   * OSO-1105: in a group's own chat, the viewer is suspended in that group
   * until then — they keep their seat and read along, and do not write.
   */
  suspendedUntil: Date | null;
  /**
   * "Notifikationer om nye opslag" (OSO-1610): the seat's own switch for a
   * post card's push, or `null` where there is none to show: not a group's
   * chat, or the group's bell
   * already covers this member for BOTH new posts and new events
   * (`app_wants_post_notification`). With only one of the two, the other
   * kind's cards still push, and the switch is how to stop them. Shown
   * whatever the group's own switches say: a member can share a post by
   * hand at any time (OSO-1634).
   * Also `null` for a member who muted the group's notifications: they get
   * no card push whatever the switch says.
   */
  postCardPush: boolean | null;
  /** The viewer has the `calls` experiment, granted and opted in (OSO-1655). */
  callsEnabled: boolean;
  /**
   * The viewer may not write to strangers (staff's "Må ikke skrive til
   * fremmede", or the review account): they make no invite link, and one
   * they made is dead (OSO-1713, `app_conversation_invite_link_standing`).
   */
  strangersRevoked: boolean;
}

/**
 * The v1 inbox summary. It got its OWN type because it carries the avatar and
 * the legacy `LastMessageRow` could not change shape until §4.1 Step 4. Step 4
 * has landed and that type is gone; this is now the only last-message shape.
 */
export interface LastMessageV1Row {
  id: number;
  bodyHtml: string | null;
  /** Set on a system line in `NEWS_SYSTEM_CODES`; the clients write its sentence. */
  actionCode: string | null;
  createdAt: Date;
  author: UserRef | null;
  attachmentKind: MessageAttachmentRow["kind"] | null;
  /**
   * Set when the last message is a post's card (OSO-1610): what the inbox
   * line is made from. `authorName` is null for an anonymous post, and then
   * the name is nowhere in this row. `eventTitle` is set for an event's card.
   * `sharedByName`: who shared it by hand (OSO-1634), which the line says instead.
   */
  postCard: {
    authorName: string | null;
    excerpt: string;
    eventTitle: string | null;
    sharedByName: string | null;
  } | null;
}

/** The inbox line's reaction: who, with what, on which message (drizzle/0214). */
export interface LastReactionV1Row {
  /** A custom emoji's shortcode as is: the line is text, not the pill's image. */
  emoji: string;
  createdAt: Date;
  reactor: UserRef;
  messageId: number;
  /** The reacted message's body, opened. */
  bodyHtml: string | null;
  attachmentKind: MessageAttachmentRow["kind"] | null;
}

/**
 * OSO-1105: when this is a group's own chat and the viewer is suspended in
 * that group, until when; otherwise null. The send route's gate — one probe,
 * so a plain DM pays nothing for it.
 */
export async function groupChatSuspendedUntil(
  ctx: DataContext,
  conversationId: number,
): Promise<Date | null> {
  const viewer = ctx.viewer.id;
  if (viewer == null) return null;
  const rows = await ctx.tx
    .select({ until: memberships.suspendedUntil })
    .from(conversations)
    .innerJoin(memberships, eq(memberships.groupId, conversations.groupId))
    .where(
      and(
        eq(conversations.id, conversationId),
        eq(memberships.userId, viewer),
        suspensionInForce(memberships.status, memberships.suspendedUntil),
      ),
    )
    .limit(1);
  return rows[0]?.until ?? null;
}

export interface ConversationV1View {
  id: number;
  /** The name a participant gave it, or `null` — see the column's comment. */
  name: string | null;
  /** Set when this is a group's own chat (OSO-1016): seats follow membership. */
  groupId: number | null;
  /** A DM that is a group conversation: the stored fact (`conversations.is_group`). */
  isGroup: boolean;
  /** That group — its name and cover are the chat's title and face. */
  group: { id: number; name: string; coverImageId: number | null } | null;
  createdBy: UserRef | null;
  lastMessageAt: Date;
  /** Everyone still seated, INCLUDING the viewer, in a stable id order. */
  seats: SeatView[];
  /** The `left` seats, same order — named by the thread's system lines already. */
  formerSeats: SeatView[];
  /** Deleted accounts' seats: `left`, and with no person to show (drizzle/0108). */
  deletedSeatCount: number;
  participantCount: number;
  viewer: ViewerSeat;
  unreadCount: number;
  lastMessage: LastMessageV1Row | null;
  /** The newest reaction, when it is newer than `lastMessage` (drizzle/0214). */
  lastReaction: LastReactionV1Row | null;
  sharedGroups: TenuredGroup[];
  /** Who the stranger is, on a 1:1 REQUEST with no shared group (OSO-1341); `null` otherwise. */
  senderContext: SenderContext | null;
  /**
   * OSO-1655, read only for a viewer with `calls` on (0 and `null` otherwise):
   * how many other accepted people here could be rung (`can.call`), and the
   * conversation's ringing or active call.
   */
  callableOthers: number;
  activeCall: ActiveCallView | null;
}

/**
 * WHAT THE RECIPIENT OF A STRANGER'S REQUEST GETS TO JUDGE IT BY — OSO-1341.
 *
 * Shared groups answer "who is this?" for a request from somebody you know.
 * With none, the card shows these instead: whether the sender proved who they
 * are with MitID, how long they have had an account, and the event the two of
 * you have in common, when there is one.
 */
export interface SenderContext {
  mitIdVerified: boolean;
  /** OSO-1577: a live "Verificeret af Theta" grant. */
  thetaVerified: boolean;
  memberSince: Date;
  /**
   * The most recent of: the sender ORGANIZES an event the viewer answered or
   * asked to join (`organizer`), or the sender answered or asked to join an
   * event the viewer organizes (`requester`). Only an event the viewer may
   * open; `null` for none.
   */
  event: { id: number; title: string; relation: "organizer" | "requester" } | null;
}

/**
 * `SenderContext` for the senders of a page's stranger requests, in ONE
 * statement however many there are (the inbox polls).
 *
 * "Organizes" is the event's CREATOR or a CO-EDITOR in force
 * (`app_event_editor_ids`, SECURITY DEFINER, so a co-editor's grant is read
 * whatever group it rides on). Not an admin of a hosting group, although
 * `canEdit` counts one: whether the SENDER is an admin can only be read
 * through their membership row, which the viewer's RLS hides in a private
 * group they are not in, and no definer helper answers it — so that arm
 * would have named public groups' admins only. An admin who is neither
 * creator nor co-editor gets no event line.
 *
 * An answer is any RSVP row but `not_going`: `requested` and `declined`
 * included, because "they asked to join your event" is the point even when
 * the answer was no.
 *
 * Every row is read under the viewer's RLS, AND the event must pass
 * `eventVisible` for the viewer — the same predicate `GET /events/{id}`
 * applies. RLS alone is not enough: `events_all` admits platform staff
 * (`app_is_staff()`), so without it a site admin's card would name a secret
 * group's private event that the event page 404s (`data/events.ts` calls the
 * explicit predicate the only thing between a platform admin and such an
 * event). The card names nothing the viewer could not open. Aliases are `sc*`
 * and unique, for the shadowing reason `eventViewerFactsFor` gives.
 */
async function senderContextsFor(
  ctx: DataContext,
  senderIds: number[],
): Promise<Map<number, SenderContext>> {
  const viewer = ctx.viewer.id;
  const out = new Map<number, SenderContext>();
  if (viewer == null || senderIds.length === 0) return out;

  const organizes = (person: SQL) => sql`(
    sce.author_id = ${person}
    OR EXISTS (SELECT 1 FROM app_event_editor_ids(sce.id) sced WHERE sced.user_id = ${person})
  )`;

  const rows = await ctx.tx.execute<{
    user_id: string | number;
    created_at: string | Date;
    mitid_verified: boolean;
    theta_verified: boolean;
    event_id: string | number | null;
    event_title: string | null;
    relation: "organizer" | "requester" | null;
  }>(sql`
    SELECT scu.id AS user_id, scu.created_at,
           (scp.verified_at IS NOT NULL) AS mitid_verified,
           (${thetaVerifiedAtOf(sql`scu.id`)} IS NOT NULL) AS theta_verified,
           scx.event_id, scx.event_title, scx.relation
      FROM users scu
      LEFT JOIN user_profiles scp ON scp.user_id = scu.id
      LEFT JOIN LATERAL (
        SELECT sce.id AS event_id, sce.title AS event_title, sca.relation
          FROM (
            SELECT scr1.event_id, 'organizer' AS relation, scr1.created_at AS at
              FROM event_rsvps scr1
             WHERE scr1.user_id = ${viewer} AND scr1.status <> 'not_going'
            UNION ALL
            SELECT scr2.event_id, 'requester' AS relation, scr2.created_at AS at
              FROM event_rsvps scr2
             WHERE scr2.user_id = scu.id AND scr2.status <> 'not_going'
          ) sca
          JOIN events sce ON sce.id = sca.event_id AND sce.deleted_at IS NULL
         WHERE (CASE sca.relation
                  WHEN 'organizer' THEN ${organizes(sql`scu.id`)}
                  ELSE ${organizes(sql`${viewer}`)}
                END)
           AND ${eventVisible(sql`sce.id`, sql`sce.is_private`, sql`sce.is_public`, viewer, eventRowSql("sce"))}
         ORDER BY sca.at DESC
         LIMIT 1
      ) scx ON true
     WHERE scu.id IN ${sql`(${sql.join(senderIds.map((id) => sql`${id}`), sql`, `)})`}`);

  for (const r of rows) {
    out.set(Number(r.user_id), {
      mitIdVerified: r.mitid_verified,
      thetaVerified: r.theta_verified,
      memberSince: new Date(r.created_at),
      event:
        r.event_id == null || r.event_title == null || r.relation == null
          ? null
          : { id: Number(r.event_id), title: r.event_title, relation: r.relation },
    });
  }
  return out;
}

/**
 * `includeLeft` exists for exactly one caller: `POST /conversations/{id}/leave`
 * has to answer 200 WITH the conversation, and by the time it reads the body
 * back the viewer's own seat is `left` — which every other read here filters
 * out, so the normal loader returns `null` and the route cannot serve its own
 * response. Without this the operation would have to answer 204 and contradict
 * §2.10 #93.
 */
export async function conversationViewsV1(
  ctx: DataContext,
  ids: number[],
  opts: { includeLeft?: boolean; preview?: boolean } = {},
): Promise<ConversationV1View[]> {
  const viewer = ctx.viewer.id;
  if (viewer == null || ids.length === 0) return [];

  /**
   * `preview` (drizzle/0193, `findGroupChatPreviewV1` only): a group's chat
   * the viewer is an active member of and has NO seat in. Every read below
   * that asks "is the viewer in this conversation" asks "may they preview
   * it" instead, and the viewer's own seat is not joined, because there is
   * none — it is made up after the reads, the same for every previewer.
   */
  const preview = opts.preview ?? false;
  const visible = (column: PgColumn | SQL) =>
    preview ? conversationPreviewable(column, viewer) : conversationVisible(column, viewer);

  const shellConditions = [inArray(conversations.id, ids), visible(conversations.id)];
  if (preview) {
    // A seat — any seat — is read as the seat, never as a preview of it.
    shellConditions.push(isNull(conversationParticipants.id));
  } else if (!opts.includeLeft) {
    shellConditions.push(ne(conversationParticipants.state, "left"));
  }

  const shells = await ctx.tx
    .select({
      id: conversations.id,
      name: conversations.name,
      groupId: conversations.groupId,
      isGroup: conversations.isGroup,
      groupName: groups.name,
      groupCoverImageId: groups.coverImageId,
      createdById: conversations.createdById,
      lastMessageAt: conversations.lastMessageAt,
      state: conversationParticipants.state,
      muted: mutedNow(),
      mutedUntil: mutedUntilNow(),
      lastReadMessageId: conversationParticipants.lastReadMessageId,
      hasUnseenActivity: conversationParticipants.hasUnseenActivity,
      stateChangedAt: conversationParticipants.stateChangedAt,
      leftAt: conversationParticipants.leftAt,
      addedById: conversationParticipants.addedById,
      postCardPush: sql<boolean | null>`CASE
        WHEN ${groups.id} IS NOT NULL
         AND NOT (app_wants_post_notification(${viewer}::bigint, ${groups.id}, false)
                  AND app_wants_post_notification(${viewer}::bigint, ${groups.id}, true))
         AND NOT EXISTS (SELECT 1 FROM group_notification_overrides pgo
                          WHERE pgo.user_id = ${viewer} AND pgo.group_id = ${groups.id} AND pgo.muted)
        THEN ${conversationParticipants.postCardPush} END`,
      suspendedUntil: sql<Date | null>`(
        SELECT gsm.suspended_until FROM memberships gsm
         WHERE gsm.group_id = ${conversations.groupId}
           AND gsm.user_id = ${viewer}
           AND ${suspensionInForce(sql`gsm.status`, sql`gsm.suspended_until`)}
      )`.mapWith(memberships.suspendedUntil),
      callsEnabled: featureOnSql(sql`${viewer}::bigint`, "calls"),
      strangersRevoked: sql<boolean>`COALESCE((
        SELECT vu.dm_strangers_revoked OR vu.review_account FROM users vu WHERE vu.id = ${viewer}
      ), false)`,
    })
    .from(conversations)
    .leftJoin(
      conversationParticipants,
      and(
        eq(conversationParticipants.conversationId, conversations.id),
        eq(conversationParticipants.userId, viewer),
      ),
    )
    // A deleted group names nothing — the push job reads without RLS, which
    // would otherwise still title it.
    .leftJoin(groups, and(eq(groups.id, conversations.groupId), isNull(groups.deletedAt)))
    .where(and(...shellConditions));

  if (shells.length === 0) return [];
  const visibleIds = shells.map((s) => s.id);
  /**
   * A GROUP'S OWN CHAT CAN SEAT THE WHOLE GROUP (OSO-1016; opt-in since
   * drizzle/0193, but a busy group's chat still seats hundreds), and every read of it —
   * the inbox, the thread's header, the group page's badge poll — would carry
   * thousands of seats with their names and faces, and work out shared groups
   * for each (OSO-1029). Its roster is the group's member list, one tap away;
   * here it is the first `GROUP_CHAT_ROSTER` seats and the viewer's own, and
   * `participantCount` is counted, not the length of what was sent.
   */
  const groupChatIds = shells.filter((s) => s.groupId != null).map((s) => s.id);
  const plainIds = visibleIds.filter((id) => !groupChatIds.includes(id));

  const seatQuery = (forIds: number[]) =>
    ctx.tx
      .select({
        conversationId: conversationParticipants.conversationId,
        state: conversationParticipants.state,
        joinedAt: conversationParticipants.createdAt,
        ...userRefColumns,
      })
      .from(conversationParticipants)
      .innerJoin(users, eq(users.id, conversationParticipants.userId))
      .where(
        and(
          inArray(conversationParticipants.conversationId, forIds),
          visible(conversationParticipants.conversationId),
        ),
      )
      // Seat order — by user id until OSO-883 made ids random.
      .orderBy(
        asc(conversationParticipants.conversationId),
        asc(conversationParticipants.createdAt),
        asc(users.id),
      );

  // A deleted account's seat has no person to join (drizzle/0108), so it is
  // counted rather than listed.
  const namelessQuery = (forIds: number[]) =>
    ctx.tx
      .select({
        conversationId: conversationParticipants.conversationId,
        count: sql<number>`count(*)::int`,
      })
      .from(conversationParticipants)
      .where(
        and(
          inArray(conversationParticipants.conversationId, forIds),
          isNull(conversationParticipants.userId),
          visible(conversationParticipants.conversationId),
        ),
      )
      .groupBy(conversationParticipants.conversationId);

  const [plainSeatRows, groupSeatRows, groupSeatCounts, namelessRows] = await Promise.all([
    plainIds.length > 0 ? seatQuery(plainIds) : Promise.resolve([]),
    groupChatIds.length > 0 ? groupChatSeatsV1(ctx, groupChatIds, viewer) : Promise.resolve([]),
    groupChatIds.length > 0 ? groupChatSeatCountsV1(ctx, groupChatIds) : Promise.resolve(new Map<number, number>()),
    plainIds.length > 0 ? namelessQuery(plainIds) : Promise.resolve([]),
  ]);
  const seatRows = [...plainSeatRows, ...groupSeatRows];
  const namelessByConversation = new Map(namelessRows.map((r) => [r.conversationId, r.count]));

  const lastRows = await ctx.tx
    .select({
      conversationId: messages.conversationId,
      id: messages.id,
      bodyHtml: messages.bodyHtml,
      actionCode: messages.actionCode,
      createdAt: messages.createdAt,
      authorId: messages.authorId,
      postId: messages.postId,
      name: users.name,
      avatarUploadId: users.avatarUploadId,
      isBot: users.isBot,
      nameVerified: users.nameVerified,
      sharedById: messages.sharedById,
      sharerName: sql<string | null>`(SELECT su.name FROM users su WHERE su.id = ${messages.sharedById})`,
      // The first attachment the thread would SHOW this viewer — the same
      // ready-or-mine rule as `messageAttachmentsFor`.
      attachmentKind: sql<MessageAttachmentRow["kind"] | null>`(
        SELECT ma.kind FROM message_attachments ma
        JOIN uploads u ON u.id = ma.upload_id
        WHERE ma.message_id = ${messages.id}
          AND (u.status = 'ready' OR ${messages.authorId} = ${viewer})
        ORDER BY ma.position LIMIT 1
      )`,
    })
    .from(messages)
    .leftJoin(users, eq(users.id, messages.authorId))
    .where(
      and(
        inArray(messages.conversationId, visibleIds),
        // A card the viewer may see is the last message even for a bell
        // member: it is in their thread, it just is not unread (OSO-1610).
        listedAsLastMessage("messages", viewer),
        isNull(messages.deletedAt),
        visible(messages.conversationId),
        // OSO-490 §4, and it has to be in BOTH places. The outer conjunct
        // stops a message that is still transcoding from being somebody
        // else's inbox excerpt; the one inside the subquery is what makes the
        // PREVIOUS message the last one instead. With the filter only on the
        // outside, `max(seq)` still names the unpublished row, the outer
        // predicate then discards it, and the recipient's inbox shows no
        // excerpt at all — a row that goes blank when somebody sends a video.
        publishedRow(messages.publishedAt, messages.authorId, ctx.viewer),
        sql`${messages.seq} = (
          SELECT max(m2.seq) FROM messages m2
          WHERE m2.conversation_id = ${messages.conversationId}
            AND ${listedAsLastMessage("m2", viewer)} AND m2.deleted_at IS NULL
            AND ${publishedSql("m2", viewer)}
        )`,
      ),
    );

  /**
   * THE NEWEST REACTION, for the inbox line (drizzle/0214). Read by the
   * conversation's own pointer, so it costs one row per conversation however
   * long the thread. A reaction on a deleted message says nothing.
   */
  const reactionRows = await ctx.tx
    .select({
      conversationId: conversations.id,
      emoji: messageReactions.emoji,
      createdAt: messageReactions.createdAt,
      reactorId: users.id,
      name: users.name,
      avatarUploadId: users.avatarUploadId,
      isBot: users.isBot,
      nameVerified: users.nameVerified,
      messageId: messages.id,
      bodyHtml: messages.bodyHtml,
      attachmentKind: sql<MessageAttachmentRow["kind"] | null>`(
        SELECT ma.kind FROM message_attachments ma
        JOIN uploads u ON u.id = ma.upload_id
        WHERE ma.message_id = ${messages.id}
          AND (u.status = 'ready' OR ${messages.authorId} = ${viewer})
        ORDER BY ma.position LIMIT 1
      )`,
    })
    .from(conversations)
    .innerJoin(messageReactions, eq(messageReactions.id, conversations.lastReactionId))
    .innerJoin(messages, eq(messages.id, messageReactions.messageId))
    .innerJoin(users, eq(users.id, messageReactions.userId))
    .where(
      and(
        inArray(conversations.id, visibleIds),
        isNull(messages.deletedAt),
        visible(messages.conversationId),
      ),
    );

  // Left seats are read in the same query and split off here, so `seats` —
  // and everything derived from it — still means "still seated".
  const seatsByConversation = new Map<number, SeatView[]>();
  const formerByConversation = new Map<number, SeatView[]>();
  for (const seat of seatRows) {
    const byState = seat.state === "left" ? formerByConversation : seatsByConversation;
    const list = byState.get(seat.conversationId) ?? [];
    list.push({
      user: {
        id: seat.id,
        name: seat.name,
        avatarUploadId: seat.avatarUploadId,
        isBot: seat.isBot,
        nameVerified: seat.nameVerified,
      },
      state: seat.state as ConversationState,
      joinedAt: seat.joinedAt,
    });
    byState.set(seat.conversationId, list);
  }

  // A group's chat shares its group with everyone in it: nothing to work out.
  const plainSeats = new Map([...seatsByConversation].filter(([id]) => !groupChatIds.includes(id)));
  /**
   * CALLS (OSO-1655): asked only when the viewer has the experiment on, so
   * everybody else's inbox pays nothing for it. Who could be rung is asked
   * only where `can.call` could come out true: the viewer's accepted seat in
   * a DM that is not a group's chat. The live call is shown on those same
   * conversations only: a pending or declined seat sees none.
   */
  const callsOn = shells[0]!.callsEnabled;
  const callIds = callsOn
    ? shells.filter((s) => s.groupId == null && s.state === "accepted").map((s) => s.id)
    : [];
  const [unread, people, sharedGroups, callable, activeCalls] = await Promise.all([
    // Nothing is unread in a preview: there is no read marker to count from.
    preview ? Promise.resolve(new Map<number, number>()) : unreadRows(ctx, visibleIds),
    loadUserRefs(
      ctx,
      shells.flatMap((s) => [s.createdById, s.addedById]).filter((id): id is number => id != null),
    ),
    sharedGroupsWithTenureForConversations(ctx, plainSeats),
    callableOthersFor(ctx, callIds),
    activeCallsFor(ctx, callIds),
  ]);

  /**
   * THE STRANGER'S CARD (OSO-1341): only the viewer's own pending seat on a
   * 1:1 its other seat started, with no group in common — the one case the
   * shared-group chips have nothing to say. Everything else pays nothing.
   */
  const strangerSenders = new Map<number, number>();
  for (const shell of shells) {
    const seats = plainSeats.get(shell.id);
    if (shell.state !== "pending" || seats?.length !== 2) continue;
    if ((sharedGroups.get(shell.id) ?? []).length > 0) continue;
    const other = seats.find((seat) => seat.user.id !== viewer);
    if (other && other.user.id === shell.createdById) strangerSenders.set(shell.id, other.user.id);
  }
  const senderContexts = await senderContextsFor(ctx, [...new Set(strangerSenders.values())]);

  const lastByConversation = new Map(lastRows.map((r) => [r.conversationId, r]));
  const reactionByConversation = new Map(reactionRows.map((r) => [r.conversationId, r]));
  const lastCards = await lastPostCards(
    ctx,
    lastRows.flatMap((r) => (r.postId != null ? [r.postId] : [])),
  );
  // One batch for every conversation on the page: the names and the last messages.
  const keys = await conversationKeys(ctx, visibleIds);
  const byId = new Map<number, ConversationV1View>();

  for (const shell of shells) {
    const seats = seatsByConversation.get(shell.id) ?? [];
    const last = lastByConversation.get(shell.id) ?? null;
    // Only while it is the newest thing here: a message after it is the line.
    const reaction = reactionByConversation.get(shell.id);
    const newestReaction =
      reaction && (!last || reaction.createdAt > last.createdAt) ? reaction : null;
    byId.set(shell.id, {
      id: shell.id,
      name: openName(keys.get(shell.id), shell.id, shell.name),
      groupId: shell.groupId,
      isGroup: shell.isGroup,
      group:
        shell.groupId == null || shell.groupName == null
          ? null
          : { id: shell.groupId, name: shell.groupName, coverImageId: shell.groupCoverImageId },
      createdBy:
        shell.createdById == null ? null : (people.get(shell.createdById) ?? null),
      lastMessageAt: shell.lastMessageAt,
      seats,
      formerSeats: formerByConversation.get(shell.id) ?? [],
      deletedSeatCount: namelessByConversation.get(shell.id) ?? 0,
      participantCount: groupSeatCounts.get(shell.id) ?? seats.length,
      viewer: preview
        ? {
            // THE SYNTHETIC SEAT. `left` is what an app built before 0193
            // already draws as read-only (no composer), so it previews the
            // chat without knowing what a preview is.
            state: "left",
            preview: true,
            muted: false,
            mutedUntil: null,
            lastReadMessageId: null,
            hasUnseenActivity: false,
            stateChangedAt: null,
            leftAt: null,
            addedBy: null,
            // Read like a seat's: a suspended member may preview, and joins
            // into a seat that cannot write (OSO-1105).
            suspendedUntil: shell.suspendedUntil,
            postCardPush: null,
            callsEnabled: shell.callsEnabled,
            strangersRevoked: shell.strangersRevoked,
          }
        : {
            state: shell.state as ConversationState,
            preview: false,
            muted: shell.muted,
            mutedUntil: shell.mutedUntil,
            lastReadMessageId: shell.lastReadMessageId,
            // Never null here (the seat is joined), only typed so for the preview's sake.
            hasUnseenActivity: shell.hasUnseenActivity ?? false,
            stateChangedAt: shell.stateChangedAt,
            leftAt: shell.leftAt,
            addedBy: shell.addedById == null ? null : (people.get(shell.addedById) ?? null),
            suspendedUntil: shell.suspendedUntil,
            postCardPush: shell.postCardPush,
            callsEnabled: shell.callsEnabled,
            strangersRevoked: shell.strangersRevoked,
          },
      unreadCount: unread.get(shell.id) ?? 0,
      lastMessage: last
        ? {
            id: last.id,
            bodyHtml: openNullable(
              keys.get(shell.id),
              messageRef(last.id, shell.id, "body_html"),
              last.bodyHtml,
            ),
            actionCode: last.actionCode,
            createdAt: last.createdAt,
            // Null for a card: the row stores no author (OSO-1610).
            author:
              last.authorId == null
                ? null
                : {
                    id: last.authorId,
                    name: last.name,
                    avatarUploadId: last.avatarUploadId,
                    isBot: last.isBot ?? false,
                    nameVerified: last.nameVerified ?? false,
                  },
            attachmentKind: last.attachmentKind,
            postCard:
              last.postId != null
                ? {
                    ...(lastCards.get(last.postId) ?? { authorName: null, excerpt: "", eventTitle: null }),
                    sharedByName:
                      last.sharedById == null ? null : displayName({ id: last.sharedById, name: last.sharerName }),
                  }
                : null,
          }
        : null,
      lastReaction: newestReaction
        ? {
            emoji: newestReaction.emoji,
            createdAt: newestReaction.createdAt,
            reactor: {
              id: newestReaction.reactorId,
              name: newestReaction.name,
              avatarUploadId: newestReaction.avatarUploadId,
              isBot: newestReaction.isBot ?? false,
              nameVerified: newestReaction.nameVerified ?? false,
            },
            messageId: newestReaction.messageId,
            bodyHtml: openNullable(
              keys.get(shell.id),
              messageRef(newestReaction.messageId, shell.id, "body_html"),
              newestReaction.bodyHtml,
            ),
            attachmentKind: newestReaction.attachmentKind,
          }
        : null,
      sharedGroups: sharedGroups.get(shell.id) ?? [],
      senderContext: senderContexts.get(strangerSenders.get(shell.id) ?? 0) ?? null,
      callableOthers: callable.get(shell.id) ?? 0,
      activeCall: activeCalls.get(shell.id) ?? null,
    });
  }

  return ids.map((id) => byId.get(id)).filter((v): v is ConversationV1View => v != null);
}

/**
 * What an inbox line says about a post's card (OSO-1610), by post id. Read as
 * the viewer, so a post they may not read is absent (the card was not listed
 * as their last message either). The author's name is not read at all for an
 * anonymous post.
 */
async function lastPostCards(
  ctx: DataContext,
  postIds: number[],
): Promise<Map<number, Omit<NonNullable<LastMessageV1Row["postCard"]>, "sharedByName">>> {
  const out = new Map<number, Omit<NonNullable<LastMessageV1Row["postCard"]>, "sharedByName">>();
  if (postIds.length === 0) return out;
  const rows = await ctx.tx.execute<{
    id: string;
    body_raw: string | null;
    author_id: string | null;
    author_name: string | null;
    event_title: string | null;
    is_event: boolean;
  }>(sql`
    SELECT p.id::text AS id,
           CASE WHEN p.event_id IS NULL THEN p.body_raw END AS body_raw,
           CASE WHEN p.is_anonymous THEN NULL ELSE u.id::text END AS author_id,
           CASE WHEN p.is_anonymous THEN NULL ELSE u.name END AS author_name,
           (SELECT e.title FROM events e WHERE e.id = p.event_id AND e.deleted_at IS NULL) AS event_title,
           p.event_id IS NOT NULL AS is_event
      FROM posts p
      LEFT JOIN users u ON u.id = p.author_id
     WHERE p.id IN (${sql.join(postIds.map((id) => sql`${id}`), sql`, `)})`);
  for (const r of rows) {
    out.set(Number(r.id), {
      authorName:
        r.is_event || r.author_id == null
          ? null
          : displayName({ id: Number(r.author_id), name: r.author_name }),
      excerpt: postExcerpt(r.body_raw ?? "", POST_CARD_EXCERPT_LENGTH),
      // An event's card says the event's name; "" when the event is not the
      // viewer's to read, which leaves the bare "Ny begivenhed".
      eventTitle: r.is_event ? (r.event_title ?? "") : null,
    });
  }
  return out;
}

/** How much of a post the inbox line quotes; the line itself is cut to the inbox's length. */
const POST_CARD_EXCERPT_LENGTH = 100;

/** How many seats of a group's chat travel with it (see `conversationViewsV1`). */
export const GROUP_CHAT_ROSTER = 20;

/** A group chat's first `GROUP_CHAT_ROSTER` seats, plus the viewer's own, in seat order. */
async function groupChatSeatsV1(ctx: DataContext, ids: number[], viewer: number) {
  const rows = await ctx.tx.execute(sql`
    SELECT x.conversation_id, x.state, x.joined_at, x.id, x.name, x.avatar_upload_id, x.is_bot, x.name_verified
      FROM (
        SELECT cp.conversation_id, cp.state, cp.created_at AS joined_at,
               u.id, u.name, u.avatar_upload_id, u.is_bot, u.name_verified,
               row_number() OVER (PARTITION BY cp.conversation_id ORDER BY cp.created_at, u.id) AS n
          FROM conversation_participants cp
          JOIN users u ON u.id = cp.user_id
         WHERE cp.conversation_id IN ${sql`(${sql.join(ids.map((id) => sql`${id}`), sql`, `)})`}
           AND cp.state <> 'left'
      ) x
     WHERE x.n <= ${GROUP_CHAT_ROSTER} OR x.id = ${viewer}
     ORDER BY x.conversation_id, x.n`);
  return (rows as unknown as Record<string, unknown>[]).map((r) => ({
    conversationId: Number(r.conversation_id),
    state: r.state as string,
    joinedAt: new Date(r.joined_at as string),
    id: Number(r.id),
    name: (r.name as string | null) ?? null,
    avatarUploadId: r.avatar_upload_id == null ? null : Number(r.avatar_upload_id),
    isBot: Boolean(r.is_bot),
    nameVerified: Boolean(r.name_verified),
  }));
}

/** Every seat still taken in each group chat — its `participantCount`. */
async function groupChatSeatCountsV1(ctx: DataContext, ids: number[]): Promise<Map<number, number>> {
  const rows = await ctx.tx
    .select({ id: conversationParticipants.conversationId, n: sql<number>`count(*)::int` })
    .from(conversationParticipants)
    .where(and(inArray(conversationParticipants.conversationId, ids), ne(conversationParticipants.state, "left")))
    .groupBy(conversationParticipants.conversationId);
  return new Map(rows.map((r) => [r.id, r.n]));
}

export async function findConversationV1(
  ctx: DataContext,
  id: number,
  opts: { includeLeft?: boolean } = {},
): Promise<ConversationV1View | null> {
  const views = await conversationViewsV1(ctx, [id], opts);
  return views[0] ?? null;
}

/**
 * A GROUP'S CHAT AS AN ACTIVE MEMBER WITHOUT A SEAT SEES IT (drizzle/0193):
 * `findConversationV1`'s shape, with the synthetic seat `ViewerSeat.preview`
 * describes. `null` when the viewer may not preview it — not a group's chat,
 * not an active member — or holds a seat, which is read as the seat.
 *
 * `viewerId` must be the context's viewer: it is asserted rather than
 * trusted, since every predicate below binds `ctx.viewer.id`.
 */
export async function findGroupChatPreviewV1(
  ctx: DataContext,
  conversationId: number,
  viewerId: number,
): Promise<ConversationV1View | null> {
  if (ctx.viewer.id !== viewerId) return null;
  const views = await conversationViewsV1(ctx, [conversationId], { preview: true });
  return views[0] ?? null;
}

/**
 * MAY THE VIEWER PREVIEW THIS CONVERSATION? `conversationPreviewable`, as one
 * probe — what `requireSeatOrPreview` asks once it has found no seat.
 */
export async function canPreviewGroupChat(ctx: DataContext, conversationId: number): Promise<boolean> {
  const viewer = ctx.viewer.id;
  if (viewer == null) return false;
  const rows = await ctx.tx.execute(
    sql`SELECT 1 WHERE ${conversationPreviewable(sql`${conversationId}::bigint`, viewer)}`,
  );
  return [...rows].length > 0;
}

/**
 * SHARED GROUPS WITH TENURE, BATCHED across a page of conversations.
 *
 * The flat version this replaced took one user-id list and returned one flat
 * array, so serving an inbox page with it was one query per row on a
 * five-second poll.
 * This does the whole page in one query and re-groups in memory: the input is
 * the seat map the caller already built, so no extra roster read either.
 *
 * The membership rows come back for EVERY seated non-viewer across the page at
 * once; a group is attached to a conversation only if at least one of THAT
 * conversation's participants is in it, which is what keeps two unrelated
 * threads from borrowing each other's groups.
 */
async function sharedGroupsWithTenureForConversations(
  ctx: DataContext,
  seatsByConversation: Map<number, SeatView[]>,
): Promise<Map<number, TenuredGroup[]>> {
  const viewer = ctx.viewer.id;
  const out = new Map<number, TenuredGroup[]>();
  if (viewer == null || seatsByConversation.size === 0) return out;

  const everyone = new Set<number>();
  for (const seats of seatsByConversation.values()) {
    for (const seat of seats) if (seat.user.id !== viewer) everyone.add(seat.user.id);
  }
  if (everyone.size === 0) return out;

  const rows = await ctx.tx
    .select({
      groupId: groups.id,
      groupName: groups.name,
      userId: memberships.userId,
      name: users.name,
      avatarUploadId: users.avatarUploadId,
      nameVerified: users.nameVerified,
      joinedAt: memberships.joinedAt,
    })
    .from(memberships)
    .innerJoin(groups, eq(groups.id, memberships.groupId))
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(
      and(
        inArray(memberships.userId, [...everyone]),
        eq(memberships.status, "active"),
        isNull(groups.deletedAt),
        groupVisible(groups.id, viewer),
        sql`EXISTS (
          SELECT 1 FROM memberships mine
          WHERE mine.group_id = ${memberships.groupId}
            AND mine.user_id = ${viewer}
            AND mine.status = 'active'
        )`,
      ),
    )
    .orderBy(asc(groups.name));

  const byUser = new Map<number, typeof rows>();
  for (const row of rows) {
    const list = byUser.get(row.userId) ?? [];
    list.push(row);
    byUser.set(row.userId, list);
  }

  for (const [conversationId, seats] of seatsByConversation) {
    const perGroup = new Map<number, TenuredGroup>();
    for (const seat of seats) {
      if (seat.user.id === viewer) continue;
      for (const row of byUser.get(seat.user.id) ?? []) {
        const group = perGroup.get(row.groupId) ?? {
          id: row.groupId,
          name: row.groupName,
          members: [],
        };
        group.members.push({
          userId: row.userId,
          name: row.name,
          avatarUploadId: row.avatarUploadId,
          nameVerified: row.nameVerified,
          joinedAt: row.joinedAt,
        });
        perGroup.set(row.groupId, group);
      }
    }
    // Longest-standing member first, as the flat version does; a NULL
    // `joined_at` predates the column and sorts first.
    const list = [...perGroup.values()].sort((a, b) => a.name.localeCompare(b.name));
    for (const group of list) {
      group.members.sort(
        (a, b) => (a.joinedAt?.getTime() ?? 0) - (b.joinedAt?.getTime() ?? 0),
      );
    }
    out.set(conversationId, list);
  }

  return out;
}

/**
 * One message, resolved from its own id.
 *
 * The v1 reaction URLs are `/messages/{id}/reactions/{emoji}` and carry NO
 * conversation id (§2.10 #88 — cardinality is N, so the reaction is keyed by
 * emoji rather than being a toggle, and the conversation has no place left in
 * the path). Every existing lookup requires the conversation id to be supplied
 * by the caller — the two legacy lookups were `(conversationId, messageId)`
 * and `(conversationId, seq)`, and both went with `/theta/*`.
 *
 * So the conversation is resolved FROM the message, under
 * `conversationReadable` — the predicate that excludes a participant who has
 * LEFT. Both legacy lookups used the permissive `conversationVisible`, which
 * admits them; that was survivable there only because both call sites checked
 * the seat first, and quirk D11 records that relying on a caller's check is
 * exactly how the same omission on `/theta/media/:id` became a real leak.
 */
export interface MessageRef {
  id: number;
  conversationId: number;
  authorId: number | null;
  kind: "regular" | "system";
  deletedAt: Date | null;
  /**
   * NULL while a transcode holds the message back (OSO-490), and the row is
   * then its AUTHOR'S ALONE — the lookup below is gated on the seat, not on
   * `publishedSql`, so a caller that answers differently for a message it
   * found must consult this or it answers about a row the viewer cannot see.
   * `DELETE /messages/{id}` is the one that does (OSO-564).
   */
  publishedAt: Date | null;
}

export async function findMessageForViewer(
  ctx: DataContext,
  messageId: number,
): Promise<MessageRef | null> {
  const viewer = ctx.viewer.id;
  if (viewer == null) return null;
  const rows = await ctx.tx
    .select({
      id: messages.id,
      conversationId: messages.conversationId,
      authorId: messages.authorId,
      kind: messages.kind,
      deletedAt: messages.deletedAt,
      publishedAt: messages.publishedAt,
    })
    .from(messages)
    .where(
      and(
        eq(messages.id, messageId),
        conversationReadable(messages.conversationId, viewer),
      ),
    )
    .limit(1);
  const row = rows[0];
  return row ? { ...row, kind: row.kind as "regular" | "system" } : null;
}

/**
 * REWRITE ONE MESSAGE'S WORDS — OSO-607.
 *
 * `edited_at` is the marker the client renders "redigeret" from, and it is set
 * here and nowhere else. `updated_at` moves with it (the column's `$onUpdate`),
 * which is not incidental: `conversationMessagesFingerprint` takes
 * `max(updated_at)`, so the 1 Hz thread poll notices an edit and hands the new
 * body to everybody in the room without a second write or an invalidation.
 *
 * `seq`, `id` and `created_at` are NOT touched. They are the conversation's
 * ordering and its cursor fingerprint — an edited message must not move in the
 * thread, and it is not a new arrival.
 */
export async function updateMessageBody(
  ctx: DataContext,
  /**
   * The AAD names the conversation. The route has it from
   * `findMessageForViewer`, which resolved the message under
   * `conversationReadable` — so a stranger is a 404 before a key is asked for.
   */
  message: { id: number; conversationId: number },
  body: { bodyRaw: string; bodyHtml: string; bodyBlocks: Block[] },
): Promise<void> {
  const messageId = message.id;
  const key = await ensureConversationKey(ctx, message.conversationId);
  await ctx.tx
    .update(messages)
    .set({ ...sealMessageBody(key, messageId, message.conversationId, body), editedAt: new Date() })
    .where(and(eq(messages.id, messageId), isNull(messages.deletedAt)));
}

/**
 * Withdraw a message — the DM half of `softDeletePost` (OSO-564).
 *
 * SOFT, AND FOR THE SAME REASON A POST'S DELETE IS: the row is the
 * conversation's ordering. `seq` is unique per conversation and is what
 * `insertMessage` counts forward from, what the last-message subquery takes
 * `max()` of, and what the read marker compares against — a hard DELETE would
 * punch a hole in all three and hand the next message a `seq` some seat's
 * `last_read` already sits past. Every read already filters `deleted_at IS
 * NULL`; the thread's fingerprint already marks it (`count` filtered to live
 * rows, plus `max(deleted_at)` for the window where a deletion and an
 * insertion cancel out); the inbox's last-message subquery already promotes
 * the previous message on its own.
 *
 * NO `deleted_by_id`, WHICH THE POSTS TABLE DOES CARRY. That column answers
 * "was this the author or a moderator", and a conversation has neither
 * moderators nor staff with a way in: the route admits the author and nobody
 * else, so the answer would be constant.
 *
 * `conversations.last_message_at` IS DELIBERATELY NOT MOVED. It is the inbox's
 * sort key and its rendered stamp; recomputing it would drop the thread down
 * the inbox at the moment somebody withdrew a line from it, which reads as the
 * conversation itself having gone quiet. The excerpt beside it does change —
 * that is the subquery above — and `inboxFingerprint` already carries
 * `max_message_deleted_at` precisely because the row's content moves while its
 * timestamp does not.
 *
 * AND THE WORDS GO WITH IT — OSO-696. Body, attachments and the excerpt in
 * each recipient's notification, in this transaction; see
 * `app_scrub_deleted_message` (drizzle/0093), SECURITY DEFINER because those
 * notifications are the recipients' rows. It matches by `message_id`; the
 * excerpt it used to be handed is sealed now and matches nothing.
 */
export async function softDeleteMessage(
  ctx: DataContext,
  messageId: number,
): Promise<void> {
  const [deleted] = await ctx.tx
    .update(messages)
    .set({ deletedAt: new Date() })
    .where(and(eq(messages.id, messageId), isNull(messages.deletedAt)))
    .returning({ id: messages.id });
  if (!deleted) return;
  await ctx.tx.execute(sql`SELECT app_scrub_deleted_message(${messageId}::bigint)`);
}

/**
 * SET one reaction. IDEMPOTENT, and that is the whole reason it exists.
 *
 * The `/theta/*` surface had a `toggleReaction` here (deleted with its route
 * in cc6a7bf): it DELETEd the row and reported "removed" when it existed.
 * §2.10 #88 makes the v1 verb a `PUT` at a fixed address, and a PUT replayed
 * under a toggle REMOVES the reaction the caller asked for — a phone retrying
 * a request whose answer it never saw would silently undo it. That is a
 * correctness bug, not a style preference, which is why this is an INSERT …
 * ON CONFLICT DO NOTHING and never a delete.
 *
 * The emoji frequency is recorded on ADD ONLY, exactly as the toggle did:
 * re-asserting a reaction you already have is not a use of the emoji.
 */
export async function setMessageReaction(
  ctx: DataContext,
  messageId: number,
  userId: number,
  emoji: string,
  customEmojiUrl: string | null,
): Promise<{ added: boolean }> {
  const inserted = await ctx.tx
    .insert(messageReactions)
    .values({ messageId, userId, emoji, customEmojiUrl })
    .onConflictDoNothing({
      target: [messageReactions.messageId, messageReactions.userId, messageReactions.emoji],
    })
    .returning({ id: messageReactions.id });

  if (inserted.length === 0) return { added: false };

  // The inbox line (drizzle/0214): "Mette: ❤️ → …" until something newer.
  await ctx.tx
    .update(conversations)
    .set({ lastReactionId: inserted[0]!.id })
    .where(
      eq(
        conversations.id,
        sql`(SELECT ${messages.conversationId} FROM ${messages} WHERE ${messages.id} = ${messageId})`,
      ),
    );

  await ctx.tx
    .insert(userEmojiFrequencies)
    .values({ userId, emoji, customEmojiUrl, count: 1, lastUsedAt: new Date() })
    .onConflictDoUpdate({
      target: [userEmojiFrequencies.userId, userEmojiFrequencies.emoji],
      set: {
        count: sql`${userEmojiFrequencies.count} + 1`,
        lastUsedAt: new Date(),
        customEmojiUrl,
      },
    });

  return { added: true };
}

/** The other half of the split toggle. Succeeds when there is nothing to delete. */
export async function deleteMessageReaction(
  ctx: DataContext,
  messageId: number,
  userId: number,
  emoji: string,
): Promise<void> {
  const mine = and(
    eq(messageReactions.messageId, messageId),
    eq(messageReactions.userId, userId),
    eq(messageReactions.emoji, emoji),
  );
  // Cleared HERE rather than left to `ON DELETE SET NULL`: this write moves
  // `conversations.updated_at`, which is what tells the inbox fingerprint the
  // line changed back (drizzle/0214). The cascade moves nothing.
  await ctx.tx
    .update(conversations)
    .set({ lastReactionId: null })
    .where(
      inArray(
        conversations.lastReactionId,
        ctx.tx.select({ id: messageReactions.id }).from(messageReactions).where(mine),
      ),
    );
  await ctx.tx.delete(messageReactions).where(mine);
}

/**
 * DM attachments — read and, for the first time, written.
 *
 * The legacy thread reader returned ONLY media URLs, ONLY for `kind='image'`,
 * and dropped files, video and audio entirely. The v1 `Message` carries the same
 * `Attachment` rows a post does (§1.12) — one list, with renditions, filename,
 * content type, size and dimensions — so there is one attachment shape in the
 * contract rather than two.
 *
 * NOTHING IN THE SERVICE HAS EVER WRITTEN `message_attachments`: the rows exist
 * because the ETL loaded them, and the legacy send body accepts only
 * `{raw, reply_to_post_number}`. `insertMessageAttachments` is therefore a new
 * write path, and it is the one that has to carry the §1.11 ownership and
 * scope check — a DM attachment is the most sensitive upload class on the
 * platform.
 */
export interface MessageAttachmentRow {
  id: number;
  messageId: number;
  uploadId: number;
  position: number;
  kind: "image" | "video" | "audio" | "file";
  /** The upload's own state — see `AttachmentRow.status` in data/content.ts. */
  status: UploadStatus;
  /** Which pipeline serves the bytes (OSO-645) — see `AttachmentRow.host`. */
  host: UploadHost;
  url: string;
  filename: string;
  extension: string | null;
  contentType: string | null;
  filesize: number;
  width: number | null;
  height: number | null;
  /** See `AttachmentRow.durationSeconds` (OSO-1158). */
  durationSeconds: number | null;
  /** A sound clip's measured wave, 60 bars of 10–95 (`modules/uploads/audioWave.ts`); else `null`. */
  waveform: number[] | null;
  unplayable: boolean;
  /**
   * The picture's description (OSO-1339), OPENED: stored sealed on
   * `message_attachments.alt_text` (see `insertMessageAttachments`).
   */
  altText: string | null;
}

export async function messageAttachmentsFor(
  ctx: DataContext,
  messageIds: number[],
  /**
   * The conversation keys the caller opened these messages' text with
   * (`MessageRangePage.keys`), so the descriptions open without a second key
   * lookup. Absent: a caller that only counts the rows, and gets `altText: null`.
   */
  keys?: ReadonlyMap<number, Buffer>,
  /** A group chat's preview: see `MessageRangeOpts.preview`. */
  opts: { preview?: boolean } = {},
): Promise<Map<number, MessageAttachmentRow[]>> {
  const byMessage = new Map<number, MessageAttachmentRow[]>();
  const viewer = ctx.viewer.id;
  if (viewer == null || messageIds.length === 0) return byMessage;

  const rows = await ctx.tx
    .select({
      id: messageAttachments.id,
      messageId: messageAttachments.messageId,
      uploadId: messageAttachments.uploadId,
      position: messageAttachments.position,
      kind: messageAttachments.kind,
      status: uploads.status,
      host: uploads.host,
      url: uploads.url,
      filename: uploads.originalFilename,
      extension: uploads.extension,
      contentType: uploads.contentType,
      filesize: uploads.filesize,
      width: uploads.width,
      height: uploads.height,
      durationSeconds: uploads.durationSeconds,
      waveform: uploads.waveform,
      unplayable: sql<boolean>`(${uploads.waveMeasuredAt} IS NOT NULL AND ${uploads.waveform} IS NULL)`,
      sealedAltText: messageAttachments.altText,
      conversationId: messages.conversationId,
    })
    .from(messageAttachments)
    .innerJoin(uploads, eq(uploads.id, messageAttachments.uploadId))
    .innerJoin(messages, eq(messages.id, messageAttachments.messageId))
    .where(
      and(
        inArray(messageAttachments.messageId, messageIds),
        threadReadable(messages.conversationId, viewer, opts.preview),
        /**
         * OSO-490 §4, the same conjunct as `attachmentsFor`: a message that is
         * already delivered and later carries a non-ready attachment shows it
         * to its SENDER only. An edit cannot produce one here — a DM is not
         * editable — but a `failed` transcode on a message that published
         * because its OTHER video landed can, and the recipient must not be
         * handed a player with nothing behind it.
         */
        sql`(${uploads.status} = 'ready' OR ${messages.authorId} = ${viewer})`,
      ),
    )
    .orderBy(asc(messageAttachments.messageId), asc(messageAttachments.position));

  for (const { sealedAltText, conversationId, ...row } of rows) {
    // A description that will not open is no description: logged and counted
    // by `openText`, and the picture keeps today's bare name.
    const altText = keys
      ? openNullable(keys.get(conversationId), attachmentAltRef(row.messageId, row.uploadId, conversationId), sealedAltText, "") || null
      : null;
    const list = byMessage.get(row.messageId) ?? [];
    list.push({ ...row, altText } as MessageAttachmentRow);
    byMessage.set(row.messageId, list);
  }
  return byMessage;
}

/**
 * Attach uploads to a message that was just written.
 *
 * The caller has already verified ownership and scope (see
 * `findAttachableUploads`); this is the insert alone, in the order given,
 * because `message_attachments_message_id_position_key` makes position the
 * ordering contract.
 *
 * A PICTURE'S DESCRIPTION IS DM TEXT (OSO-1339), so it is sealed onto THIS
 * row with the key the body was just sealed with (`appendMessage` hands it
 * over): in plain text nowhere, and gone when the row goes.
 */
export interface NewMessageAttachment {
  uploadId: number;
  kind: "image" | "video" | "audio" | "file";
  /** The sender's description, shaped by the route (`resolveAttachments`): an image's only, trimmed, blank as `null`. */
  altText?: string | null | undefined;
}

async function insertMessageAttachments(
  ctx: DataContext,
  messageId: number,
  conversationId: number,
  bodyKey: Buffer | null,
  attachments: NewMessageAttachment[],
): Promise<void> {
  if (attachments.length === 0) return;
  const words = attachments.map((a) => a.altText ?? null);
  // A regular message's body always fetched the key; a fallback, never a second lookup in practice.
  const key = words.some((w) => w !== null) ? (bodyKey ?? (await ensureConversationKey(ctx, conversationId))) : null;
  await ctx.tx.insert(messageAttachments).values(
    attachments.map((a, position) => ({
      messageId,
      uploadId: a.uploadId,
      position,
      kind: a.kind,
      altText:
        key && words[position] != null
          ? sealText(key, attachmentAltRef(messageId, a.uploadId, conversationId), words[position])
          : null,
    })),
  );
}

/**
 * The uploads a sender claims to have attached — `uploads.user_id = viewer`,
 * the same rule `contentRepo.findUploads` applies for a post.
 *
 * The SCOPE is checked by the caller through `scopeAdmits`, because the scope
 * vocabulary lives in `src/modules/uploads/scope.ts` and the repository does
 * not import modules. What comes back carries `scopeType`/`scopeId` so that
 * check has something to run against.
 *
 * THE STATUS PREDICATE IS NEW AND IT TIGHTENS THIS PATH (OSO-490). There was
 * none at all: a DM could attach a `failed` upload, which a post never could,
 * so the two write paths disagreed about the same file. Both now admit
 * `processing` — that is the whole feature, the sender presses Send while the
 * video encodes — and both refuse `failed`, because a message carrying a file
 * we decided not to serve can never be published. See `contentRepo.findUploads`.
 */
export async function findAttachableUploads(
  ctx: DataContext,
  uploadIds: number[],
): Promise<
  {
    id: number;
    scopeType: string;
    scopeId: number | null;
    /** What the file IS, for `attachmentKindFor` — see `src/lib/mime.ts`. */
    extension: string | null;
    contentType: string | null;
  }[]
> {
  const viewer = ctx.viewer.id;
  if (viewer == null || uploadIds.length === 0) return [];
  return ctx.tx
    .select({
      id: uploads.id,
      scopeType: uploads.scopeType,
      scopeId: uploads.scopeId,
      extension: uploads.extension,
      contentType: uploads.contentType,
    })
    .from(uploads)
    .where(
      and(
        inArray(uploads.id, uploadIds),
        eq(uploads.userId, viewer),
        inArray(uploads.status, ["ready", "processing"]),
      ),
    );
}

/**
 * Real, live accounts BY ID — the v1 addressing (D8, ruling O-21).
 *
 * `deleted_at IS NULL` is the equivalent of the plugin's `User.real`. Its
 * handle pair, `findUsersByUsernames`, matched `username_lower` and was
 * deleted with the column (O-22) — so this is the only identity set there is,
 * and the picker and the composer both resolve against it rather than against
 * one set each.
 */
export async function findUsersByIds(
  ctx: DataContext,
  ids: number[],
): Promise<UserRef[]> {
  const unique = [...new Set(ids)].filter((id) => Number.isInteger(id) && id > 0);
  if (unique.length === 0) return [];
  return ctx.tx
    .select(userRefColumns)
    .from(users)
    .where(and(inArray(users.id, unique), isNull(users.deletedAt)));
}

/** One live account by id, in the shape the report paths speak. */
export async function findUserRefById(
  ctx: DataContext,
  id: number,
): Promise<UserRef | null> {
  const rows = await findUsersByIds(ctx, [id]);
  return rows[0] ?? null;
}

/**
 * Move the read marker forward, keyed by MESSAGE ID rather than by `seq`.
 *
 * The two invariants from `markRead` are preserved exactly, and they are the
 * reason this is not a one-line UPDATE:
 *
 *   - THE MARKER ONLY EVER MOVES FORWARD. A late `POST /read` from a screen
 *     the user scrolled up in must not un-read what they have since read.
 *   - IT NEVER POINTS PAST A MESSAGE THAT EXISTS. `throughMessageId` naming a
 *     deleted message, a message in another conversation, or a number no
 *     message ever had resolves to the newest real message at or before it.
 *
 * `seq` is what the comparison runs on — see the note at the top of this
 * section — and the id is what gets stored, because that is the column.
 *
 * It also marks the DM notifications read, and that is not a side errand.
 * OSO-444: "Jeg får e-mail notifikation om en DM jeg allerede har læst i
 * Appen." This function only moved the marker on `conversation_participants`,
 * so an hour later `runEmailJob` still saw the `directMessage` (1016) rows
 * unread and mailed — the argument is written out on `markDmNotificationsRead`.
 * The two read-states are written together, here, rather than left to a caller
 * to remember: reading a conversation IS reading its notifications.
 *
 * EVERY UNREAD DM NOTIFICATION FOR THE CONVERSATION, not a slice of them
 * matched against `throughMessageId`. Two reasons, and the second is the one
 * that decides it:
 *
 *  - A DM notification does not record WHICH message it is about, so there is
 *    nothing to compare a marker against. Timestamps look like an answer and
 *    are not: the notification is written after the message it is about, in a
 *    later transaction, so `notification.created_at <= message.created_at` is
 *    false for the very row it is meant to catch.
 *  - Nothing produces a partial marker. `ConversationThread.tsx` marks read
 *    through the NEWEST message it holds, every time the thread is visible —
 *    its own comment says the point is that "the delayed email was never
 *    cancelled" — so "read up to here, but not further" is a shape the product
 *    does not have. Building for it would be machinery with no caller, and the
 *    worst it could cost is one unsent mail about a conversation the recipient
 *    is sitting in.
 *
 * DELIBERATELY BEFORE THE "marker did not move" RETURN. Re-reading a
 * conversation is still reading it, and a `notifyParticipantsAdded` row — a
 * 1016 with no message of its own — arrives with nothing to move the marker
 * at all.
 *
 * ANSWERS WHETHER THE SEAT MOVED: the marker went forward, or the activity
 * signal came down. The app icon's badge-only push follows a read only then
 * (OSO-1442), not on every visible-thread re-read that changes nothing.
 */
export async function markReadThrough(
  ctx: DataContext,
  conversationId: number,
  userId: number,
  throughMessageId: number | null,
): Promise<boolean> {
  const viewer = ctx.viewer.id;
  if (viewer == null) return false;

  const target = await ctx.tx
    .select({ id: messages.id, seq: messages.seq })
    .from(messages)
    .where(
      and(
        eq(messages.conversationId, conversationId),
        isNull(messages.deletedAt),
        conversationReadable(messages.conversationId, viewer),
        ...(throughMessageId == null
          ? []
          : [sql`${messages.id} <= ${throughMessageId}`]),
      ),
    )
    .orderBy(desc(messages.seq))
    .limit(1);

  const chosen = target[0];
  /**
   * NO READABLE MESSAGE, NOTHING TO MARK. Unreachable today — a conversation
   * always has at least the message that created it, and nothing deletes
   * messages — but it short-circuits the notification update below as well as
   * the marker, so the day a delete-message path lands this becomes a way to
   * read a conversation whose notifications stay unread. Move the update above
   * this return then.
   */
  if (!chosen) return false;

  await markDmNotificationsRead(ctx, conversationId, userId);

  /**
   * AND THE INBOX SIGNAL COMES DOWN — OSO-549/550, and it is the same errand
   * as the two above rather than a third one: reading a conversation is
   * reading everything the conversation is showing you.
   *
   * IT CANNOT WAIT FOR THE MARKER TO MOVE. A reaction on a message you sent
   * writes no message at all, so `seq` is unchanged and the `chosen.seq <=
   * current.seq` return below fires on exactly the read that is meant to clear
   * it — which is why this sits above that return, next to the notification
   * update that is here for the same reason.
   *
   * Guarded on the flag being raised, so the ordinary case — `Conversation
   * Thread` marking read through the newest message it holds, every time the
   * thread is visible — writes nothing. An unconditional UPDATE here would bump
   * `updated_at` on every one of those calls, move `inboxFingerprint`'s
   * `max_seat_updated_at`, and stop the 5 s inbox poll ever answering 304.
   */
  const lowered = await ctx.tx
    .update(conversationParticipants)
    .set({ hasUnseenActivity: false })
    .where(
      and(
        eq(conversationParticipants.conversationId, conversationId),
        eq(conversationParticipants.userId, userId),
        eq(conversationParticipants.hasUnseenActivity, true),
      ),
    )
    .returning({ id: conversationParticipants.conversationId });

  const current = await ctx.tx
    .select({ seq: lastReadSeqSql() })
    .from(conversationParticipants)
    .where(
      and(
        eq(conversationParticipants.conversationId, conversationId),
        eq(conversationParticipants.userId, userId),
      ),
    )
    .limit(1);

  if (chosen.seq <= (current[0]?.seq ?? 0)) return lowered.length > 0;

  await ctx.tx
    .update(conversationParticipants)
    .set({ lastReadMessageId: chosen.id })
    .where(
      and(
        eq(conversationParticipants.conversationId, conversationId),
        eq(conversationParticipants.userId, userId),
      ),
    );
  return true;
}

/**
 * SEEING THE POST READS ITS CARD — OSO-1610.
 *
 * The viewer just saw these posts (the feed, the post page, a comment they
 * wrote). For each one's card in a chat the viewer sits in, the seat's read
 * marker moves forward TO THE CARD, and only when nothing unread from people
 * lies between the marker and the card: a person's message, or another card
 * that counts for the viewer (`countsAsMessage`). Otherwise the chat is left
 * as it is, because moving the marker would silently read those too. Never
 * backwards, and never past the card.
 *
 * In `seq` order and one card at a time, so two posts seen in one batch read
 * their two cards in turn: the first stops being "in the way" of the second.
 *
 * Answers whether any seat moved, for the badge.
 */
export async function readThroughPostCards(ctx: DataContext, postIds: number[]): Promise<boolean> {
  const viewer = ctx.viewer.id;
  if (viewer == null || postIds.length === 0) return false;

  const cards = await ctx.tx.execute<{ id: string; conversation_id: string; seq: number }>(sql`
    SELECT card.id::text AS id, card.conversation_id::text AS conversation_id, card.seq
      FROM messages card
      JOIN conversation_participants cp
        ON cp.conversation_id = card.conversation_id
       AND cp.user_id = ${viewer}
       AND cp.state IN ('pending', 'accepted')
     WHERE card.post_id IN (${sql.join([...new Set(postIds)].map((id) => sql`${id}`), sql`, `)})
       AND card.deleted_at IS NULL
     ORDER BY card.conversation_id, card.seq`);

  let moved = false;
  for (const card of cards) {
    const lastReadSeq = sql`COALESCE(
      (SELECT lr.seq FROM messages lr WHERE lr.id = cp.last_read_message_id), 0)`;
    const rows = await ctx.tx.execute(sql`
      UPDATE conversation_participants cp
         SET last_read_message_id = ${card.id}::bigint, updated_at = now()
       WHERE cp.conversation_id = ${card.conversation_id}::bigint
         AND cp.user_id = ${viewer}
         AND ${card.seq} > ${lastReadSeq}
         AND NOT EXISTS (
               SELECT 1 FROM messages m
                WHERE m.conversation_id = cp.conversation_id
                  AND m.seq > ${lastReadSeq}
                  AND m.seq < ${card.seq}
                  AND ${countsAsMessage("m", viewer)}
                  AND m.deleted_at IS NULL
                  AND m.published_at IS NOT NULL
                  AND m.author_id IS DISTINCT FROM ${viewer})
      RETURNING cp.id`);
    if ([...rows].length > 0) moved = true;
  }
  return moved;
}

/**
 * Put the marker back — OSO-520, the one thing `markReadThrough` refuses to
 * do.
 *
 * "Is it possible to mark a message (DM) as unread?" No, because reading a
 * thread is reading it: `ConversationThread.tsx` marks read through the newest
 * message it holds every time the thread is visible, and the marker above only
 * ever moves FORWARD. Opening a conversation to check who it was from spends
 * it.
 *
 * BY DEFAULT THE UNIT IS THE CONVERSATION: the inbox is a list of threads and
 * that is what a member points at, and `unreadCount` is per thread.
 *
 * WHAT IT MOVES THE MARKER TO: the message immediately before the newest
 * regular message somebody else wrote. That message and everything after it
 * are unread again, which is normally exactly one — the answer a mail client
 * gives, and the only one that does not require remembering a count from
 * before the thread was read. Restoring "however many were unread last time"
 * would mean storing it, and nobody asked to be shown five again.
 *
 * NOT FORWARD-ONLY, AND THAT IS WHY IT IS A SEPARATE FUNCTION rather than a
 * flag on `markReadThrough`. Every invariant in that function's header exists
 * to stop a late poll from un-reading something; this is a deliberate act by
 * the person whose marker it is, and the two must not share a code path where
 * a caller could reach this one by accident.
 *
 * IT DELIBERATELY LEAVES THE ACTIVITY SIGNAL DOWN, TOO (OSO-549/550). The
 * member is saying "remind me about this conversation", and the reminder they
 * asked for is the unread count coming back. Re-raising a dot about a rename
 * they have already read would tell them something happened that has not
 * happened again.
 *
 * IT DELIBERATELY LEAVES THE DM NOTIFICATIONS READ. `markReadThrough` marks
 * them read as part of reading the thread (OSO-444: the delayed e-mail about a
 * conversation already read in the app). Un-reading them here would re-arm
 * that e-mail for a conversation the member has, in fact, read — they are
 * saying "remind me", not "I never saw this", and the inbox is the reminder.
 *
 * "UNREAD FROM HERE" (OSO-1135): `fromMessageId` names the message to start
 * from instead of the newest one. It has to pass the same filter, so a system
 * line that does not count as a message, a deleted or undelivered message, the viewer's own, or one from
 * another conversation matches nothing and the answer is `false`: the route
 * refuses rather than quietly un-reading something else. Still no sticky
 * flag; the app leaves the thread as it marks it, so the thread's own
 * mark-read does not take it straight back.
 *
 * A THREAD NOBODY ELSE HAS WRITTEN A REGULAR MESSAGE IN has no message to
 * make unread, so the marker is left alone and the count stays zero — but the
 * member still asked to be reminded (Thea, 2026-10-08: "they should be able
 * to — just like noti page"), so it raises the seat's activity signal
 * instead: the row reads unread, the badge counts it, and reading the thread
 * (`markReadThrough`) lowers it again, exactly as for a rename.
 */
export async function markConversationUnread(
  ctx: DataContext,
  conversationId: number,
  userId: number,
  fromMessageId: number | null = null,
): Promise<boolean> {
  const viewer = ctx.viewer.id;
  if (viewer == null) return false;

  const newestFromOthers = await ctx.tx
    .select({ seq: messages.seq })
    .from(messages)
    .where(
      and(
        eq(messages.conversationId, conversationId),
        countsAsMessage("messages", viewer),
        isNull(messages.deletedAt),
        // THE SAME ROWS `unreadRows` COUNTS (OSO-490 §4), or this writes a
        // marker that leaves the badge at zero: the newest other-author
        // message may be one that is still transcoding, and that one is not
        // unread for anybody. The predecessor below is then computed from a
        // message the reader has, so "mark as unread" really does show one.
        // Bare `IS NOT NULL` for the same reason as there — the viewer's own
        // messages are already excluded one line down.
        sql`${messages.publishedAt} IS NOT NULL`,
        // `IS DISTINCT FROM`, as there: an imported message with no mapped
        // author (OSO-1016) is NULL, counts as unread, and `<>` would drop it.
        sql`${messages.authorId} IS DISTINCT FROM ${viewer}`,
        conversationReadable(messages.conversationId, viewer),
        fromMessageId == null ? undefined : eq(messages.id, fromMessageId),
      ),
    )
    .orderBy(desc(messages.seq))
    .limit(1);

  const target = newestFromOthers[0];
  if (!target) {
    if (fromMessageId != null) return false;
    await ctx.tx
      .update(conversationParticipants)
      .set({ hasUnseenActivity: true })
      .where(
        and(
          eq(conversationParticipants.conversationId, conversationId),
          eq(conversationParticipants.userId, userId),
        ),
      );
    return true;
  }

  /**
   * The predecessor by `seq`, INCLUDING system lines and the viewer's own
   * messages — `seq` is the thread's own ordering and the marker is a position
   * in it, not a count of anything. `null` when the target is the first
   * message in the thread, which is the honest "nothing has been read here".
   */
  const predecessor = await ctx.tx
    .select({ id: messages.id })
    .from(messages)
    .where(
      and(
        eq(messages.conversationId, conversationId),
        isNull(messages.deletedAt),
        sql`${messages.seq} < ${target.seq}`,
        conversationReadable(messages.conversationId, viewer),
      ),
    )
    .orderBy(desc(messages.seq))
    .limit(1);

  await ctx.tx
    .update(conversationParticipants)
    .set({ lastReadMessageId: predecessor[0]?.id ?? null })
    .where(
      and(
        eq(conversationParticipants.conversationId, conversationId),
        eq(conversationParticipants.userId, userId),
      ),
    );
  return true;
}

/**
 * The unread count for ONE conversation.
 *
 * `POST /conversations/{id}/read` answers `{unreadCount}` and nothing else
 * (§2.10 #90). Reaching that integer through a whole conversation view — as
 * the legacy route did — assembles the seats, the last message, the creators
 * and the shared groups to read one number, on the endpoint the thread view
 * fires most often.
 */
export async function unreadCountFor(
  ctx: DataContext,
  conversationId: number,
): Promise<number> {
  const rows = await unreadRows(ctx, [conversationId]);
  return rows.get(conversationId) ?? 0;
}

/**
 * The group's spam queue, keyset-paged.
 *
 * The legacy queue was offset-paged and answered `meta.pending_total`. §1.3
 * forbids a total on a collection and the count already has a home —
 * `GroupSchema.pendingCounts.spamReports`, projected by `groupsRepo`'s column
 * set with the same `reported_user_id <> viewer` rule — so nothing was lost by
 * dropping it here.
 *
 * `reported_user_id <> viewer` and `reportGroupGate` are carried over
 * UNCHANGED. The first is not a nicety: a report may only be filed into a
 * group the reporter and the reported user SHARE, so the reported user very
 * often holds the exact role that reads this queue, and would otherwise see
 * the reporter's identity and free-text reason and be able to dismiss their
 * own case.
 *
 * `created_at` IS SELECTED `::text` for the cursor bound — microseconds, not
 * milliseconds; see `timestampKey`.
 */
export interface ReportsPage {
  rows: ReportRow[];
  hasMore: boolean;
  last: CursorPosition | null;
}

export async function listReportsPage(
  ctx: DataContext,
  groupId: number | null,
  status: "pending" | "handled" | "dismissed" | "all",
  opts: { limit: number; after: CursorPosition | null },
): Promise<ReportsPage> {
  const viewer = ctx.viewer.id;
  if (viewer == null) return { rows: [], hasMore: false, last: null };

  const conditions = [
    reportQueue(groupId),
    notAboutViewer(viewer),
    reportGroupGate(ctx),
  ];
  if (status !== "all") conditions.push(eq(dmReports.status, status));
  if (opts.after) {
    conditions.push(
      sql`(
        ${dmReports.createdAt} < ${opts.after.key}::timestamptz
        OR (${dmReports.createdAt} = ${opts.after.key}::timestamptz
            AND ${dmReports.id} < ${opts.after.id})
      )`,
    );
  }

  const rows = await ctx.tx
    .select({ ...reportColumns, sortKey: sql<string>`${dmReports.createdAt}::text`.as("sort_key") })
    .from(dmReports)
    .where(and(...conditions))
    .orderBy(desc(dmReports.createdAt), desc(dmReports.id))
    .limit(opts.limit + 1);

  const hasMore = rows.length > opts.limit;
  const page = hasMore ? rows.slice(0, opts.limit) : rows;
  const tail = page[page.length - 1];

  return {
    rows: await openReportSnapshots(
      ctx,
      page.map(({ sortKey: _sortKey, ...rest }) => rest as ReportRow),
    ),
    hasMore,
    last:
      tail === undefined
        ? null
        : { unpinned: false, key: timestampKey(tail.sortKey), id: tail.id },
  };
}

/**
 * The two per-action caps (quirk D6, D19).
 *
 * 30 conversations a day and 10 reports a day were the old system's only real
 * abuse controls and the port replaced them with NOTHING until these two
 * counts. `src/http/rate-limit.ts` says in its own header that a per-action
 * limit "is a domain rule about a specific write and belongs next to that
 * write".
 *
 * Two counts over columns that are already indexed. No new table, no store, no
 * process state — which also means they are correct behind two web processes,
 * unlike the shared in-memory limiter.
 */
/**
 * COUNTED UNDER RLS, AND THAT IS CORRECT HERE. `conversations_select` is
 * `app_is_participant(id)`, which has NO `state <> 'left'` clause — the seat
 * survives leaving — so a spammer cannot shrink their own count by leaving
 * every thread they minted. It would be wrong if the policy filtered left
 * seats, which is why the dependency is written down rather than assumed.
 */
export async function countConversationsCreatedSince(
  ctx: DataContext,
  creatorId: number,
  since: Date,
): Promise<number> {
  const rows = await ctx.tx
    .select({ total: sql<number>`count(*)::int`.as("total") })
    .from(conversations)
    .where(
      and(
        eq(conversations.createdById, creatorId),
        gte(conversations.createdAt, since),
      ),
    );
  return rows[0]?.total ?? 0;
}

/** The oldest conversation still inside the window, so `Retry-After` is honest. */
export async function oldestConversationCreatedSince(
  ctx: DataContext,
  creatorId: number,
  since: Date,
): Promise<Date | null> {
  const rows = await ctx.tx
    .select({ createdAt: conversations.createdAt })
    .from(conversations)
    .where(
      and(
        eq(conversations.createdById, creatorId),
        gte(conversations.createdAt, since),
      ),
    )
    .orderBy(asc(conversations.createdAt))
    .limit(1);
  return rows[0]?.createdAt ?? null;
}

export async function countReportsCreatedSince(
  ctx: DataContext,
  reporterId: number,
  since: Date,
): Promise<number> {
  const rows = await ctx.tx
    .select({ total: sql<number>`count(*)::int`.as("total") })
    .from(dmReports)
    .where(
      and(
        eq(dmReports.reportedById, reporterId),
        gte(dmReports.createdAt, since),
      ),
    );
  return rows[0]?.total ?? 0;
}

export async function oldestReportCreatedSince(
  ctx: DataContext,
  reporterId: number,
  since: Date,
): Promise<Date | null> {
  const rows = await ctx.tx
    .select({ createdAt: dmReports.createdAt })
    .from(dmReports)
    .where(
      and(
        eq(dmReports.reportedById, reporterId),
        gte(dmReports.createdAt, since),
      ),
    )
    .orderBy(asc(dmReports.createdAt))
    .limit(1);
  return rows[0]?.createdAt ?? null;
}
