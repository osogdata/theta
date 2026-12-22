import type { DataContext } from "../../data/context.ts";
import { authorBadgesFor, badgeKey } from "../interop/verification/badges.ts";
import { appFieldsFor } from "../interop/apps/cards.ts";
import { feedEventsFor } from "../events/announcement.ts";
import { isInteropEnabled } from "../interop/flag.ts";
import { connectedAppsRepo, contentRepo, documentsRepo } from "../../data/index.ts";
import type { AttachmentRow, FeedPostRow } from "../../data/content.ts";
import type { GroupAccessRow } from "../../data/groups.ts";
import { FEED_COMMENT_LIMIT } from "../../schemas/posts.ts";
import type { PostCard } from "../../schemas/posts.ts";
import { canAdminister, canModerate, canUploadDocument, effectiveRole } from "../groups/access.ts";
import { legacyMediaIds } from "../media/relocate.ts";
import { publicTierSet } from "../media/tier.ts";
import type { PostViewer } from "./capabilities.ts";
import { serializeComment, serializePostCard, type PostCardOptions } from "./serialize.ts";

/**
 * One page of v1 cards, a fixed number of queries.
 *
 * Extracted from `routes/v1/groups.ts` when `GET /feed` and `GET /posts/{id}`
 * arrived needing the identical assembly (Step 3, §4.1). It is the same six
 * queries whatever the source of the rows, and having one copy is the point:
 * a card built by the home feed and the same card built by the group feed
 * must not be able to differ.
 *
 * The one thing a caller supplies is the `PostViewer`, because WHERE the
 * group-level facts come from differs. A group feed is one group and the
 * route's visibility guard has already loaded the access row, so it is
 * resolved once (`viewerForGroup`). A home feed spans many groups, so it
 * resolves per group from a batch read (`viewersForGroups`).
 */

/**
 * OSO-1255: `Attachment.inDocuments` for a page's files; no statement without
 * one. Pictures, video and sound are never filed, so only files are asked about.
 */
function filedUploadsOf(
  ctx: DataContext,
  attachments: Map<number, AttachmentRow[]>,
): Promise<Set<string>> {
  const files = [...attachments.values()].flat().filter((a) => a.kind === "file");
  return documentsRepo.filedUploadsFor(ctx, files.map((a) => a.uploadId));
}

/**
 * The group-level facts every capability on a card is computed from, resolved
 * ONCE per request from the row the visibility guard already loaded.
 *
 * A feed page is one group, so asking per row would be the same answer twenty
 * times — and, more importantly, two answers if the two lookups ever drifted.
 */
export function viewerForGroup(
  access: GroupAccessRow,
  viewerId: number | null,
): PostViewer {
  const role = effectiveRole(access);
  return {
    id: viewerId,
    isActiveMember: viewerId != null && access.status === "active",
    suspendedUntil: viewerId != null ? access.suspendedUntil : null,
    canModerate: viewerId != null && canModerate(access),
    canAdminister: viewerId != null && canAdminister(access),
    // Spelled from `effectiveRole` rather than as `canModerate`, so that an
    // action rule widening later cannot widen this. See
    // `PostViewer.isGroupModerator`.
    isGroupModerator:
      viewerId != null && (role === "admin" || role === "moderator"),
    canUploadDocument: viewerId != null && canUploadDocument(access),
  };
}

/**
 * THE SAME FACTS, FOR MANY GROUPS — the batch arm this file's own header
 * promised and nothing had yet written.
 *
 * A home-feed page spans every group the viewer belongs to, so `viewerForGroup`
 * bound to one access row cannot serve it. The rows come from ONE batched read
 * (`groupsRepo.loadGroupAccessMany`), not one per card and not one per distinct
 * group: `assembleCards` batches the SIDE TABLES, and group access is not one
 * of them, so without this a twenty-row feed spanning eight groups was eight
 * sequential round trips on a read the client polls every ten seconds.
 *
 * A group MISSING from the map is a viewer with no relationship to it — which
 * `hydrateFeed`'s own visibility predicate should already have excluded, so it
 * is a row that arrived between two transactions. It gets the anonymous
 * relationship: no capabilities, never an accidental grant.
 */
