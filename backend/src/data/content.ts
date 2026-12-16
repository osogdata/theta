import { and, asc, eq, inArray, isNotNull, isNull, or, sql, type SQL, type SQLWrapper } from "drizzle-orm";
import { followableGroup } from "../db/follow-rule.ts";
import { alias, type PgColumn } from "drizzle-orm/pg-core";
import {
  bookmarks,
  broadcasts,
  groups,
  moderationFlags,
  moderationWords,
  pollOptions,
  pollVotes,
  polls,
  postAttachments,
  postMentions,
  posts,
  reactions,
  thetaNewsPosts,
  uploads,
  users,
} from "../db/schema/index.ts";
import { THETA_NEWS_GROUP_NAME } from "../modules/theta-news/names.ts";
import { discussionEventSql } from "../db/discussion-event.ts";
import {
  groupListed,
  groupVisible,
  heldPostVisible,
  heldPostVisibleSql,
  postContainerVisible,
  postReadable,
  publicPost,
  publishedRow,
  publishedSql,
  thetaNewsReadable,
  type SqlAlias,
  type ViewerId,
} from "../db/visibility.ts";
import { timestampKey, type CursorPosition } from "../http/cursor.ts";
/**
 * The upload-scope predicate. A PURE function — it reads no table — which is
 * why the data layer may call it without the "src/data is the chokepoint"
 * rule pointing the other way: the rule is about who may reach the database,
 * and this reaches nothing. One statement of "may this file go there".
 */
import { scopeAdmits } from "../modules/uploads/scope.ts";
import { pollIsClosed } from "../modules/reactions/polls.ts";
import type { UploadHost, UploadScope, UploadStatus } from "./uploads.ts";
import type { PageParams } from "../http/pagination.ts";
import type { Block } from "../lib/body-blocks.ts";
import { matchModerationWords } from "../lib/moderation-words.ts";
import { escapeLike } from "../modules/discovery/tsquery.ts";
import type { DataContext } from "./context.ts";
import { byAnonymousRootAuthorSql, rootPostIdSql } from "./thread.ts";

/** `hidden_reason` of a post held by approval mode: written by every insert, matched by the flag queue. */
export const HELD_REASON = "Afventer godkendelse";
/** `hidden_reason` of a post a queue verdict hid without citing a rule (drizzle/0185). */
export const QUEUE_HIDE_REASON = "Skjult efter en anmeldelse";

/**
 * CONTENT — the feed, posts and comments.
 *
 * The biggest read surface in the product, and the one the new data model
 * changes most. Three things are structurally different from the plugin and
 * are the reason this file is shorter than the Ruby it replaces:
 *
 *  1. THERE IS NO `topics` TABLE. A "feed item" is a top-level post
 *     (`parent_id IS NULL`); a comment is a post with a parent; a reply to a
 *     comment is a post whose parent has a parent. `posts.id` therefore plays
 *     the part the old contract called `topic_id`, `first_post_id` AND
 *     `post_number` all at once — see the mapping note on `CommentRow`.
 *
 *  2. ATTACHMENTS ARE ROWS. `post_attachments` joined to `uploads` produces
 *     `image_urls` directly. The feed serializer's seven regexes over cooked
 *     HTML are gone, and so is the frontend's need to split markdown.
 *
 *  3. `is_anonymous` IS A COLUMN. Author masking is decided from the row, not
 *     from an HTML comment smuggled into the body plus a side table that only
 *     ever held an id.
 *
 * Visibility: every read below applies a predicate from `src/db/visibility.ts`
 * — `groupVisible` for anything scoped to a group, `postVisible` for a post
 * whose container might be a conversation. Row-level security enforces the
 * same rule underneath.
 *
 * RLS is not free, and that is why the feed queries look the way they do.
 * The policy on `posts` calls `app_can_see_group_content()`, and the one on
 * `reactions` calls `app_can_see_post()`. Both are SECURITY DEFINER — which is
 * what stops a policy on `groups` from recursing into `groups`, and is also
 * what makes them impossible to inline into a plan. Every row a query READS
 * costs a real executor invocation: 38µs and 82µs respectively, measured on
 * this host. A plan that reads 300k rows to return 20 therefore spends eleven
 * seconds inside the policy however fast its sort is.
 *
 * So the rule for every query in this file is not "use an index" but ROWS READ
 * MUST BE PROPORTIONAL TO ROWS RETURNED — a `LIMIT n` index scan per group the
 * viewer belongs to, never a scan of a group's history and never a scan of the
 * corpus. `tools/feed-bench/` measures that against synthetic 300k- and
 * 1M-post corpora, and `test/feed-plan.test.ts` fails the build if the rows a
 * feed page reads start growing with the database. Both exist because this
 * file previously carried a comment asserting a query was index-backed when
 * its plan was a sequential scan; performance claims here are measured or they
 * are not made.
 */

/* rows */

export type FeedSort = "newest" | "recent_comments" | "popular";

export interface FeedPostRow {
  id: number;
  groupId: number;
  groupName: string;
  allowAnonymousPosts: boolean;
  title: string | null;
  bodyHtml: string;
  /** OSO-777; `null` until written or backfilled. */
  bodyBlocks: Block[] | null;
  /**
   * THE LINK THE AUTHOR CLOSED THE PREVIEW CARD FOR (OSO-568), or `null`.
   *
   * On the row rather than looked up beside it for the same reason `hiddenAt`
   * and `publishedAt` are: the card is DERIVED from the body at render time,
   * so the author's decision has to arrive with the body it is about.
   */
  dismissedLinkPreviewUrl: string | null;
  createdAt: Date;
  bumpedAt: Date;
  editedAt: Date | null;
  /** The row's own instant: `createdAt`. */
  feedAt: Date;
  replyCount: number;
  pinnedAt: Date | null;
  /**
   * OSO-931 — the post is readable by anyone with its link RIGHT NOW: its
   * author made it public, its group still allows that, and the group is not
   * public already (where the flag would say nothing). The badge and
   * `can.makePrivate` read this, not the raw column.
   */
  isPublic: boolean;
  /**
   * OSO-931 — the author COULD make this post public: a top-level post in a
   * private or Skjult group that allows it. `can.makePublic`'s group half.
   */
  mayBePublic: boolean;
  /**
   * OSO-931 — the RAW `posts.is_public`. Differs from `isPublic` while the
   * group has the feature off or is public itself; the flag would revive the
   * moment that changed back, so `can.makePrivate` reads this one (review M1).
   */
  isPublicStored: boolean;
  isAnonymous: boolean;
  /**
   * NON-NULL WHEN THE ROW IS HELD FOR REVIEW, and it is on the FEED row even
   * though a feed has none, because two card assemblies exist precisely to
   * render one: the moderation queue and the post detail. Both used to patch
   * `can` after the fact from a `hiddenAt` they held privately, and neither
   * patched the POLLS the card had already serialized — so a held post's
   * ballot advertised `can.vote: true` over a 404. The fact travels with the
   * row now (`PostCardExtras.isHidden`), so nothing downstream has to know to
   * correct it.
   */
  hiddenAt: Date | null;
  /**
   * NULL WHILE THE POST WAITS ON A VIDEO TRANSCODE (OSO-490 §4), and then the
   * row can only be its author's — `hydrateFeed` admits an unpublished row to
   * nobody else. It travels ON the row for the same reason `hiddenAt` does:
   * the card renders it muted with a placeholder, and a downstream assembly
   * that had to re-derive the fact is a second definition of it.
   */
  publishedAt: Date | null;
  authorId: number | null;
  authorName: string | null;
  authorAvatarUploadId: number | null;
  authorIsBot: boolean | null;
  authorNameVerified: boolean | null;
  authorIsOrganisation?: boolean | null;
  broadcastId: number | null;
  broadcastParentId: number | null;
  broadcastParentName: string | null;
  /**
   * OSO-1209: the event this post is the feed card of (`posts.event_id`).
   * Optional because only `hydrateFeed` selects it — the card readers; a row
   * from any other reader is never a card.
   */
  eventId?: number | null;
  /**
   * OSO-1643: the event whose discussion this post is in, and whether it is
   * a groupless one; `null` (or absent, from a reader that never serves an
   * event post) for a post in a group. See `discussionEventSql`.
   */
  discussionEvent?: { id: number; groupless: boolean } | null;
  /**
   * OSO-2326: the row is in the "Nyheder fra Theta" system group — a Nyt post
   * or a comment under one. Optional because only `hydrateFeed` selects it.
   */
  inThetaNews?: boolean;
  /** OSO-2326: a Nyt post's own facts (`theta_news_posts`); null on every other row. */
  thetaNews?: ThetaNewsRowFacts | null;
  viewerRole: "member" | "moderator" | "admin" | null;
  viewerBookmarked: boolean;
  /** "Gem opslag": `bookmarkableSql` for this viewer, i.e. `can.bookmark`. */
  viewerMayBookmark: boolean;
  /** OSO-1640: the viewer switched this post's notifications off (`post_mutes`). */
  viewerMutedNotifications: boolean;
  /**
   * THE VIEWER'S HIGH-WATER MARK ON THIS THREAD (OSO-622), or `null`.
   *
   * On the row like `viewerRole`/`viewerBookmarked` because the card is
   * viewer-addressed. `null` means "no post_reads row" — everything seen,
   * render quiet — and is also every logged-out viewer's value. The CLIENT
   * derives per-comment newness (`createdAt > this`) and snapshots the value
   * once per pageview, so a mark advancing server-side mid-view can never
   * un-highlight; the server's only other reader is the unread COUNT
   * computed in `commentPreviewsFor`'s whole-thread pass.
   */
  viewerLastSeenAt: Date | null;
}

/** OSO-2326: what `theta_news_posts` holds for a Nyt post. */
export interface ThetaNewsRowFacts {
  headline: string;
  publishAt: Date;
  commentsClosed: boolean;
}

/**
 * A comment.
 *
 * `post_number` AND `reply_to_post_number` ARE POST IDS in the new model.
 * There is no `posts.post_number` any more — it was an ordinal inside a topic,
 * and there are no topics. The frontend uses `post_number` for exactly three
 * things (`CommentThread.tsx` builds its nesting map from it, `CommentItem`
 * anchors `#kommentar-N` on it, and `/comments/:post_number/replies` looks a
 * parent up by it), all of which want a stable per-comment identifier and none
 * of which want an ordinal. The post's own id is that identifier, it is unique,
 * and it sorts in creation order — so the mapping is the identity and nothing
 * has to be renumbered when a comment is deleted.
 */
export interface CommentRow {
  id: number;
  parentId: number | null;
  groupId: number;
  bodyHtml: string;
  /** The link this commenter closed the preview card for (OSO-568), or `null`. */
  dismissedLinkPreviewUrl: string | null;
  createdAt: Date;
  isAnonymous: boolean;
  replyCount: number;
  /**
   * Null while the comment waits on a video transcode (OSO-490 §4), on the
   * row for the reason `FeedPostRow.publishedAt` gives: `hydrateComments`
   * admits such a row to its author and to nobody else.
   */
  publishedAt: Date | null;
  authorId: number | null;
  authorName: string | null;
  authorAvatarUploadId: number | null;
  authorIsBot: boolean | null;
  authorNameVerified: boolean | null;
  authorIsOrganisation?: boolean | null;
}

export interface AttachmentRow {
  id: number;
  postId: number;
  uploadId: number;
  position: number;
  kind: "image" | "video" | "audio" | "file";
  /**
   * THE UPLOAD's STATE, not the post's (OSO-490 §4). `processing` and `failed`
   * reach only the author — see `attachmentsFor` — and the serializer nulls
   * every media URL for them, because there are no bytes behind one yet or
   * ever. The client draws a placeholder off this rather than off a 404.
   */
  status: UploadStatus;
  /** Which pipeline serves the bytes (OSO-645). A `bunny` video is delivered
   *  by `routes/v1/bunny-media.ts` instead of the variant route. */
  host: UploadHost;
  url: string;
  filename: string;
  extension: string | null;
  contentType: string | null;
  filesize: number;
  width: number | null;
  height: number | null;
  /** A ready video's length in whole seconds (OSO-1158); else `null`. */
  durationSeconds: number | null;
  /** A sound clip's measured wave, 60 bars of 10–95 (`modules/uploads/audioWave.ts`); else `null`. */
  waveform: number[] | null;
  /** Measured and found unreadable: a sound clip's `unplayable`. */
  unplayable: boolean;
  /** The uploader's description of the picture (OSO-1339); else `null`. */
  altText: string | null;
}

export interface ReactionCountRow {
  postId: number;
  emoji: string;
  count: number;
  url: string | null;
  mine: boolean;
}

export interface PollRow {
  /**
   * The poll's own row id.
   *
   * On the wire because `PUT /posts/{id}/polls/{pollId}/vote` ADDRESSES a poll
   * by it (§2.6 #56). The legacy contract addressed a poll by
   * `(post_id, poll_name)`, which is why this was not selected before — and
   * why the vote route could not exist without it. The option `digest` stays
   * the public id of an OPTION; only the poll itself is id-addressed.
   */
  id: number;
  postId: number;
  name: string;
  type: string;
  status: string;
  results: string;
  votersVisible: boolean;
  chartType: string;
  min: number | null;
  max: number | null;
  /** With `status`, the whole of "is it closed" — see `pollIsClosed`. */
  closeAt: Date | null;
  /**
   * Distinct voters. The TRUE total — read it through `resultsVisible`: the
   * serializer withholds it (and every option's `votes`) when that is false,
   * because a count is a result (OSO-462).
   */
  voters: number;
  /**
   * MAY THIS VIEWER SEE THE RESULT — `pollResultsVisibleTo`, decided where
   * the row is built so a serializer cannot forget it (OSO-462). Unlike the
   * voter stack this is a flag rather than the rows being left unread,
   * because the vote endpoint and the card both need the numbers to be the
   * same object either way; only what goes ON THE WIRE is withheld.
   */
  resultsVisible: boolean;
  options: {
    id: string;
    html: string;
    votes: number;
    /**
     * WHO VOTED FOR THIS OPTION — the avatar stack, and only on a poll that
     * says its voters are visible (OSO-447).
     *
     * A BOUNDED, FROZEN ARRAY (D9), like `Event.goingAvatars` and for the same
     * reason: it is a facepile, not a collection. `votes` above is the true
     * total, so a client renders "+N" from the two numbers rather than paging.
     * Empty on an anonymous poll — the rule is applied where the rows are
     * read, so a serializer cannot forget it.
     */
    voters: PollVoterRow[];
  }[];
  currentUserVotes: string[];
}

/** One person in an option's avatar stack. Shaped for `userSummary()`. */
export interface PollVoterRow {
  userId: number;
  name: string | null;
  avatarUploadId: number | null;
  nameVerified: boolean;
}

export interface AffiliationRow {
  userId: number;
  groupId: number;
  parentGroupId: number;
  parentName: string;
}

/** Everything a write path needs to decide whether it may act on a post. */
export interface PostForWrite {
  id: number;
  parentId: number | null;
  /** OSO-1209: non-null on an event's feed card, which no write may touch. */
  eventId: number | null;
  rootId: number;
  groupId: number;
  containerType: "group" | "event";
  containerId: number;
  authorId: number | null;
  bodyRaw: string;
  /** For ONE read: `htmlMentionsEveryone` — was `@[alle]` authorized here (OSO-681)? */
  bodyHtml: string;
  /**
   * NULL while a transcode still defers the publish (OSO-490). The `@[alle]`
   * edit carry-over keys on it: an authorized chip survives edits only on a
   * PUBLISHED post, whose fan-out already ran — on an unpublished one the
   * deferred `publishPost` would fan the EDITED text out, so the edit must
   * re-earn the authorization instead of inheriting it.
   */
  publishedAt: Date | null;
  isAnonymous: boolean;
  createdAt: Date;
  deletedAt: Date | null;
  hiddenAt: Date | null;
  /** OSO-1595: a hide by Theta's staff, which the group's moderators no longer read. */
  staffHiddenAt: Date | null;
  /** OSO-876 — read by the pin routes and by the flag route's `can` block. */
  pinnedAt: Date | null;
  /** OSO-931 — the raw column; the toggle routes' 409s read it. */
  isPublic: boolean;
  /** OSO-931 — see `FeedPostRow.mayBePublic`. */
  mayBePublic: boolean;
  allowAnonymousPosts: boolean;
  moderationMode: "flag_mode" | "approval_mode";
  viewerRole: "member" | "moderator" | "admin" | null;
  viewerStatus: "active" | "pending" | "banned" | "invited" | "expelled" | null;
  /** The viewer admins this group's PARENT group (Theta::GroupAccess). */
  viewerParentAdmin: boolean;
  /** OSO-2326: a "Nyheder fra Theta" post or a comment under one. */
  inThetaNews: boolean;
  /** OSO-2326 (D5): its Nyt root's comments are closed. False outside one. */
  thetaNewsCommentsClosed: boolean;
}

/* helpers */

/** postgres-js hands `bigint` back as a string on a raw `execute`. */
function num(value: unknown): number {
  return typeof value === "number" ? value : Number(value);
}

/**
 * A group's parent, joined a second time. `alias()` rather than raw SQL so the
 * column references stay type-checked and drizzle emits the alias itself.
 */
const parentGroups = alias(groups, "parent_group");

/**
 * OSO-931: the row is a top-level post in a private or Skjult group whose
 * admins allow public posts — where `posts.is_public` means something. Over
 * the `posts`/`groups` pair both single-post readers below join.
 *
 * Never in a members-only sub-group (OSO-1452, P9): it is for its parent's
 * members, so a post there is not made public (`publicPost` agrees).
 */
const mayBePublicSql = sql<boolean>`(${posts.parentId} IS NULL
  AND ${posts.containerType} = 'group'
  AND ${groups.allowPublicPosts}
  AND ${groups.privacyLevel} <> 'public_group'
  AND (${groups.parentId} IS NULL OR ${groups.audience} = 'open'))`;

/** The columns a feed item and a comment both hydrate from. */
const authorColumns = {
  authorId: posts.authorId,
  authorName: users.name,
  authorAvatarUploadId: users.avatarUploadId,
  authorIsBot: users.isBot,
  authorNameVerified: users.nameVerified,
  authorIsOrganisation: users.isOrganisation,
};

/**
 * A feed item is ALWAYS a top-level, undeleted group post — and hidden only if
 * the viewer is its author or moderates its group (OSO-582).
 *
 * Deliberately NOT "any post": event discussion posts hang off an event and
 * are read through the events domain, and conversation posts are DMs. The old
 * query said the same thing by excluding category-definition topics and
 * private-message archetypes; saying it as `container_type = 'group'` is the
 * same set, expressed once.
 *
 * THE HOLD IS VIEWER-DEPENDENT, WHICH IS WHY THIS TAKES A VIEWER. It used to
 * be a flat `hidden_at IS NULL` for every principal; it is now
 * `heldPostVisible` (src/db/visibility.ts), the SAME predicate `/posts/{id}`
 * and the event discussion apply — the reason that function was lifted out of
 * its handler in the first place was so a collection could take it, and this
 * is the collection. Read its header for what changed and what it cost.
 *
 * WHAT THE CALLER OWES IN RETURN (D11): a held row admitted here must reach
 * the wire with `isHidden: true` and with `can.react`/`can.vote` WITHDRAWN,
 * because `src/data/reactions.ts` refuses an interaction with a hidden row for
 * everybody. `assembleCards` passes `isHidden: row.hiddenAt != null` from the
 * row into `postCapabilities` and `serializePoll`, so the whole chain already
 * answers that — it was built for the moderation queue and the detail read,
 * and the feed now joins them rather than needing a rule of its own.
 *
 * IT USED TO BE THE PREDICATE OF THREE PARTIAL INDEXES (`posts_feed_group_*_idx`,
 * drizzle/0007 — 0006 before a renumbering, which this comment used to cite).
 * It no longer is: they carry `hidden_at IS NULL`, and Postgres uses a partial
 * index only when it can prove the query implies its predicate. Measured, and
 * accepted rather than fixed, because production is ~200 posts — the numbers
 * and the replacement to build later are in `heldPostVisible`'s header. The
 * other THREE conditions are still spelled verbatim, so that replacement is a
 * migration on its own and no query here has to move for it.
 */
function feedItemPredicateSql(alias: SqlAlias, viewerId: ViewerId): SQL {
  // nosemgrep: theta-drizzle-sql-raw-dynamic -- `alias` is a SqlAlias, a union of string literals, so tsc refuses any other text
  const t = sql.raw(alias);
  return sql`${t}.deleted_at IS NULL
         AND ${heldPostVisibleSql(alias, viewerId)}
         AND ${t}.parent_id IS NULL
         AND ${feedContainerSql(alias)}`;
}

/**
 * The container a feed draws from, and the reason it is a named function.
 *
 * A feed page, home or group, renders `container_type = 'group'` rows and
 * NOTHING else: `feedItemPredicateSql` above says so for the cards and
 * `commentRowSql` below says so for the previews. An event's discussion is
 * addressed at `/events/{id}/posts` and appears on no feed.
 *
 * IT IS ALSO A LEAK WHEN IT IS OMITTED, which is why it is stated once and
 * called rather than re-typed. Every post carries a denormalised `group_id`,
 * including the ones inside an event, so `groupVisible(p.group_id)` ALONE
 * admits the whole world to the discussion of a PRIVATE event hosted by a
 * PUBLIC group — the exact shape `postContainerVisible` exists for (see
 * src/db/visibility.ts). The two fingerprint queries below joined `posts` on
 * `group_id` for their five side-table marks — `reaction_count`,
 * `max_reaction`, `poll_vote_count`, `max_poll_vote`, `poll_mark` — and
 * carried neither predicate, so a reaction or a vote inside a private event
 * MOVED THE PUBLIC GROUP FEED'S `?ifChanged=` TOKEN. Measured: an anonymous
 * poller, refused the event at every `/events/*` address, learned to the poll
 * interval that somebody had reacted inside it.
 *
 * Why this and not `postContainerVisible`: the container predicate would also
 * close the leak — it is the weaker of the two, since `container_type =
 * 'group'` implies it — but it would leave §1.10 broken for the people the
 * event ADMITS: a member of the hosting group would still re-fetch the whole
 * page every time a reaction landed on a row that page does not render. The
 * question a fingerprint asks is not "may the viewer see this row" but "is
 * this row on the page", and the page's own answer is this predicate.
 */
function feedContainerSql(alias: SqlAlias): SQL {
  // nosemgrep: theta-drizzle-sql-raw-dynamic -- `alias` is a SqlAlias, a union of string literals, so tsc refuses any other text
  return sql`${sql.raw(alias)}.container_type = 'group'`;
}

/**
 * ONE COMMENT ROW, in the same container the feed draws from — visible or not.
 *
 * The mirror image of `feedItemPredicateSql`: `parent_id IS NOT NULL` instead
 * of `IS NULL`. It exists because the `?ifChanged=` fingerprint has to watch
 * hidden and deleted comments as well as visible ones — the transition INTO
 * either state is what changes the rendered document, and a predicate that
 * filtered them out could not see the moment they left.
 */
function commentRowSql(alias: SqlAlias): SQL {
  // nosemgrep: theta-drizzle-sql-raw-dynamic -- `alias` is a SqlAlias, a union of string literals, so tsc refuses any other text
  const t = sql.raw(alias);
  return sql`${t}.parent_id IS NOT NULL AND ${feedContainerSql(alias)}`;
}

/**
 * A comment THE FEED CARD WOULD RENDER — `commentPreviewsFor`'s `visible`
 * selection, written once so the conditional read and the payload cannot
 * disagree about what a preview contains.
 *
 * Viewer-dependent since OSO-582, on exactly the terms `feedItemPredicateSql`
 * above states: a held comment is rendered, dimmed and marked, to its author
 * and to a moderator of its group, and to nobody else.
 */
function commentPredicateSql(alias: SqlAlias, viewerId: ViewerId): SQL {
  // nosemgrep: theta-drizzle-sql-raw-dynamic -- `alias` is a SqlAlias, a union of string literals, so tsc refuses any other text
  const t = sql.raw(alias);
  return sql`${commentRowSql(alias)}
         AND ${t}.deleted_at IS NULL
         AND ${heldPostVisibleSql(alias, viewerId)}`;
}

/**
 * `pinned first, then <sort>` — the old `FeedQuery.sort_clause`, ported, as an
 * ORDER BY list over an aliased `posts`.
 *
 * `id DESC` is appended as the final key. Offset pagination over a
 * non-deterministic order can show the same row on two pages and skip another
 * entirely whenever the leading keys tie, which `pinned_at IS NULL` does for
 * every unpinned post in the table. It is also what lets the whole clause be
 * served straight out of an index.
 *
 * Used by `groupFeedQuery` — the offset group feed, which no route
 * serves any more (the benchmark and `test/feed-plan.test.ts` call it), and
 * by `groupFeedPage`, which `GET /groups/{ref}/posts` serves. `GET /feed`
 * does not order by pinned at all since OSO-802 (`homeFeedRankedPageQuery`).
 *
 * Which index: `newest` and `recent_comments` match
 * `posts_feed_group_pinned_created_idx` / `posts_feed_group_pinned_bumped_idx`
 * column for column, so they are `LIMIT n` index scans — once the planner can
 * use them: OSO-808 found the viewer-dependent held-post predicate keeps it
 * off every partial feed index today. `popular` cannot be: its key is a
 * time-decayed engagement score over a value (distinct reactors) that
 * is not stored anywhere — see `homeFeedRankedPageQuery`.
 */
function sortSql(sort: FeedSort, alias: SqlAlias): SQL {
  // nosemgrep: theta-drizzle-sql-raw-dynamic -- `alias` is a SqlAlias, a union of string literals, so tsc refuses any other text
  const t = sql.raw(alias);
  return sql`(${t}.pinned_at IS NULL), ${feedSortKeySql(sort, alias)} DESC, ${t}.id DESC`;
}

/**
 * The ONE column (or expression) a feed sort ranks by, after "pinned first".
 *
 * Split out of `sortSql` because keyset pagination needs the same expression
 * in three places — the SELECT list, the WHERE clause and the ORDER BY — and a
 * cursor that pages on a formula the ORDER BY does not use is a page of
 * silently wrong rows. Written once so they cannot drift.
 */
function feedSortKeySql(sort: FeedSort, alias: SqlAlias): SQL {
  // nosemgrep: theta-drizzle-sql-raw-dynamic -- `alias` is a SqlAlias, a union of string literals, so tsc refuses any other text; `sort` is only switched on
  const t = sql.raw(alias);
  switch (sort) {
    case "recent_comments":
      return sql`${t}.bumped_at`;
    case "popular":
      /**
       * The old formula was `(views + posts_count * 3) / (age_days + 2)^1.5`.
       * There is no `views` column here: it counted Discourse topic
       * impressions, a number no Theta surface ever displayed and no product
       * decision used. Engagement is replies and reactions, both of which are
       * real rows. Reactors, not reactions: one person may hold up to 20
       * emojis on a post since OSO-1242, and that is not 20 people's interest.
       */
      return sql`((${t}.reply_count * 3.0 + (
              SELECT count(DISTINCT rk.user_id) FROM reactions rk WHERE rk.post_id = ${t}.id
            )) / POWER(EXTRACT(EPOCH FROM (NOW() - ${t}.created_at)) / 86400.0 + 2, 1.5))`;
    case "newest":
    default:
      return sql`${t}.created_at`;
  }
}

/** The Postgres type `feedSortKeySql` yields, for the cursor's cast back. */
function feedSortKeyCast(sort: FeedSort): SQL {
  // `popular` divides a numeric numerator by a numeric POWER() and is numeric;
  // the other two are the timestamptz columns themselves.
  return sort === "popular" ? sql.raw("numeric") : sql.raw("timestamptz");
}

/**
 * THE `rsvp_mark` OF BOTH FEED FINGERPRINTS (OSO-1209): how many answers the
 * events with a live card in these groups have, and the newest change to one.
 * A withdrawn answer is a deleted row (the count falls) and a changed one
 * moves `updated_at` (`setRsvp`). `groups` is a predicate over the card's
 * alias, `a`.
 */
function rsvpMarkSql(groups: SQL): SQL {
  return sql`(SELECT count(*) || ':' || coalesce(max(er.updated_at)::text, '')
     FROM event_rsvps er
    WHERE er.event_id IN (
      SELECT a.event_id FROM posts a
       WHERE ${groups}
         AND a.event_id IS NOT NULL
         AND a.deleted_at IS NULL))`;
}

/**
 * AN EVENT'S CARD ONCE PER HOME FEED (OSO-1209). An event shared in three of
 * the viewer's groups has a card in each (`syncEventAnnouncements`), and each
 * belongs on its own group's page — but the home feed spans the viewer's
 * groups, and there it is ONE card: the OLDEST live one among them, ids
 * breaking a tie. Oldest and not lowest-id, because ids are random: a group
 * added to the event later must not take the home card over and move it.
 *
 * Keyed by the post id rather than an alias's `event_id`, so any query that
 * has the id can apply it; the probe is a primary-key read plus `posts_event_id_group_id_key`, and on
 * an ordinary post (`event_id IS NULL`) the join is empty at once.
 * Deterministic for a given membership set, so the cursor stays exact, and a
 * membership change moves `membershipMark` anyway. Needs `viewer_groups`.
 */
function eventCardOnceSql(idExpr: SQL): SQL {
  return sql`NOT EXISTS (
    SELECT 1 FROM posts ec
      JOIN posts ed ON ed.event_id = ec.event_id
     WHERE ec.id = ${idExpr}
       AND (ed.created_at, ed.id) < (ec.created_at, ec.id)
       AND ed.deleted_at IS NULL
       AND ed.group_id IN (SELECT group_id FROM viewer_groups))`;
}

/**
 * The viewer's active memberships, and the groups they follow, as a CTE.
 * Not a group the member took out of their feed (`hidden_from_feed`, the
 * group header's bell); that also moves the token's `group_mark`.
 *
 * Every home-feed query starts here, because it is the only thing that turns
 * "the whole corpus" into "a list of about a dozen group ids" BEFORE any post
 * is read. Driving a LATERAL off it is what makes the cost of a feed page
 * proportional to the viewer's membership count rather than to the corpus.
 */
function viewerGroupsCte(viewerId: number): SQL {
  // OSO-1524: and the public groups the viewer follows, that group alone (not
  // its sub-groups). The public check is repeated here although the triggers
  // of drizzle/0153 remove a follow the moment a group stops being public: a
  // feed is no place to rely on a cleanup having run. UNION, so the groups
  // stay disjoint, which the LATERAL's per-group slice relies on.
  return sql`viewer_groups AS MATERIALIZED (
    SELECT m.group_id
      FROM memberships m
     WHERE m.user_id = ${viewerId}
       AND m.status = 'active'
       AND NOT m.hidden_from_feed
    UNION
    SELECT f.group_id
      FROM group_follows f
      JOIN groups g ON g.id = f.group_id
     WHERE f.user_id = ${viewerId}
       AND ${followableGroup(sql`g`)}
  )`;
}

/* feed */

/**
 * The home feed, keyset-paginated — /api/v1 `GET /feed` (spec §2.6 #43).
 *
 * The retired `/theta/feed` had two arms — a `?before=` timestamp for `newest`
 * and an OFFSET for the other two sorts. §2.6 #43 MERGED them into one cursor-paged operation,
 * and this is it. Every sort ranks by `feedSortKeySql`, the same key both
 * group feeds use, so a sort means one thing everywhere. `newest` used to be
 * a participation-aware order (a thread the viewer took part in ranked by its
 * last reply; deleted in OSO-1479); since OSO-1478 it is the post's `created_at`
 * alone, and a reply only lifts a post under `recent_comments`. The pinned-first
 * ORDER BY is NOT shared: the home feed dropped it (OSO-802) and the group
 * feeds keep it.
 *
 * One id space — ruling O-23.
 *
 * Under `sort=newest` this feed used to interleave FEDIVERSE items with native
 * posts, and the signed cursor blob holds exactly one `i` — post id 5 and
 * fediverse item id 5 were DIFFERENT ROWS. That is why the cursor key was a
 * `packKey([<feedAt as text>, <stream tag>])` composite and why this keyset
 * accepted `id: null` for "the tail belonged to the other stream".
 *
 * The feature is REMOVED. One stream, one id space: the key is the bare sort
 * key and the id always names a row this query can see, so the boundary
 * predicate has a single form (`homeFeedRankedPageQuery`, below).
 *
 *     feedAt DESC, id DESC
 */