export function viewersForGroups(
  access: ReadonlyMap<number, GroupAccessRow>,
  viewerId: number | null,
): (groupId: number) => PostViewer {
  const cache = new Map<number, PostViewer>();
  return (groupId: number): PostViewer => {
    const hit = cache.get(groupId);
    if (hit) return hit;
    const row = access.get(groupId);
    const viewer: PostViewer = row
      ? viewerForGroup(row, viewerId)
      : {
          id: viewerId,
          isActiveMember: false,
          suspendedUntil: null,
          canModerate: false,
          canAdminister: false,
          isGroupModerator: false,
          canUploadDocument: false,
        };
    cache.set(groupId, viewer);
    return viewer;
  };
}

/** One page of cards, with the five side-table reads batched for the page. */
export async function assembleCards(
  ctx: DataContext,
  rows: FeedPostRow[],
  /**
   * A function, not a value: the home feed spans groups, so the viewer's
   * relationship is per card. `viewerForGroup` bound to one access row is the
   * group-feed case, and it ignores its argument; `viewersForGroups` is the
   * many-groups case.
   */
  viewerOf: PostViewer | ((groupId: number) => PostViewer),
  /**
   * Per-page serializer overrides — today exactly one, `permalink`, for the
   * surfaces that embed a card outside `/grupper/{slug}/opslag/{id}`. See
   * `PostCardOptions` in ./serialize.ts for why it is a hook rather than a
   * fork.
   */
  options: PostCardOptions & {
    /** The home feed: unread comments outrank the oldest 3 in the preview. */
    unreadFirst?: boolean;
  } = {},
): Promise<PostCard[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const viewerFor =
    typeof viewerOf === "function" ? viewerOf : () => viewerOf;

  /**
   * The comment previews come FIRST, because everything else is then batched
   * over posts and their comments together. A comment IS a post — same table,
   * same attachments, same reactions — so `attachmentsFor` and the two
   * reaction lookups need no comment-shaped variant, just a longer id list.
   * That keeps the query count flat however many comments come back: seven,
   * the previews being two (the shape walk, then the hydration by id).
   */
  const { previews: commentsByPost, unreadCounts, topLevelCounts } =
    await contentRepo.commentPreviewsFor(
      ctx,
      ids,
      FEED_COMMENT_LIMIT,
      /**
       * OSO-622: the marks ride the rows out of the hydrate (like
       * `viewerBookmarked`), and the unread counts come back from the SAME
       * whole-thread walk the previews are selected in — zero extra SQL.
       */
      new Map(rows.map((r) => [r.id, r.viewerLastSeenAt])),
      { unreadFirst: options.unreadFirst ?? false },
    );
  const commentRows = [...commentsByPost.values()].flat();
  const withComments = [...ids, ...commentRows.map((c) => c.id)];
  // A comment lives in its post's group, and the affiliation lookup is keyed
  // by (user, group) — so the pairs come from the map's entries, where the
  // post is still attached, rather than from the flattened comment list.
  const groupOfPost = new Map(rows.map((r) => [r.id, r.groupId]));

  // The (author, group) pairs the chip and the badge are keyed by: posts AND
  // their preview comments, a comment in its post's group.
  const authorPairs = [
    ...rows
      .filter((r) => !r.isAnonymous && r.authorId != null)
      .map((r) => ({ userId: r.authorId as number, groupId: r.groupId })),
    ...commentRows
      .filter((c) => !c.isAnonymous && c.authorId != null)
      .map((c) => ({
        userId: c.authorId as number,
        groupId: groupOfPost.get(c.rootId) as number,
      }))
      .filter((pair) => pair.groupId != null),
  ];

  const [
    attachments,
    reactionCounts,
    ownReactions,
    polls,
    affiliations,
    flaggedByViewer,
    badges,
    appExtras,
    cardEvents,
    sharableInChat,
  ] =
    await Promise.all([
      contentRepo.attachmentsFor(ctx, withComments),
      contentRepo.reactionCountsFor(ctx, withComments),
      contentRepo.ownReactionsFor(ctx, withComments),
      // Polls hang off a post, never a comment. The membership set is arm 2
      // of `pollVotersVisibleTo`: the voter stack goes only to a member of
      // the group, and `viewerFor` is the one place that fact is resolved —
      // per group, because a home-feed page spans them.
      contentRepo.pollsFor(
        ctx,
        ids,
        new Set(
          rows.filter((r) => viewerFor(r.groupId).isActiveMember).map((r) => r.id),
        ),
      ),
      // Posts AND their preview comments: the chip under a commenter's name
      // is the same feature as the one under an author's, and one batched
      // lookup answers both.
      contentRepo.affiliationsFor(ctx, authorPairs),
      /**
       * "HAS THE VIEWER ALREADY REPORTED THIS?", for the posts AND their
       * preview comments, in the same round trip as everything else.
       *
       * `can.flag` goes false once it has been used (§2.11 #106 answers a
       * second report with `409 conflict`), so without this every feed card
       * would advertise a report button that fails for the person most likely
       * to press it — the one who already pressed it. It is in this
       * `Promise.all` rather than beside it precisely so the query count per
       * page stays flat: the group feed is polled at 1 Hz.
       */
      contentRepo.flaggedByViewerFor(ctx, withComments),
      // Contracts §6: an external verification's badge beside the name, in
      // groups with a rule over its provider. Empty with THETA_INTEROP off.
      authorBadgesFor(ctx, authorPairs),
      // Contracts §4: "via <app>" and the app's card. No statement at all
      // with THETA_INTEROP off.
      isInteropEnabled()
        ? connectedAppsRepo.appExtrasFor(ctx, withComments)
        : Promise.resolve(new Map<number, never>()),
      // OSO-1209: the events the page's event cards announce. No statement
      // at all on a page without one, which is nearly every page.
      feedEventsFor(
        ctx,
        rows.flatMap((r) => (r.eventId != null ? [r.eventId] : [])),
      ),
      // OSO-1634: `can.shareInChat`, for the roots (an event's card never).
      contentRepo.sharableInChatFor(
        ctx,
        rows.filter((r) => r.eventId == null).map((r) => r.id),
      ),
    ]);

  /**
   * The seventh read: "sign this URL, or do not", for the whole page.
   * Every `/api/v1` media URL is built by `mediaUrlV1`, which needs one bit
   * per upload — and the bit is a QUERY (`referencedAndVisible` evaluated for
   * the anonymous viewer), not a column. `publicTierSet` answers for a LIST,
   * in front of a memo, so this is ONE statement for the page and often zero.
   *
   * IT RUNS AFTER THE `Promise.all` AND NOT INSIDE IT, and that is the point
   * rather than an oversight: the ids it needs are the ones the batched reads
   * just returned. Every class the page can name goes in — the attachments on
   * the posts, the attachments on their preview comments (`attachments` is
   * keyed by post AND comment id, so one flatten covers both), and the upload
   * ids parsed back out of the stored `reactions.custom_emoji_url` strings.
   *
   * DERIVING IT FROM THE GROUP'S PRIVACY, which `viewerFor` is holding right
   * here, would save the statement and be wrong: it is a second statement of a
   * predicate `src/data/media.ts` states once, and a feed card's attachments
   * are not the only reference an upload can have.
   */
  const [publicUploads, filedUploads] = await Promise.all([
    publicTierSet(ctx, [
      ...[...attachments.values()].flat().map((a) => a.uploadId),
      ...legacyMediaIds(
        [...reactionCounts.values()].flat().map((r) => r.url),
      ),
    ]),
    // OSO-1255: which files are already in the documents.
    filedUploadsOf(ctx, attachments),
  ]);

  return rows.map((row) =>
    serializePostCard(
      row,
      {
        attachments: attachments.get(row.id) ?? [],
        reactionCounts: reactionCounts.get(row.id) ?? [],
        currentUserReaction: ownReactions.get(row.id) ?? null,
        polls: polls.get(row.id) ?? [],
        hasFlagged: flaggedByViewer.has(row.id),
        inChatToShare: sharableInChat.has(row.id),
        publicUploads,
        filedUploads,
        // From the ROW. The feeds never produce a held one; the moderation
        // queue and the detail read exist to, and both used to correct `can`
        // afterwards while the card's POLLS kept the default.
        isHidden: row.hiddenAt != null,
        // OSO-622: absent from the map means zero unread — the repository
        // only records roots where something is actually newer than the mark.
        unreadCommentCount: unreadCounts.get(row.id) ?? 0,
        // OSO-646: absent means zero top-level comments (a quiet post) —
        // symmetrical with `unreadCommentCount` above.
        topLevelCommentCount: topLevelCounts.get(row.id) ?? 0,
        affiliation:
          row.authorId == null
            ? null
            : (affiliations.get(`${row.authorId}:${row.groupId}`) ?? null),
        badge:
          row.authorId == null ? null : (badges.get(badgeKey(row.authorId, row.groupId)) ?? null),
        ...appFieldsFor(appExtras.get(row.id), viewerFor(row.groupId).id),
        event: row.eventId != null ? cardEvents.get(row.eventId) : undefined,
        comments: (commentsByPost.get(row.id) ?? []).map((comment) => ({
          row: comment,
          attachments: attachments.get(comment.id) ?? [],
          reactionCounts: reactionCounts.get(comment.id) ?? [],
          currentUserReaction: ownReactions.get(comment.id) ?? null,
          hasFlagged: flaggedByViewer.has(comment.id),
          publicUploads,
          filedUploads,
          affiliation:
            comment.authorId == null
              ? null
              : (affiliations.get(`${comment.authorId}:${row.groupId}`) ?? null),
          badge:
            comment.authorId == null
              ? null
              : (badges.get(badgeKey(comment.authorId, row.groupId)) ?? null),
          viaApp: appFieldsFor(appExtras.get(comment.id), null).viaApp,
        })),
      },
      viewerFor(row.groupId),
      options,
    ),
  );
}