export interface HomeFeedKeyset {
  /** The tail's sort key, TEXT at the column's own precision (never a Date). */
  key: string;
  /** The tail's id — the tiebreak within one instant. */
  id: number;
  /**
   * Always `true`: the home feed does not order by pinned (OSO-802). Carried
   * because the cursor shape is shared with `groupFeedPage`, which does.
   */
  unpinned: boolean;
}

/** One row of a keyset home-feed page, with the position it sits at. */
export interface HomeFeedEntry {
  row: FeedPostRow;
  /** Always `true` on the home feed — see `HomeFeedKeyset.unpinned`. */
  unpinned: boolean;
  /** The sort key at that row, as text. `feedSortKeyCast` casts it back. */
  key: string;
}

export interface HomeFeedPage {
  entries: HomeFeedEntry[];
  /** Honest: computed by asking for `limit + 1` rows (§1.3). */
  hasMore: boolean;
}

/**
 * One page of the home feed, for any of the three sorts.
 *
 * Every sort goes through `homeFeedRankedPageQuery` (OSO-1478). NO SORT OF
 * THE HOME FEED ORDERS BY `pinned_at` (OSO-802), so `unpinned` is `true` on
 * every entry here. The cursor fingerprint still carries the sort,
 * so a cursor can never cross between them (§1.3).
 *
 * `limit + 1` is fetched so `hasMore` is honest without a second COUNT, and
 * the per-group LATERAL slice is widened to match: the groups are disjoint, so
 * each one's top `limit + 1` together hold the global top `limit + 1`.
 */
export async function homeFeedPage(
  ctx: DataContext,
  opts: { sort: FeedSort; limit: number; after: HomeFeedKeyset | null },
): Promise<HomeFeedPage> {
  const viewerId = ctx.viewer.id;
  if (viewerId == null) return { entries: [], hasMore: false };

  const want = opts.limit + 1;

  const raw = [
    // nosemgrep: theta-drizzle-execute-dynamic -- homeFeedRankedPageQuery returns a SQL object, a sql`...` template; not a string
    ...(await ctx.tx.execute<{
      id: string | number;
      sort_key: Date | string | number;
    }>(homeFeedRankedPageQuery(ctx, opts.sort, { after: opts.after, limit: want }))),
  ].map((r) => ({
    id: num(r.id),
    unpinned: true,
    // `::text` in the SELECT, `timestampKey` here: a Date arriving means
    // the query lost the microseconds and the next page would skip rows.
    key: timestampKey(r.sort_key),
  }));

  const hasMore = raw.length > opts.limit;
  const page = hasMore ? raw.slice(0, opts.limit) : raw;

  const hydrated = await hydrateFeed(
    ctx,
    page.map((r) => r.id),
  );
  const positionById = new Map(page.map((r) => [r.id, r]));

  return {
    entries: hydrated.map((row) => {
      const at = positionById.get(row.id);
      return { row, unpinned: at?.unpinned ?? true, key: at?.key ?? "" };
    }),
    hasMore,
  };
}

/* bookmarks ("Gemte") */

/** The viewer's own bookmark on a post or a comment, switched on or off. Idempotent. */
export async function setBookmarked(ctx: DataContext, postId: number, on: boolean): Promise<void> {
  const viewer = ctx.viewer.id;
  if (viewer == null) return;
  if (on) {
    await ctx.tx.insert(bookmarks).values({ postId, userId: viewer }).onConflictDoNothing();
  } else {
    await ctx.tx.delete(bookmarks).where(and(eq(bookmarks.postId, postId), eq(bookmarks.userId, viewer)));
  }
}

/** `isBookmarked` on a post or a comment: the viewer's own row, by the (user_id, post_id) key. */
function bookmarkedSql(viewerId: ViewerId, postId: SQLWrapper): SQL<boolean> {
  if (viewerId == null) return sql<boolean>`false`;
  return sql<boolean>`EXISTS (SELECT 1 FROM bookmarks bm
    WHERE bm.post_id = ${postId} AND bm.user_id = ${viewerId})`;
}

/** The `posts` columns the save rule reads: the drizzle table's, or a raw alias's. */
interface SaveRuleColumns {
  id: PgColumn | SQL;
  parentId: PgColumn | SQL;
  containerType: PgColumn | SQL;
  eventId: PgColumn | SQL;
  deletedAt: PgColumn | SQL;
  hiddenAt: PgColumn | SQL;
  publishedAt: PgColumn | SQL;
  authorId: PgColumn | SQL;
  groupId: PgColumn | SQL;
}

function saveRuleColumns(alias?: SqlAlias): SaveRuleColumns {
  if (alias === undefined) return posts;
  // nosemgrep: theta-drizzle-sql-raw-dynamic -- `alias` is a SqlAlias, a union of string literals, so tsc refuses any other text
  const t = sql.raw(alias);
  return {
    id: sql`${t}.id`,
    parentId: sql`${t}.parent_id`,
    containerType: sql`${t}.container_type`,
    eventId: sql`${t}.event_id`,
    deletedAt: sql`${t}.deleted_at`,
    hiddenAt: sql`${t}.hidden_at`,
    publishedAt: sql`${t}.published_at`,
    authorId: sql`${t}.author_id`,
    groupId: sql`${t}.group_id`,
  };
}

/** A root post's half of the save rule; also what a saved comment's root must pass. */
function savableRootSql(c: SaveRuleColumns, viewer: DataContext["viewer"]): SQL {
  return sql`(${c.parentId} IS NULL
    AND ${c.containerType} = 'group'
    AND ${c.eventId} IS NULL
    AND ${c.deletedAt} IS NULL
    AND ${c.hiddenAt} IS NULL
    AND ${publishedRow(c.publishedAt, c.authorId, viewer)}
    AND ${groupVisible(c.groupId, viewer.id, { staffPeek: false })})`;
}

/**
 * MAY THIS VIEWER SAVE THIS POST OR COMMENT? One predicate for
 * `PUT /posts/{id}/bookmark` (`isBookmarkable`), for `can.bookmark` on cards
 * and comments (selected as `viewerMayBookmark`), and for which saved comments
 * `GET /me/saved` lists, so the menu item, the route and the list cannot
 * disagree.
 *
 * Signed in, and then a ROOT post: in a group's own feed, not an event's card
 * (not saveable yet) and not inside an event's discussion; and what
 * `reactionsRepo.findVisiblePost` admits: not deleted, not held (for its
 * author and moderators too), published or the viewer's own, and
 * `postReadable` (here `groupVisible`), which has no arm for a post its author
 * made public, so a non-member who opened one by link cannot save it.
 *
 * Or a COMMENT (OSO-2354): itself not deleted, not held, published or the
 * viewer's own, in a group's container (so never in an event's discussion),
 * under a ROOT that passes the root half above. The root and not every
 * ancestor, as the read rule checks (`threadRootWithheld`).
 *
 * `rows` is for a reader whose rows are all of one kind: it drops the other
 * half, which is planning time on every hydrate (the comment half is a subplan
 * with a recursive walk), and answers as `any` would for a row of that kind.
 * `rootId` hands the comment half a root the caller already knows instead of
 * the walk (`rootPostIdSql`); an uncorrelated one (a thread page's, whose
 * rows share it) plans as an InitPlan, run once per statement.
 * `rootSavable` goes further for a reader whose rows span many roots: the
 * root half already evaluated ONCE PER ROOT by the caller, as
 * `bookmarkableSql(ctx, { alias, rows: "roots" })` over that root's row
 * (`commentPreviewsFor`). Either way the predicate is this function's.
 */
export function bookmarkableSql(
  ctx: DataContext,
  opts: {
    alias?: SqlAlias;
    rows?: "roots" | "comments" | "any";
    rootId?: SQL;
    rootSavable?: SQL;
  } = {},
): SQL<boolean> {
  const viewer = ctx.viewer;
  if (viewer.id == null) return sql<boolean>`false`;
  const c = saveRuleColumns(opts.alias);
  // `postReadable` reduces to `groupVisible` once `container_type = 'group'`
  // holds, and skipping its event subplans saves 2-4 ms of planning on every
  // card hydrate.
  // Not for a staff peek (drizzle/0222): read-only, so nothing to save.
  const root = savableRootSql(c, viewer);
  const comment = (): SQL => sql`(${c.parentId} IS NOT NULL
    AND ${c.containerType} = 'group'
    AND ${c.deletedAt} IS NULL
    AND ${c.hiddenAt} IS NULL
    AND ${publishedRow(c.publishedAt, c.authorId, viewer)}
    AND ${
      opts.rootSavable ??
      sql`EXISTS (SELECT 1 FROM posts bkr
                   WHERE bkr.id = ${opts.rootId ?? rootPostIdSql(c.id)}
                     AND ${savableRootSql(saveRuleColumns("bkr"), viewer)})`
    })`;
  const rows = opts.rows ?? "any";
  if (rows === "roots") return sql<boolean>`${root}`;
  if (rows === "comments") return sql<boolean>`${comment()}`;
  // CASE, not OR: the comment half's subplan runs for comments only.
  return sql<boolean>`(CASE WHEN ${c.parentId} IS NULL THEN ${root} ELSE ${comment()} END)`;
}

/** `bookmarkableSql` for one post or comment: the guard of `PUT /posts/{id}/bookmark`. */
export async function isBookmarkable(ctx: DataContext, postId: number): Promise<boolean> {
  const rows = await ctx.tx
    .select({ id: posts.id })
    .from(posts)
    .where(and(eq(posts.id, postId), bookmarkableSql(ctx)))
    .limit(1);
  return rows.length > 0;
}

/** One row of "Gemte opslag": the card, and when and as which row it was saved. */
export interface BookmarkEntry {
  row: FeedPostRow;
  /** The bookmark's `created_at`, as text at microsecond precision: the cursor key. */
  key: string;
  bookmarkId: number;
}

/**
 * A saved post `p` the lists show: what `hydrateFeed` admits, and not an
 * event's card, which cannot be saved (`bookmarkableSql`); an older save of
 * one stays in the table and off the list.
 */
function savedPostListedSql(viewerId: ViewerId): SQL {
  return sql`(${feedItemPredicateSql("p", viewerId)}
    AND ${publishedSql("p", viewerId)}
    AND ${groupVisible(sql`p.group_id`, viewerId)}
    AND p.event_id IS NULL)`;
}

/**
 * The viewer's saved posts, newest saved first: keyset on the bookmark's
 * `(created_at, id)`, `limit + 1` for an honest `hasMore`.
 *
 * A saved post the viewer can no longer see (left the group, held, deleted,
 * the group went private) is skipped, and the row stays: it comes back if
 * access does. So is an event's card, which cannot be saved yet. The skip happens HERE, before the LIMIT, with the very
 * predicates `hydrateFeed` applies after it (`feedItemPredicateSql`,
 * `publishedSql`, and `groupVisible`, which is what `postVisible` is).
 * Filtering only in the hydrate would shrink a page below its limit, or to
 * nothing, while `hasMore` said there was more.
 */
export async function bookmarksPage(
  ctx: DataContext,
  opts: { limit: number; after: { key: string; id: number } | null },
): Promise<{ entries: BookmarkEntry[]; hasMore: boolean; last: { key: string; id: number } | null }> {
  const viewerId = ctx.viewer.id;
  if (viewerId == null) return { entries: [], hasMore: false, last: null };

  const after = opts.after;
  const cursorPredicate =
    after == null ? sql`TRUE` : sql`(b.created_at, b.id) < (${after.key}::timestamptz, ${after.id})`;

  const raw = [
    ...(await ctx.tx.execute<{ id: string | number; post_id: string | number; key: string }>(sql`
      SELECT b.id, b.post_id, b.created_at::text AS key
        FROM bookmarks b
        JOIN posts p ON p.id = b.post_id
       WHERE b.user_id = ${viewerId}
         AND ${savedPostListedSql(viewerId)}
         AND ${cursorPredicate}
       ORDER BY b.created_at DESC, b.id DESC
       LIMIT ${opts.limit + 1}
    `)),
  ].map((r) => ({ bookmarkId: num(r.id), postId: num(r.post_id), key: timestampKey(r.key) }));

  const hasMore = raw.length > opts.limit;
  const page = hasMore ? raw.slice(0, opts.limit) : raw;
  const rows = new Map((await hydrateFeed(ctx, page.map((r) => r.postId))).map((row) => [row.id, row]));
  const tail = page[page.length - 1];

  return {
    entries: page.flatMap((r) => {
      const row = rows.get(r.postId);
      return row ? [{ row, key: r.key, bookmarkId: r.bookmarkId }] : [];
    }),
    hasMore,
    // From the page SQL produced, not from what the hydrate kept: the cursor
    // has to move past a row even if it were dropped there.
    last: tail === undefined ? null : { key: tail.key, id: tail.bookmarkId },
  };
}

/** One row of "Gemte" (`GET /me/saved`): a saved post's card or a saved comment. */
export type SavedEntry = {
  /** The bookmark's `created_at`, as text at microsecond precision: the cursor key. */
  key: string;
  bookmarkId: number;
} & (
  | { kind: "post"; row: FeedPostRow }
  | {
      kind: "comment";
      /** `parentId` is `null` when the comment answers the root post itself. */
      row: Omit<ThreadCommentRow, "depth">;
      groupId: number;
      groupName: string;
      /** The thread's root post: where the comment is shown, at `#kommentar-{id}`. */
      rootId: number;
      rootBodyHtml: string;
    }
);

/**
 * The viewer's saved posts AND comments, newest saved first (OSO-2354): the
 * keyset, the `limit + 1` and the filter-before-the-LIMIT of `bookmarksPage`,
 * whose post arm this is word for word. A saved comment is listed while
 * `bookmarkableSql` would let the viewer save it now: not deleted, not held,
 * under a root they can still see and that is not withdrawn. Otherwise it is
 * skipped and its row stays, to come back with access, as a post's does.
 *
 * `q` keeps the entries whose own text, or whose named author's name,
 * contains it, case-insensitively. Never an anonymous author's name, which
 * would say who wrote it. ILIKE with no index, deliberately: the scan is the
 * viewer's own bookmarks (`bookmarks_user_id_created_at_idx`), never the corpus.
 */
export async function savedPage(
  ctx: DataContext,
  opts: { limit: number; after: { key: string; id: number } | null; q: string | null },
): Promise<{ entries: SavedEntry[]; hasMore: boolean; last: { key: string; id: number } | null }> {
  const viewerId = ctx.viewer.id;
  if (viewerId == null) return { entries: [], hasMore: false, last: null };

  const after = opts.after;
  const cursorPredicate =
    after == null ? sql`TRUE` : sql`(b.created_at, b.id) < (${after.key}::timestamptz, ${after.id})`;
  // `body_raw`, the words as typed: `body_html` would match tag names and
  // miss `&` (written `&amp;`). escapeLike's backslash is LIKE's default escape.
  const term = opts.q ? `%${escapeLike(opts.q)}%` : null;
  const matches =
    term == null
      ? sql`TRUE`
      : sql`(p.body_raw ILIKE ${term}
            OR (NOT p.is_anonymous AND EXISTS (
                  SELECT 1 FROM users su WHERE su.id = p.author_id AND su.name ILIKE ${term})))`;

  const raw = [
    ...(await ctx.tx.execute<{ id: string | number; post_id: string | number; key: string; is_comment: boolean }>(sql`
      SELECT b.id, b.post_id, b.created_at::text AS key, p.parent_id IS NOT NULL AS is_comment
        FROM bookmarks b
        JOIN posts p ON p.id = b.post_id
       WHERE b.user_id = ${viewerId}
         AND (CASE WHEN p.parent_id IS NULL THEN ${savedPostListedSql(viewerId)}
                   ELSE ${bookmarkableSql(ctx, { alias: "p", rows: "comments" })} END)
         AND ${matches}
         AND ${cursorPredicate}
       ORDER BY b.created_at DESC, b.id DESC
       LIMIT ${opts.limit + 1}
    `)),
  ].map((r) => ({
    bookmarkId: num(r.id),
    postId: num(r.post_id),
    key: timestampKey(r.key),
    isComment: r.is_comment,
  }));

  const hasMore = raw.length > opts.limit;
  const page = hasMore ? raw.slice(0, opts.limit) : raw;
  const commentIds = page.filter((r) => r.isComment).map((r) => r.postId);

  const [cards, comments, roots] = await Promise.all([
    hydrateFeed(ctx, page.filter((r) => !r.isComment).map((r) => r.postId)),
    hydrateThreadComments(ctx, commentIds),
    commentIds.length === 0
      ? []
      : ctx.tx.execute<{
          id: string | number;
          root_id: string | number;
          root_body_html: string;
          group_id: string | number;
          group_name: string;
        }>(sql`
          SELECT c.id, rp.id AS root_id, rp.body_html AS root_body_html,
                 rp.group_id, g.name AS group_name
            FROM posts c
            JOIN posts rp ON rp.id = ${rootPostIdSql(sql`c.id`)}
            JOIN groups g ON g.id = rp.group_id
           WHERE c.id IN ${commentIds}
        `),
  ]);
  const cardById = new Map(cards.map((row) => [row.id, row]));
  const commentById = new Map(comments.map((row) => [row.id, row]));
  const rootOf = new Map([...roots].map((r) => [num(r.id), r]));
  const tail = page[page.length - 1];

  return {
    entries: page.flatMap((r): SavedEntry[] => {
      if (!r.isComment) {
        const row = cardById.get(r.postId);
        return row ? [{ kind: "post", row, key: r.key, bookmarkId: r.bookmarkId }] : [];
      }
      const row = commentById.get(r.postId);
      const root = rootOf.get(r.postId);
      // Deleted or held since the page was read: as the page would now say.
      if (!row || !root || row.isDeleted || row.isHidden) return [];
      const rootId = num(root.root_id);
      return [
        {
          kind: "comment",
          row: { ...row, rootId, parentId: row.parentId === rootId ? null : row.parentId },
          groupId: num(root.group_id),
          groupName: root.group_name,
          rootId,
          rootBodyHtml: root.root_body_html,
          key: r.key,
          bookmarkId: r.bookmarkId,
        },
      ];
    }),
    hasMore,
    // From the page SQL produced, not from what the hydrate kept: the cursor
    // has to move past a row even if it were dropped there.
    last: tail === undefined ? null : { key: tail.key, id: tail.bookmarkId },
  };
}

/**
 * Every sort, keyset: a LATERAL over the viewer's active
 * memberships, each group's top `limit` rows from the cursor onward, merged
 * and re-sorted. The per-group slice is safe for any TOTAL order — the global
 * top-k over a partition is contained in the union of the per-partition
 * top-k — and this one is total because it ends in `id DESC`.
 *
 * `popular` IS NOT INDEXABLE. Its key is a time-decayed engagement score over
 * distinct reactors in `reactions`, which nothing stores (deliberately — see
 * `reactions` in db/schema/posts.ts). The LATERAL bounds it to the viewer's
 * own groups instead of the corpus, but within a group it is linear in that
 * group's history — left so rather than narrowing the candidates to recent
 * posts, which would change what `popular` MEANS.
 *
 * NOT PINNED FIRST (OSO-802). A pin is a group's decision about its own page;
 * on the home feed it put a group's old notice above every newer post from
 * every group the reader is in, for as long as it stayed pinned. The home feed
 * orders by the sort key alone — as `newest` always has — so the predicate is
 * one row-value comparison, and `homeFeedPage` reports every row unpinned, as
 * under `newest`. `groupFeedPage` keeps pinned first.
 *
 * IT IS PUSHED INTO THE LATERAL, not applied to the merged result: the
 * per-group slice must be `limit + 1` rows FROM THE CURSOR ONWARD, or a group
 * whose top `limit + 1` rows are all above the cursor contributes nothing to
 * page two and its posts vanish from the feed entirely.
 */
export function homeFeedRankedPageQuery(
  ctx: DataContext,
  sort: FeedSort,
  opts: { after: HomeFeedKeyset | null; limit: number },
): SQL {
  const viewerId = ctx.viewer.id;
  if (viewerId == null) {
    return sql`SELECT NULL::bigint AS id, ''::text AS sort_key WHERE false`;
  }

  const key = feedSortKeySql(sort, "p");
  const after = opts.after;
  const cursorPredicate =
    after == null
      ? sql`TRUE`
      : sql`(${key}, p.id) < (${after.key}::${feedSortKeyCast(sort)}, ${after.id})`;

  // The key is computed ONCE per row, as `sort_key`, and both ORDER BYs name
  // it — for `popular` it is a correlated count(*) per candidate.
  //
  // NO INDEX SERVES THIS TODAY. `posts_group_feed_idx` shares only the
  // leading `(group_id, bumped_at DESC NULLS LAST)` — no `id` tiebreak, no
  // `container_type` in its predicate — and like every partial feed index it
  // is out of the planner's reach while the held-post predicate does not imply
  // its `hidden_at IS NULL` (OSO-808). When OSO-808 lands, a partial
  // `(group_id, bumped_at DESC NULLS LAST, id DESC)` index under
  // `feedItemPredicateSql`'s static half makes `recent_comments` a LIMIT scan
  // per group — spelled key for key like the ORDER BY: a plain `bumped_at
  // DESC` is NULLS FIRST and cannot serve it, NOT NULL or not.
  return sql`
    WITH ${viewerGroupsCte(viewerId)}
    SELECT c.id, c.sort_key::text AS sort_key
      FROM viewer_groups vg
      CROSS JOIN LATERAL (
        SELECT p.id, ${key} AS sort_key
          FROM posts p
         WHERE p.group_id = vg.group_id
           AND ${feedItemPredicateSql("p", viewerId)}
           AND ${publishedSql("p", viewerId)}
           AND ${cursorPredicate}
           AND ${eventCardOnceSql(sql`p.id`)}
         ORDER BY sort_key DESC NULLS LAST, p.id DESC
         LIMIT ${opts.limit}
      ) c
     ORDER BY c.sort_key DESC NULLS LAST, c.id DESC
     LIMIT ${opts.limit}
  `;
}

/**
 * One group's feed. Offset-paginated, pinned first.
 *
 * One group means no LATERAL is needed — the group id IS the leading index
 * column — but the ORDER BY still has to match `posts_feed_group_pinned_*_idx`
 * exactly or the whole group's history goes through a sort, so it is built by
 * `sortSql`, as `groupFeedPage` is.
 *
 * `groupVisible` stays in the WHERE clause even though row-level security
 * enforces the same thing: RLS is the backstop, the predicate is what the
 * planner can push down, and dropping it here is exactly the mistake PR #107
 * was.
 */
export async function groupFeed(
  ctx: DataContext,
  groupId: number,
  params: PageParams,
  sort: FeedSort,
): Promise<FeedPostRow[]> {
  // nosemgrep: theta-drizzle-execute-dynamic -- groupFeedQuery returns a SQL object, a sql`...` template; not a string
  const rows = await ctx.tx.execute<{ id: string | number }>(
    groupFeedQuery(ctx, groupId, params, sort),
  );

  return hydrateFeed(
    ctx,
    [...rows].map((r) => num(r.id)),
  );
}

/** `groupFeed`'s discovery query. Exported for `test/feed-plan.test.ts`. */
export function groupFeedQuery(
  ctx: DataContext,
  groupId: number,
  params: PageParams,
  sort: FeedSort,
): SQL {
  return sql`
    SELECT p.id
      FROM posts p
     WHERE p.group_id = ${groupId}
       AND ${feedItemPredicateSql("p", ctx.viewer.id)}
       -- OSO-490 §4: beside feedItemPredicateSql, never inside it. That
       -- predicate was verbatim the partial indexes of drizzle/0007 until
       -- OSO-582 made the hold viewer-dependent.
       AND ${publishedSql("p", ctx.viewer.id)}
       AND ${groupVisible(sql`p.group_id`, ctx.viewer.id)}
     ORDER BY ${sortSql(sort, "p")}
     LIMIT ${params.limit}
    OFFSET ${params.offset}
  `;
}

/**
 * The same group feed, keyset-paginated — /api/v1 (spec §1.3 / D4).
 *
 * `groupFeed` above is the offset version the retired `/theta/groups/:id/feed`
 * served; no route calls it any more (OSO-808 tracks deleting it). This is
 * what `GET /groups/{ref}/posts` serves, ordered by the same `sortSql`.
 *
 * Keyset and not offset: an offset page is defined by how many rows came
 * before it, so a post created while somebody is scrolling shifts every later
 * page by one: the reader sees a row twice and never sees another. On a feed
 * that polls at 1 Hz that is not a corner case, it is the normal case. A
 * keyset page is defined by WHERE IT LEFT OFF, which is stable under
 * insertion.
 *
 * THE ORDER IS NOT ONE DIRECTION, which is why the predicate is not one
 * row-value comparison. `pinned first` ascends (`pinned_at IS NULL` is false
 * for a pinned row) while the sort key and the id descend, so the comparison
 * is spelled out: a later pinned-flag, OR the same flag and a smaller key, OR
 * the same flag, the same key and a smaller id.
 *
 * `popular` PAGES ON A MOVING KEY, and that is inherent rather than a defect
 * here: its key is time-decayed, so every row's score drifts downward between
 * requests. It drifts almost uniformly, so the ORDER is stable even though the
 * VALUES are not, and the tiebreak on `id` keeps a page from repeating a row.
 * The offset version has the same property and is worse — it also shifts.
 * (OSO-810: the decay is not uniform in absolute terms, so page 2 CAN repeat
 * or skip a row; the fix is to pin the reference time in the cursor.)
 */
export interface FeedCursorPosition {
  unpinned: boolean;
  /** The sort key at that row, as text — cast back by `feedSortKeyCast`. */
  key: string;
  id: number;
}

export interface GroupFeedPage {
  rows: FeedPostRow[];
  /** Honest: computed by asking for `limit + 1` rows (§1.3). */
  hasMore: boolean;
  /** Where the last returned row sits. `null` for an empty page. */
  last: FeedCursorPosition | null;
}

export interface GroupFeedPageOptions {
  sort: FeedSort;
  limit: number;
  after: FeedCursorPosition | null;
  /**
   * OSO-1192: only what EVERY reader of the group sees. A held post and the
   * viewer's own still-transcoding one are left out even for their author
   * and a moderator, who see them on the web. The App API reads as one
   * person for an app that may show the result to others. Absent: the web's
   * viewer-dependent page, unchanged.
   */
  visibleOnly?: boolean;
}

/**
 * The page query of `groupFeedPage`, built apart so test/feed-plan.test.ts can
 * EXPLAIN the statement the service actually issues. It asks for `limit + 1`
 * rows. Served by `posts_feed_group_pinned_created_idx` and
 * `posts_feed_group_pinned_bumped_idx` (drizzle/0171).
 */
export function groupFeedPageQuery(
  ctx: DataContext,
  groupId: number,
  opts: GroupFeedPageOptions,
): SQL {
  const key = feedSortKeySql(opts.sort, "p");
  const after = opts.after;
  // The predicates' anonymous arm is the row everybody sees.
  const shownTo = opts.visibleOnly ? null : ctx.viewer.id;

  const cursorPredicate =
    after == null
      ? sql`TRUE`
      : (() => {
          const bound = sql`${after.key}::${feedSortKeyCast(opts.sort)}`;
          const flag = sql`(p.pinned_at IS NULL)`;
          return sql`(
            (${flag} AND NOT ${after.unpinned})
            OR (${flag} = ${after.unpinned} AND (
                 ${key} < ${bound}
                 OR (${key} = ${bound} AND p.id < ${after.id})
               ))
          )`;
        })();

  return sql`
    SELECT p.id, (p.pinned_at IS NULL) AS unpinned, (${key})::text AS sort_key
      FROM posts p
     WHERE p.group_id = ${groupId}
       AND ${feedItemPredicateSql("p", shownTo)}
       AND ${publishedSql("p", shownTo)}
       AND ${groupVisible(sql`p.group_id`, ctx.viewer.id)}
       AND ${cursorPredicate}
     ORDER BY ${sortSql(opts.sort, "p")}
     LIMIT ${opts.limit + 1}
  `;
}

export async function groupFeedPage(
  ctx: DataContext,
  groupId: number,
  opts: GroupFeedPageOptions,
): Promise<GroupFeedPage> {
  // nosemgrep: theta-drizzle-execute-dynamic -- a sql`...` template, built by groupFeedPageQuery above
  const rows = await ctx.tx.execute<{
    id: string | number;
    unpinned: boolean;
    sort_key: Date | string | number;
  }>(groupFeedPageQuery(ctx, groupId, opts));

  const all = [...rows];
  const hasMore = all.length > opts.limit;
  const page = hasMore ? all.slice(0, opts.limit) : all;
  const tail = page[page.length - 1];

  return {
    rows: await hydrateFeed(
      ctx,
      page.map((r) => num(r.id)),
    ),
    hasMore,
    last:
      tail === undefined
        ? null
        : {
            unpinned: tail.unpinned,
            // `::text` above, `timestampKey` here: see its comment in
            // src/http/cursor.ts. A Date reaching it means the SELECT lost the
            // microseconds and the next page would skip rows.
            key: timestampKey(tail.sort_key),
            id: num(tail.id),
          },
  };
}

/**
 * THE TRANSCODE THAT FAILED — OSO-565, the other half of OSO-490 §4.
 *
 * `maxPublished` covers the happy end of the wait: the video lands, the row
 * publishes, the mark moves, the placeholder card becomes a real one. The
 * FAILURE end moved nothing at all. `settleReferrers` sends a `media_failed`
 * notification and deliberately leaves the post alone — nothing is deleted,
 * because the recovery is the author removing the attachment — so
 * `published_at` is still NULL, `edited_at` is untouched, the count is the
 * same, and the poll kept answering `unchanged` while the author's own card
 * kept saying "Videoen behandles…". Only the post's own page was right
 * (`stateOfPayload` hashes the whole document, `attachments[].status` with it).
 *
 * So the fingerprint has to reach the one row that DID change: the upload.
 *
 * THE STATUS, NOT `updated_at`. `groupMark` above states the rule — a mark
 * built on a timestamp column is only as good as the last writer's use of the
 * ORM, and `uploads.updated_at` is Drizzle's `$onUpdate`, not a trigger.
 * `status` is what the card renders (`processing` → the spinner, `failed` →
 * the refusal), so hashing it cannot be fooled by a write that skips Drizzle,
 * and it moves in BOTH directions the wait can end in.
 *
 * IT IS THE VIEWER'S OWN UNPUBLISHED ROWS AND NOTHING ELSE, which is normally
 * zero of them: an unpublished post is on its author's page alone
 * (`publishedSql`), so no other viewer's token has anything to learn here, and
 * a published post's attachments are `ready` by construction. `posts_
 * unpublished_idx` (drizzle/0039, `WHERE published_at IS NULL`) is what makes
 * that a scan of nearly nothing.
 */
function pendingMediaMarkSql(viewerId: ViewerId, groupScope: SQL | null): SQL {
  if (viewerId == null) return sql`''`;
  // `mp`/`mpa`/`mu`, not `p`/`pa`/`u`: the group fingerprint's outer query is
  // itself `FROM posts p`, and an inner `p` would shadow it silently.
  return sql`(SELECT coalesce(md5(string_agg(mu.id || ':' || mu.status, ',' ORDER BY mu.id)), '')
     FROM posts mp
     JOIN post_attachments mpa ON mpa.post_id = mp.id
     JOIN uploads mu ON mu.id = mpa.upload_id
    WHERE mp.published_at IS NULL
      AND mp.deleted_at IS NULL
      AND mp.author_id = ${viewerId}
      ${groupScope ?? sql.empty()})`;
}