/**
 * One page of a thread, with the four side-table reads batched for the page.
 *
 * A thread is one group. `GET /me/saved` (OSO-2354) hands it comments from
 * many, so the viewer and the group may also be given per comment, as
 * `assembleCards` takes its viewer.
 */
export async function assembleThread(
  ctx: DataContext,
  rows: Awaited<ReturnType<typeof contentRepo.threadPage>>["rows"],
  viewer: PostViewer | ((groupId: number) => PostViewer),
  group: number | ((commentId: number) => number),
) {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const groupOf = typeof group === "number" ? () => group : group;
  const viewerFor = typeof viewer === "function" ? viewer : () => viewer;

  const authorPairs = rows
    .filter((r) => !r.isAnonymous && r.authorId != null)
    .map((r) => ({ userId: r.authorId as number, groupId: groupOf(r.id) }));
  const [attachments, reactionCounts, ownReactions, affiliations, flaggedByViewer, badges, appExtras] =
    await Promise.all([
      contentRepo.attachmentsFor(ctx, ids),
      contentRepo.reactionCountsFor(ctx, ids),
      contentRepo.ownReactionsFor(ctx, ids),
      contentRepo.affiliationsFor(ctx, authorPairs),
      // A comment is flaggable, so `can.flag` on it goes false once this
      // viewer has reported it — batched for the page, exactly as
      // `assembleCards` batches it for a feed.
      contentRepo.flaggedByViewerFor(ctx, ids),
      // Contracts §6: the verification badge, as `assembleCards` has it.
      authorBadgesFor(ctx, authorPairs),
      // Contracts §4: "via <app>" on a comment, skipped with THETA_INTEROP off.
      isInteropEnabled()
        ? connectedAppsRepo.appExtrasFor(ctx, ids)
        : Promise.resolve(new Map<number, never>()),
    ]);

  /**
   * The tier for every upload this thread page names, in ONE statement —
   * exactly as `assembleCards` does it for a feed page. The ids come from the
   * batched reads above, so this runs after the `Promise.all` and not in it.
   */
  const [publicUploads, filedUploads] = await Promise.all([
    publicTierSet(ctx, [
      ...[...attachments.values()].flat().map((a) => a.uploadId),
      ...legacyMediaIds([...reactionCounts.values()].flat().map((r) => r.url)),
    ]),
    filedUploadsOf(ctx, attachments),
  ]);

  return rows.map((row) => {
    const groupId = groupOf(row.id);
    return serializeComment(
      {
        row,
        attachments: attachments.get(row.id) ?? [],
        reactionCounts: reactionCounts.get(row.id) ?? [],
        currentUserReaction: ownReactions.get(row.id) ?? null,
        hasFlagged: flaggedByViewer.has(row.id),
        publicUploads,
        filedUploads,
        affiliation:
          row.authorId == null
            ? null
            : (affiliations.get(`${row.authorId}:${groupId}`) ?? null),
        badge: row.authorId == null ? null : (badges.get(badgeKey(row.authorId, groupId)) ?? null),
        viaApp: appFieldsFor(appExtras.get(row.id), null).viaApp,
      },
      viewerFor(groupId),
      groupId,
    );
  });
}