/**
 * The `?ifChanged=` fingerprint for one group's feed (spec §1.10).
 *
 * The rule this exists to satisfy, and §1.10 says it is the thing most likely
 * to be got wrong: *anything the document renders must move the state token.*
 * A wrong token is a screen that silently stops updating — the worst failure
 * in the catalogue, because it looks like nothing.
 *
 * The feed cannot hash its own payload the way `GET /me` does (building the
 * payload is the cost the conditional read exists to avoid), so it enumerates
 * the rendered elements by hand. Every column is here because a `PostCard`
 * renders it:
 *
 *   postCount      a post appearing, being deleted, or being hidden
 *   maxId          a post appearing (moves even if the count is restored).
 *                  A SUM of the ids since OSO-883 despite the name: ids are
 *                  random, so a new post's may be below the max and a max
 *                  would not move; a sum moves for any row in or out.
 *   maxBumped      a new reply (the `recent_comments` order, and `bumpedAt`)
 *   maxEdited      an edit — body, title or ATTACHMENTS, replaced wholesale by
 *                  the edit path and carrying no timestamp of their own
 *   replyTotal     `replyCount`, which a HELD comment changes without bumping
 *   maxPinned      a pin, which reorders without touching a post
 *   pinnedCount    an UNPIN of any pin but the newest (OSO-876): the max is
 *                  flat — only the count sees the older pin go
 *   publicMark     "Gør offentligt" / "Gør privat igen" (OSO-931), which
 *                  flips `isPublic` and the menu and moves no timestamp: a
 *                  SUM of the ids of the posts that are public in effect
 *                  (flag on AND the group allows it), so a flip moves it, and
 *                  so does the group setting while any flag is on
 *   reactionCount  a reaction added or removed — `updatedAt` does NOT move for
 *                  these, the exact case §1.10 calls out
 *   maxReaction    a reaction swapped: one row deleted, one inserted, count flat
 *   bookmarkCount  the viewer's own bookmark flag on any post in the group
 *   pollVoteCount  a vote cast or retracted — `PostCard.polls[].voteCount` and
 *                  `myVotes` both move and NOTHING on `posts` does
 *   maxPollVote    a ballot CHANGED: on a single-choice poll the old row is
 *                  deleted and a new one inserted, so the count is flat
 *   pollMark       the polls THEMSELVES — one appearing, and one being CLOSED,
 *                  which flips `can.vote` and moves no timestamp anywhere.
 *                  Hashed over `(id, status)` rather than counted, because a
 *                  close is not a count change. Found by the §3.6 harness:
 *                  inserting a poll moved nothing at all. (Closes S0-12, which
 *                  this comment previously carried as a known gap.)
 *
 * One round trip: the counts that need a join to `posts` are scalar subqueries
 * against the same predicate, and the whole thing runs inside the viewer's
 * transaction, so a viewer who cannot read the group fingerprints an empty
 * group and gets a stable token for it.
 */
export interface GroupFeedFingerprint {
  /**
   * OSO-1209: the answers to the events this feed has cards for — the card's
   * Deltager / Interesseret state and its counts. Nothing above watches
   * `event_rsvps`, so an answer given on the event page moved no mark.
   */
  rsvpMark: string;
  postCount: number;
  maxId: number;
  maxBumped: string;
  maxEdited: string;
  maxPinned: string;
  /** OSO-876 — the pair `maxPinned` needs for the same reason `hiddenCount` pairs `maxHidden`. */
  pinnedCount: number;
  /** OSO-931 — see the table above. */
  publicMark: string;
  /**
   * HELD POSTS ON THE PAGE — OSO-582, and the pair is not decoration.
   *
   * A held post used to leave the viewer's page entirely, so `postCount` and
   * `maxId` reported the hide and the unhide between them. Now it STAYS, for
   * its author and for a moderator, and every mark above is exactly where it
   * was — so without these two a moderator hides a post and their own screen
   * goes on showing it undimmed until something unrelated moves the token.
   *
   * `maxHidden` alone cannot do it: clearing `hidden_at` LOWERS the max, so
   * the unhide would move nothing. `hiddenCount` alone cannot either: hiding
   * one post and unhiding another in the same interval leaves it flat. That is
   * the same count/max pair, for the same reason, as `ThreadFingerprint`'s.
   */
  hiddenCount: number;
  maxHidden: string;
  /**
   * The latest `published_at` on the page (OSO-490 §4). It is the mark that
   * moves when the AUTHOR'S own held-back post goes live: the row was already
   * on their page and in every count above, so nothing else here would say
   * that its video finished.
   */
  maxPublished: string;
  /**
   * The FAILED end of the same wait (OSO-565) — md5 over (id, status) of the
   * uploads on the viewer's own unpublished rows. See `pendingMediaMarkSql`.
   */
  mediaMark: string;
  replyTotal: number;
  reactionCount: number;
  maxReaction: string;
  bookmarkCount: number;
  pollVoteCount: number;
  maxPollVote: string;
  pollMark: string;
  /**
   * THE COMMENT PREVIEWS — the identical gap `homeFeedFingerprint` had, and
   * the long argument for these five marks is written there. Nothing above
   * watches a comment row: `feedItemPredicateSql` requires
   * `parent_id IS NULL`, and `reply_count` counts `deleted_at IS NULL` only,
   * so hiding an abusive comment moved no mark at all.
   *
   * `routes/v1/groups.ts` must name all five in its `stateOfParts(...)` call
   * for them to reach the token — a fingerprint field nothing hashes is a
   * mark that does not exist.
   */
  /**
   * NO MARK FOR `post_reads`, DELIBERATELY (OSO-622) — the same §1.10
   * exception `homeFeedFingerprint` documents in full, and it matters MORE
   * here: this read polls at 1 Hz, and the viewer's own dwell marks advancing
   * on every scroll would turn every tick into a full page rebuild to deliver
   * an un-highlight the sticky-per-pageview design forbids. The client
   * snapshots `viewerLastSeenAt` per mount and ignores mid-view changes.
   * Pinned by the inverse case in test/api-v1-group-slice.test.ts.
   */
  commentCount: number;
  maxCommentId: number;
  maxCommentEdited: string;
  maxCommentHidden: string;
  /**
   * `maxCommentHidden`'s missing half, and OSO-582 is what made it missing.
   * `commentCount` used to fall when a comment was hidden and rise when it
   * came back; a moderator's `commentCount` now contains held comments too, so
   * only this moves on the way back out. Counted over `commentRowSql` — the
   * same deliberate superset the two max marks beside it use.
   */
  commentHiddenCount: number;
  maxCommentDeleted: string;
}

/**
 * THE GROUP FEED'S CONDITIONAL READ — OSO-1668 step 1. One primary-key read
 * of `group_feed_versions`, in place of `groupFeedFingerprint`'s ~25
 * aggregates under RLS.
 *
 * `version` is bumped at commit by triggers on every table the fingerprint
 * read (migration 0166 lists them and why that makes it a superset).
 * `pollsClosed` is the input no write moves: how many of the group's poll
 * deadlines have passed, so the token moves when a ballot closes by the clock.
 *
 * No row reads as version 0: a group nobody has written to since the
 * migration, or one whose content this viewer may not see (the row is
 * RLS-guarded, and the route has refused such a viewer before this runs).
 */
export async function groupFeedVersion(
  ctx: DataContext,
  groupId: number,
): Promise<{ version: string; pollsClosed: number; bookmarkMark: string }> {
  const viewerId = ctx.viewer.id;
  const rows = await ctx.tx.execute<{
    version: string | number | null;
    polls_closed: string | number | null;
    bookmark_mark: string;
  }>(sql`
    SELECT v.version,
           (SELECT count(*) FROM unnest(v.poll_closes) c WHERE c <= now()) AS polls_closed,
           -- The viewer's OWN bookmarks (\`bookmarked\` on a card). Not a group
           -- write: bookmarks are private, so no trigger may publish them to
           -- the group's counter (migration 0166). Every group's at once —
           -- the user_id index alone, no RLS join; bookmarking elsewhere
           -- costs one full read here. count + sum(id): a swap moves it.
           ${
             viewerId == null
               ? sql`''`
               : sql`(SELECT count(*) || ':' || coalesce(sum(b.id), 0)
                        FROM bookmarks b WHERE b.user_id = ${viewerId})`
           } AS bookmark_mark
      FROM (SELECT 1) one
      LEFT JOIN group_feed_versions v ON v.group_id = ${groupId}
  `);
  const row = rows[0];
  return {
    version: row?.version == null ? "0" : String(row.version),
    pollsClosed: row?.polls_closed == null ? 0 : num(row.polls_closed),
    bookmarkMark: row?.bookmark_mark ?? "",
  };
}

export async function groupFeedFingerprint(
  ctx: DataContext,
  groupId: number,
): Promise<GroupFeedFingerprint> {
  const viewerId = ctx.viewer.id;
  const visible = groupVisible(sql`p.group_id`, viewerId);

  const rows = await ctx.tx.execute<Record<string, string | number | null>>(sql`
    SELECT
      count(*)                                              AS post_count,
      coalesce(sum(p.id), 0)                                AS max_id,
      coalesce(max(p.bumped_at)::text, '')                  AS max_bumped,
      coalesce(max(coalesce(p.edited_at, p.created_at))::text, '') AS max_edited,
      coalesce(max(p.pinned_at)::text, '')                  AS max_pinned,
      -- OSO-876. Unpinning any pin but the newest leaves the max where it
      -- was; the count is the arm that sees it (the same shape as hidden_*).
      count(*) FILTER (WHERE p.pinned_at IS NOT NULL)       AS pinned_count,
      -- OSO-931. Going public or private again moves no other mark.
      coalesce(sum(p.id) FILTER (WHERE p.is_public AND
        (SELECT g.allow_public_posts FROM groups g WHERE g.id = ${groupId})), 0)::text
                                                            AS public_mark,
      -- OSO-582. The FROM below now admits a held post to its author and to a
      -- moderator, so hiding one moves no mark above this line.
      count(*) FILTER (WHERE p.hidden_at IS NOT NULL)       AS hidden_count,
      coalesce(max(p.hidden_at)::text, '')                  AS max_hidden,
      -- OSO-490 §4. For the AUTHOR of a post waiting on a transcode, the row
      -- is already counted above and publishing it changes NOTHING the marks
      -- above can see except bumped_at; this is the mark that says "it went
      -- live", and it is the author's own placeholder card turning into a
      -- real one. For everybody else the row appears and post_count/max_id
      -- move anyway.
      coalesce(max(p.published_at)::text, '')               AS max_published,
      -- …and OSO-565, the end of the wait that publishes nothing: the video
      -- failed, the row stays the author's alone, and every mark above is
      -- exactly where it was.
      ${pendingMediaMarkSql(viewerId, sql`AND mp.group_id = ${groupId}`)} AS media_mark,
      coalesce(sum(p.reply_count), 0)                       AS reply_total,
      (SELECT count(*) FROM reactions r
         JOIN posts rp ON rp.id = r.post_id
        WHERE rp.group_id = ${groupId}
          AND rp.deleted_at IS NULL
          AND ${feedContainerSql("rp")}
          AND ${groupVisible(sql`rp.group_id`, viewerId)})   AS reaction_count,
      (SELECT coalesce(max(r.created_at)::text, '') FROM reactions r
         JOIN posts rp ON rp.id = r.post_id
        WHERE rp.group_id = ${groupId}
          AND rp.deleted_at IS NULL
          AND ${feedContainerSql("rp")}
          AND ${groupVisible(sql`rp.group_id`, viewerId)})   AS max_reaction,
      ${
        viewerId == null
          ? sql`0`
          : sql`(SELECT count(*) FROM bookmarks b
                   JOIN posts bp ON bp.id = b.post_id
                  WHERE bp.group_id = ${groupId}
                    AND ${feedContainerSql("bp")}
                    AND b.user_id = ${viewerId})`
      }                                                      AS bookmark_count,
      (SELECT count(*) FROM poll_votes pv
         JOIN polls pl ON pl.id = pv.poll_id
         JOIN posts pp ON pp.id = pl.post_id
        WHERE pp.group_id = ${groupId}
          AND pp.deleted_at IS NULL
          AND ${feedContainerSql("pp")}
          AND ${groupVisible(sql`pp.group_id`, viewerId)})    AS poll_vote_count,
      (SELECT coalesce(max(pv.created_at)::text, '') FROM poll_votes pv
         JOIN polls pl ON pl.id = pv.poll_id
         JOIN posts pp ON pp.id = pl.post_id
        WHERE pp.group_id = ${groupId}
          AND pp.deleted_at IS NULL
          AND ${feedContainerSql("pp")}
          AND ${groupVisible(sql`pp.group_id`, viewerId)})    AS max_poll_vote,
      -- THE CLOSEDNESS THE WIRE REPORTS, not the column alone: status and
      -- can.vote are derived through pollIsClosed, and a poll crossing
      -- close_at writes nothing — so without this term the token never
      -- moved for it and ifChanged kept answering unchanged to a client
      -- still drawing an open ballot.
      (SELECT coalesce(md5(string_agg(
                pl.id || ':' || pl.status || ':'
                  || (pl.close_at IS NOT NULL AND pl.close_at <= now())::text,
                ',' ORDER BY pl.id
              )), '')
         FROM polls pl
         JOIN posts pp ON pp.id = pl.post_id
        WHERE pp.group_id = ${groupId}
          AND pp.deleted_at IS NULL
          AND ${feedContainerSql("pp")}
          AND ${groupVisible(sql`pp.group_id`, viewerId)})    AS poll_mark,
      -- The three VISIBLE-comment marks carry OSO-490 §4 and the two below
      -- deliberately do not: commentRowSql watches the moment a comment is
      -- hidden or deleted, and it is a superset by design (see the note at
      -- commentRowSql). A comment that was never on this viewer's page
      -- cannot be rendered by its going away.
      (SELECT count(*) FROM posts c
        WHERE c.group_id = ${groupId}
          AND ${commentPredicateSql("c", viewerId)}
          AND ${publishedSql("c", viewerId)}
          AND ${groupVisible(sql`c.group_id`, viewerId)})       AS comment_count,
      (SELECT coalesce(sum(c.id), 0) FROM posts c
        WHERE c.group_id = ${groupId}
          AND ${commentPredicateSql("c", viewerId)}
          AND ${publishedSql("c", viewerId)}
          AND ${groupVisible(sql`c.group_id`, viewerId)})       AS max_comment_id,
      (SELECT coalesce(max(coalesce(c.edited_at, c.created_at))::text, '')
         FROM posts c
        WHERE c.group_id = ${groupId}
          AND ${commentPredicateSql("c", viewerId)}
          AND ${publishedSql("c", viewerId)}
          AND ${groupVisible(sql`c.group_id`, viewerId)})       AS max_comment_edited,
      (SELECT coalesce(max(c.hidden_at)::text, '') FROM posts c
        WHERE c.group_id = ${groupId}
          AND ${commentRowSql("c")}
          AND ${groupVisible(sql`c.group_id`, viewerId)})       AS max_comment_hidden,
      -- OSO-582: the arm that sees a comment being UN-hidden, now that
      -- comment_count no longer rises when one comes back for a moderator.
      (SELECT count(*) FROM posts c
        WHERE c.group_id = ${groupId}
          AND c.hidden_at IS NOT NULL
          AND ${commentRowSql("c")}
          AND ${groupVisible(sql`c.group_id`, viewerId)})       AS comment_hidden_count,
      (SELECT coalesce(max(c.deleted_at)::text, '') FROM posts c
        WHERE c.group_id = ${groupId}
          AND ${commentRowSql("c")}
          AND ${groupVisible(sql`c.group_id`, viewerId)})       AS max_comment_deleted,
      ${rsvpMarkSql(sql`a.group_id = ${groupId}`)}               AS rsvp_mark
    FROM posts p
   WHERE p.group_id = ${groupId}
     AND ${feedItemPredicateSql("p", viewerId)}
     AND ${publishedSql("p", viewerId)}
     AND ${visible}
  `);

  const row = rows[0] ?? {};
  const text = (name: string): string => String(row[name] ?? "");
  const count = (name: string): number => num(row[name] ?? 0);

  return {
    postCount: count("post_count"),
    maxId: count("max_id"),
    maxBumped: text("max_bumped"),
    maxEdited: text("max_edited"),
    maxPinned: text("max_pinned"),
    pinnedCount: count("pinned_count"),
    publicMark: text("public_mark"),
    hiddenCount: count("hidden_count"),
    maxHidden: text("max_hidden"),
    maxPublished: text("max_published"),
    mediaMark: text("media_mark"),
    replyTotal: count("reply_total"),
    reactionCount: count("reaction_count"),
    maxReaction: text("max_reaction"),
    bookmarkCount: count("bookmark_count"),
    pollVoteCount: count("poll_vote_count"),
    maxPollVote: text("max_poll_vote"),
    pollMark: text("poll_mark"),
    commentCount: count("comment_count"),
    maxCommentId: count("max_comment_id"),
    maxCommentEdited: text("max_comment_edited"),
    maxCommentHidden: text("max_comment_hidden"),
    commentHiddenCount: count("comment_hidden_count"),
    maxCommentDeleted: text("max_comment_deleted"),
    rsvpMark: text("rsvp_mark"),
  };
}

/**
 * The home feed's `?ifChanged=` fingerprint — spec §1.10, the read that spec
 * names as most likely to be got wrong.
 *
 * `groupFeedFingerprint` cannot be reused: it is scoped to ONE group, the home
 * feed is the union over the viewer's active memberships, and per-group runs
 * would miss `membershipMark` and `groupMark` below.
 *
 * What it watches — each mark is here because the document renders it:
 *
 *   postCount / maxId          a post appearing, deleted, hidden
 *   maxBumped                  a new reply, and `bumpedAt` itself
 *   maxEdited                  an edit — body, title or ATTACHMENTS, which are
 *                              replaced wholesale and carry no timestamp
 *   maxPinned                  pinning — `PostCard.isPinned` is rendered, though
 *                              the home feed no longer orders by it (OSO-802)
 *   replyTotal                 `replyCount`, which a HELD comment moves
 *                              without bumping anything
 *   reactionCount/maxReaction  a reaction added, removed, or SWAPPED (one row
 *                              deleted, one inserted, count flat)
 *   pollVoteCount/maxPollVote  a vote cast, retracted, or CHANGED — the same
 *                              swap shape one table over (closes S0-12)
 *   pollMark                   a poll appearing, and one being CLOSED, which
 *                              flips `can.vote` and moves no timestamp. Hashed
 *                              over `(id, status)`
 *   bookmarkCount              the viewer's own bookmark flag
 *   membershipMark             the viewer's group set. Joining, leaving or a
 *                              role change rewrites every card's `can` without
 *                              touching a post. Hashed over (group, status,
 *                              role) for EVERY membership, not only active
 *                              ones: becoming admin of a PARENT group elevates
 *                              `canModerate` in its children through
 *                              `effective_memberships`.
 *   groupMark                  the group names and slugs. Every card renders
 *                              `group.name` and links by `group.slug`, and
 *                              `groups.updated_at` is Drizzle's `$onUpdate`,
 *                              not a trigger — any write that skips the ORM
 *                              leaves it behind. Hashing the rendered strings
 *                              cannot be fooled that way.
 *
 * The comment marks are separate because NOT ONE mark above watches a comment
 * row: `feedItemPredicateSql` requires `parent_id IS NULL`, and `reply_count`
 * is recomputed over `deleted_at IS NULL` only (`refreshThreadCounters`), so
 * HIDING a comment moves nothing at all. That is §1.10's named failure — a
 * moderator hides an abusive comment, the polling client keeps being told
 * `unchanged`, and the comment stays on the viewer's screen.
 *
 *   commentCount        appearing, deleted, hidden, and a held comment being
 *                       APPROVED (which moves no counter on `posts`, because
 *                       it was never deleted)
 *   maxCommentId        appearing (moves even if a delete restores the count
 *                       in the same breath)
 *   maxCommentEdited    a body or attachment edit, neither of which has a
 *                       timestamp of its own on the card
 *   maxCommentHidden    the SWAP arm for hiding: one hidden and another
 *                       un-hidden leaves the visible count flat
 *   maxCommentDeleted   the same swap arm for deletion
 *
 * A comment's reactions are already covered: `reactionCount`/`maxReaction` do
 * not filter `parent_id`.
 *
 * NOT watched, stated rather than left to be discovered: an AUTHOR renaming
 * themselves or changing their avatar. Covering it means joining `users` for
 * the page's authors — which is the page, and the page is what the conditional
 * read exists not to build. The card corrects itself on the next full
 * response. The group feed has the identical gap.
 *
 * ALSO NOT WATCHED, AND ON PURPOSE: the viewer's own `post_reads` mark, even
 * though the card renders `viewerLastSeenAt`/`unreadCommentCount` from it
 * (OSO-622). Unlike the rename gap this one is a DESIGN exception to §1.10,
 * not a cost trade: highlights are sticky per pageview — the client snapshots
 * the mark on mount and a server-side advance must never un-highlight
 * mid-view — so serving the OLD mark on an unchanged poll serves a value the
 * client is deliberately ignoring anyway. Watching it would be worse than
 * useless: the viewer dwells continuously while scrolling, every dwell flush
 * would move the token, and every 10 s poll would pay the full page rebuild
 * to deliver the exact un-highlight the design forbids. The staleness window
 * ends where stickiness should: the next pageview has no token and
 * full-fetches. Pinned by the inverse case in test/api-v1-feed.test.ts —
 * "the viewer's own read mark does NOT move the token" — so a well-meaning
 * §1.10 sweep cannot "fix" this back into a poll-churn loop.
 *
 * One round trip, inside the viewer's own transaction, so a viewer with no
 * memberships fingerprints the empty set and gets a stable token for it.
 */
export interface HomeFeedFingerprint {
  /**
   * OSO-1209: the answers to the events this feed has cards for — the card's
   * Deltager / Interesseret state and its counts. Nothing above watches
   * `event_rsvps`, so an answer given on the event page moved no mark.
   */
  rsvpMark: string;
  postCount: number;
  maxId: number;
  maxBumped: string;
  maxEdited: string;
  maxPinned: string;
  /** OSO-876 — see `GroupFeedFingerprint.pinnedCount`. */
  pinnedCount: number;
  /** OSO-931 — see `GroupFeedFingerprint.publicMark`. */
  publicMark: string;
  /** OSO-582 — the pair `GroupFeedFingerprint.hiddenCount` explains. */
  hiddenCount: number;
  maxHidden: string;
  /**
   * The latest `published_at` the viewer can see (OSO-490 §4) — the mark that
   * moves when a post of the viewer's OWN that was waiting on a transcode goes
   * live. It was already on their page and in every count above, so nothing
   * else here would say that the placeholder became a video.
   */
  maxPublished: string;
  /**
   * The FAILED end of the same wait (OSO-565) — md5 over (id, status) of the
   * uploads on the viewer's own unpublished rows. `maxPublished` only moves
   * when the video LANDS; a transcode that gave up publishes nothing and
   * touches no post row at all. See `pendingMediaMarkSql`.
   */
  mediaMark: string;
  replyTotal: number;
  reactionCount: number;
  maxReaction: string;
  bookmarkCount: number;
  pollVoteCount: number;
  maxPollVote: string;
  /** md5 over (id, status) of every poll on a post the feed can draw from. */
  pollMark: string;
  /** Visible COMMENTS — the card's `comments` preview. See the note above. */
  commentCount: number;
  maxCommentId: number;
  maxCommentEdited: string;
  maxCommentHidden: string;
  /** OSO-582 — see `GroupFeedFingerprint.commentHiddenCount`. */
  commentHiddenCount: number;
  maxCommentDeleted: string;
  /** md5 over (groupId, status, role) of EVERY membership the viewer holds. */
  membershipMark: string;
  /** md5 over (id, name, slug) of the groups the feed draws from. */
  groupMark: string;
}

/**
 * `homeFeedFingerprint`'s statement, as a builder.
 *
 * Exported for `test/feed-plan.test.ts`, for the same reason
 * `homeFeedRankedPageQuery` is: the plan is part of the contract, and a plan asserted about a query the
 * test rebuilt by hand is a property of the test. THIS read is the one that
 * was missing from that file — the ranking queries were guarded from the
 * start, while the token beside them, which every poll pays for and which
 * turned out to be the more expensive of the two, was not (drizzle/0052).
 */
export function homeFeedFingerprintQuery(ctx: DataContext): SQL {
  const viewerId = ctx.viewer.id;
  // Spelled out rather than left to a caller's guard. No row means every mark takes its zero in `homeFeedFingerprint`.
  if (viewerId == null) return sql`SELECT 1 WHERE false`;
  return sql`
    WITH ${viewerGroupsCte(viewerId)}
    SELECT
      -- Every posts mark below carries publishedSql BESIDE
      -- feedItemPredicateSql (OSO-490 §4): a post held back for a transcode
      -- is on its author's page only, so it must move their token and nobody
      -- else's. Beside, never inside — that predicate was verbatim the partial
      -- indexes of drizzle/0007 until OSO-582 made the hold viewer-dependent;
      -- see feedItemPredicateSql.
      (SELECT count(*) FROM posts p
        WHERE p.group_id IN (SELECT group_id FROM viewer_groups)
          AND ${feedItemPredicateSql("p", viewerId)}
          AND ${publishedSql("p", viewerId)})                 AS post_count,
      (SELECT coalesce(sum(p.id), 0) FROM posts p
        WHERE p.group_id IN (SELECT group_id FROM viewer_groups)
          AND ${feedItemPredicateSql("p", viewerId)}
          AND ${publishedSql("p", viewerId)})                 AS max_id,
      (SELECT coalesce(max(p.bumped_at)::text, '') FROM posts p
        WHERE p.group_id IN (SELECT group_id FROM viewer_groups)
          AND ${feedItemPredicateSql("p", viewerId)}
          AND ${publishedSql("p", viewerId)})                 AS max_bumped,
      (SELECT coalesce(max(coalesce(p.edited_at, p.created_at))::text, '')
         FROM posts p
        WHERE p.group_id IN (SELECT group_id FROM viewer_groups)
          AND ${feedItemPredicateSql("p", viewerId)}
          AND ${publishedSql("p", viewerId)})                 AS max_edited,
      (SELECT coalesce(max(p.pinned_at)::text, '') FROM posts p
        WHERE p.group_id IN (SELECT group_id FROM viewer_groups)
          AND ${feedItemPredicateSql("p", viewerId)}
          AND ${publishedSql("p", viewerId)})                 AS max_pinned,
      (SELECT count(*) FROM posts p
        WHERE p.group_id IN (SELECT group_id FROM viewer_groups)
          AND p.pinned_at IS NOT NULL
          AND ${feedItemPredicateSql("p", viewerId)}
          AND ${publishedSql("p", viewerId)})                 AS pinned_count,
      -- OSO-931, as in groupFeedFingerprint.
      (SELECT coalesce(sum(p.id), 0)::text
         FROM posts p JOIN groups g ON g.id = p.group_id
        WHERE p.group_id IN (SELECT group_id FROM viewer_groups)
          AND p.is_public AND g.allow_public_posts
          AND ${feedItemPredicateSql("p", viewerId)}
          AND ${publishedSql("p", viewerId)})                 AS public_mark,
      -- OSO-582, the pair GroupFeedFingerprint.hiddenCount argues for: a
      -- held post stays on its author's and a moderator's page now, so every
      -- mark above is flat when one is hidden or brought back.
      (SELECT count(*) FROM posts p
        WHERE p.group_id IN (SELECT group_id FROM viewer_groups)
          AND p.hidden_at IS NOT NULL
          AND ${feedItemPredicateSql("p", viewerId)}
          AND ${publishedSql("p", viewerId)})                 AS hidden_count,
      (SELECT coalesce(max(p.hidden_at)::text, '') FROM posts p
        WHERE p.group_id IN (SELECT group_id FROM viewer_groups)
          AND ${feedItemPredicateSql("p", viewerId)}
          AND ${publishedSql("p", viewerId)})                 AS max_hidden,
      -- The mark that says "the author's own held-back post went live": for
      -- them the row was already counted above, and publishing moves nothing
      -- else here that they would notice.
      (SELECT coalesce(max(p.published_at)::text, '') FROM posts p
        WHERE p.group_id IN (SELECT group_id FROM viewer_groups)
          AND ${feedItemPredicateSql("p", viewerId)}
          AND ${publishedSql("p", viewerId)})                 AS max_published,
      -- …and OSO-565, the end of the wait that publishes nothing: the video
      -- failed, the row stays the author's alone, and every mark above is
      -- exactly where it was. Not scoped to viewer_groups: it is already
      -- scoped to the viewer's OWN unpublished rows, and a mark that moves
      -- for a post outside this feed costs one extra full read of a page the
      -- author is looking at anyway — where a mark that fails to move is a
      -- card that never stops spinning.
      ${pendingMediaMarkSql(viewerId, null)}                  AS media_mark,
      (SELECT coalesce(sum(p.reply_count), 0) FROM posts p
        WHERE p.group_id IN (SELECT group_id FROM viewer_groups)
          AND ${feedItemPredicateSql("p", viewerId)}
          AND ${publishedSql("p", viewerId)})                 AS reply_total,
      (SELECT count(*) FROM reactions r
         JOIN posts rp ON rp.id = r.post_id
        WHERE rp.group_id IN (SELECT group_id FROM viewer_groups)
          AND rp.deleted_at IS NULL
          AND ${feedContainerSql("rp")})                      AS reaction_count,
      (SELECT coalesce(max(r.created_at)::text, '') FROM reactions r
         JOIN posts rp ON rp.id = r.post_id
        WHERE rp.group_id IN (SELECT group_id FROM viewer_groups)
          AND rp.deleted_at IS NULL
          AND ${feedContainerSql("rp")})                      AS max_reaction,
      (SELECT count(*) FROM bookmarks b
         JOIN posts bp ON bp.id = b.post_id
        WHERE bp.group_id IN (SELECT group_id FROM viewer_groups)
          AND ${feedContainerSql("bp")}
          AND b.user_id = ${viewerId})                        AS bookmark_count,
      (SELECT count(*) FROM poll_votes pv
         JOIN polls pl ON pl.id = pv.poll_id
         JOIN posts pp ON pp.id = pl.post_id
        WHERE pp.group_id IN (SELECT group_id FROM viewer_groups)
          AND pp.deleted_at IS NULL
          AND ${feedContainerSql("pp")})                      AS poll_vote_count,
      (SELECT coalesce(max(pv.created_at)::text, '') FROM poll_votes pv
         JOIN polls pl ON pl.id = pv.poll_id
         JOIN posts pp ON pp.id = pl.post_id
        WHERE pp.group_id IN (SELECT group_id FROM viewer_groups)
          AND pp.deleted_at IS NULL
          AND ${feedContainerSql("pp")})                      AS max_poll_vote,
      -- close_at <= now() for the same reason as the group feed's mark.
      (SELECT coalesce(md5(string_agg(
                pl.id || ':' || pl.status || ':'
                  || (pl.close_at IS NOT NULL AND pl.close_at <= now())::text,
                ',' ORDER BY pl.id
              )), '')
         FROM polls pl
         JOIN posts pp ON pp.id = pl.post_id
        WHERE pp.group_id IN (SELECT group_id FROM viewer_groups)
          AND pp.deleted_at IS NULL
          AND ${feedContainerSql("pp")})                      AS poll_mark,
      -- THE COMMENT PREVIEWS. commentPredicateSql is the same selection
      -- commentPreviewsFor renders from, written once so the fingerprint and
      -- the payload cannot disagree about what a visible comment is. All
      -- three carry publishedSql; the two commentRowSql marks below
      -- deliberately do NOT, because they watch the moment a comment is
      -- hidden or deleted and are a superset by design, and a comment that
      -- was never on this viewer's page cannot be rendered by its going away.
      (SELECT count(*) FROM posts c
        WHERE c.group_id IN (SELECT group_id FROM viewer_groups)
          AND ${commentPredicateSql("c", viewerId)}
          AND ${publishedSql("c", viewerId)})                  AS comment_count,
      (SELECT coalesce(sum(c.id), 0) FROM posts c
        WHERE c.group_id IN (SELECT group_id FROM viewer_groups)
          AND ${commentPredicateSql("c", viewerId)}
          AND ${publishedSql("c", viewerId)})                  AS max_comment_id,
      (SELECT coalesce(max(coalesce(c.edited_at, c.created_at))::text, '')
         FROM posts c
        WHERE c.group_id IN (SELECT group_id FROM viewer_groups)
          AND ${commentPredicateSql("c", viewerId)}
          AND ${publishedSql("c", viewerId)})                  AS max_comment_edited,
      (SELECT coalesce(max(c.hidden_at)::text, '') FROM posts c
        WHERE c.group_id IN (SELECT group_id FROM viewer_groups)
          AND ${commentRowSql("c")})                           AS max_comment_hidden,
      -- OSO-582: comment_count no longer rises when a moderator brings a
      -- held comment back, and max_comment_hidden FALLS. This is the mark
      -- that sees it.
      (SELECT count(*) FROM posts c
        WHERE c.group_id IN (SELECT group_id FROM viewer_groups)
          AND c.hidden_at IS NOT NULL
          AND ${commentRowSql("c")})                           AS comment_hidden_count,
      (SELECT coalesce(max(c.deleted_at)::text, '') FROM posts c
        WHERE c.group_id IN (SELECT group_id FROM viewer_groups)
          AND ${commentRowSql("c")})                           AS max_comment_deleted,
      (SELECT coalesce(md5(string_agg(
                m.group_id || ':' || m.status || ':' || m.role, ',' ORDER BY m.group_id
              )), '')
         FROM memberships m
        WHERE m.user_id = ${viewerId})                        AS membership_mark,
      (SELECT coalesce(md5(string_agg(
                g.id || ':' || g.name, ',' ORDER BY g.id
              )), '')
         FROM groups g
        WHERE g.id IN (SELECT group_id FROM viewer_groups))   AS group_mark,
      ${rsvpMarkSql(sql`a.group_id IN (SELECT group_id FROM viewer_groups)`)} AS rsvp_mark
  `;
}

export async function homeFeedFingerprint(
  ctx: DataContext,
): Promise<HomeFeedFingerprint> {
  const viewerId = ctx.viewer.id;
  const empty: HomeFeedFingerprint = {
    postCount: 0,
    maxId: 0,
    maxBumped: "",
    maxEdited: "",
    maxPinned: "",
    pinnedCount: 0,
    publicMark: "",
    hiddenCount: 0,
    maxHidden: "",
    maxPublished: "",
    mediaMark: "",
    replyTotal: 0,
    reactionCount: 0,
    maxReaction: "",
    bookmarkCount: 0,
    pollVoteCount: 0,
    maxPollVote: "",
    pollMark: "",
    commentCount: 0,
    maxCommentId: 0,
    maxCommentEdited: "",
    maxCommentHidden: "",
    commentHiddenCount: 0,
    maxCommentDeleted: "",
    membershipMark: "",
    groupMark: "",
    rsvpMark: "",
  };
  // The home feed is "my groups", and an anonymous viewer has none. The route
  // never reaches here (the visibility is `authenticated`), but a repository
  // that answered differently depending on a caller's guard is a repository
  // that eventually is called without one.
  if (viewerId == null) return empty;

  // nosemgrep: theta-drizzle-execute-dynamic -- homeFeedFingerprintQuery returns a SQL object, a sql`...` template; not a string
  const rows = await ctx.tx.execute<Record<string, string | number | null>>(
    homeFeedFingerprintQuery(ctx),
  );

  const row = rows[0] ?? {};
  const text = (name: string): string => String(row[name] ?? "");
  const count = (name: string): number => num(row[name] ?? 0);

  return {
    postCount: count("post_count"),
    maxId: count("max_id"),
    maxBumped: text("max_bumped"),
    maxEdited: text("max_edited"),
    maxPinned: text("max_pinned"),
    pinnedCount: count("pinned_count"),
    publicMark: text("public_mark"),
    hiddenCount: count("hidden_count"),
    maxHidden: text("max_hidden"),
    maxPublished: text("max_published"),
    mediaMark: text("media_mark"),
    replyTotal: count("reply_total"),
    reactionCount: count("reaction_count"),
    maxReaction: text("max_reaction"),
    bookmarkCount: count("bookmark_count"),
    pollVoteCount: count("poll_vote_count"),
    maxPollVote: text("max_poll_vote"),
    pollMark: text("poll_mark"),
    commentCount: count("comment_count"),
    maxCommentId: count("max_comment_id"),
    maxCommentEdited: text("max_comment_edited"),
    maxCommentHidden: text("max_comment_hidden"),
    commentHiddenCount: count("comment_hidden_count"),
    maxCommentDeleted: text("max_comment_deleted"),
    membershipMark: text("membership_mark"),
    groupMark: text("group_mark"),
    rsvpMark: text("rsvp_mark"),
  };
}

/** One feed item by id. `null` when absent OR invisible — the same answer. */
export async function findFeedItem(
  ctx: DataContext,
  postId: number,
): Promise<FeedPostRow | null> {
  // One post BY ITS ADDRESS (the link preview), so a public post resolves for
  // anybody — OSO-931, `publicPost` in src/db/visibility.ts.
  const rows = await hydrateFeed(ctx, [postId], {
    allowHidden: false,
    allowPublic: true,
  });
  return rows[0] ?? null;
}

/**
 * Feed items by id, in the order asked, as the feed itself would serve them
 * to this viewer: a deleted post, one in a group the viewer cannot read, and
 * one held for review that the viewer neither wrote nor moderates are absent.
 * The group chat's post cards (OSO-1610) are read through this, so a card
 * shows exactly when the post would.
 */
export async function feedItemsByIds(ctx: DataContext, postIds: number[]): Promise<FeedPostRow[]> {
  return hydrateFeed(ctx, [...new Set(postIds)]);
}

/**
 * The same read, INCLUDING a post that is hidden.
 *
 * `POST /api/v1/groups/{ref}/posts` answers 201 with the post it just created.
 * A group in `approval_mode` holds that post for review, which sets
 * `hidden_at`, so the feed predicate cannot see it — and the author still has
 * to be told what they wrote and where it went. Building the card by hand from
 * what was composed would be a second definition of what a post looks like.
 * The visibility predicate and RLS still apply: hidden is not invisible, it is
 * "not in a feed".
 *
 * `allowComment` exists because `hydrateFeed` carries `parent_id IS NULL` — a
 * feed renders roots — and that filter, reached through here, made
 * `PATCH /posts/{id}` and `POST /posts/{id}/hide` answer 404 for EVERY comment
 * id, after their writes had run and with the throw rolling them back. §2.6
 * settles it the other way: #49/#50 are "the same operation at different
 * depths, because a comment IS a post", and `CommentCapabilitiesSchema` ships
 * `can.edit`/`can.hide` on every comment, which D11 binds in both directions.
 *
 * It is opt-in rather than default because a comment appearing as a card in
 * `/feed` is the same bug in the other direction. The decision is recorded per
 * call site because the round that added the option opted two of the three
 * `findPostAsAuthor` callers in and left `GET /posts/{id}` behind, so /api/v1
 * answered 404 at the `Location` its own 201 minted:
 *
 *   `hydrateFeed` — internal, 7 callers, all root-only on purpose. The five
 *     feed reads render roots; `findFeedItem` is "one feed ITEM by id" (a
 *     legacy topic read and a `kind: "post"` link preview — a link to a
 *     comment has no page to preview); `findPostAsAuthor` is the passthrough.
 *
 *   `findPostAsAuthor` — 2 callers:
 *     routes/v1/posts.ts#readPostDetail            allowComment: TRUE
 *       one function behind `GET`, `PATCH` and `hide|unhide` on `/posts/{id}`;
 *       all three are addressed at a comment's id and advertise the affordance.
 *     routes/v1/groups.ts, the 201 of `POST /groups/{ref}/posts`   NO
 *       that route inserts a root and has no `parentId`, so its subject can
 *       never be a comment.
 *
 *   `findPostForWrite` carries no parent filter anywhere and never did; the
 *   question there is whether the ROUTE admits a comment subject, and it does
 *   at all of them but `thread-access.ts`, which looks up a root by definition.
 */
export async function findPostAsAuthor(
  ctx: DataContext,
  postId: number,
  opts: { allowComment?: boolean; allowPublic?: boolean } = {},
): Promise<FeedPostRow | null> {
  const rows = await hydrateFeed(ctx, [postId], {
    allowHidden: true,
    ...(opts.allowComment === true ? { allowComment: true } : {}),
    ...(opts.allowPublic === true ? { allowPublic: true } : {}),
  });
  return rows[0] ?? null;
}

/**
 * Turn a list of post ids into full feed rows, preserving the order of `ids`.
 *
 * The visibility predicate is applied HERE as well as in the query that
 * produced the ids, because `findFeedItem` passes an id straight from the URL.
 */
async function hydrateFeed(
  ctx: DataContext,
  ids: number[],
  opts: {
    allowHidden?: boolean;
    allowComment?: boolean;
    /**
     * OSO-931: also admit a PUBLIC post the viewer is not a member for. Only
     * for a read of one post by its address — never a feed, which would put
     * the post in every non-member's timeline.
     */
    allowPublic?: boolean;
    /**
     * OSO-2326: also admit a "Nyheder fra Theta" post (`thetaNewsReadable`).
     * The reads of one post by its address take it with `allowPublic`, and
     * `GET /theta-news` asks for it by name; a feed never does, so a Nyt post
     * is in no feed (D17).
     */
    allowThetaNews?: boolean;
  } = {},
): Promise<FeedPostRow[]> {
  if (ids.length === 0) return [];
  const viewerId = ctx.viewer.id;
  const thetaNewsArm = opts.allowPublic || opts.allowThetaNews
    ? [thetaNewsReadable(posts.id, posts.groupId, viewerId)]
    : [];

  const conditions = [
    inArray(posts.id, ids),
    isNull(posts.deletedAt),
    eq(posts.containerType, "group"),
    opts.allowPublic
      ? or(
          groupVisible(posts.groupId, viewerId),
          publicPost(posts.isPublic, posts.parentId, posts.containerType, posts.groupId),
          ...thetaNewsArm,
        )!
      : or(groupVisible(posts.groupId, viewerId), ...thetaNewsArm)!,
    /**
     * The group row is LEFT-joined so a Nyt post, whose system group
     * `groups_select` hides from every reader, still comes back; any other
     * row whose group the viewer cannot see stays out, as the inner join
     * this was kept it out.
     */
    or(isNotNull(groups.id), ...thetaNewsArm)!,
    /**
     * OSO-490 §4. A row whose video is still transcoding is its AUTHOR'S and
     * nobody else's — and this is the chokepoint every card comes through
     * (seven feed callers plus `findFeedItem` and `findPostAsAuthor`), so the
     * rule is applied ONCE here rather than at each of them. The discovery
     * queries carry it too: filtering only here would shrink a page below its
     * `limit` and make `hasMore` lie.
     */
    publishedRow(posts.publishedAt, posts.authorId, ctx.viewer),
  ];
  // See `allowComment` on `findPostAsAuthor`: a feed renders roots, and the
  // two post-scoped WRITES answer with a subject that may be a comment.
  if (!opts.allowComment) conditions.push(isNull(posts.parentId));
  /**
   * OSO-582: `heldPostVisible`, not `hidden_at IS NULL`. This is the hydrate
   * behind every feed read, so it has to admit exactly the rows the discovery
   * queries' `feedItemPredicateSql` admits — a stricter filter here would
   * shorten the page below its `limit` and make `hasMore` lie, which is the
   * argument `publishedRow` makes four lines above.
   *
   * `allowHidden` still exists and still means what it meant: `POST /groups/
   * {ref}/posts` answers 201 with a post `approval_mode` has already held, and
   * that read is addressed at one id by its own author rather than being a
   * collection. Keeping it opt-out costs nothing and keeps the two questions
   * — "is this row on a page" and "is this row the one you just wrote" —
   * apart.
   */
  if (!opts.allowHidden) {
    conditions.push(
      heldPostVisible(posts.hiddenAt, posts.staffHiddenAt, posts.authorId, posts.groupId, ctx.viewer),
    );
  }

  const rows = await ctx.tx
    .select({
      id: posts.id,
      groupId: sql<number>`${posts.groupId}`.mapWith(Number),
      // A Nyt post's group is the hidden system group: named, never read.
      groupName: sql<string>`COALESCE(${groups.name}, ${THETA_NEWS_GROUP_NAME})`,
      allowAnonymousPosts: sql<boolean>`COALESCE(${groups.allowAnonymousPosts}, false)`,
      inThetaNews: sql<boolean>`COALESCE(${posts.groupId} = (SELECT app_theta_news_group_id()), false)`,
      thetaNewsHeadline: thetaNewsPosts.headline,
      thetaNewsPublishAt: thetaNewsPosts.publishAt,
      thetaNewsCommentsClosed: thetaNewsPosts.commentsClosed,
      title: posts.title,
      bodyHtml: posts.bodyHtml,
      bodyBlocks: posts.bodyBlocks,
      /** OSO-568: travels with the row; the card is derived at render time. */
      dismissedLinkPreviewUrl: posts.dismissedLinkPreviewUrl,
      createdAt: posts.createdAt,
      bumpedAt: posts.bumpedAt,
      // /api/v1's `PostCard.editedAt`, and one of the elements the group
      // feed's `?ifChanged=` fingerprint watches: an edit replaces the body
      // AND the attachment rows, and nothing else moves when it does.
      editedAt: posts.editedAt,
      replyCount: posts.replyCount,
      pinnedAt: posts.pinnedAt,
      isPublic: sql<boolean>`COALESCE(${posts.isPublic} AND ${mayBePublicSql}, false)`,
      mayBePublic: sql<boolean>`COALESCE(${mayBePublicSql}, false)`,
      isPublicStored: posts.isPublic,
      isAnonymous: posts.isAnonymous,
      hiddenAt: posts.hiddenAt,
      /**
       * NULL WHILE THE ROW WAITS ON A TRANSCODE (OSO-490 §4). Only the author
       * can be holding one — the predicate above sees to that — and it
       * travels on the row for the reason `FeedPostRow.publishedAt` gives.
       */
      publishedAt: posts.publishedAt,
      ...authorColumns,
      broadcastId: posts.broadcastId,
      eventId: posts.eventId,
      // From the JOINED row, not `broadcasts.parent_group_id`: the join is
      // filtered by `groupListed` (below), so a Skjult parent the viewer is
      // not in names neither its name nor its id on the badge (OSO-932).
      broadcastParentId: parentGroups.id,
      broadcastParentName: parentGroups.name,
      viewerRole:
        viewerId == null
          ? sql<null>`NULL::membership_role`
          : sql<
              "member" | "moderator" | "admin" | null
            >`(SELECT vm.role FROM memberships vm
                WHERE vm.group_id = ${posts.groupId}
                  AND vm.user_id = ${viewerId}
                  AND vm.status = 'active' LIMIT 1)`,
      viewerBookmarked: bookmarkedSql(viewerId, posts.id),
      // A feed renders roots; a comment's card (`allowComment`) takes both halves.
      viewerMayBookmark: bookmarkableSql(ctx, { rows: opts.allowComment ? "any" : "roots" }),
      viewerMutedNotifications:
        viewerId == null
          ? sql<boolean>`false`
          : sql<boolean>`EXISTS (SELECT 1 FROM post_mutes pmu
                WHERE pmu.post_id = ${posts.id} AND pmu.user_id = ${viewerId})`,
      /**
       * OSO-622 — see `FeedPostRow.viewerLastSeenAt`. The unique pair
       * (user_id, post_id) on `post_reads` serves this probe, and because
       * this hydrate is the chokepoint behind every card read, the home
       * feed, the group feed and the detail page all pick the mark up here
       * and nowhere else.
       *
       * `.mapWith` is load-bearing: a raw sql`` subselect bypasses drizzle's
       * column decoders, so the timestamptz arrives as a string — and
       * `serializePostCard` calls `.toISOString()` on the value.
       */
      viewerLastSeenAt:
        viewerId == null
          ? sql<null>`NULL::timestamptz`
          : sql`(SELECT pr.last_seen_at FROM post_reads pr
                WHERE pr.post_id = ${posts.id} AND pr.user_id = ${viewerId})`.mapWith(
              (v: unknown): Date | null => (v == null ? null : new Date(v as string)),
            ),
    })
    .from(posts)
    .leftJoin(groups, eq(groups.id, posts.groupId))
    .leftJoin(thetaNewsPosts, eq(thetaNewsPosts.postId, posts.id))
    .leftJoin(users, eq(users.id, posts.authorId))
    .leftJoin(broadcasts, eq(broadcasts.id, posts.broadcastId))
    .leftJoin(
      parentGroups,
      and(
        eq(parentGroups.id, broadcasts.parentGroupId),
        groupListed(parentGroups.id, viewerId),
      ),
    )
    .where(and(...conditions));

  const byId = new Map<number, FeedPostRow>();
  for (const { thetaNewsHeadline, thetaNewsPublishAt, thetaNewsCommentsClosed, ...row } of rows) {
    const thetaNews =
      thetaNewsHeadline != null && thetaNewsPublishAt != null
        ? {
            headline: thetaNewsHeadline,
            publishAt: thetaNewsPublishAt,
            commentsClosed: thetaNewsCommentsClosed === true,
          }
        : null;
    byId.set(row.id, { ...row, thetaNews, feedAt: row.createdAt } as FeedPostRow);
  }
  return ids
    .map((id) => byId.get(id))
    .filter((row): row is FeedPostRow => row !== undefined);
}

/* comments */

/**
 * The same thing for a whole feed page, in ONE recursive walk.
 *
 * A feed page carries every visible comment of every item on it, and doing
 * that per item is how the old endpoint turned one page into forty queries
 * (`FeedItemSerializer#all_posts` has a comment about exactly this). The root
 * id is carried down the recursion so one query answers for all of them.
 */
export async function listCommentsForRoots(
  ctx: DataContext,
  rootPostIds: number[],
): Promise<Map<number, CommentRow[]>> {
  const byRoot = new Map<number, CommentRow[]>();
  if (rootPostIds.length === 0) return byRoot;

  const visibleRoots = await ctx.tx
    .select({ id: posts.id })
    .from(posts)
    .where(
      and(
        inArray(posts.id, rootPostIds),
        isNull(posts.deletedAt),
        eq(posts.containerType, "group"),
        groupVisible(posts.groupId, ctx.viewer.id),
      ),
    );
  if (visibleRoots.length === 0) return byRoot;
  // nosemgrep: theta-drizzle-sql-raw-dynamic -- ids read from `posts` just above, each through Number(); a literal list so the planner sees it
  const rootList = sql.raw(
    `(${visibleRoots.map((r) => String(Number(r.id))).join(",")})`,
  );

  /**
   * OSO-490 §4 IS IN THE WALK, not only in `hydrateComments`. Both arms carry
   * it, so a comment still waiting on its transcode prunes its subtree for
   * everyone but its author — the same call `hidden_at` makes one line above,
   * and for the same reason: a reply shown without the comment it answers
   * reproduces content nobody can see.
   */
  const rows = await ctx.tx.execute<{
    id: string | number;
    root_id: string | number;
  }>(sql`
    WITH RECURSIVE thread AS (
      SELECT c.id, c.parent_id AS root_id
        FROM posts c
       WHERE c.parent_id IN ${rootList}
         AND c.deleted_at IS NULL
         AND c.hidden_at IS NULL
         AND ${publishedSql("c", ctx.viewer.id)}
      UNION ALL
      SELECT c.id, t.root_id
        FROM posts c
        JOIN thread t ON c.parent_id = t.id
       WHERE c.deleted_at IS NULL
         AND c.hidden_at IS NULL
         AND ${publishedSql("c", ctx.viewer.id)}
    )
    SELECT id, root_id FROM thread ORDER BY id ASC
  `);

  const rootOf = new Map<number, number>();
  for (const row of rows) rootOf.set(num(row.id), num(row.root_id));

  const comments = await hydrateComments(ctx, [...rootOf.keys()]);
  for (const comment of comments) {
    const rootId = rootOf.get(comment.id);
    if (rootId == null) continue;
    const list = byRoot.get(rootId) ?? [];
    list.push(comment);
    byRoot.set(rootId, list);
  }
  return byRoot;
}

async function hydrateComments(
  ctx: DataContext,
  ids: number[],
): Promise<CommentRow[]> {
  if (ids.length === 0) return [];

  const rows = await ctx.tx
    .select({
      id: posts.id,
      parentId: posts.parentId,
      groupId: sql<number>`${posts.groupId}`.mapWith(Number),
      bodyHtml: posts.bodyHtml,
      /** OSO-568: travels with the row; the card is derived at render time. */
      dismissedLinkPreviewUrl: posts.dismissedLinkPreviewUrl,
      createdAt: posts.createdAt,
      isAnonymous: posts.isAnonymous,
      publishedAt: posts.publishedAt,
      // OSO-490 §4 BELONGS IN THE COUNTER TOO, beside `deleted_at`/`hidden_at`
      // and for the same reason: this number is on the wire ("N svar"), and
      // the walk above has already pruned a still-transcoding child from this
      // viewer's page — a count that still included it would offer a reader a
      // reply they cannot open.
      replyCount: sql<number>`(
        SELECT count(*)::int FROM posts child
         WHERE child.parent_id = ${posts.id}
           AND child.deleted_at IS NULL
           AND child.hidden_at IS NULL
           AND ${publishedSql("child", ctx.viewer.id)}
      )`,
      ...authorColumns,
    })
    .from(posts)
    .leftJoin(users, eq(users.id, posts.authorId))
    .where(
      and(
        inArray(posts.id, ids),
        isNull(posts.deletedAt),
        // THE CONTAINER TOO. A comment inside a private event's discussion is
        // not readable to everyone the hosting group admits — see
        // `postContainerVisible` in src/db/visibility.ts. This is the reader
        // that rendered `bodyHtml` and the author's name for an anonymous
        // caller on `GET /posts/{root}/comments`.
        postReadable(posts.groupId, posts.containerType, posts.containerId, ctx.viewer.id, posts.id),
        // OSO-490 §4: a comment whose video is still transcoding is its
        // AUTHOR'S alone. The walk above carries the same predicate so that
        // `hasMore` and the paging counts agree with what is hydrated here.
        publishedRow(posts.publishedAt, posts.authorId, ctx.viewer),
      ),
    )
    .orderBy(asc(posts.id));

  return rows as CommentRow[];
}

/* fan-out reads */

/** Attachments for a batch of posts, in display order. */
export async function attachmentsFor(
  ctx: DataContext,
  postIds: number[],
): Promise<Map<number, AttachmentRow[]>> {
  const byPost = new Map<number, AttachmentRow[]>();
  if (postIds.length === 0) return byPost;

  const rows = await ctx.tx
    .select({
      id: postAttachments.id,
      postId: postAttachments.postId,
      uploadId: postAttachments.uploadId,
      position: postAttachments.position,
      kind: postAttachments.kind,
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
      altText: postAttachments.altText,
    })
    .from(postAttachments)
    .innerJoin(uploads, eq(uploads.id, postAttachments.uploadId))
    .innerJoin(posts, eq(posts.id, postAttachments.postId))
    .where(
      and(
        inArray(postAttachments.postId, postIds),
        /**
         * OSO-490 §4. A PUBLISHED post's non-ready attachments are its
         * author's alone.
         *
         * The `published` predicate cannot reach this case: it hides a row
         * that is WAITING, and a post edited to add a video is not waiting —
         * §2 keeps it published, because un-publishing a live post to encode
         * an afterthought would delete it from everybody's feed. So the post
         * stays, and the attachment that has nothing behind it does not
         * travel. A player over a URL that 404s is the exact thing this whole
         * feature exists to prevent.
         */
        sql`(${uploads.status} = 'ready' OR ${posts.authorId} = ${ctx.viewer.id ?? -1})`,
      ),
    )
    .orderBy(asc(postAttachments.postId), asc(postAttachments.position));

  for (const row of rows) {
    const list = byPost.get(row.postId) ?? [];
    list.push(row as AttachmentRow);
    byPost.set(row.postId, list);
  }
  return byPost;
}

/**
 * Reaction counts per post, plus whether the viewer is one of the reactors,
 * in the order each emoji was first used (OSO-1242, as `reactionCounts`).
 *
 * There is no `reaction_counts` cache table any more (quirk Q2): this is the
 * GROUP BY it was a denormalisation of, over the indexed
 * `reactions(post_id, emoji)`.
 */
export async function reactionCountsFor(
  ctx: DataContext,
  postIds: number[],
): Promise<Map<number, ReactionCountRow[]>> {
  const byPost = new Map<number, ReactionCountRow[]>();
  if (postIds.length === 0) return byPost;
  const viewerId = ctx.viewer.id;

  const rows = await ctx.tx
    .select({
      postId: reactions.postId,
      emoji: reactions.emoji,
      count: sql<number>`count(*)::int`,
      url: sql<string | null>`max(${reactions.customEmojiUrl})`,
      mine:
        viewerId == null
          ? sql<boolean>`false`
          : sql<boolean>`bool_or(${reactions.userId} = ${viewerId})`,
    })
    .from(reactions)
    .where(inArray(reactions.postId, postIds))
    .groupBy(reactions.postId, reactions.emoji)
    .orderBy(reactions.postId, sql`min(${reactions.createdAt})`, asc(reactions.emoji));

  for (const row of rows) {
    const list = byPost.get(row.postId) ?? [];
    list.push(row as ReactionCountRow);
    byPost.set(row.postId, list);
  }
  return byPost;
}

/**
 * The viewer's MOST RECENT reaction emoji per post, or nothing: the summary's
 * `mine` (see `findViewerReaction`).
 */
export async function ownReactionsFor(
  ctx: DataContext,
  postIds: number[],
): Promise<Map<number, string>> {
  const byPost = new Map<number, string>();
  const viewerId = ctx.viewer.id;
  if (viewerId == null || postIds.length === 0) return byPost;

  const rows = await ctx.tx
    .select({ postId: reactions.postId, emoji: reactions.emoji })
    .from(reactions)
    .where(
      and(inArray(reactions.postId, postIds), eq(reactions.userId, viewerId)),
    )
    .orderBy(asc(reactions.createdAt), asc(reactions.id));

  // Oldest first, so the last write per post is the most recent.
  for (const row of rows) byPost.set(row.postId, row.emoji);
  return byPost;
}

/**
 * The poll facts the voter-stack gate is decided from. Every caller already
 * holds all five — they are columns on `polls`, the viewer's own ballot, and
 * the group relationship every card already resolves to compute `can` — so
 * asking for them costs nothing and makes the gate impossible to bypass.
 */
export interface PollVoterSubject {
  id: number;
  votersVisible: boolean;
  /** `polls.results`: "always" | "on_vote" | "on_close" | "staff_only". */
  results: string;
  status: string;
  /** `polls.close_at` — with `status`, the whole of "is it closed". */
  closeAt: Date | null;
  /** Whether THIS viewer has voted in this poll — the `on_vote` arm. */
  viewerHasVoted: boolean;
  /**
   * `PostViewer.isActiveMember` for the group this poll's post sits in — arm 2.
   * PER POLL rather than per request because a home-feed page spans groups,
   * which is the same reason `assembleCards` takes a `viewerOf` function.
   */
  viewerIsActiveMember: boolean;
}

/**
 * May this viewer see who voted? — the whole rule, in one place.
 *
 * Four arms, and all four have to hold.
 *
 *  1. `votersVisible`. An anonymous poll ("ikke anonym" unticked) has no
 *     public ballot at all.
 *
 *  2. THE VIEWER IS AN ACTIVE MEMBER of the group the poll's post sits in.
 *     `app_can_see_group_content` (drizzle/0001) admits any `public_group`
 *     with no membership and no session, so without this arm a passer-by
 *     reading `GET /api/v1/posts/{id}` on a public group was handed every
 *     voter's real name, numeric id and avatar — a roster of that group's
 *     members plus how each one voted, to somebody the group never admitted.
 *
 *     The same term `pollCapabilities` uses, deliberately: being able to READ
 *     a public group is not being able to take part in it or to enumerate the
 *     people in it (§2.6 gives voting the `member` rule; ruling 4 makes the
 *     same call for comments and reactions). It intersects with arm 3 rather
 *     than overriding it — `staff_only` means staff AMONG the members, because
 *     ruling 3 gives platform staff no ambient READ bypass. `isActiveMember`
 *     implies a session, so signed-out is covered.
 *
 *  3. `results` PERMITS IT. The column has always carried when a poll's
 *     results may be looked at, and nothing in the port ever read it:
 *     `staff_only` needs platform staff, `on_close` needs the poll closed,
 *     `on_vote` needs this viewer to have voted. An unrecognised value fails
 *     CLOSED — a typo in a column must not open a ballot.
 *
 *  4. Implied by the caller: the poll is on a post the viewer can already
 *     read. Every path here runs inside `withData()` behind `postReadable`.
 *
 * THE COUNTS ARE GATED TOO, BY ARM 3 ALONE — `pollResultsVisibleTo` below.
 * `voterCount` and each option's `voteCount` were unconditional from the port
 * until OSO-462 part (a): a `staff_only` poll read by a plain member returned
 * `voters: []` and then handed over the complete tally the bars are drawn
 * from, so `results` hid the names and not the result. The counts do not take
 * arms 1 and 2: an anonymous poll still has a result, and a public group's
 * result was always readable by whoever could read the post. What they share
 * with the identities is the `results` rule, and they share it by calling the
 * same function rather than restating it.
 */
export function pollVotersVisibleTo(ctx: DataContext, poll: PollVoterSubject): boolean {
  if (!poll.votersVisible) return false;
  if (!poll.viewerIsActiveMember) return false;
  return pollResultsVisibleTo(ctx, poll);
}

/** The facts arm 3 is decided from — what `pollVotersVisibleTo` needs minus arms 1 and 2. */
export type PollResultSubject = Pick<
  PollVoterSubject,
  "results" | "status" | "closeAt" | "viewerHasVoted"
>;

/**
 * MAY THIS VIEWER SEE THE RESULT? — arm 3 of `pollVotersVisibleTo`, on its own.
 *
 * `polls.results` says when a poll's result may be looked at, and this is the
 * one reading of it: the voter stack applies it (through `pollVotersVisibleTo`)
 * and so do `voterCount`/`voteCount` (through `PollRow.resultsVisible`,
 * OSO-462). An unrecognised value fails CLOSED — a typo in a column must not
 * open a result.
 */
export function pollResultsVisibleTo(ctx: DataContext, poll: PollResultSubject): boolean {
  const viewer = ctx.viewer;
  switch (poll.results) {
    case "always":
      return true;
    case "on_vote":
      return poll.viewerHasVoted;
    case "on_close":
      // `status` OR a `close_at` that has passed — one derivation, shared with
      // `pollCapabilities` and the vote endpoint (OSO-462). Reading `status`
      // alone made this arm unreachable: nothing ever writes `closed`, so an
      // `on_close` ballot stayed hidden forever rather than until the moment
      // the author chose.
      return pollIsClosed(poll);
    case "staff_only":
      return viewer.isStaff;
    default:
      return false;
  }
}

/**
 * Who voted for what — batched, capped, and only where the poll allows it.
 *
 * OSO-447: a non-anonymous poll used to draw a stack of avatars under each
 * bar, and the port dropped it. The legacy payload called it
 * `preloaded_voters` and carried up to ten users per option.
 *
 * One window function for the whole page, not a query per option — the shape
 * `eventsRepo.goingAvatars` uses, for the same reason: a feed page can hold
 * several polls with several options each, and asking per option is the N+1
 * `modules/content/assemble.ts` exists to prevent.
 *
 * The privacy rule is applied HERE, by this function, not by its callers: it
 * takes the poll ROWS and runs `pollVotersVisibleTo` over them itself, so a
 * ballot the viewer may not see is never SELECTed. It took bare ids and
 * trusted each caller to pre-filter; two callers got that right and the third
 * — whenever it is written — would have shipped an anonymous poll's ballot.
 *
 * Order is `(created_at, user_id)` — the order the votes were cast, which is
 * what the legacy stack showed, with the voter as tie-break because
 * `poll_votes` has no `id` (it is keyed on `(poll_option_id, user_id)`). The
 * tie-break is not decoration: §1.10 says an embedded array that reorders
 * between two identical reads moves the state token, so a feed polling at 1 Hz
 * would report a change every second.
 *
 * A soft-deleted voter is still in the stack, because they are still in
 * `voteCount`: filtering `users.deleted_at` here and not there gave three
 * votes, two faces and a permanent "+1" corresponding to nobody.
 */
export const POLL_VOTER_LIMIT = 10;

export async function pollVotersByOption(
  ctx: DataContext,
  polls: PollVoterSubject[],
  perOption = POLL_VOTER_LIMIT,
): Promise<Map<string, PollVoterRow[]>> {
  const byDigest = new Map<string, PollVoterRow[]>();
  const pollIds = polls
    .filter((poll) => pollVotersVisibleTo(ctx, poll))
    .map((poll) => poll.id);
  if (pollIds.length === 0) return byDigest;

  const rows = await ctx.tx.execute<{
    poll_id: number;
    digest: string;
    user_id: number;
    name: string | null;
    avatar_upload_id: number | null;
    name_verified: boolean;
  }>(sql`
    SELECT poll_id, digest, user_id, name, avatar_upload_id, name_verified FROM (
      SELECT o.poll_id, o.digest, u.id AS user_id, u.name, u.avatar_upload_id, u.name_verified,
             row_number() OVER (PARTITION BY v.poll_option_id
                                ORDER BY v.created_at, v.user_id) AS rn
        FROM poll_votes v
        JOIN poll_options o ON o.id = v.poll_option_id
        JOIN users u ON u.id = v.user_id
       WHERE v.poll_id IN ${pollIds}
    ) ranked
    WHERE rn <= ${perOption}
    ORDER BY poll_id, digest, rn
  `);

  for (const row of rows) {
    // Keyed by (poll, digest): a digest is unique within a poll, not across.
    const key = `${Number(row.poll_id)}:${row.digest}`;
    const list = byDigest.get(key) ?? [];
    list.push({
      userId: Number(row.user_id),
      name: row.name,
      avatarUploadId: row.avatar_upload_id == null ? null : Number(row.avatar_upload_id),
      nameVerified: Boolean(row.name_verified),
    });
    byDigest.set(key, list);
  }
  return byDigest;
}

/** Polls attached to a batch of posts, with option tallies and the viewer's votes. */
export async function pollsFor(
  ctx: DataContext,
  postIds: number[],
  /**
   * The posts whose group the viewer is an ACTIVE MEMBER of — arm 2 of
   * `pollVotersVisibleTo`, which only the caller can answer because a home
   * feed spans groups. REQUIRED, so a new call site has to find out rather
   * than default to `true` and ship a public group's roster to a passer-by.
   */
  memberPostIds: ReadonlySet<number>,
): Promise<Map<number, PollRow[]>> {
  const byPost = new Map<number, PollRow[]>();
  if (postIds.length === 0) return byPost;
  const viewerId = ctx.viewer.id;

  const pollRows = await ctx.tx
    .select({
      id: polls.id,
      postId: polls.postId,
      name: polls.name,
      type: polls.type,
      status: polls.status,
      results: polls.results,
      votersVisible: polls.votersVisible,
      chartType: polls.chartType,
      min: polls.min,
      max: polls.max,
      closeAt: polls.closeAt,
      voters: sql<number>`(
        SELECT count(DISTINCT pv.user_id)::int FROM poll_votes pv
         WHERE pv.poll_id = ${polls.id}
      )`,
    })
    .from(polls)
    .where(inArray(polls.postId, postIds))
    // A post's polls in the order they were written: `replacePolls` stamps
    // each with its own clock_timestamp(). By id until OSO-883 made ids random.
    .orderBy(asc(polls.postId), asc(polls.createdAt), asc(polls.id));

  if (pollRows.length === 0) return byPost;
  const pollIds = pollRows.map((p) => p.id);

  const optionRows = await ctx.tx
    .select({
      pollId: pollOptions.pollId,
      digest: pollOptions.digest,
      html: pollOptions.html,
      votes: sql<number>`(
        SELECT count(*)::int FROM poll_votes pv
         WHERE pv.poll_option_id = ${pollOptions.id}
      )`,
    })
    .from(pollOptions)
    .where(inArray(pollOptions.pollId, pollIds))
    .orderBy(asc(pollOptions.pollId), asc(pollOptions.position), asc(pollOptions.id));

  const myVotes = new Map<number, string[]>();
  if (viewerId != null) {
    const voteRows = await ctx.tx
      .select({ pollId: pollVotes.pollId, digest: pollOptions.digest })
      .from(pollVotes)
      .innerJoin(pollOptions, eq(pollOptions.id, pollVotes.pollOptionId))
      .where(
        and(inArray(pollVotes.pollId, pollIds), eq(pollVotes.userId, viewerId)),
      )
      /**
       * ORDERED, and it had no ORDER BY at all before.
       *
       * `myVotes` is a rendered array, and `reactionsRepo.viewerPollVotes` —
       * which builds the SAME field for the vote endpoints' response — orders
       * by `(position, id)`. Without this the feed card and the vote response
       * disagreed about the ORDER of a multiple-choice ballot, so splicing the
       * vote response in and then polling the feed made the selection appear
       * to reshuffle. It also made the `?ifChanged=` payload unstable between
       * two identical reads, which is the same class of bug QR7 records for
       * the reactor sheet.
       */
      .orderBy(asc(pollOptions.position), asc(pollOptions.id));
    for (const row of voteRows) {
      const list = myVotes.get(row.pollId) ?? [];
      list.push(row.digest);
      myVotes.set(row.pollId, list);
    }
  }

  /**
   * OSO-447. The whole poll row goes over and `pollVotersByOption` decides —
   * see `pollVotersVisibleTo`. A ballot this viewer may not see is never read,
   * and the query is skipped outright when the page has none, which is the
   * common case. It runs AFTER `myVotes` because the `on_vote` arm is about
   * this viewer's own ballot.
   */
  const voterRows = await pollVotersByOption(
    ctx,
    pollRows.map((poll) => ({
      id: poll.id,
      votersVisible: poll.votersVisible,
      results: poll.results,
      status: poll.status,
      closeAt: poll.closeAt,
      viewerHasVoted: (myVotes.get(poll.id) ?? []).length > 0,
      viewerIsActiveMember: memberPostIds.has(poll.postId),
    })),
  );

  for (const poll of pollRows) {
    const options = optionRows
      .filter((o) => o.pollId === poll.id)
      .map((o) => ({
        id: o.digest,
        html: o.html,
        votes: o.votes,
        voters: voterRows.get(`${poll.id}:${o.digest}`) ?? [],
      }));
    const list = byPost.get(poll.postId) ?? [];
    list.push({
      id: poll.id,
      postId: poll.postId,
      name: poll.name,
      type: poll.type,
      closeAt: poll.closeAt,
      status: poll.status,
      results: poll.results,
      votersVisible: poll.votersVisible,
      chartType: poll.chartType,
      min: poll.min,
      max: poll.max,
      voters: poll.voters,
      resultsVisible: pollResultsVisibleTo(ctx, {
        results: poll.results,
        status: poll.status,
        closeAt: poll.closeAt,
        viewerHasVoted: (myVotes.get(poll.id) ?? []).length > 0,
      }),
      options,
      currentUserVotes: myVotes.get(poll.id) ?? [],
    });
    byPost.set(poll.postId, list);
  }
  return byPost;
}

/**
 * The ancestor-group affiliation chip: an author who actively ADMINS an
 * ancestor of the group the content sits in gets a chip naming it
 * (`Theta::Affiliations.context_for_category`). Since OSO-1375 the tree is
 * three deep, so it names the NEAREST such ancestor the viewer may list (D6).
 * One query for a whole page.
 *
 * Only an ancestor LISTED to the viewer is named (`groupListed`, OSO-932): a
 * public sub-group of a Skjult parent must not hand its readers the parent's
 * name and link, and an outsider never learns a members-only one's (D4).
 */
export async function affiliationsFor(
  ctx: DataContext,
  pairs: { userId: number; groupId: number }[],
): Promise<Map<string, AffiliationRow>> {
  const found = new Map<string, AffiliationRow>();
  const userIds = [...new Set(pairs.map((p) => p.userId))];
  const groupIds = [...new Set(pairs.map((p) => p.groupId))];
  if (userIds.length === 0 || groupIds.length === 0) return found;

  // Aliases `ag`/`ap`/`am`, never `g`: the visibility predicates alias
  // `groups AS g` internally and would shadow it (see data/discovery.ts).
  const rows = (await ctx.tx.execute(sql`
    SELECT DISTINCT ON (am.user_id, ag.id)
           am.user_id AS "userId", ag.id AS "groupId", ap.id AS "parentGroupId", ap.name AS "parentName"
      FROM groups ag
      CROSS JOIN LATERAL app_group_ancestors(ag.id) anc
      JOIN groups ap ON ap.id = anc.group_id AND ap.deleted_at IS NULL
      JOIN memberships am ON am.group_id = ap.id
                         AND am.user_id = ANY (${`{${userIds.join(",")}}`}::bigint[])
                         AND am.status = 'active'
                         AND am.role = 'admin'
     WHERE ag.id = ANY (${`{${groupIds.join(",")}}`}::bigint[])
       AND ${groupListed(sql`ap.id`, ctx.viewer.id)}
     ORDER BY am.user_id, ag.id, anc.distance
  `)) as unknown as Array<{ userId: number | string; groupId: number | string; parentGroupId: number | string; parentName: string }>;

  for (const row of rows) {
    const r: AffiliationRow = {
      userId: Number(row.userId),
      groupId: Number(row.groupId),
      parentGroupId: Number(row.parentGroupId),
      parentName: row.parentName,
    };
    found.set(`${r.userId}:${r.groupId}`, r);
  }
  return found;
}

/* writes */

/** The post plus every permission fact a write path needs. Null when invisible. */
export async function findPostForWrite(
  ctx: DataContext,
  postId: number,
  /**
   * OSO-931: also admit a PUBLIC post (`publicPost`) to a viewer the group
   * rule refuses. Opt-in per call site, because this reader is also the
   * subject of every write and of `GET /posts/{id}/comments` — and a public
   * post's thread stays members-only. Opted in: the detail read
   * (`readPostDetail`) and the public/private toggle, whose author may have
   * left the group since.
   */
  opts: { allowPublic?: boolean } = {},
): Promise<PostForWrite | null> {
  const viewerId = ctx.viewer.id;
  const readable = postReadable(
    posts.groupId,
    posts.containerType,
    posts.containerId,
    viewerId,
    posts.id,
  );

  const rows = await ctx.tx
    .select({
      id: posts.id,
      parentId: posts.parentId,
      eventId: posts.eventId,
      groupId: posts.groupId,
      containerType: posts.containerType,
      containerId: sql<number>`${posts.containerId}`.mapWith(Number),
      authorId: posts.authorId,
      bodyRaw: posts.bodyRaw,
      bodyHtml: posts.bodyHtml,
      publishedAt: posts.publishedAt,
      isAnonymous: posts.isAnonymous,
      createdAt: posts.createdAt,
      deletedAt: posts.deletedAt,
      hiddenAt: posts.hiddenAt,
      staffHiddenAt: posts.staffHiddenAt,
      pinnedAt: posts.pinnedAt,
      isPublic: posts.isPublic,
      mayBePublic: sql<boolean>`COALESCE(${mayBePublicSql}, false)`,
      allowAnonymousPosts: sql<boolean>`COALESCE(${groups.allowAnonymousPosts}, false)`,
      moderationMode: sql<"flag_mode" | "approval_mode">`COALESCE(${groups.moderationMode}, 'flag_mode')`,
      inThetaNews: sql<boolean>`COALESCE(${posts.groupId} = (SELECT app_theta_news_group_id()), false)`,
      viewerRole:
        viewerId == null
          ? sql<null>`NULL::membership_role`
          : sql<"member" | "moderator" | "admin" | null>`(
              SELECT vm.role FROM memberships vm
               WHERE vm.group_id = ${posts.groupId}
                 AND vm.user_id = ${viewerId}
                 AND vm.status = 'active' LIMIT 1)`,
      viewerStatus:
        viewerId == null
          ? sql<null>`NULL::membership_status`
          : sql<PostForWrite["viewerStatus"]>`(
              SELECT vm.status FROM memberships vm
               WHERE vm.group_id = ${posts.groupId}
                 AND vm.user_id = ${viewerId} LIMIT 1)`,
      viewerParentAdmin:
        viewerId == null
          ? sql<boolean>`false`
          : sql<boolean>`EXISTS (
              SELECT 1 FROM memberships vpm
               WHERE vpm.user_id = ${viewerId}
                 AND vpm.status = 'active'
                 AND vpm.role = 'admin'
                 AND vpm.group_id = (SELECT pg.parent_id FROM groups pg WHERE pg.id = ${posts.groupId}))`,
    })
    .from(posts)
    .leftJoin(groups, eq(groups.id, posts.groupId))
    .where(
      and(
        eq(posts.id, postId),
        /**
         * `postReadable`, not `postVisible`: the group half AND the container
         * half. This reader resolves the subject for
         * `GET /posts/{id}/comments`, `DELETE /posts/{id}`, the hide verbs and
         * the comment write, and it carried only the denormalised `group_id` —
         * so a PRIVATE event filed under a PUBLIC group had its discussion,
         * its authors' names and its reactions served to ANONYMOUS through
         * `/posts/{root}/comments`, while every `/events/*` route 404'd the
         * same principal. See the header on `postContainerVisible` in
         * src/db/visibility.ts.
         */
        opts.allowPublic
          ? or(
              readable,
              publicPost(posts.isPublic, posts.parentId, posts.containerType, posts.groupId),
            )
          : readable,
      ),
    )
    .limit(1);

  const row = rows[0];
  if (!row) return null;

  const rootId = row.parentId == null ? row.id : await rootIdOf(ctx, row.id);
  const thetaNewsCommentsClosed = row.inThetaNews
    ? (
        await ctx.tx
          .select({ closed: thetaNewsPosts.commentsClosed })
          .from(thetaNewsPosts)
          .where(eq(thetaNewsPosts.postId, rootId))
      )[0]?.closed === true
    : false;
  return { ...row, rootId, thetaNewsCommentsClosed } as PostForWrite;
}

/**
 * Walk up to the top-level post of a thread.
 *
 * The walk itself is `rootPostIdSql` in `src/data/thread.ts` — shared with the
 * notification producers, which is what stops "which thread is this in?" from
 * having two answers. See that file.
 */
async function rootIdOf(ctx: DataContext, postId: number): Promise<number> {
  const rows = await ctx.tx.execute<{ root_id: string | number | null }>(
    sql`SELECT ${rootPostIdSql(postId)} AS root_id`,
  );
  const first = [...rows][0];
  return first?.root_id == null ? postId : num(first.root_id);
}

/**
 * IS THIS POST HANGING FROM A THREAD THAT HAS BEEN WITHDRAWN?
 *
 * A CHEAP PROBE, NOT THE RULE. It answers "is there a thread question to ask
 * about this id at all", so the routes that come through
 * `routes/v1/posts.ts#requireReactablePost` — both reaction verbs, the reactor
 * list and both poll-vote verbs — can skip the three reads
 * `requireReadableThread` costs on the overwhelmingly common path, where the
 * root is neither held nor deleted. WHO may still act inside a withdrawn
 * thread is decided by that function and by nothing here; this one takes no
 * viewer on purpose, so it cannot become a second spelling of the rule.
 *
 * Why those routes needed it: `reactionsRepo.findVisiblePost` filters
 * `hidden_at IS NULL` on the ROW for everybody, and that was true of the row
 * and false of the THREAD: a visible COMMENT under a HELD ROOT passed the
 * filter. MEASURED before the fix — public group G, root R held, member `m`
 * who authored comment C inside it:
 *
 *   GET /api/v1/posts/{C}            -> 404
 *   GET /api/v1/posts/{R}/comments   -> 404
 *   PUT /api/v1/posts/{C}/reaction   -> 200   <- the door
 *   PUT /api/v1/posts/{missing}/reaction -> 404
 *
 * Post ids are one sequence, so the 200-vs-404 split enumerates which ids are
 * comments inside withdrawn threads (§1.5, D7), and it let a principal the
 * hold was applied against keep interacting with what is inside it.
 *
 * THE ROOT AND NOT EVERY ANCESTOR, because that is what the read rule checks
 * too — one definition of "which thread is this in", `rootPostIdSql`, shared
 * with `findPostForWrite` and the notification producers.
 */
export async function threadRootWithheld(
  ctx: DataContext,
  postId: number,
): Promise<boolean> {
  const rows = await ctx.tx.execute<{ withheld: boolean }>(
    sql`SELECT EXISTS (
          SELECT 1 FROM posts r
           WHERE r.id = ${rootPostIdSql(postId)}
             AND r.id <> ${postId}
             AND (r.hidden_at IS NOT NULL OR r.deleted_at IS NOT NULL)
        ) AS withheld`,
  );
  return [...rows][0]?.withheld === true;
}

export interface GroupWriteTarget {
  id: number;
  allowAnonymousPosts: boolean;
  moderationMode: "flag_mode" | "approval_mode";
}

/** The group a new post is being written into, if the viewer may see it. */
export async function findGroupForWrite(
  ctx: DataContext,
  groupId: number,
): Promise<GroupWriteTarget | null> {
  const rows = await ctx.tx
    .select({
      id: groups.id,
      allowAnonymousPosts: groups.allowAnonymousPosts,
      moderationMode: groups.moderationMode,
    })
    .from(groups)
    .where(
      and(
        eq(groups.id, groupId),
        isNull(groups.deletedAt),
        groupVisible(groups.id, ctx.viewer.id),
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}

/**
 * Resolve `@[42]` mention candidates to real accounts. THE ONLY MENTION
 * LOOKUP THERE IS: its handle twin, `lookupUsernames`, matched
 * `users.username_lower` and was deleted with the column (O-22,
 * drizzle/0023). An id that resolves to nothing stays the literal `@[42]`.
 *
 * `deleted_at IS NULL`, because a mention resolving to a deleted account would
 * file a `post_mentions` row nothing can render.
 */
export async function lookupUserIds(
  ctx: DataContext,
  ids: number[],
): Promise<{ id: number; name: string | null }[]> {
  const unique = [...new Set(ids)].filter((id) => Number.isInteger(id) && id > 0);
  if (unique.length === 0) return [];
  return ctx.tx
    .select({ id: users.id, name: users.name })
    .from(users)
    .where(and(inArray(users.id, unique), isNull(users.deletedAt)));
}

export interface NewPostInput {
  groupId: number;
  parentId: number | null;
  /**
   * Where the post lives, when it is not the group itself: a comment on a
   * post in an EVENT's discussion lives in that event, like its root, so the
   * event's visibility rule (`postReadable`) covers the whole thread — a
   * private event's comments must not read as the public group's. Defaults
   * to the group.
   */
  container?: { type: "group" | "event"; id: number };
  authorId: number;
  bodyRaw: string;
  bodyHtml: string;
  bodyBlocks: Block[];
  title: string | null;
  isAnonymous: boolean;
  /** The link whose preview the author closed in the composer (OSO-568). */
  dismissedLinkPreviewUrl: string | null;
  hidden: boolean;
  /**
   * The connected app it came in through (contracts §4, `posts.via_app_id`) —
   * the App API's posts only. Absent: an ordinary post.
   */
  viaAppId?: number | null;
}

export interface NewAttachment {
  uploadId: number;
  kind: "image" | "video" | "audio" | "file";
  /**
   * The picture's description (OSO-1339), already shaped by
   * `resolveStructured` (an image's only, trimmed, blank as `null`): a string
   * sets it, `null` clears it, absent leaves it — an old client that never
   * sends one keeps what is there (`replaceAttachments` carries it over).
   */
  altText?: string | null | undefined;
}

/** Insert a post (or comment) with its attachments and resolved mentions. */
export async function insertPost(
  ctx: DataContext,
  input: NewPostInput,
  attachments: NewAttachment[],
  mentionUserIds: number[],
): Promise<{ id: number; createdAt: Date }> {
  const now = new Date();
  const rows = await ctx.tx
    .insert(posts)
    .values({
      containerType: input.container?.type ?? "group",
      containerId: input.container?.id ?? input.groupId,
      groupId: input.groupId,
      parentId: input.parentId,
      authorId: input.authorId,
      bodyRaw: input.bodyRaw,
      bodyHtml: input.bodyHtml,
      bodyBlocks: input.bodyBlocks,
      title: input.title,
      isAnonymous: input.isAnonymous,
      dismissedLinkPreviewUrl: input.dismissedLinkPreviewUrl,
      ...(input.viaAppId != null ? { viaAppId: input.viaAppId } : {}),
      bumpedAt: now,
      ...(input.hidden ? { hiddenAt: now, hiddenReason: HELD_REASON } : {}),
    })
    .returning({ id: posts.id, createdAt: posts.createdAt });

  const row = rows[0];
  if (!row) throw new Error("post insert returned no row");

  await replaceAttachments(ctx, row.id, attachments);
  await replaceMentions(ctx, row.id, mentionUserIds);
  return row;
}

export async function replaceAttachments(
  ctx: DataContext,
  postId: number,
  attachments: NewAttachment[],
): Promise<void> {
  // What the rows said is read back off the DELETE itself, so an attachment
  // the write named without an `altText` keeps its description (OSO-1339).
  const before = await ctx.tx
    .delete(postAttachments)
    .where(eq(postAttachments.postId, postId))
    .returning({ uploadId: postAttachments.uploadId, altText: postAttachments.altText });
  if (attachments.length === 0) return;
  const kept = new Map(before.map((r) => [r.uploadId, r.altText]));
  await ctx.tx.insert(postAttachments).values(
    attachments.map((a, index) => ({
      postId,
      uploadId: a.uploadId,
      position: index,
      kind: a.kind,
      // Shaped once, in `resolveStructured`: absent keeps what the row had.
      altText: a.altText === undefined ? (kept.get(a.uploadId) ?? null) : a.altText,
    })),
  );
}

/** A post's picture descriptions as stored, for `moderationVerdict` on an edit (OSO-1535). */
export async function attachmentDescriptions(ctx: DataContext, postId: number): Promise<string[]> {
  const rows = await ctx.tx
    .select({ altText: postAttachments.altText })
    .from(postAttachments)
    .where(and(eq(postAttachments.postId, postId), isNotNull(postAttachments.altText)))
    .orderBy(postAttachments.position);
  return rows.flatMap((r) => (r.altText ? [r.altText] : []));
}

export async function replaceMentions(
  ctx: DataContext,
  postId: number,
  userIds: number[],
): Promise<void> {
  await ctx.tx.delete(postMentions).where(eq(postMentions.postId, postId));
  if (userIds.length === 0) return;
  await ctx.tx
    .insert(postMentions)
    .values([...new Set(userIds)].map((userId) => ({ postId, userId })));
}

export async function updatePostBody(
  ctx: DataContext,
  postId: number,
  body: {
    bodyRaw: string;
    bodyHtml: string;
    bodyBlocks: Block[];
    /**
     * §1.7: PRESENT means set (and `null` means clear), ABSENT means leave.
     * The distinction is the reason this is an optional key rather than a
     * `string | null` — a PATCH that did not mention the title must not wipe
     * one, and `composePost` cannot express that because it returns a title
     * either way.
     */
    title?: string | null;
    /**
     * §1.7 again, and for OSO-568 the distinction is the whole point: the post
     * and comment editors carry no link-preview UI, so an ordinary text edit
     * must not touch what the author dismissed in the composer.
     */
    dismissedLinkPreviewUrl?: string | null;
  },
): Promise<void> {
  await ctx.tx
    .update(posts)
    .set({
      bodyRaw: body.bodyRaw,
      bodyHtml: body.bodyHtml,
      bodyBlocks: body.bodyBlocks,
      editedAt: new Date(),
      ...("title" in body ? { title: body.title ?? null } : {}),
      ...("dismissedLinkPreviewUrl" in body
        ? { dismissedLinkPreviewUrl: body.dismissedLinkPreviewUrl ?? null }
        : {}),
    })
    .where(eq(posts.id, postId));
}

/**
 * Delete a post.
 *
 * SOFT, and immediate. Discourse's grace-period branch left the post fully
 * visible for 24 hours with its body rewritten to "(emne slettet af
 * forfatteren)", and for a Theta group moderator deleting somebody else's post
 * it matched no branch at all — the post silently survived while the API
 * answered success (OSO-305). Here `deleted_at` is set now, and every read
 * predicate in this file already filters on it.
 *
 * AND WHEN THE DELETER IS THE AUTHOR, THE WORDS GO TOO — OSO-696. Body, title,
 * attachments, mentions, polls and the excerpts notifications copied from it,
 * in this transaction; the row stays as the placeholder its thread hangs off.
 * `app_scrub_author_deleted_post` (drizzle/0053) decides "actor is author"
 * itself, from the `deleted_by_id` written here, so a moderator's removal —
 * from the ⋮-menu or the queue — passes through it untouched. It is SECURITY
 * DEFINER because the notifications belong to their recipients, and it runs
 * AFTER the flag is set because that flag is its guard.
 */
export async function softDeletePost(
  ctx: DataContext,
  postId: number,
  deletedById: number,
): Promise<void> {
  await ctx.tx
    .update(posts)
    .set({ deletedAt: new Date(), deletedById })
    .where(eq(posts.id, postId));
  await ctx.tx.execute(sql`SELECT app_scrub_author_deleted_post(${postId})`);
}

/**
 * SERIALIZE THE REMOVALS OF ONE POST — OSO-663.
 *
 * `POST /posts/{id}/hide` and `DELETE /posts/{id}` are check-then-write: they
 * read the row, refuse on `hiddenAt`/`deletedAt`, then write and NOTIFY THE
 * AUTHOR. Under READ COMMITTED two moderators acting at the same instant both
 * read the row as live, both pass their guard, and the author is told twice
 * that their post was rejected — the exact double notification
 * `reviewFlagIfPending` was made conditional to prevent on the queue's side.
 *
 * There is no flag row to claim here, and the delete cannot claim its own row
 * first: `app_can_see_post` filters a soft-deleted post, so the notification
 * has to be built BEFORE the write (that is also what keeps the excerpt real).
 * So the two halves are serialised instead, the way `src/data/context.ts`
 * prescribes for a check-then-write with no constraint to lean on — and
 * `group_rules` already takes a subject-scoped one this way rather than
 * through `lockActor`, whose key is an actor.
 *
 * CALL IT FIRST, BEFORE THE READ. The second transaction then re-reads after
 * the first commits and answers 404 (deleted) or 409 (already hidden), which
 * is what both routes already say to a moderator who is simply late.
 */
export async function lockPostRemoval(
  ctx: DataContext,
  postId: number,
): Promise<void> {
  await ctx.tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended('post_removal:' || ${postId}::text, 0))`,
  );
}

export async function setHidden(
  ctx: DataContext,
  postId: number,
  hidden: boolean,
  reason: string | null,
  /** The moderator hiding it (drizzle/0185). Ignored, and cleared, on unhide. */
  hiddenById: number | null,
): Promise<void> {
  await ctx.tx
    .update(posts)
    .set(
      hidden
        ? // A hidden post is withdrawn from the listing it was pinned to, so
          // the pin goes with it (OSO-876) — in the same UPDATE, so
          // `can.pin`'s `!isHidden` arm and the row cannot disagree.
          { hiddenAt: new Date(), hiddenReason: reason, hiddenById, pinnedAt: null }
        : { hiddenAt: null, hiddenReason: null, hiddenById: null },
    )
    .where(eq(posts.id, postId));
}

/**
 * An edit's hold (OSO-1535): `setHidden` for review, but only on a post nothing
 * hid first. The edit read the row without a lock, so a moderator's hide may
 * have landed since; overwriting its `hidden_reason` would make it a hold that
 * an approval-mode dismissal un-hides. False when the post was already hidden.
 */
export async function holdIfVisible(ctx: DataContext, postId: number): Promise<boolean> {
  const rows = await ctx.tx
    .update(posts)
    .set({ hiddenAt: new Date(), hiddenReason: HELD_REASON, hiddenById: null, pinnedAt: null })
    .where(and(eq(posts.id, postId), isNull(posts.hiddenAt)))
    .returning({ id: posts.id });
  return rows.length > 0;
}

/**
 * Pin a root post to the top of its group's listing, or take it down again
 * (OSO-876). `pinned_at` is the ordering flag `feedOrderSql` sorts on
 * (`pinned_at IS NULL` ascending); nothing else changes — not `bumped_at`, not
 * `edited_at` — because a pin is not activity and not an edit.
 */
export async function setPinned(
  ctx: DataContext,
  postId: number,
  pinned: boolean,
): Promise<void> {
  await ctx.tx
    .update(posts)
    .set({ pinnedAt: pinned ? new Date() : null })
    .where(eq(posts.id, postId));
}

/**
 * Make a top-level post public, or members-only again (OSO-931). The flag
 * alone: not `bumped_at`, not `edited_at`, and nobody is notified — who may
 * read a post is not news.
 *
 * BOTH ANSWER WHETHER A ROW CHANGED, and the route refuses a `false`: an
 * UPDATE that RLS filters out raises nothing, and a 200 over a no-op is how
 * an ex-member's "Gør privat igen" left the post public (review H1).
 *
 * Going PRIVATE goes through `app_make_post_private()` (drizzle/0082), not
 * the UPDATE: `posts_all` refuses the write to an author who has left the
 * group, and withdrawing their own words must not depend on membership. The
 * function clears the one flag, on a root, for its author, and nothing else.
 */
export async function makePostPublic(ctx: DataContext, postId: number): Promise<boolean> {
  const rows = await ctx.tx
    .update(posts)
    .set({ isPublic: true })
    .where(eq(posts.id, postId))
    .returning({ id: posts.id });
  return rows.length > 0;
}

export async function makePostPrivate(ctx: DataContext, postId: number): Promise<boolean> {
  const rows = await ctx.tx.execute<{ ok: boolean }>(
    sql`SELECT app_make_post_private(${postId}) AS ok`,
  );
  return [...rows][0]?.ok === true;
}

/**
 * Recompute a root post's reply count and bump it.
 *
 * Recomputed rather than incremented: a delete removes a whole sub-thread, and
 * a counter that is decremented by one drifts the first time somebody deletes
 * a comment that had replies. The recursive count is over one indexed column
 * and runs once per comment write, not once per read.
 *
 * IT COUNTS PUBLISHED COMMENTS ONLY (OSO-490 §4). `reply_count` is ONE number
 * shown to every reader — it cannot be the author's count and the group's at
 * once — so it is the count everyone can see, and the author's own pending
 * comment simply does not move it. `publishPost` calls this AFTER
 * `claimPostForPublish` (modules/content/publish.ts), so the counter steps up
 * at the publish instant and not before; the recursion arm is filtered too, so
 * a reply under a still-transcoding comment waits with it.
 */
export async function refreshThreadCounters(
  ctx: DataContext,
  rootPostId: number,
  opts: { bump: boolean },
): Promise<void> {
  await ctx.tx.execute(sql`
    WITH RECURSIVE thread AS (
      SELECT c.id FROM posts c
       WHERE c.parent_id = ${rootPostId} AND c.deleted_at IS NULL
         AND c.published_at IS NOT NULL
      UNION ALL
      SELECT c.id FROM posts c JOIN thread t ON c.parent_id = t.id
       WHERE c.deleted_at IS NULL
         AND c.published_at IS NOT NULL
    )
    UPDATE posts
       SET reply_count = (SELECT count(*)::int FROM thread)
           ${opts.bump ? sql`, bumped_at = now()` : sql``}
     WHERE id = ${rootPostId}
  `);
}

/**
 * Claim a post for publication — the one statement that sets `published_at`.
 *
 * OSO-490. Sets `published_at`, and `created_at`/`bumped_at` with it, IF AND
 * ONLY IF the row is still unpublished, and reports whether this caller won.
 * `modules/content/publish.ts` runs the after-effects on a `true`.
 *
 * TEST AND SET IN ONE STATEMENT, which is the whole design: pg-boss delivers
 * at-least-once, two attachments on one post can finish transcoding at the
 * same moment, and the route can race the job. All of them reach here and only
 * the first changes anything — no advisory lock, no read-then-write window.
 *
 * THE ROOT COMES FROM `rootPostIdSql`, NOT `COALESCE(parent_id, id)`. That
 * shortcut unrolls exactly one level and is wrong for a reply to a comment: it
 * would name the COMMENT as the thread root and refresh the wrong row's
 * counters. `src/data/thread.ts` records the same approximation costing a
 * depth-3 commenter their notification (F-5); there is one upward walk here
 * and this uses it.
 */
export async function claimPostForPublish(
  ctx: DataContext,
  postId: number,
): Promise<{ parentId: number | null; rootId: number; groupId: number } | null> {
  const rows = await ctx.tx.execute<{
    parent_id: string | number | null;
    root_id: string | number;
    group_id: string | number;
  }>(sql`
    UPDATE posts
       SET published_at = now(),
           created_at   = now(),
           bumped_at    = now()
     WHERE id = ${postId}
       AND published_at IS NULL
    RETURNING parent_id, ${rootPostIdSql(sql`posts.id`)} AS root_id, group_id
  `);

  const row = [...rows][0];
  if (!row) return null;
  return {
    parentId: row.parent_id == null ? null : num(row.parent_id),
    rootId: num(row.root_id),
    groupId: num(row.group_id),
  };
}

/**
 * "Is anything still being transcoded" — the one definition, in SQL (OSO-490).
 *
 * `published_at IS NULL` means exactly this predicate is true, and the two are
 * written once so they cannot drift: every caller that decides whether to
 * publish asks the database the same question over the same join.
 *
 * `<> 'ready'` rather than `= 'processing'`, so a `failed` upload blocks too.
 * A post whose video we refused must stay author-only until the author removes
 * the attachment — publishing it would put a broken player in the feed, which
 * is the one outcome §2's failure path exists to prevent. `findUploads`
 * refuses `failed` at attach time, so the only way a post reaches that state
 * is a transcode failing UNDER an already-written post; that is the case this
 * arm is for.
 */
function pendingAttachmentExists(postIdSql: SQL): SQL {
  return sql`EXISTS (
    SELECT 1
      FROM post_attachments pa
      JOIN uploads u ON u.id = pa.upload_id
     WHERE pa.post_id = ${postIdSql}
       AND u.status <> 'ready'
  )`;
}

/**
 * Does this post still have an attachment the member is waiting on?
 *
 * Asked by every write path AFTER it has written the attachment rows, which is
 * why it takes a post id rather than a list of uploads: an edit replaces the
 * whole set, and the question is about the set that ended up on the row.
 */
export async function hasPendingAttachments(
  ctx: DataContext,
  postId: number,
): Promise<boolean> {
  const rows = await ctx.tx.execute<{ pending: boolean }>(sql`
    SELECT ${pendingAttachmentExists(sql`${postId}`)} AS pending`);
  return [...rows][0]?.pending === true;
}

/**
 * The posts and comments waiting on one upload — `settleReferrers`' input.
 *
 * OSO-490 §3. The transcode job has just moved an upload to `ready` or
 * `failed` and has to settle whatever refers to it. Both outcomes need the
 * same rows, so there is one query and the caller branches:
 *
 *   ready  → publish the ones where `stillPending` is false. A post carrying
 *            TWO videos is settled by the second one to finish; the first
 *            call sees the other still `processing` and leaves it alone.
 *   failed → tell the author. Every row here is blocked by definition, since
 *            the upload this was called for is the failed one.
 *
 * DELETED ROWS ARE EXCLUDED. Deleting a post while its video transcodes is
 * §2's last bullet: the job simply finds no referrer, and publishing a
 * soft-deleted row would resurrect it in the feed.
 *
 * `hidden` IS THE MODERATION HOLD, read back off the row rather than carried
 * through the queue. The route that inserted the post computed the verdict and
 * set `hidden_at`; minutes later the job has no verdict and no request body,
 * and an unpublished post cannot have been hidden by anything else — nobody
 * but its author can see it to report it. See `publishPost`'s `held`.
 */
export interface UploadReferrerPost {
  id: number;
  authorId: number | null;
  groupId: number;
  published: boolean;
  /** True while ANY attachment on the row is not `ready` — this one included. */
  stillPending: boolean;
  /** Held for moderation. `publishPost` takes it as `held`. */
  hidden: boolean;
}

export async function postsReferencingUpload(
  ctx: DataContext,
  uploadId: number,
): Promise<UploadReferrerPost[]> {
  const rows = await ctx.tx.execute<{
    id: string | number;
    author_id: string | number | null;
    group_id: string | number;
    published: boolean;
    still_pending: boolean;
    hidden: boolean;
  }>(sql`
    SELECT DISTINCT
           p.id,
           p.author_id,
           p.group_id,
           (p.published_at IS NOT NULL) AS published,
           (p.hidden_at IS NOT NULL)    AS hidden,
           ${pendingAttachmentExists(sql`p.id`)} AS still_pending
      FROM posts p
      JOIN post_attachments a ON a.post_id = p.id
     WHERE a.upload_id = ${uploadId}
       AND p.deleted_at IS NULL
  `);

  return [...rows].map((row) => ({
    id: num(row.id),
    authorId: row.author_id == null ? null : num(row.author_id),
    groupId: num(row.group_id),
    published: row.published,
    stillPending: row.still_pending,
    hidden: row.hidden,
  }));
}

/**
 * The orphans — `runRepairUnpublishedJob`'s input.
 *
 * Every post that is unpublished while NOTHING on it is pending. By the
 * invariant (`test/publish-invariant.test.ts`) that set is empty; when it is
 * not, each row in it is a post that should have been published and was not:
 *
 *   · `finishProcessing(…, 'ready')` committed and `settleReferrers` then
 *     threw — a redelivery stops at "no longer processing" and never settles;
 *   · a route read "still pending", the worker settled in the gap, and the
 *     route committed a post the worker's `postsReferencingUpload` never saw.
 *
 * Neither the sweep (it looks only at `processing` uploads) nor the transcode
 * job (it looks only at its own upload) can find these. This query can, and
 * the job publishes them through `publishPost` like any other.
 *
 * `ForJob` because it must see EVERY group's posts, which is a system-context
 * read; see `test/chokepoint.test.ts`. The publish itself is then run per
 * author on that author's own viewer, exactly as `settleReferrers` does.
 *
 * `author_id IS NOT NULL`: a deleted author's post has nobody to publish as,
 * and nobody left to notify.
 */
export interface UnpublishedOrphanPost {
  id: number;
  authorId: number;
  /** Held for moderation. `publishPost` takes it as `held`. */
  hidden: boolean;
}

export async function unpublishedWithNothingPendingForJob(
  ctx: DataContext,
): Promise<UnpublishedOrphanPost[]> {
  const rows = await ctx.tx.execute<{
    id: string | number;
    author_id: string | number;
    hidden: boolean;
  }>(sql`
    SELECT p.id, p.author_id, (p.hidden_at IS NOT NULL) AS hidden
      FROM posts p
     WHERE p.published_at IS NULL
       AND p.deleted_at IS NULL
       AND p.author_id IS NOT NULL
       AND NOT ${pendingAttachmentExists(sql`p.id`)}
     ORDER BY p.id
  `);
  return [...rows].map((row) => ({
    id: num(row.id),
    authorId: num(row.author_id),
    hidden: row.hidden,
  }));
}

/* moderation */

/**
 * The group's own moderation policy, applied at write time
 * (`Theta::ModerationChecker`). Returns true when the new post must be held.
 *
 * Admins and moderators of the group are trusted and skip both checks, exactly
 * as the plugin did.
 */
export async function matchedModerationWords(
  ctx: DataContext,
  groupId: number,
  text: string,
): Promise<string[]> {
  const rows = await ctx.tx
    .select({ word: moderationWords.word })
    .from(moderationWords)
    .where(eq(moderationWords.groupId, groupId));

  return matchModerationWords(rows.map((r) => r.word), text);
}

/**
 * The AUTOMATIC flag: the wordlist matched, or approval mode is holding the
 * post for review. There is no reporter, and `is_automatic` says so IN THE ROW
 * rather than leaving it to be inferred from `flagged_by_id IS NULL` — that
 * column is `ON DELETE SET NULL`, so the inference stops being true the first
 * time a human reporter is erased (drizzle/0018).
 *
 * NOT `onConflictDoNothing`: `moderation_flags_post_flagged_by_uniq` treats
 * NULLs as distinct, so a post the wordlist holds twice gets two holds. That
 * is right — the one-per-post rule is about a PERSON not reporting the same
 * thing twice, and there is no person here.
 */
export async function flagPostForReview(
  ctx: DataContext,
  input: { postId: number; groupId: number; reason: string },
): Promise<void> {
  await ctx.tx.insert(moderationFlags).values({
    postId: input.postId,
    groupId: input.groupId,
    flaggedById: null,
    isAutomatic: true,
    status: "pending",
    reason: input.reason,
  });
}


/**
 * Has this viewer already reported these posts? — batched, for `can.flag`.
 *
 * `PostCapabilities.flag` is false once the viewer has flagged the post, and
 * without this it could not be: the capability was a pure function of the
 * PRINCIPAL (member, not the author, not a moderator) and a card therefore
 * advertised `can.flag: true` on a post whose `POST /posts/{id}/flags` answers
 * `409 conflict`. That is a direct breach of D11's stated bidirectional
 * correspondence — "`can.x === false` implies the operation returns 403/404
 * and vice versa" — and it is the C21 failure mode running in reverse.
 *
 * BATCHED, because every surface that renders a card reads it: the group feed,
 * the home feed, the post detail, the thread, and the moderation queue itself.
 * A per-card lookup would be one query per row on the most-polled read in the
 * product. `assembleCards` folds this into its existing `Promise.all`, so the
 * query count per page stays flat.
 *
 * The ids may be posts OR comments — a comment is flaggable on exactly the
 * same terms (`commentCapabilities.flag`), and `moderation_flags.post_id`
 * has never been restricted to roots.
 *
 * ANONYMOUS GETS AN EMPTY SET without a round trip: nobody has flagged
 * anything as nobody. `moderation_flags` is RLS'd on
 * `app_can_see_group_content`, so the query can only ever see flags in groups
 * the viewer may read — which is a superset of the ones they filed.
 */
export async function flaggedByViewerFor(
  ctx: DataContext,
  postIds: number[],
): Promise<Set<number>> {
  const viewerId = ctx.viewer.id;
  if (viewerId == null) return new Set();
  const ids = [...new Set(postIds)];
  if (ids.length === 0) return new Set();

  const rows = await ctx.tx
    .select({ postId: moderationFlags.postId })
    .from(moderationFlags)
    .where(
      and(
        inArray(moderationFlags.postId, ids),
        eq(moderationFlags.flaggedById, viewerId),
      ),
    );
  return new Set(rows.map((r) => r.postId));
}

/**
 * "DEL I GRUPPECHATTEN" (OSO-1634): of these posts, the ones the viewer could
 * share into their group's chat by hand — a top-level group post whose group
 * has a chat the viewer holds an accepted seat in, and that chat has no card
 * for it yet. `can.shareInChat` adds the post's own state (published, not
 * hidden); `POST /posts/{id}/share-in-chat` asks this same question.
 *
 * Batched for the page, as `flaggedByViewerFor` is, and empty without a
 * round trip for a signed-out viewer. RLS admits a participant to the seat,
 * the chat and its messages, which is exactly who this is about.
 */
export async function sharableInChatFor(
  ctx: DataContext,
  postIds: number[],
): Promise<Set<number>> {
  const viewerId = ctx.viewer.id;
  if (viewerId == null) return new Set();
  const ids = [...new Set(postIds)];
  if (ids.length === 0) return new Set();

  const rows = await ctx.tx.execute<{ id: string }>(sql`
    SELECT p.id::text AS id
      FROM posts p
      JOIN groups g ON g.id = p.group_id AND g.deleted_at IS NULL
      JOIN conversations c ON c.group_id = p.group_id
      JOIN conversation_participants cp
        ON cp.conversation_id = c.id AND cp.user_id = ${viewerId} AND cp.state = 'accepted'
     WHERE p.id IN (${sql.join(ids.map((id) => sql`${id}`), sql`, `)})
       AND p.parent_id IS NULL
       AND p.container_type = 'group'
       AND p.event_id IS NULL
       AND NOT EXISTS (SELECT 1 FROM messages m
                        WHERE m.conversation_id = c.id AND m.post_id = p.id)`);
  return new Set([...rows].map((r) => Number(r.id)));
}

/**
 * A post as the MODERATION QUEUE has to see it, which is not how any other
 * read in this file sees one.
 *
 * `FeedPostRow` plus the four facts a queue row decides its shape from, and
 * `bodyRaw` so a moderator who happens to be the author still gets their own
 * `bodyMarkdown` (§2.6: the source travels with the post iff `can.edit`).
 */
export interface FlaggedContentRow extends FeedPostRow {
  /** Non-null means this is a COMMENT, and it is not a `PostCard`. */
  parentId: number | null;
  /**
   * `'event'` means the row is NOT addressable through `/posts/{id}` for
   * `edit`, `hide` or `comment` — `modules/events/post-container.ts` is the one
   * spelling of which operations a container admits, and the queue serializer
   * cannot consult it without this column.
   *
   * It is selected here and nowhere else in this file's readers because this
   * is the only one that admits a non-group container: `hydrateFeed` and
   * `feedItemPredicateSql` filter `container_type = 'group'`, so for every
   * other `FeedPostRow` the answer is a constant.
   */
  containerType: "group" | "event";
  /**
   * WHICH container — the event's id when `containerType` is `'event'`, the
   * group's when it is `'group'`. The queue's "see this in context" link is
   * the only reader: an event post lives at `/begivenheder/{containerId}/opslag/{id}` and
   * has no address under `/grupper/{slug}/opslag/` at all.
   */
  containerId: number;
  /** The thread it belongs to. Equals `id` for a root post. */
  rootId: number;
  /** OSO-1663: as on `CommentPreviewRow`; `false` for a root post. */
  byAnonymousPostAuthor: boolean;
  hiddenAt: Date | null;
  /** Non-null means a previous `delete-post` verdict removed it. */
  deletedAt: Date | null;
  /**
   * Its own author deleted it, so its words are gone (drizzle/0053's guard,
   * `deleted_by_id = author_id`) and a report's copy is all that is left of
   * them (OSO-699).
   *
   * STILL TRUE AFTER THE AUTHOR'S ACCOUNT IS ERASED: both FKs are
   * `ON DELETE SET NULL`, so the id comparison alone would go NULL and read
   * as `false` — flipping the queue's label from "deleted" to "edited" about
   * the very post whose author is most thoroughly gone. The erased case is
   * recognised by what the scrub left behind instead: a deleted row whose
   * `body_html` is `''` with both ids gone can only have been author-deleted,
   * because a moderator's removal keeps the words (and a moderator-deleted
   * row whose deleter was erased still has them).
   */
  deletedByAuthor: boolean;
  bodyRaw: string;
}

/**
 * The flagged content, including everything a feed deliberately excludes.
 *
 * The queue embeds what was reported, and none of the three existing hydrators
 * can produce it — each excludes, by construction, exactly the rows a
 * moderation queue is made of:
 *
 *   `hydrateFeed`        `parent_id IS NULL`, `deleted_at IS NULL`, and unless
 *                        `allowHidden` also `hidden_at IS NULL`. So a flagged
 *                        COMMENT is invisible to it, a post HELD by
 *                        approval_mode is invisible unless the flag is passed,
 *                        and a post removed by an earlier `delete-post`
 *                        verdict is invisible always.
 *   `findPostAsAuthor`   the same query with `allowHidden`, single-id, and
 *                        still root-only. Calling it per flag row would be the
 *                        N+1 `assemble.ts` exists to prevent.
 *   `threadPage`         comments only, and only the visible ones.
 *
 * So: ONE query, over root posts AND comments, hidden AND soft-deleted,
 * for a whole page of flags.
 *
 * The predicate is `groupVisible`, not `postVisible`, and that is the point.
 * `postVisible` (and the `app_can_see_post` policy function behind the
 * attachment and reaction policies) filters `deleted_at IS NULL`. The `posts`
 * table's own policy — `posts_all USING app_can_see_group_content(group_id)` —
 * does not. That asymmetry is what makes the audit trail readable at all: a
 * post removed by a `delete-post` verdict still has to render in the queue's
 * "Slettet" tab, because that IS the record of what the moderators did.
 *
 * It is also why a deleted row cannot be assembled into a `PostCard`: its
 * attachments and its reactions ARE filtered, silently, so a card built for it
 * would be missing its pictures with nothing saying so. The caller therefore
 * discriminates on `deletedAt` and serializes a removed row as its own shape —
 * see `FlaggedContentSchema` in src/schemas/moderation.ts.
 *
 * The group content rule still applies in full: a flag can only be reached
 * through a group the viewer may read, and this read carries the same
 * predicate the rest of the file does.
 *
 * And the container is `postContainerVisible`, not `container_type = 'group'`.
 * It used to hard-filter the container, and that made the queue LIE. Group
 * moderation was deliberately widened into event discussions — a comment held
 * by `approval_mode` in an event raises the same automatic flag, and
 * `routes/v1/events.ts` says so — but every such flag came back from here with
 * no row at all, so `assembleFlags` serialized it with `content: null` and the
 * moderator approved, hid or deleted text they had never seen. MEASURED: a
 * held event comment, `GET /groups/{ref}/flags` 200 with `content: null` and
 * `can.dismiss: true`, and the dismissal PUBLISHED it sight unseen.
 *
 * The predicate is the CONTAINER half rather than no filter at all, because
 * the queue is not a licence: an event post is admitted here on exactly the
 * terms `/events/*` admits it (`eventVisible`, via `postContainerVisible`),
 * and a moderator of the discussion group is an effective member of a hosting
 * group, so the private-event case resolves for them and for nobody else.
 * `src/data/events.ts#eventPostsPage` carries `heldPostVisible` for the same
 * row on the same terms — the two halves of one bug, agreed on ONE pair of
 * predicates in src/db/visibility.ts rather than decided twice.
 */
export async function hydrateFlaggedContent(
  ctx: DataContext,
  postIds: number[],
): Promise<Map<number, FlaggedContentRow>> {
  const found = new Map<number, FlaggedContentRow>();
  const ids = [...new Set(postIds)];
  if (ids.length === 0) return found;
  const viewerId = ctx.viewer.id;

  const rows = await ctx.tx
    .select({
      id: posts.id,
      parentId: posts.parentId,
      rootId: rootPostIdSql(posts.id),
      containerType: posts.containerType,
      containerId: sql<number>`${posts.containerId}`.mapWith(Number),
      groupId: sql<number>`${posts.groupId}`.mapWith(Number),
      groupName: groups.name,
      allowAnonymousPosts: groups.allowAnonymousPosts,
      discussionEvent: discussionEventSql(),
      title: posts.title,
      bodyHtml: posts.bodyHtml,
      bodyBlocks: posts.bodyBlocks,
      /** OSO-568: travels with the row; the card is derived at render time. */
      dismissedLinkPreviewUrl: posts.dismissedLinkPreviewUrl,
      bodyRaw: posts.bodyRaw,
      createdAt: posts.createdAt,
      bumpedAt: posts.bumpedAt,
      editedAt: posts.editedAt,
      replyCount: posts.replyCount,
      pinnedAt: posts.pinnedAt,
      // OSO-931: the queue renders the same card, `can` block included.
      isPublic: sql<boolean>`(${posts.isPublic} AND ${mayBePublicSql})`,
      mayBePublic: mayBePublicSql,
      isPublicStored: posts.isPublic,
      hiddenAt: posts.hiddenAt,
      deletedAt: posts.deletedAt,
      // The erased-author arm is spelled out in `FlaggedContentRow`'s doc.
      deletedByAuthor: sql<boolean>`coalesce(${posts.deletedById} = ${posts.authorId}, false)
        or (${posts.deletedAt} is not null
            and ${posts.deletedById} is null and ${posts.authorId} is null
            and ${posts.bodyHtml} = '')`,
      // On `FeedPostRow` (OSO-490 §4), so it is selected here too — the queue
      // renders the same card and a row whose `publishedAt` was `undefined`
      // rather than a value would serialize a lie.
      publishedAt: posts.publishedAt,
      isAnonymous: posts.isAnonymous,
      // A root post is its own root: without the first arm it would answer for itself.
      byAnonymousPostAuthor: sql<boolean>`(${posts.parentId} IS NOT NULL AND ${byAnonymousRootAuthorSql(posts, rootPostIdSql(posts.id))})`,
      ...authorColumns,
      broadcastId: posts.broadcastId,
      // From the JOINED row, not `broadcasts.parent_group_id`: the join is
      // filtered by `groupListed` (below), so a Skjult parent the viewer is
      // not in names neither its name nor its id on the badge (OSO-932).
      broadcastParentId: parentGroups.id,
      broadcastParentName: parentGroups.name,
      viewerRole:
        viewerId == null
          ? sql<null>`NULL::membership_role`
          : sql<
              "member" | "moderator" | "admin" | null
            >`(SELECT vm.role FROM memberships vm
                WHERE vm.group_id = ${posts.groupId}
                  AND vm.user_id = ${viewerId}
                  AND vm.status = 'active' LIMIT 1)`,
      viewerBookmarked: bookmarkedSql(viewerId, posts.id),
      // The queue holds comments as well as roots.
      viewerMayBookmark: bookmarkableSql(ctx),
      viewerMutedNotifications:
        viewerId == null
          ? sql<boolean>`false`
          : sql<boolean>`EXISTS (SELECT 1 FROM post_mutes pmu
                WHERE pmu.post_id = ${posts.id} AND pmu.user_id = ${viewerId})`,
      // OSO-622: the real mark, not a hard-coded null — the queue renders the
      // same card shape, and a moderator's own read state is as true here as
      // in the feed. See `hydrateFeed` for the `.mapWith` argument.
      viewerLastSeenAt:
        viewerId == null
          ? sql<null>`NULL::timestamptz`
          : sql`(SELECT pr.last_seen_at FROM post_reads pr
                WHERE pr.post_id = ${posts.id} AND pr.user_id = ${viewerId})`.mapWith(
              (v: unknown): Date | null => (v == null ? null : new Date(v as string)),
            ),
    })
    .from(posts)
    .innerJoin(groups, eq(groups.id, posts.groupId))
    .leftJoin(users, eq(users.id, posts.authorId))
    .leftJoin(broadcasts, eq(broadcasts.id, posts.broadcastId))
    .leftJoin(
      parentGroups,
      and(
        eq(parentGroups.id, broadcasts.parentGroupId),
        groupListed(parentGroups.id, viewerId),
      ),
    )
    .where(
      and(
        inArray(posts.id, ids),
        postContainerVisible(posts.containerType, posts.containerId, viewerId),
        groupVisible(posts.groupId, viewerId),
      ),
    );

  for (const row of rows) {
    found.set(row.id, { ...row, feedAt: row.createdAt } as FlaggedContentRow);
  }
  return found;
}

/* lookup */

/**
 * Upload rows for the ids a composer claims to have attached.
 *
 * Ownership is not enough — the scope has to admit the destination (§1.11).
 * This used to filter on `userId = viewer` and nothing else, which is a real
 * disclosure and was found by the batch-1 review:
 *
 *   Alice uploads a file into SECRET group 47 (`scope {"type":"group","id":47}`),
 *   then attaches that upload id to a post in PUBLIC group 9. `src/data/media.ts`
 *   derives an upload's tier from what REFERENCES it, so the row flips to
 *   PUBLIC — and an anonymous `GET /uploads/{id}` then answered 200 for a file
 *   that exists only because secret group 47 does. `Upload.scope` was withheld
 *   from non-uploaders (the narrow half of the fix, in
 *   `modules/uploads/serialize.ts`) but the BYTES were still reachable, and
 *   a file's mere existence at a public address is the same positive existence
 *   signal D7 forbids for the group it came from.
 *
 * So the scope is checked HERE, on the attach, where the destination is known
 * — not at the read, where it is too late. `scopeAdmits` is the same pure
 * predicate `POST /uploads`, `PATCH /me` and the documents route apply, so
 * there is one statement of "may this file go there" and `legacy` rows (every
 * migrated upload) keep working exactly as they did.
 *
 * `admits` IS OPTIONAL, and the omission is the `/theta/*` compatibility path:
 * the legacy content routes attach by markdown token into a surface that
 * predates the vocabulary entirely, and tightening them would break editing
 * old posts on a live stage. Every /api/v1 write passes it.
 *
 * A rejected upload is DROPPED from the result, exactly as an unknown id is —
 * and `POST /groups/{ref}/posts` turns that silence into
 * `422 attachmentNotOwned` naming the field, because a composer that silently
 * posted without the author's picture is a bug the author cannot report.
 *
 * `processing` is attachable; `failed` is not — OSO-490 reverses D1.
 * This used to be `status = 'ready'`, because §3.4 decided the composer waits
 * for the transcode. OSO-490 reverses that: the member presses Slå op as soon
 * as the upload is accepted, and the row they wrote stays author-only until
 * the worker finishes. Refusing a `processing` upload here would refuse the
 * whole feature at its first step.
 *
 * `failed` STAYS REFUSED, and the two are not symmetrical. A `processing` row
 * is a file we have not finished with; a `failed` row is one we decided not to
 * serve, and attaching it would create a post that can never be published —
 * `settleReferrers` has nothing left to wait for. The recovery from a failure
 * is removing the attachment (§2's edit path), not re-attaching it.
 *
 * WHAT USED TO BE GUARANTEED HERE IS NOW GUARANTEED BY `published_at`. The old
 * comment's argument was that no half-finished attachment could ever reach
 * `serializeAttachment`, so no serializer needed a pending arm. That is now
 * the publish predicate's job: a row with a pending attachment is not
 * published, and the author is the only viewer who sees it. The composer is
 * still a client and still cannot be trusted — which is why the status is
 * read off the row here rather than believed from the request.
 */
export async function findUploads(
  ctx: DataContext,
  uploadIds: number[],
  admits?: { scope: UploadScope; target: number | null },
  /**
   * OSO-2326: a post whose current files pass too, whoever uploaded them
   * (`composePost`'s `keepAttachmentsOf`). They are on it already, so they
   * are neither consumed elsewhere nor in the wrong scope for it.
   */
  alreadyOn?: number,
): Promise<
  {
    id: number;
    url: string;
    originalFilename: string;
    /** What the file IS, for `attachmentKindFor` — see `src/lib/mime.ts`. */
    extension: string | null;
    contentType: string | null;
  }[]
> {
  if (uploadIds.length === 0) return [];
  const viewer = ctx.viewer.id;
  if (viewer == null) return [];
  const rows = await ctx.tx
    .select({
      id: uploads.id,
      url: uploads.url,
      originalFilename: uploads.originalFilename,
      extension: uploads.extension,
      contentType: uploads.contentType,
      scopeType: uploads.scopeType,
      scopeId: uploads.scopeId,
      attached:
        alreadyOn == null
          ? sql<boolean>`false`
          : sql<boolean>`EXISTS (SELECT 1 FROM ${postAttachments}
               WHERE ${postAttachments.postId} = ${alreadyOn} AND ${postAttachments.uploadId} = ${uploads.id})`,
    })
    .from(uploads)
    .where(
      and(
        inArray(uploads.id, uploadIds),
        alreadyOn == null
          ? eq(uploads.userId, viewer)
          : or(
              eq(uploads.userId, viewer),
              sql`EXISTS (SELECT 1 FROM ${postAttachments}
                   WHERE ${postAttachments.postId} = ${alreadyOn} AND ${postAttachments.uploadId} = ${uploads.id})`,
            ),
        inArray(uploads.status, ["ready", "processing"]),
      ),
    );

  return rows
    .filter((row) => row.attached || (admits ? scopeAdmits(row, admits) : true))
    .map((row) => ({
      id: row.id,
      url: row.url,
      originalFilename: row.originalFilename,
      extension: row.extension,
      contentType: row.contentType,
    }));
}

/** Uploads addressed by URL rather than id — the legacy markdown token path. */
export async function findUploadsByUrl(
  ctx: DataContext,
  urls: string[],
): Promise<{ id: number; url: string; originalFilename: string }[]> {
  if (urls.length === 0) return [];
  return ctx.tx
    .select({
      id: uploads.id,
      url: uploads.url,
      originalFilename: uploads.originalFilename,
    })
    .from(uploads)
    .where(inArray(uploads.url, urls));
}

/** Uploads addressed by content hash — what an `upload://` token decodes to. */
export async function findUploadsBySha1(
  ctx: DataContext,
  sha1s: string[],
): Promise<{ id: number; sha1: string }[]> {
  if (sha1s.length === 0) return [];
  return ctx.tx
    .select({ id: uploads.id, sha1: uploads.sha1 })
    .from(uploads)
    .where(inArray(uploads.sha1, sha1s));
}

/* polls */

export interface NewPoll {
  name: string;
  type: string;
  votersVisible: boolean;
  /**
   * When the result may be looked at — the column `pollResultsVisibleTo`
   * reads. Writable since OSO-548; every poll written before that took the
   * `always` default because no insert named it.
   */
  results: string;
  /** When the poll closes by itself, or `null` for one that stays open. */
  closeAt: Date | null;
  options: { digest: string; html: string }[];
}

/**
 * Lock this post's polls, then say whether anybody has voted in them.
 *
 * The gate on `PATCH /posts/{id} {polls}`. `replacePolls` below is a DELETE
 * followed by inserts and the delete cascades to `poll_votes`, so an edit that
 * reached it would discard other people's ballots with a 200 — §2.6 defines no
 * operation that re-words a poll people have answered, and an edit is not a
 * licence to invent one.
 *
 * THE LOCK IS PART OF THE ANSWER, WHICH IS WHY IT IS IN THIS FUNCTION.
 * This used to be a bare `SELECT`, and a bare SELECT is not a gate: it is a
 * read the write DEPENDS ON, and READ COMMITTED gives it no protection (the
 * failure mode src/data/context.ts:54-84 states in as many words). A ballot
 * committed in the gap between the count and the DELETE was cascade-deleted
 * and the PATCH still answered 200 — the exact outcome the 409 was written to
 * prevent, happening silently. The reverse interleaving made the VOTER's
 * insert violate `poll_votes_poll_id_polls_id_fk` and surface as a 500.
 *
 * `SELECT id FROM polls WHERE post_id = $1 ORDER BY id FOR UPDATE` is the
 * serialisation, and it is a real mechanism rather than a wider window:
 *
 *   · a vote's own read (`reactionsRepo.findPollById`, the ONE way both vote
 *     verbs reach a poll row) takes `FOR UPDATE` on the same row, so the two
 *     transactions cannot both be inside their check-and-write at once;
 *   · VOTER FIRST: the PATCH blocks here, and once the vote commits the count
 *     below runs on a NEW statement snapshot and sees it — a clean 409;
 *   · PATCH FIRST: the voter blocks in `findPollById`; when the replacement
 *     commits the locked row is gone, so the locking read returns no row and
 *     the vote is a clean `404`, not a foreign-key 500;
 *   · `ORDER BY id` so two concurrent replacements of the same post take the
 *     rows in one order and cannot deadlock against each other.
 *
 * The lock and the check are ONE function because a caller who could take the
 * check without the lock is a caller who reintroduces the bug. The name says
 * so.
 *
 * A POST WITH NO POLLS LOCKS NOTHING, and needs to: a ballot names a poll, so
 * with no poll row there is nothing to race with.
 *
 * IT COUNTS THE ROWS, not `Poll.voterCount` off a serialized poll: the rows
 * are the fact and the serialization is a view of it, and this decision is the
 * kind that must not depend on a read path being in sync.
 *
 * LIMIT 1 — "any" is the question, so the whole table is not the answer.
 */
export async function lockPollsAndCheckVotes(
  ctx: DataContext,
  postId: number,
): Promise<boolean> {
  await ctx.tx.execute(
    sql`SELECT id FROM polls WHERE post_id = ${postId} ORDER BY id FOR UPDATE`,
  );

  const rows = await ctx.tx
    .select({ one: sql<number>`1` })
    .from(pollVotes)
    .innerJoin(polls, eq(polls.id, pollVotes.pollId))
    .where(eq(polls.postId, postId))
    .limit(1);
  return rows.length > 0;
}

/**
 * Attach polls to a post, replacing whatever it had.
 *
 * The poll definition is stored ONCE, as rows. The old system kept it twice —
 * as `[poll]` markdown inside the post body AND in the discourse-poll tables —
 * and re-parsed the body on every edit, which is also why the feed serializer
 * needed a regex to strip the rendered poll back out of `body_html`.
 */
export async function replacePolls(
  ctx: DataContext,
  postId: number,
  definitions: NewPoll[],
): Promise<void> {
  await ctx.tx.delete(polls).where(eq(polls.postId, postId));
  if (definitions.length === 0) return;

  for (const definition of definitions) {
    const inserted = await ctx.tx
      .insert(polls)
      .values({
        postId,
        name: definition.name,
        type: definition.type,
        votersVisible: definition.votersVisible,
        // `results` and `closeAt` were columns nothing wrote until OSO-548, so
        // every poll took `always`/`null` and the withheld-result branch of
        // `pollResultsVisibleTo` was unreachable for anything Theta created.
        results: definition.results,
        closeAt: definition.closeAt,
        // Not `now()`, which is one instant for the whole transaction: the
        // post's polls are ordered by this (OSO-883), so each gets its own.
        createdAt: sql`clock_timestamp()`,
      })
      .returning({ id: polls.id });

    const pollId = inserted[0]?.id;
    if (pollId == null) continue;

    await ctx.tx.insert(pollOptions).values(
      definition.options.map((option, index) => ({
        pollId,
        digest: option.digest,
        html: option.html,
        position: index,
      })),
    );
  }
}


// Feed comment previews

export interface CommentPreviewRow {
  id: number;
  rootId: number;
  /** `null` when the parent IS the root post — i.e. a top-level comment. */
  parentId: number | null;
  authorId: number | null;
  authorName: string | null;
  authorAvatarUploadId: number | null;
  authorIsBot: boolean | null;
  authorNameVerified: boolean | null;
  authorIsOrganisation?: boolean | null;
  isAnonymous: boolean;
  /** OSO-1663 — `byAnonymousRootAuthorSql` (src/data/thread.ts). */
  byAnonymousPostAuthor: boolean;
  bodyHtml: string;
  bodyBlocks: Block[] | null;
  /** OSO-568 — see `CommentRow`. */
  dismissedLinkPreviewUrl: string | null;
  createdAt: Date;
  /**
   * NULL WHILE THE COMMENT WAITS ON A VIDEO TRANSCODE (OSO-490 §4). Only its
   * author is ever handed such a preview — `visible` below carries the same
   * predicate — and it rides on the row, as on `FeedPostRow.publishedAt`.
   */
  publishedAt: Date | null;
  editedAt: Date | null;
  replyCount: number;
  /**
   * HELD, AND SHOWN ANYWAY — OSO-582. A feed card's preview used to contain no
   * hidden row at all, so `PostComment` had no field for one and
   * `serializePostComment` passed a hardcoded `isHidden: false`. It can now
   * carry one for the two principals `heldPostVisible` admits, and the card
   * draws it dimmed with a `Skjult` chip; the same fact also withdraws
   * `can.react` through `commentCapabilities` (D11).
   *
   * `ThreadCommentRow` declared this itself before the preview could hold a
   * held row. It is one field on the shared shape now, not two spellings.
   */
  isHidden: boolean;
  /**
   * A tombstone (OSO-583). The preview carries one only as the parent of a
   * reply it shows (OSO-1048), so the card nests the reply as the post page does.
   */
  isDeleted: boolean;
  /** OSO-2354: the viewer saved this comment (`bookmarks`). */
  viewerBookmarked: boolean;
  /** OSO-2354: `bookmarkableSql` for this viewer, i.e. `can.bookmark`. */
  viewerMayBookmark: boolean;
}

/**
 * Up to `limit` comments per feed post, ancestor-closed — chosen by what a
 * card renders BY DEFAULT with no click (OSO-646's redesign), not by recency.
 *
 * THE RULE, IN PRIORITY ORDER, each spending from the same `limit` budget:
 *
 *   1. THE OLDEST `DEFAULT_TOP_LEVEL_PREVIEW` (3) top-level comments —
 *      unconditional; all of them when there are fewer than 6, since the
 *      client shows rather than folds fewer than `MIN_GAP`. This is the
 *      client's own default-visible set (`CommentThread.tsx`'s
 *      `DEFAULT_VISIBLE_COMMENTS`), so a card never needs a second request
 *      just to draw what it always draws first.
 *   2. EVERY COMMENT OR REPLY UNREAD BY THIS VIEWER (OSO-622's rule: never
 *      hidden behind a button), and — when the unread row is a reply — its own
 *      `REPLY_CONTEXT_BEFORE` (3) immediately preceding SIBLINGS, so it never
 *      lands without the lead-in the client would otherwise fetch for. Mirrors
 *      `CommentItem.tsx`'s `REPLY_CONTEXT_BEFORE`.
 *   3. ANCESTORS of anything picked above — unconditional, same as always: a
 *      reply never renders without the comment it answers, and CHAINS ARE
 *      FOLLOWED ALL THE WAY UP, not one level (nesting is rare but real — of
 *      the 4935 comments in this corpus, 4923 are direct children of their
 *      post, 7 are one level down and 5 are two). A DELETED ancestor comes
 *      along as a tombstone and spends one slot like any other (OSO-1048).
 *   3½. THE REPLIES OF A CHOSEN COMMENT THAT HAS FEWER THAN `MIN_GAP` — the
 *      client shows those unasked too.
 *   4. WHATEVER BUDGET IS LEFT, filled with the newest remaining comments —
 *      lowest priority, purely a nicety for a quiet thread with room to
 *      spare; nothing downstream depends on this half.
 *
 *   `unreadFirst` (the home feed) swaps 1 and 2 for a root with anything
 *   unread: that card shows its highlights instead of the oldest 3, so the
 *   oldest 3 only get whatever budget the unread rows leave.
 *
 * WHEN A PICK WOULD NOT FIT, IT IS SKIPPED, NOT STOPPED ON: a later, cheaper
 * pick within the same priority tier may still fit (an unread top-level
 * comment costs 1 slot; an unread deeply-nested reply can cost several once
 * its ancestor chain and its siblings are counted) — skipping a pick that is
 * too expensive right now must not forfeit a cheaper one behind it. It can
 * still return fewer rows than `limit`, or even none.
 *
 * WHY THIS CANNOT ALWAYS FIT: `limit` is `FEED_COMMENT_LIMIT` (10), and a
 * viewer who has been away can accumulate more unread rows than that on one
 * busy thread. That is the one case a card still needs a follow-up request
 * for — see `topLevelCounts` and `unreadCounts` below, which is what tells the
 * client its embedded preview undercounts and a correction is owed.
 *
 * THE SHAPE OF THE WHOLE THREAD, THE BODIES OF THE SURVIVORS (OSO-1676). The
 * walk fetches every visible comment of every post on the page, but only the
 * columns the selection and the counts need — the counts are over the whole
 * thread, so the walk must be too. The selection happens here, in TypeScript,
 * and a second query hydrates only the ≤`limit` rows per root it kept: bodies,
 * author names, the anonymous-author flag, by primary key. A launch-sized
 * thread no longer ships every body to be thrown away, and neither query joins
 * back onto a CTE whose row count the planner cannot see (it chose a sequential
 * scan of `posts`, and of `users`, for that join).
 */
const DEFAULT_TOP_LEVEL_PREVIEW = 3;
const REPLY_CONTEXT_BEFORE = 3;
/**
 * The client never draws a load button for fewer than this — it shows them
 * instead (`commentVisibility.ts`'s `MIN_GAP`). So a post with fewer than
 * `DEFAULT_TOP_LEVEL_PREVIEW + MIN_GAP` top-level comments shows them all, and
 * a comment with fewer than `MIN_GAP` replies shows them: both belong in the
 * default set the preview carries.
 */
const MIN_GAP = 3;

export interface CommentPreviewSelection {
  /** Up to `limit` rows per root, oldest first, ancestor-closed. */
  previews: Map<number, CommentPreviewRow[]>;
  /**
   * OSO-622 — the card's `unreadCommentCount`, per root: how many VISIBLE,
   * not-hidden comments some OTHER author wrote after the viewer's mark.
   *
   * Computed HERE and not client-side over the delivered rows, because the
   * preview is capped at `FEED_COMMENT_LIMIT`: counting highlights on the
   * client undercounts exactly when the number matters most. And computed in
   * THIS pass rather than its own aggregate because the shape walk already
   * fetched every visible comment of every post on the page ("THE SHAPE OF
   * THE WHOLE THREAD") — it counts over that walk, never over the hydrated
   * survivors; if the walk ever stops covering the whole thread, this count
   * needs its own aggregate.
   *
   * A root with no entry has zero unread; a root whose mark is `null` (no
   * `post_reads` row, or logged out) always has zero — "no row = everything
   * seen" is the cold-start contract.
   */
  unreadCounts: Map<number, number>;
  /**
   * OSO-646 — how many TOP-LEVEL comments this root has, in total, over the
   * WHOLE visible thread — not the ≤`limit` selection, and not `replyCount`
   * (which counts every nested reply too). This is what lets a card's
   * trailing "+N kommentarer" button show an honest number without needing
   * every id: N is this count minus however many top-level comments actually
   * made it into `previews`.
   */
  topLevelCounts: Map<number, number>;
}

export async function commentPreviewsFor(
  ctx: DataContext,
  rootPostIds: number[],
  limit: number,
  /**
   * Each root's `viewerLastSeenAt`, straight off the `FeedPostRow`s being
   * assembled. Optional so the selection can be asked for on its own (tests
   * do); no map means no marks means every count is zero.
   */
  viewerLastSeenByRoot: ReadonlyMap<number, Date | null> = new Map(),
  /** `unreadFirst`: the home feed, whose cards replace the oldest 3 with
   *  highlights — see the pick order below. */
  opts: { unreadFirst?: boolean } = {},
): Promise<CommentPreviewSelection> {
  const byRoot = new Map<number, CommentPreviewRow[]>();
  const unreadCounts = new Map<number, number>();
  const topLevelCounts = new Map<number, number>();
  if (rootPostIds.length === 0 || limit <= 0)
    return { previews: byRoot, unreadCounts, topLevelCounts };

  /**
   * `root_id` is carried down so a nested reply still knows which feed card it
   * belongs under; there is no `root_post_id` column (src/data/thread.ts
   * records why one was rejected).
   *
   * THE WALK PRUNES WHAT THE POST PAGE PRUNES (OSO-1048, `threadPage`). A
   * comment the reader may not see — hidden (OSO-582's `heldPostVisible`: its
   * author and the group's moderators may) or still transcoding (OSO-490) —
   * takes its subtree with it: replies shown without it would quote what was
   * withheld. It used to be stepped over, and its replies surfaced on the card
   * as top-level comments the post page did not show at all.
   *
   * A DELETED comment is walked THROUGH (OSO-583): it never spends a slot or
   * shows on its own, but when a reply the card shows answers it, it comes
   * along as a tombstone, as on the post page, so the reply still reads as an
   * answer. Pruning it would be a member deleting one line and losing five
   * answers that were not theirs.
   *
   * RLS on `posts` sits underneath all of this — a private group's thread is
   * already invisible to a non-member here, and that is a different question
   * from deletion.
   */
  // The rows this reader may see: a held one for its author and the group's
  // moderators (drawn dimmed — hidden_at rides out on the row), an unpublished
  // one for its author. Anything else prunes its subtree.
  const walkable = sql`${heldPostVisibleSql("p", ctx.viewer.id, { events: true })}
    AND ${publishedSql("p", ctx.viewer.id)}`;
  // The shape only: what the selection and the counts below read. Columns
  // are carried down the CTE, so nothing joins back onto it.
  const rows = await ctx.tx.execute<{
    id: string | number;
    parent_id: string | number;
    root_id: string | number;
    author_id: string | number | null;
    is_anonymous: boolean;
    deleted: boolean;
    // A raw `execute` bypasses drizzle's column decoders, so timestamps arrive
    // as the driver's representation and are coerced below.
    created_at: string | Date;
    published_at: string | Date | null;
    hidden_at: string | Date | null;
  }>(sql`
    WITH RECURSIVE thread AS (
      SELECT p.id, p.parent_id, p.parent_id AS root_id,
             p.author_id, p.is_anonymous, p.created_at, p.published_at, p.hidden_at,
             p.deleted_at IS NOT NULL AS deleted
      FROM posts p
      WHERE p.parent_id IN ${rootPostIds} AND ${walkable}
      UNION ALL
      SELECT p.id, p.parent_id, t.root_id,
             p.author_id, p.is_anonymous, p.created_at, p.published_at, p.hidden_at,
             p.deleted_at IS NOT NULL
      FROM posts p
      JOIN thread t ON p.parent_id = t.id
      WHERE ${walkable}
    )
    SELECT * FROM thread
  `);

  const date = (v: string | Date): Date => (v instanceof Date ? v : new Date(v));

  const nodes = new Map<number, CommentPreviewRow>();
  const perRoot = new Map<number, CommentPreviewRow[]>();
  const parentOf = new Map<number, number>();
  const deleted = new Set<number>();

  for (const raw of rows) {
    const id = Number(raw.id);
    const parentId = Number(raw.parent_id);
    const rootId = Number(raw.root_id);
    const node: CommentPreviewRow = {
      id,
      rootId,
      // Resolved below, once every node is known: `null` when the parent is
      // the post itself.
      parentId: null,
      authorId: raw.author_id == null ? null : Number(raw.author_id),
      // The rest of the row is hydrated below, for the rows a card keeps.
      authorName: null,
      authorAvatarUploadId: null,
      authorIsBot: null,
      authorNameVerified: null,
      isAnonymous: raw.is_anonymous,
      byAnonymousPostAuthor: false,
      viewerBookmarked: false,
      viewerMayBookmark: false,
      bodyHtml: "",
      bodyBlocks: null,
      dismissedLinkPreviewUrl: null,
      createdAt: date(raw.created_at),
      publishedAt: raw.published_at == null ? null : date(raw.published_at),
      isHidden: raw.hidden_at != null,
      editedAt: null,
      // Counted from the walk below. The stored `posts.reply_count` column
      // is maintained for ROOT posts only and reads 0 on every comment, so
      // a card showed "no replies" until a thread fetch corrected it.
      replyCount: 0,
      isDeleted: raw.deleted,
    };
    nodes.set(id, node);
    parentOf.set(id, parentId);
    if (raw.deleted) deleted.add(id);
    else {
      const list = perRoot.get(rootId);
      if (list) list.push(node);
      else perRoot.set(rootId, [node]);
    }
  }

  // Now that every node is known, point each comment at its parent comment.
  for (const node of nodes.values()) {
    const chain = ancestors(node.id);
    node.parentId = chain.length > 0 ? chain[0]! : null;
  }

  /**
   * The ancestors of a comment, nearest first, stopping at the root post. A
   * deleted one comes along as a tombstone, and only ever as an ancestor: the
   * picks below are made from undeleted rows alone.
   */
  function ancestors(id: number): number[] {
    const chain: number[] = [];
    let cursor = parentOf.get(id);
    while (cursor !== undefined && nodes.has(cursor)) {
      chain.push(cursor);
      cursor = parentOf.get(cursor);
    }
    return chain;
  }

  // Every visible descendant, not just direct children: the client renders
  // a comment's whole subtree as its replies, so this is the number its
  // reply button shows once the full thread is loaded too.
  for (const list of perRoot.values()) {
    for (const node of list) {
      for (const a of ancestors(node.id)) nodes.get(a)!.replyCount += 1;
    }
  }

  const viewerId = ctx.viewer.id;
  for (const [rootId, list] of perRoot) {
    const isTopLevel = (id: number) => parentOf.get(id) === rootId;
    // The tombstones the post page would draw: a deleted comment with a
    // visible reply. Only those a pick drags in are shipped (OSO-1048).
    const tombstones = [...deleted]
      .map((id) => nodes.get(id)!)
      .filter((n) => n.rootId === rootId && n.replyCount > 0);
    topLevelCounts.set(rootId, list.filter((c) => isTopLevel(c.id)).length);

    /**
     * The unread count, over the WHOLE visible thread — `list` is every
     * visible comment under this root, not the ≤`limit` selection below.
     *
     *   NOT HIDDEN     a held comment is admitted to its author/a moderator,
     *                  but "N nye" must not advertise rows most readers are
     *                  404'd for — same visibility rule as the preview draws.
     *   NOT THE VIEWER'S OWN   own activity never counts as new-to-you; the
     *                  write side advances the mark too (advanceOwnMark),
     *                  but the predicate is the primary mechanism.
     *   `coalesce(publishedAt, createdAt)` — an OSO-490 held-back comment
     *                  keeps its write-time createdAt and becomes VISIBLE at
     *                  publishedAt; comparing bare createdAt would silently
     *                  swallow it as already-read.
     */
    const lastSeen = viewerLastSeenByRoot.get(rootId);
    const isUnread = (c: CommentPreviewRow): boolean =>
      lastSeen != null &&
      !c.isHidden &&
      (viewerId == null || c.authorId !== viewerId) &&
      (c.publishedAt ?? c.createdAt) > lastSeen;
    if (lastSeen != null) {
      const unread = list.filter(isUnread).length;
      if (unread > 0) unreadCounts.set(rootId, unread);
    }

    // Oldest first, id as the tie-break so a page is stable when two
    // comments share a timestamp — the migrated corpus has plenty of those.
    const oldestFirst = [...list].sort(
      (a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id - b.id,
    );

    const chosen = new Set<number>();
    /**
     * Adds `node` and whichever of its ancestors are not already chosen, if
     * the combined cost fits the remaining budget — leaves `chosen`
     * untouched and reports failure otherwise, so a caller can move on to a
     * cheaper pick in the same priority tier rather than give up outright
     * (an unread top-level comment costs 1 slot; an unread deeply-nested
     * reply can cost several once its chain and its siblings are counted).
     */
    const tryAdd = (node: CommentPreviewRow): boolean => {
      if (chosen.has(node.id)) return true;
      const missing = ancestors(node.id).filter((a) => !chosen.has(a));
      if (chosen.size + 1 + missing.length > limit) return false;
      chosen.add(node.id);
      for (const a of missing) chosen.add(a);
      return true;
    };

    // The oldest DEFAULT_TOP_LEVEL_PREVIEW top-level comments — or all of
    // them, when too few are left over for a button (MIN_GAP): the client's
    // own default-visible set, so a card never needs a request just to draw
    // what it always draws first.
    const pickOldest = () => {
      const topLevel = oldestFirst.filter((c) => isTopLevel(c.id));
      const shown =
        topLevel.length < DEFAULT_TOP_LEVEL_PREVIEW + MIN_GAP
          ? topLevel
          : topLevel.slice(0, DEFAULT_TOP_LEVEL_PREVIEW);
      for (const node of shown) tryAdd(node);
    };

    // Every unread row, each reply bringing its own REPLY_CONTEXT_BEFORE
    // immediately preceding SIBLINGS (same parent), same shape as the
    // client's own reply-context rule.
    //
    // THE NEWEST FIRST on the home feed (OSO-1411): its card shows what is new
    // under an "N nye" line, newest at the bottom, so when the budget cannot
    // hold every unread row it is the newest that come along, and the older
    // ones wait for the thread the card fetches for them.
    const pickUnread = () => {
      if (lastSeen == null) return;
      const siblingsByParent = new Map<number, CommentPreviewRow[]>();
      for (const node of oldestFirst) {
        const parent = parentOf.get(node.id)!;
        const siblings = siblingsByParent.get(parent);
        if (siblings) siblings.push(node);
        else siblingsByParent.set(parent, [node]);
      }
      for (const node of opts.unreadFirst ? [...oldestFirst].reverse() : oldestFirst) {
        if (!isUnread(node)) continue;
        if (!tryAdd(node)) continue;
        if (isTopLevel(node.id)) continue;
        const siblings = siblingsByParent.get(parentOf.get(node.id)!) ?? [];
        const at = siblings.findIndex((s) => s.id === node.id);
        for (const sibling of siblings.slice(Math.max(0, at - REPLY_CONTEXT_BEFORE), at)) {
          tryAdd(sibling);
        }
      }
    };

    // A highlighting card (home feed) with something unread does not show
    // the oldest 3 by default, so unread goes first and the oldest 3 only
    // take what budget is left — still embedded, so revealing them costs
    // no request. Everywhere else the oldest 3 are what the card draws.
    if (opts.unreadFirst && unreadCounts.has(rootId)) {
      pickUnread();
      pickOldest();
    } else {
      pickOldest();
      pickUnread();
    }

    // Priority 3 (ancestors) rides along inside every `tryAdd` above.

    // The replies of every chosen top-level comment that has fewer than
    // MIN_GAP: the client shows those unasked, so they come along. A reply
    // belongs to the top-level comment at the end of its ancestor chain.
    const topOf = (id: number) => ancestors(id).at(-1) ?? id;
    for (const node of oldestFirst) {
      if (isTopLevel(node.id)) continue;
      const top = topOf(node.id);
      if (chosen.has(top) && nodes.get(top)!.replyCount < MIN_GAP) tryAdd(node);
    }

    // Priority 4 — whatever budget is left, filled with the newest
    // remaining comments. Lowest priority: a nicety for a quiet thread with
    // room to spare, nothing downstream depends on this half.
    for (const node of [...oldestFirst].reverse()) {
      if (chosen.size >= limit) break;
      tryAdd(node);
    }

    // A shipped top-level tombstone is drawn as a comment, so it counts as
    // one; an unshipped one would leave the card's gap count unknowable.
    const shipped = tombstones.filter((n) => chosen.has(n.id) && isTopLevel(n.id)).length;
    if (shipped > 0) topLevelCounts.set(rootId, topLevelCounts.get(rootId)! + shipped);

    if (chosen.size === 0) continue;

    // Chronological for rendering: a thread reads oldest-first, and a parent
    // pulled in by a newer child must appear above it.
    byRoot.set(
      rootId,
      [...list, ...tombstones]
        .filter((c) => chosen.has(c.id))
        .sort(
          (a, b) =>
            a.createdAt.getTime() - b.createdAt.getTime() || a.id - b.id,
        ),
    );
  }

  // Hydrate the survivors by primary key. The VALUES list carries each row's
  // root for the anonymous-author test and gives the planner the real row
  // count, so `users` is probed per row rather than scanned whole.
  //
  // RE-CHECKED, NOT TRUSTED: under READ COMMITTED this statement has its own
  // snapshot, so a row can change after the walk above. `walkable` again —
  // a comment a moderator held, or that went back to unpublished, in between
  // must not ship its body to a reader the walk would now prune — and the
  // deleted/hidden state re-read, so a comment deleted in between ships as a
  // tombstone (serializeComment discards its body) rather than as itself.
  const kept = [...byRoot.values()].flat();
  if (kept.length === 0) return { previews: byRoot, unreadCounts, topLevelCounts };
  const bodies = await ctx.tx.execute<{
    id: string | number;
    author_name: string | null;
    author_avatar_upload_id: string | number | null;
    author_is_bot: boolean | null;
    author_name_verified: boolean | null;
    author_is_organisation: boolean | null;
    by_anonymous_post_author: boolean;
    body_html: string | null;
    body_blocks: Block[] | null;
    dismissed_link_preview_url: string | null;
    edited_at: string | Date | null;
    deleted: boolean;
    hidden_at: string | Date | null;
    bookmarked: boolean;
    may_bookmark: boolean;
  }>(sql`
    -- OSO-2354: the save rule's root half, once per root rather than once per
    -- comment. MATERIALIZED, or the planner pulls the subquery up and runs
    -- \`savable\` again for every row that reads it.
    WITH kr AS MATERIALIZED (
      SELECT bkr.id, ${bookmarkableSql(ctx, { alias: "bkr", rows: "roots" })} AS savable
        FROM posts bkr
       WHERE bkr.id IN ${[...new Set(kept.map((c) => c.rootId))]}
    )
    SELECT p.id, u.name AS author_name,
           u.avatar_upload_id AS author_avatar_upload_id,
           u.is_bot AS author_is_bot,
           u.name_verified AS author_name_verified,
           u.is_organisation AS author_is_organisation,
           ${byAnonymousRootAuthorSql({ isAnonymous: sql`p.is_anonymous`, authorId: sql`p.author_id` }, sql`k.root_id`)}
             AS by_anonymous_post_author,
           p.body_html, p.body_blocks, p.dismissed_link_preview_url, p.edited_at,
           p.deleted_at IS NOT NULL AS deleted, p.hidden_at,
           ${bookmarkedSql(ctx.viewer.id, sql`p.id`)} AS bookmarked,
           ${bookmarkableSql(ctx, {
             alias: "p",
             rows: "comments",
             rootSavable: sql`COALESCE(kr.savable, false)`,
           })} AS may_bookmark
    FROM (VALUES ${sql.join(
      kept.map((c) => sql`(${c.id}::bigint, ${c.rootId}::bigint)`),
      sql`, `,
    )}) AS k(id, root_id)
    JOIN posts p ON p.id = k.id
    LEFT JOIN users u ON u.id = p.author_id
    LEFT JOIN kr ON kr.id = k.root_id
    WHERE ${walkable}
  `);
  const hydrated = new Set<number>();
  for (const raw of bodies) {
    const node = nodes.get(Number(raw.id))!;
    hydrated.add(node.id);
    node.authorName = raw.author_name;
    node.authorAvatarUploadId =
      raw.author_avatar_upload_id == null ? null : Number(raw.author_avatar_upload_id);
    node.authorIsBot = raw.author_is_bot;
    node.authorNameVerified = raw.author_name_verified;
    node.authorIsOrganisation = raw.author_is_organisation;
    node.byAnonymousPostAuthor = raw.by_anonymous_post_author;
    node.bodyHtml = raw.body_html ?? "";
    node.bodyBlocks = raw.body_blocks;
    node.dismissedLinkPreviewUrl = raw.dismissed_link_preview_url;
    node.editedAt = raw.edited_at == null ? null : date(raw.edited_at);
    // Deleted in between: a tombstone now, never un-deleted by this.
    if (raw.deleted) node.isDeleted = true;
    node.isHidden = raw.hidden_at != null;
    node.viewerBookmarked = raw.bookmarked;
    node.viewerMayBookmark = raw.may_bookmark;
  }
  // A row that left between the two statements (gone, moved out of reach, or
  // now pruned by `walkable`) is dropped rather than shipped without a body —
  // and so are its kept replies, which would otherwise point at a parent the
  // card does not have. A dropped top-level comment leaves the "+N" count.
  if (hydrated.size < kept.length) {
    const dropped = new Set(kept.filter((c) => !hydrated.has(c.id)).map((c) => c.id));
    for (const c of kept) {
      if (!dropped.has(c.id) && ancestors(c.id).some((a) => dropped.has(a))) dropped.add(c.id);
    }
    for (const [rootId, list] of byRoot) {
      const gone = list.filter((c) => dropped.has(c.id));
      if (gone.length === 0) continue;
      const topGone = gone.filter((c) => parentOf.get(c.id) === rootId).length;
      if (topGone > 0) {
        topLevelCounts.set(rootId, Math.max(0, (topLevelCounts.get(rootId) ?? 0) - topGone));
      }
      const left = list.filter((c) => !dropped.has(c.id));
      if (left.length > 0) byRoot.set(rootId, left);
      else byRoot.delete(rootId);
    }
  }

  return { previews: byRoot, unreadCounts, topLevelCounts };
}

/* the v1 thread (§2.6 #49/#50) */

/**
 * A comment as `GET /posts/{id}/comments` returns it: the preview row plus the
 * two things a thread needs and a glance does not.
 */
export interface ThreadCommentRow extends CommentPreviewRow {
  /** 0 for a direct reply to the root post; +1 per level below that. */
  depth: number;
  /**
   * A TOMBSTONE — OSO-583. The comment was deleted and is on the page anyway,
   * because something under it survived: `threadPage` keeps a deleted row iff
   * it still has a rendered descendant, so the tree does not lose five replies
   * when one comment goes. Every other field on this row is loaded and then
   * DISCARDED by `serializeComment`, which ships the removed shape instead —
   * no author, no body, no attachments, no reactions, no affordances.
   *
   * A deleted LEAF is not one of these. It is gone, as it always was; a
   * tombstone over nothing is litter.
   */
  isDeleted: boolean;
  /**
   * NULL while the comment waits on a video transcode (OSO-490 §4), and then
   * the only reader holding this row is its author, because
   * `hydrateThreadComments` admits it to nobody else. It rides on the row
   * exactly as `isHidden` does — see `FeedPostRow.publishedAt`.
   */
  publishedAt: Date | null;
}

export interface ThreadPage {
  rows: ThreadCommentRow[];
  hasMore: boolean;
  last: CursorPosition | null;
}

/**
 * A thread's `?ifChanged=` fingerprint — spec §1.10, the read that most needed
 * one.
 *
 * `GET /posts/{id}/comments` is the most expensive poll on the surface: the
 * client reads a thread whole by following the cursor, at 1 Hz while the tab
 * is open, so a 250-comment discussion was three full page requests a second
 * — each walking the tree and resolving every author, attachment, reaction and
 * media tier — whether or not anybody had written anything.
 *
 * It describes the WHOLE SUBTREE, not one page. A page-scoped token would let
 * the client skip page 1 and fetch pages 2 and 3 anyway, saving nothing on the
 * request that costs the most. The route hashes the cursor beside this, so
 * each page still gets its own token.
 *
 * It is a SUPERSET of what is rendered, deliberately: the walk applies neither
 * the hidden nor the deleted filter `threadPage` applies, so it visits rows
 * the reader never sees. A change inside a pruned subtree therefore moves the
 * token and costs one wasted response — but every row the reader COULD see is
 * in the set, so nothing that changes the document can fail to move the token,
 * and the other failure is a screen that silently freezes. It also keeps the
 * row SET stable while hiding and deleting happen, so those become plain
 * column changes caught by the paired count/max marks below.
 *
 * What each mark is for — every `Comment` field that can move:
 *   commentCount / maxId    a comment appearing (`maxId` moves even when a
 *                           delete restores the count)
 *   maxEdited               an edit: body, or ATTACHMENTS, which the edit path
 *                           replaces wholesale and which carry no timestamp
 *   hiddenCount / maxHidden hiding a comment AND unhiding it — the count is
 *                           what sees the second, because clearing `hidden_at`
 *                           LOWERS the max
 *   deletedCount / maxDeleted  the same pair, one column over
 *   replyTotal              `Comment.replyCount`, which a deleted grandchild
 *                           changes without touching the row it counts for
 *   reactionCount / maxReaction  a reaction added, removed, or SWAPPED (one
 *                           row deleted, one inserted, count flat).
 *                           `updatedAt` moves for none of these — the exact
 *                           case §1.10 calls out.
 *
 * NOT watched, and not by the feed's fingerprints either: a commenter changing
 * their display name, avatar or parent-group chip. Those are properties of
 * `users`/`memberships`, not of any row a thread owns, and watching them means
 * joining the author set into every poll. The lag is one write to the thread.
 *
 * A poll mark would be dead weight: a comment carries no poll (§1.12, asserted
 * in `api-v1-posts.test.ts`).
 */
export interface ThreadFingerprint {
  commentCount: number;
  maxId: number;
  maxEdited: string;
  hiddenCount: number;
  maxHidden: string;
  deletedCount: number;
  maxDeleted: string;
  replyTotal: number;
  reactionCount: number;
  maxReaction: string;
  /**
   * OSO-490 §4. The walk stays UNFILTERED — a superset by design, exactly as
   * the hidden/deleted marks are — and these two carry the publish instant
   * instead: `publishedCount` moves when a transcode lands (and when one
   * publishes while another is deleted in the same breath, `maxPublished`
   * still moves, since `published_at` is always a fresh `now()`).
   *
   * Without them a comment could appear on the other members' page with the
   * token they already hold: the row was already in `commentCount` before it
   * published, and `publishPost` writes `created_at` too, which `maxEdited`
   * happens to catch — happens to, and a mark that works by accident is one
   * refactor away from a thread that silently stops updating.
   */
  publishedCount: number;
  maxPublished: string;
  /**
   * OSO-2354: `isBookmarked` on a comment, the viewer's own saves in the
   * thread, as `bookmark_mark` is on a group feed. A save adds a row and an
   * unsave removes one, so count and id sum together catch a swap.
   */
  bookmarkMark: string;
  /**
   * OSO-2354: the thread's ROOT held, deleted or published, which the walk
   * below does not see. `can.bookmark` on every comment follows the root's
   * state, and the root's author and the group's moderators can still read
   * the thread once it is held, so their token has to move with it.
   */
  rootMark: string;
  /**
   * …and the end of the same wait that publishes nothing (OSO-565). A
   * transcode that FAILED leaves the comment unpublished with every mark above
   * exactly where it was, so without this the author's own comment goes on
   * saying "Videoen behandles…" until something unrelated moves the token.
   * The walk is unfiltered like the rest of this query, and an unpublished
   * comment is its author's alone anyway.
   */
  mediaMark: string;
}

export async function threadFingerprint(
  ctx: DataContext,
  rootPostId: number,
): Promise<ThreadFingerprint> {
  const rows = await ctx.tx.execute<Record<string, string | number | null>>(sql`
    WITH RECURSIVE thread AS (
      SELECT c.id, c.hidden_at, c.deleted_at, c.edited_at, c.created_at,
             c.reply_count, c.published_at
        FROM posts c
       WHERE c.parent_id = ${rootPostId}
      UNION ALL
      SELECT c.id, c.hidden_at, c.deleted_at, c.edited_at, c.created_at,
             c.reply_count, c.published_at
        FROM posts c
        JOIN thread t ON c.parent_id = t.id
    )
    SELECT
      count(*)                                                  AS comment_count,
      coalesce(sum(t.id), 0)                                    AS max_id,
      coalesce(max(coalesce(t.edited_at, t.created_at))::text, '') AS max_edited,
      count(*) FILTER (WHERE t.hidden_at IS NOT NULL)           AS hidden_count,
      coalesce(max(t.hidden_at)::text, '')                      AS max_hidden,
      count(*) FILTER (WHERE t.deleted_at IS NOT NULL)          AS deleted_count,
      coalesce(max(t.deleted_at)::text, '')                     AS max_deleted,
      coalesce(sum(t.reply_count), 0)                           AS reply_total,
      count(*) FILTER (WHERE t.published_at IS NOT NULL)        AS published_count,
      coalesce(max(t.published_at)::text, '')                   AS max_published,
      (SELECT count(*) FROM reactions r
        WHERE r.post_id IN (SELECT id FROM thread))             AS reaction_count,
      (SELECT coalesce(max(r.created_at)::text, '') FROM reactions r
        WHERE r.post_id IN (SELECT id FROM thread))             AS max_reaction,
      -- OSO-565. The upload STATUS, not its updated_at, for the reason
      -- pendingMediaMarkSql states: the status is what the row renders.
      (SELECT coalesce(md5(string_agg(mu.id || ':' || mu.status,
                                      ',' ORDER BY mu.id)), '')
         FROM thread mt
         JOIN post_attachments mpa ON mpa.post_id = mt.id
         JOIN uploads mu ON mu.id = mpa.upload_id
        WHERE mt.published_at IS NULL)                          AS media_mark,
      ${
        ctx.viewer.id == null
          ? sql`''`
          : sql`(SELECT count(*) || ':' || coalesce(sum(b.id), 0) FROM bookmarks b
                  WHERE b.user_id = ${ctx.viewer.id}
                    AND b.post_id IN (SELECT id FROM thread))`
      }                                                         AS bookmark_mark,
      (SELECT coalesce(r.hidden_at::text, '') || ':' || coalesce(r.deleted_at::text, '')
              || ':' || coalesce(r.published_at::text, '')
         FROM posts r WHERE r.id = ${rootPostIdSql(rootPostId)}) AS root_mark
      FROM thread t
  `);

  const row = rows[0] ?? {};
  const text = (name: string): string => String(row[name] ?? "");
  const count = (name: string): number => num(row[name] ?? 0);

  return {
    commentCount: count("comment_count"),
    maxId: count("max_id"),
    maxEdited: text("max_edited"),
    hiddenCount: count("hidden_count"),
    maxHidden: text("max_hidden"),
    deletedCount: count("deleted_count"),
    maxDeleted: text("max_deleted"),
    replyTotal: count("reply_total"),
    reactionCount: count("reaction_count"),
    maxReaction: text("max_reaction"),
    publishedCount: count("published_count"),
    maxPublished: text("max_published"),
    mediaMark: text("media_mark"),
    bookmarkMark: text("bookmark_mark"),
    rootMark: text("root_mark"),
  };
}

/**
 * One page of a thread, depth-first, with a keyset cursor.
 *
 * `listCommentsForRoots` (the feed's whole-thread walk) cannot serve this: it
 * returns every comment at once, ordered by id, and leaves the client to
 * rebuild the nesting. §2.6 pages the thread and ships it depth-first so a
 * reply always follows what it replies to. The client still groups rows into
 * branches by `parentId` (`CommentThread.tsx#toBranches`, OSO-439 — the same
 * pass serves the feed preview, which has no `depth`); what the depth-first
 * order guarantees it is that a parent is always placed before its reply.
 *
 * THE SORT KEY IS A MATERIALISED PATH, not an id. Depth-first order is
 * "ancestor chain, then position within it", and no column holds that — so the
 * recursive walk builds one: each row's path is its parent's path with its own
 * id appended, each id zero-padded to a fixed width so that a LEXICOGRAPHIC
 * comparison is a numeric one. `ORDER BY path` is then exactly depth-first,
 * and `path > :after` is a keyset predicate over it, so paging a thread costs
 * no offset scan and cannot repeat or skip a comment when one is added
 * mid-scroll.
 *
 * A HIDDEN COMMENT PRUNES ITS SUBTREE for a viewer who may not moderate. That
 * is the existing behaviour (both arms of `listCommentsForRoots` filter
 * `hidden_at IS NULL`) and it is the right one: showing the replies to a
 * hidden comment without the comment reproduces its content through the
 * answers to it.
 *
 * A DELETED COMMENT DOES NOT — OSO-583, and it is not in conflict with the
 * rule above. Hiding withholds CONTENT, so the replies to it have to go too or
 * they quote what was withheld. Deleting a comment that has replies used to
 * take the whole subtree with it, which is a member deleting one line and
 * losing five answers that were not theirs. The row is kept as a TOMBSTONE
 * instead: the shape survives, the content does not — no author, no body, no
 * attachments, no reactions — so there is nothing left to reproduce and the
 * concern the hidden rule exists for does not arise.
 *
 * "HAS REPLIES" IS TRANSITIVE, and it has to be. `kept` below walks UP from
 * every surviving row, so a deleted comment is on the page exactly when some
 * DESCENDANT of it renders — not merely when a direct child does. The
 * difference is a chain of two deletions: drop the grandparent because its
 * only child is also deleted, and the great-grandchild that survived is left
 * pointing at a parent that is not in the list, which `CommentThread#toBranches`
 * can only place by its depth fallback. The walk answers it once, in SQL,
 * before the cursor and the LIMIT see it — a page cannot be pruned afterwards
 * without lying about `hasMore`.
 *
 * THE WALK IS NOW ALWAYS FULL, at both depths. `depth: "direct"` used to skip
 * the recursive arm entirely, which cannot answer "does this deleted direct
 * reply have a surviving descendant"; it filters `depth = 0` at the end
 * instead. Threads are tiny — the mean is 2.7 comments — so walking a subtree
 * to render one level of it costs nothing worth a second query shape.
 */
export async function threadPage(
  ctx: DataContext,
  rootPostId: number,
  params: {
    /** `all` walks the whole subtree; `1` returns only direct replies (#50). */
    depth: "all" | "direct";
    limit: number;
    after: CursorPosition | null;
    /** Moderators see hidden comments, flagged rather than removed. */
    includeHidden: boolean;
    /**
     * OSO-1192: only what every reader sees, as `groupFeedPage`'s option of
     * the same name: no hidden comment (whatever `includeHidden` says) and not
     * the viewer's own still-transcoding one.
     */
    visibleOnly?: boolean;
  },
): Promise<ThreadPage> {
  // `limit + 1` is how `hasMore` is answered without a second COUNT (§1.3).
  const fetch = params.limit + 1;
  // OSO-1595: a comment Theta's staff hid stays out of a moderator's thread;
  // only its author still reads it.
  const hiddenFilter = params.includeHidden && !params.visibleOnly
    ? sql`AND (c.staff_hidden_at IS NULL OR c.author_id = ${ctx.viewer.id ?? 0})`
    : sql`AND c.hidden_at IS NULL`;
  /**
   * OSO-490 §4, in the WALK and not only in `hydrateThreadComments`: this walk
   * is what answers `hasMore` and what the keyset cursor pages over, so a row
   * the hydrate would drop must never occupy a slot in it. A still-
   * transcoding comment prunes its subtree for everyone but its author,
   * exactly as a hidden one does — and unlike `includeHidden`, moderating the
   * group buys nothing here: the video does not exist yet for anybody.
   */
  const publishedFilter = sql`AND ${publishedSql("c", params.visibleOnly ? null : ctx.viewer.id)}`;
  /**
   * One path segment: WHEN the comment was written, then its id as the
   * tiebreak. It was the id alone, which ordered siblings by creation for as
   * long as ids came from a sequence; since OSO-883 they are random, and the
   * id alone would shuffle a thread. Fixed width, so text order is time order.
   */
  const segment = sql`to_char(c.created_at AT TIME ZONE 'UTC', 'YYYYMMDDHH24MISSUS') || lpad(c.id::text, 19, '0')`;

  const rows = await ctx.tx.execute<{
    id: string | number;
    depth: number;
    path: string;
    reply_count: string | number;
  }>(sql`
    WITH RECURSIVE thread AS (
      SELECT c.id, c.parent_id, c.deleted_at,
             0 AS depth,
             ${segment} AS path
        FROM posts c
       WHERE c.parent_id = ${rootPostId}
         ${hiddenFilter}
         ${publishedFilter}
      UNION ALL
      SELECT c.id, c.parent_id, c.deleted_at,
             t.depth + 1,
             t.path || '.' || ${segment}
        FROM posts c
        JOIN thread t ON c.parent_id = t.id
       WHERE true
         ${hiddenFilter}
         ${publishedFilter}
    ),
    -- OSO-583. Every row that SURVIVED, plus every deleted ancestor of one —
    -- walked UP, which is what makes "has replies" transitive through a chain
    -- of deletions. UNION and not UNION ALL: a row with two surviving children
    -- is reached twice and must be kept once.
    kept AS (
      SELECT id, parent_id FROM thread WHERE deleted_at IS NULL
      UNION
      SELECT t.id, t.parent_id FROM thread t JOIN kept k ON k.parent_id = t.id
    )
    SELECT t.id, t.depth, t.path,
           -- THE REPLY COUNT THE DOCUMENT RENDERS, and the only place that can
           -- answer it: a tombstone occupies a row, so counting only undeleted
           -- children would put "1 svar" over two visible rows. See the note
           -- on hydrateThreadComments' own counter, which this overrides.
           (SELECT count(*)::int FROM kept child
             WHERE child.parent_id = t.id)                    AS reply_count
      FROM thread t
      JOIN kept k ON k.id = t.id
     WHERE ${params.depth === "direct" ? sql`t.depth = 0` : sql`true`}
       ${params.after ? sql`AND t.path > ${params.after.key}` : sql``}
     ORDER BY t.path ASC
     LIMIT ${fetch}
  `);

  const hasMore = rows.length > fetch - 1;
  const page = rows.slice(0, params.limit);
  if (page.length === 0) return { rows: [], hasMore: false, last: null };

  const ids = page.map((r) => num(r.id));
  // Every row is under `rootPostId`, whose own root (it may be a comment, #50)
  // is theirs: the save rule's root check runs once for the page.
  const hydrated = await hydrateThreadComments(ctx, ids, { rootId: rootPostId });
  const byId = new Map(hydrated.map((row) => [row.id, row]));

  const ordered: ThreadCommentRow[] = [];
  for (const row of page) {
    const hit = byId.get(num(row.id));
    // RLS can drop a row the walk found — the walk sees the thread shape, the
    // hydrate applies the visibility predicate. Skipping is correct; the page
    // is simply shorter than the limit, which the cursor already tolerates.
    if (!hit) continue;
    ordered.push({
      ...hit,
      rootId: rootPostId,
      /**
       * `parentId` IS NULL AT THE TOP OF WHAT WAS ASKED FOR. The column holds
       * the addressed post's id for a direct reply, but the client is nesting
       * inside this response and "replies to the thing you asked about" is its
       * top level — the same convention `CommentPreviewRow` states. Leaving
       * the raw column here would make every depth-0 row look like a reply to
       * a comment that is not in the list.
       */
      parentId: hit.parentId === rootPostId ? null : hit.parentId,
      depth: Number(row.depth),
      // OSO-583: from the WALK, which is the only reader that knows which
      // deleted rows survive as tombstones. `hydrateThreadComments` counts
      // undeleted children alone and answers for `findThreadComment`.
      replyCount: num(row.reply_count),
    });
  }

  const lastRow = page[page.length - 1];
  return {
    rows: ordered,
    hasMore,
    last:
      lastRow == null
        ? null
        : { unpinned: true, key: lastRow.path, id: num(lastRow.id) },
  };
}

/**
 * OSO-1192: how many comments each root has AS EVERY READER SEES THEM — the
 * rows `threadPage({ visibleOnly: true })` would return across all its pages,
 * tombstones not counted. A hidden or still-transcoding comment prunes its
 * subtree, exactly as in that walk; a deleted one is walked through.
 *
 * Not `posts.reply_count`: that counter includes held comments (and drops
 * the replies under a deleted one), so it would not match the App API's own
 * comment list.
 */
export async function visibleCommentCounts(
  ctx: DataContext,
  rootPostIds: number[],
): Promise<Map<number, number>> {
  if (rootPostIds.length === 0) return new Map();
  const rows = await ctx.tx.execute<{ root_id: string | number; n: string | number }>(sql`
    WITH RECURSIVE thread AS (
      SELECT c.id, c.parent_id AS root_id, c.deleted_at
        FROM posts c
       WHERE c.parent_id IN ${rootPostIds}
         AND c.hidden_at IS NULL AND c.published_at IS NOT NULL
      UNION ALL
      SELECT c.id, t.root_id, c.deleted_at
        FROM posts c
        JOIN thread t ON c.parent_id = t.id
       WHERE c.hidden_at IS NULL AND c.published_at IS NOT NULL
    )
    SELECT root_id, count(*) FILTER (WHERE deleted_at IS NULL) AS n
      FROM thread
     GROUP BY root_id
  `);
  return new Map(rows.map((r) => [num(r.root_id), num(r.n)]));
}

/**
 * ONE comment, in the thread shape.
 *
 * The write paths answer with the comment they just created or edited, and
 * they must answer with the SAME object `GET /posts/{id}/comments` would —
 * building one from the in-memory result of the insert is a second serializer
 * fed by different inputs, which is how a spliced-in comment comes to differ
 * from the polled one.
 */
export async function findThreadComment(
  ctx: DataContext,
  commentId: number,
  rootPostId: number,
  depth: number,
): Promise<ThreadCommentRow | null> {
  const [row] = await hydrateThreadComments(ctx, [commentId]);
  // OSO-583 moved the `deleted_at` filter off `hydrateThreadComments` so
  // `threadPage` could ask it for tombstones. This read cannot want one: the
  // two comment WRITES answer with the row they just wrote, and "here is the
  // comment you just edited, it is a tombstone" is not an answer.
  if (!row || row.isDeleted) return null;
  return {
    ...row,
    rootId: rootPostId,
    parentId: row.parentId === rootPostId ? null : row.parentId,
    depth,
  };
}

/**
 * The statement behind `hydrateThreadComments`, exported so its plan can be
 * measured (`test/feed-plan.test.ts`). `rootId` is the thread's root when the
 * caller knows every row shares one (`threadPage`): the save rule's root check
 * is then uncorrelated and runs once per statement, not once per row.
 */
export function threadCommentsQuery(ctx: DataContext, ids: number[], opts: { rootId?: number } = {}) {
  return ctx.tx
    .select({
      id: posts.id,
      rootId: posts.parentId,
      parentId: posts.parentId,
      bodyHtml: posts.bodyHtml,
      bodyBlocks: posts.bodyBlocks,
      /** OSO-568: travels with the row; the card is derived at render time. */
      dismissedLinkPreviewUrl: posts.dismissedLinkPreviewUrl,
      createdAt: posts.createdAt,
      editedAt: posts.editedAt,
      hiddenAt: posts.hiddenAt,
      /** OSO-583 — a tombstone is a deleted row the walk chose to keep. */
      deletedAt: posts.deletedAt,
      publishedAt: posts.publishedAt,
      isAnonymous: posts.isAnonymous,
      // OSO-1663. Walked up per row: `rootId` below is only the parent, and
      // `threadPage`'s own root may be a comment (#50).
      byAnonymousPostAuthor: byAnonymousRootAuthorSql(posts, rootPostIdSql(posts.id)),
      viewerBookmarked: bookmarkedSql(ctx.viewer.id, posts.id),
      // OSO-2354. Per row, the walk to the root as above, unless the caller
      // knows the root: `threadPage`'s rows share one, so it is checked once.
      viewerMayBookmark: bookmarkableSql(ctx, {
        rows: "comments",
        ...(opts.rootId === undefined ? {} : { rootId: rootPostIdSql(opts.rootId) }),
      }),
      // The same counter as `hydrateComments`, and the same rule: filtered on
      // `published_at` beside `deleted_at`/`hidden_at`, because `threadPage`'s
      // walk has already dropped the child from this viewer's page.
      //
      // OSO-583 LEAVES IT ALONE AND OVERRIDES IT INSTEAD. A tombstoned child
      // renders and is not counted here, because "does this deleted child
      // still have a surviving descendant" is a question about the whole
      // subtree and this is a per-row subquery. `threadPage` — which has just
      // walked that subtree — replaces the number for every row it pages, so
      // this one is what `findThreadComment` answers with: a single row a
      // write just touched, spliced into a thread whose client already renders
      // `Math.max(replies.length, replyCount)`.
      replyCount: sql<number>`(
        SELECT count(*)::int FROM posts child
         WHERE child.parent_id = ${posts.id}
           AND child.deleted_at IS NULL
           AND child.hidden_at IS NULL
           AND ${publishedSql("child", ctx.viewer.id)}
      )`,
      ...authorColumns,
    })
    .from(posts)
    .leftJoin(users, eq(users.id, posts.authorId))
    .where(
      and(
        inArray(posts.id, ids),
        // NO `deleted_at IS NULL` — OSO-583. `threadPage` hands this function
        // the ids it chose, tombstones included, and `posts_all` (drizzle/0001)
        // does not filter deleted rows, so the row is readable. What is NOT
        // readable is everything hanging off it: `app_can_see_post` DOES filter
        // `deleted_at`, so the attachment and reaction policies return nothing
        // — which is exactly the shape a tombstone wants, and why
        // `serializeComment` states the emptiness rather than inheriting it.
        // `findThreadComment` refuses a deleted row on its own line.
        // The container too: a comment inside a private event's discussion is
        // not readable to everyone the hosting group admits — the anonymous
        // `GET /posts/{root}/comments` leak, as on `hydrateComments` above.
        // `postContainerVisible` is in src/db/visibility.ts.
        postReadable(posts.groupId, posts.containerType, posts.containerId, ctx.viewer.id, posts.id),
        // OSO-490 §4, the pair of the filter in `threadPage`'s walk: this is
        // also `findThreadComment`'s only guard, and that is the read the two
        // comment WRITES answer with.
        publishedRow(posts.publishedAt, posts.authorId, ctx.viewer),
      ),
    );
}

/**
 * The thread's rows, with the two columns `hydrateComments` does not carry:
 * `edited_at` (the preview shape has it; `CommentRow` predates it) and
 * `hidden_at`, which a moderator's thread renders rather than omits.
 */
async function hydrateThreadComments(
  ctx: DataContext,
  ids: number[],
  opts: { rootId?: number } = {},
): Promise<Omit<ThreadCommentRow, "depth">[]> {
  if (ids.length === 0) return [];

  const rows = await threadCommentsQuery(ctx, ids, opts);

  return rows.map((row) => ({
    id: row.id,
    rootId: row.rootId ?? 0,
    parentId: row.parentId,
    authorId: row.authorId,
    authorName: row.authorName,
    authorAvatarUploadId: row.authorAvatarUploadId,
    authorIsBot: row.authorIsBot,
    authorNameVerified: row.authorNameVerified,
    isAnonymous: row.isAnonymous,
    byAnonymousPostAuthor: row.byAnonymousPostAuthor,
    viewerBookmarked: row.viewerBookmarked,
    viewerMayBookmark: row.viewerMayBookmark,
    bodyHtml: row.bodyHtml,
    bodyBlocks: row.bodyBlocks,
    dismissedLinkPreviewUrl: row.dismissedLinkPreviewUrl,
    createdAt: row.createdAt,
    editedAt: row.editedAt,
    replyCount: row.replyCount,
    isHidden: row.hiddenAt != null,
    isDeleted: row.deletedAt != null,
    publishedAt: row.publishedAt,
  }));
}

// ---------------------------------------------------------------------------
// Group-bot reply context — modules/llm-bot/context.ts
// ---------------------------------------------------------------------------

export interface ReplyChainTurn {
  authorId: number | null;
  authorName: string | null;
  authorIsBot: boolean;
  /** The author is not named on this turn and never will be. See the query. */
  isAnonymous: boolean;
  bodyRaw: string;
  /**
   * When it was written — the key the two context reads are merged on
   * (OSO-595). A reply chain is chronological on its own; a chain and the
   * thread's earlier bot turns are not, and a transcript that jumps back and
   * forth in time is one the model reads as a different conversation.
   */
  createdAt: Date;
}

/**
 * The ancestor chain from `postId` UP to its root, OLDEST FIRST — the bot's
 * reply context. Nothing existing does this walk in this direction:
 * `rootPostIdSql` (`data/thread.ts`) only returns the root's id, and
 * `threadPage` walks DOWN the whole subtree for UI rendering, in HTML. This
 * walks up, and returns `body_raw` — an LLM prompt has no use for markup.
 *
 * `depth < 50` is a hard backstop against a pathological chain, independent
 * of the caller's own character budget (`modules/llm-bot/context.ts`
 * truncates from the OLDEST end afterward — this is just "never walk
 * forever").
 *
 * `group_id = ${groupId}` is redundant with the fact that a reply chain
 * never crosses groups, and kept anyway — defense in depth, the same reason
 * `searchGroupPosts` keeps `groupVisible` even though the bot's own
 * membership already answers "may it see this group" (`data/discovery.ts`).
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * AN ANONYMOUS AUTHOR IS NOT NAMED HERE, TO ANYBODY
 * ═══════════════════════════════════════════════════════════════════════════
 * This used to select `u.name` flat, with no regard for `is_anonymous`, and
 * `modules/llm-bot/context.ts` renders every turn as `"<name>: <body>"`. That
 * transcript is then stored VERBATIM in `group_bot_traces` and served by
 * `GET /posts/{id}/bot/trace` and `GET /groups/{ref}/bot/traces` to any
 * member who can see the group's content — so A posting anonymously, B
 * replying under it with an @mention of the bot, and any member opening the
 * transcript control on the bot's answer was A's real name, permanently, in a
 * table nothing prunes. Everywhere else the product gives even a group
 * MODERATOR nothing but the opaque, stable ref from
 * `modules/content/serialize.ts#anonymousAuthorRefFor`.
 *
 * The redaction is in the SQL and not in the caller for the reason that
 * function gives for existing at all: a name that is never selected is a name
 * no later reader of this row can leak. `author_id` goes with it — it is the
 * one handle that could be correlated against the same person's signed post —
 * and dropping it is free, because its only reader (`toHistory`) uses it to
 * recognise the BOT's own turns, and a bot never posts anonymously
 * (`job.ts#replyToFeedMention` passes `isAnonymous: false`).
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * AND A DELETED OR HELD POST IS NOT IN THE CHAIN AT ALL
 * ═══════════════════════════════════════════════════════════════════════════
 * `posts_all` (drizzle/0011) is group-visibility and nothing else — no
 * `deleted_at`, no `hidden_at` — which is why every other read in this file
 * spells both predicates out. Without them a comment someone had deleted, or
 * one still held for moderation, was fed to the model and then written into a
 * transcript every member of the group can read: content withdrawn from the
 * thread, restored permanently somewhere else. The walk stops at the first
 * such ancestor rather than stepping over it, which is the honest shape — the
 * bot sees the thread as a reader of the thread sees it.
 */
/**
 * A post the group's bot may read as a thread: the group's own, or — since a
 * group's bot may answer in an event shared in that group (2026-10-07) — a post
 * in the discussion of such an event, whichever group it is filed under.
 */
function botThreadInGroup(p: SQL, groupId: number): SQL {
  return sql`(${p}.group_id = ${groupId} OR (${p}.container_type = 'event' AND EXISTS (
    SELECT 1 FROM event_groups beg WHERE beg.event_id = ${p}.container_id AND beg.group_id = ${groupId}
  )))`;
}

export async function replyChainForBot(
  ctx: DataContext,
  input: { postId: number; groupId: number },
): Promise<ReplyChainTurn[]> {
  const rows = await ctx.tx.execute<BotTurnRow>(sql`
    WITH RECURSIVE chain AS (
      SELECT p.id, p.parent_id, p.body_raw, p.author_id, p.is_anonymous,
             p.created_at, 0 AS depth
        FROM posts p
       WHERE p.id = ${input.postId} AND ${botThreadInGroup(sql`p`, input.groupId)}
         AND p.deleted_at IS NULL AND p.hidden_at IS NULL
      UNION ALL
      SELECT p.id, p.parent_id, p.body_raw, p.author_id, p.is_anonymous,
             p.created_at, c.depth + 1
        FROM posts p
        JOIN chain c ON p.id = c.parent_id
       WHERE ${botThreadInGroup(sql`p`, input.groupId)} AND c.depth < 50
         AND p.deleted_at IS NULL AND p.hidden_at IS NULL
    )
    SELECT c.body_raw,
           c.is_anonymous,
           c.created_at,
           CASE WHEN c.is_anonymous THEN NULL ELSE c.author_id END AS author_id,
           CASE WHEN c.is_anonymous THEN NULL ELSE u.name END AS author_name,
           CASE WHEN c.is_anonymous THEN false ELSE COALESCE(u.is_bot, false) END AS author_is_bot
      FROM chain c
      LEFT JOIN users u ON u.id = c.author_id
     ORDER BY c.depth DESC
  `);

  return rows.map(botTurn);
}

/** The row shape both bot-context reads select, and the mapping onto a turn. */
type BotTurnRow = {
  body_raw: string;
  author_id: string | number | null;
  author_name: string | null;
  author_is_bot: boolean | null;
  is_anonymous: boolean;
  created_at: Date | string;
};

function botTurn(row: BotTurnRow): ReplyChainTurn {
  return {
    authorId: row.author_id == null ? null : num(row.author_id),
    authorName: row.author_name,
    authorIsBot: row.author_is_bot ?? false,
    isAnonymous: row.is_anonymous,
    bodyRaw: row.body_raw,
    createdAt: row.created_at instanceof Date ? row.created_at : new Date(row.created_at),
  };
}

/**
 * THE BOT'S OWN EARLIER TURNS IN THE SAME THREAD, and what each of them
 * answered — everything the ancestor chain above cannot see (OSO-595).
 *
 * A thread is a tree, and `replyChainForBot` walks ONE branch of it. So a new
 * top-level comment under a post has only the root post in its chain: the
 * bot's answer in the sibling branch two comments up is invisible to it, and
 * it introduced itself from scratch every single time — which is what the
 * report was about. Nothing was wrong with the persona; the bot was answering
 * with no memory of a conversation it was in the middle of.
 *
 * WHAT IS SELECTED, and why it is not simply "the whole thread": the bot's own
 * posts, plus the post each one was a reply to. Those pairs ARE the bot's
 * conversation in this thread — question, answer — and they are what makes
 * "I have already said this" visible. Feeding it every comment in the thread
 * would spend the same budget on chatter it was never part of and push its own
 * turns out of the window, which is the opposite of the fix.
 *
 * THE ANCESTOR CHAIN IS SUBTRACTED, not re-fetched: `chain` here is the same
 * walk `replyChainForBot` does, and every id it reaches is excluded so the
 * caller can concatenate the two lists without a turn appearing twice. It is
 * deliberately the UNFILTERED walk — an ancestor hidden or deleted stops the
 * other query and is excluded here too, so a withdrawn ancestor cannot come
 * back into the transcript through this door (the whole point of the
 * `deleted_at`/`hidden_at` rules on the other query).
 *
 * The same redaction applies, for the same reason: this transcript is stored
 * verbatim in `group_bot_traces` and served to every member who can read the
 * group, so an anonymous author is not named here either, and a deleted or
 * held post is not in the result at all.
 *
 * `limit` is a FETCH bound, not the context window — the caller's character
 * budget does the real trimming, and this only keeps a thread the bot has
 * answered fifty times from reading fifty bodies to throw most of them away.
 * The newest are the ones kept, and the rows come back oldest-first.
 */
export async function threadBotTurnsForBot(
  ctx: DataContext,
  input: { postId: number; groupId: number; botUserId: number; limit: number },
): Promise<ReplyChainTurn[]> {
  const rows = await ctx.tx.execute<BotTurnRow>(sql`
    WITH RECURSIVE chain AS (
      SELECT p.id, p.parent_id, 0 AS depth
        FROM posts p
       WHERE p.id = ${input.postId} AND ${botThreadInGroup(sql`p`, input.groupId)}
      UNION ALL
      SELECT p.id, p.parent_id, c.depth + 1
        FROM posts p
        JOIN chain c ON p.id = c.parent_id
       WHERE ${botThreadInGroup(sql`p`, input.groupId)} AND c.depth < 50
    ),
    thread AS (
      SELECT p.id, p.parent_id, p.body_raw, p.author_id, p.is_anonymous,
             p.created_at, p.deleted_at, p.hidden_at
        FROM posts p
       WHERE p.id = (SELECT id FROM chain WHERE parent_id IS NULL LIMIT 1)
         AND ${botThreadInGroup(sql`p`, input.groupId)}
      UNION ALL
      SELECT p.id, p.parent_id, p.body_raw, p.author_id, p.is_anonymous,
             p.created_at, p.deleted_at, p.hidden_at
        FROM posts p
        JOIN thread t ON p.parent_id = t.id
       WHERE ${botThreadInGroup(sql`p`, input.groupId)}
    )
    SELECT t.body_raw,
           t.is_anonymous,
           t.created_at,
           CASE WHEN t.is_anonymous THEN NULL ELSE t.author_id END AS author_id,
           CASE WHEN t.is_anonymous THEN NULL ELSE u.name END AS author_name,
           CASE WHEN t.is_anonymous THEN false ELSE COALESCE(u.is_bot, false) END AS author_is_bot
      FROM thread t
      LEFT JOIN users u ON u.id = t.author_id
     WHERE t.deleted_at IS NULL AND t.hidden_at IS NULL
       AND t.id NOT IN (SELECT id FROM chain)
       AND (t.author_id = ${input.botUserId}
            OR EXISTS (SELECT 1 FROM thread b
                        WHERE b.parent_id = t.id
                          AND b.author_id = ${input.botUserId}
                          AND b.deleted_at IS NULL AND b.hidden_at IS NULL))
     ORDER BY t.created_at DESC, t.id DESC
     LIMIT ${input.limit}
  `);

  return [...rows].reverse().map(botTurn);
}

/**
 * WHO A POST'S "SKRIV TIL DELTAGERNE" WRITES TO — OSO-1047.
 *
 * The root's author and everyone who commented at any depth, in the order they
 * first took part, minus:
 *
 *   the viewer;
 *   ANYONE ANONYMOUS — the anonymous row is skipped, so an anonymous author is
 *     never named here. Somebody who also wrote openly is in it for that row,
 *     at that row's place in the order;
 *   rows the thread does not show: the walk is `threadPage`'s — a hidden or
 *     unpublished comment prunes its subtree, a deleted one is walked through
 *     (its replies stay, OSO-583) but is nobody's participation;
 *   a person who is not an ACTIVE member of `groupId` now, so the whole set
 *     shares one group and `POST /conversations` cannot refuse it;
 *   an account nobody can write to (deleted, deactivated, staged), and bots —
 *     what `GET /users?messageableBy=me` and "Vælg alle" leave out;
 *   people the viewer has BLOCKED. Not people who have blocked the viewer:
 *     leaving them out would tell the viewer they are blocked, which the DM
 *     surface never does (`POST /conversations` seats them declined instead).
 *
 * A comment's id walks nothing: the anchor requires a root.
 */
export async function postParticipantIds(
  ctx: DataContext,
  postId: number,
  groupId: number,
): Promise<number[]> {
  const viewer = ctx.viewer.id;
  if (viewer == null) return [];
  const rows = await ctx.tx.execute<{ id: string | number }>(sql`
    WITH RECURSIVE thread AS (
      SELECT p.id, p.author_id, p.is_anonymous, p.created_at, p.deleted_at
        FROM posts p
       WHERE p.id = ${postId} AND p.parent_id IS NULL
      UNION ALL
      SELECT c.id, c.author_id, c.is_anonymous, c.created_at, c.deleted_at
        FROM posts c
        JOIN thread t ON c.parent_id = t.id
       WHERE c.hidden_at IS NULL
         AND ${publishedSql("c", viewer)}
    )
    SELECT u.id
      FROM thread t
      JOIN users u ON u.id = t.author_id
     WHERE t.deleted_at IS NULL
       AND NOT t.is_anonymous
       AND u.id <> ${viewer}
       AND u.deleted_at IS NULL AND u.active AND NOT u.staged AND NOT u.is_bot
       AND EXISTS (SELECT 1 FROM memberships m
                    WHERE m.user_id = u.id AND m.group_id = ${groupId}
                      AND m.status = 'active')
       AND NOT EXISTS (SELECT 1 FROM dm_blocks b
                        WHERE b.user_id = ${viewer} AND b.blocked_user_id = u.id)
     GROUP BY u.id
     ORDER BY min(t.created_at), u.id
  `);
  return rows.map((r) => num(r.id));
}

/**
 * OSO-2326: "Nyheder fra Theta" posts as cards, in the order asked — the
 * blog's list and the feed card. Only here, and in the reads of one post by
 * its address, is a Nyt post admitted (`allowThetaNews`); never in a feed.
 */
export async function thetaNewsItems(ctx: DataContext, postIds: number[]): Promise<FeedPostRow[]> {
  return hydrateFeed(ctx, [...new Set(postIds)], { allowThetaNews: true });
}
