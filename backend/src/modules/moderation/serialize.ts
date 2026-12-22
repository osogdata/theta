import type { DataContext } from "../../data/context.ts";
import { contentRepo, usersRepo } from "../../data/index.ts";
import type {
  AffiliationRow,
  AttachmentRow,
  FeedPostRow,
  FlaggedContentRow,
  ReactionCountRow,
} from "../../data/content.ts";
import type {
  BannedWordRow,
  FlagRow,
  HiddenPostRow,
} from "../../data/moderation.ts";
import { assembleCards } from "../content/assemble.ts";
import type { PostViewer } from "../content/capabilities.ts";
import { postCapabilities } from "../content/capabilities.ts";
import { excerptFromHtml } from "../content/excerpt.ts";
import {
  anonymousAuthorRefFor,
  serializeComment,
} from "../content/serialize.ts";
import { eventPostCard, eventPostCommentCan } from "../events/post-container.ts";
import { groupPath } from "../groups/path.ts";
import { groupSummary } from "../groups/serialize.ts";
import { legacyMediaIds, relocateEmojiHtml } from "../media/relocate.ts";
import { ownImagesHtml } from "../../lib/own-images.ts";
import { publicTierSet } from "../media/tier.ts";
import {
  type Flag,
  type FlaggedContainer,
  type HiddenPost,
} from "../../schemas/moderation.ts";
import type { z } from "zod";
import type { UserSummary } from "../../schemas/user.ts";
import type { BannedWordSchema } from "../../schemas/moderation.ts";
import { bannedWordCapabilities, flagCapabilities } from "./capabilities.ts";

/**
 * ONE PAGE OF THE MODERATION QUEUE, A FIXED NUMBER OF QUERIES
 *
 * The same discipline `modules/content/assemble.ts` applies to a feed page,
 * applied to a queue page — because a queue row embeds a whole post, and a
 * queue assembled row by row is the N+1 that file exists to prevent, once per
 * flag instead of once per card.
 *
 * The reads, in order, and every one of them batched over the WHOLE page:
 *
 *   1. `hydrateFlaggedContent`  the flagged rows: roots AND comments, hidden
 *                               AND soft-deleted, which no other hydrator in
 *                               the content repository will return.
 *   2. `assembleCards`          the live ROOT posts, through the identical
 *                               assembly the group feed uses (six queries),
 *                               with the `permalink` override.
 *   3. four side-table reads    for the live COMMENTS, which `assembleCards`
 *                               cannot serve — a comment is not a card.
 *   4. `userSummariesByIds`     every reporter and every reviewer at once.
 *
 * WHY THE POST IS ASSEMBLED AND NOT REBUILT
 * A queue row could be built by hand out of the columns
 * `hydrateFlaggedContent` already returns, and it would be shorter. It would
 * also be a SECOND definition of what a post looks like: the card in the feed
 * and the card in the queue would drift the first time either changed, and
 * `assembleCards` exists precisely so they cannot. The one thing that differs
 * — where the card links to — is the one thing `PostCardOptions.permalink` was
 * built to express.
 */

type BannedWord = z.infer<typeof BannedWordSchema>;

/**
 * WHERE A FLAGGED POST IS REVIEWED, which is not where it lives.
 *
 * A moderator working a queue who clicks through to `/opslag/{id}` loses their
 * place in it and has to find the row again. The flag's own anchor keeps them
 * on the screen they are working, which is why `serializePostCard` takes a
 * `permalink` override at all — see `PostCardOptions`.
 */
export function queuePermalink(groupId: number, flagId: number): string {
  return groupPath(groupId, `/admin/moderering#anmeldelse-${flagId}`);
}

/**
 * WHERE THE ROW LIVES — the other half of the same question, and the one the
 * "Vis i kontekst" link needs. See `FlaggedContainerSchema` for why the
 * permalink above cannot answer it.
 */
function flaggedContainer(row: {
  containerType: "group" | "event";
  containerId: number;
}): FlaggedContainer {
  return row.containerType === "event"
    ? { type: "event", eventId: row.containerId }
    : { type: "group" };
}

/**
 * ONE ROW OF A MODERATION LIST: a post or comment, and where its row links.
 *
 * `key` names the row, not the post: the queue has one row per FLAG, and two
 * flags on one post are two rows with two anchors. The hidden-posts list has
 * one row per post, and its key is the post id.
 */
export interface ModeratedSubject {
  key: number;
  postId: number;
  permalink: (groupId: number) => string;
}

/**
 * WHAT A MODERATOR IS LOOKING AT, for a page of rows: the live post, the live
 * comment or the removed row, assembled in a fixed number of reads (see the
 * header). Shared by the queue and the "Skjult" tab, so a post looks the same
 * in both.
 *
 * `userIds` are read in the same batch as the removed rows' authors, so the
 * caller's own people (reporters, reviewers, who hid it) cost no extra read.
 */
export async function assembleModeratedContent(
  ctx: DataContext,
  subjects: ModeratedSubject[],
  viewer: PostViewer,
  userIds: number[],
): Promise<{
  content: Map<number, Flag["content"]>;
  rows: Map<number, FlaggedContentRow>;
  users: Map<number, UserSummary>;
}> {
  if (subjects.length === 0) return { content: new Map(), rows: new Map(), users: new Map() };
  const content = await contentRepo.hydrateFlaggedContent(
    ctx,
    subjects.map((f) => f.postId),
  );

  /**
   * ONE ROW OBJECT PER SUBJECT, even when two flags name the same post.
   *
   * Two members reporting one post is the ordinary case, and each report is
   * its own queue row with its own anchor. `assembleCards` maps rows to cards
   * one for one, so the duplicate is what gives each flag its own card — and
   * the permalink is resolved through a Map keyed on the ROW OBJECT's
   * identity, which is unambiguous where the post id would not be.
   */
  const subjectOfRow = new Map<FeedPostRow, ModeratedSubject>();
  const cardRowOfFlag = new Map<number, FeedPostRow>();
  const commentRows: { flagId: number; subject: ModeratedSubject; row: FlaggedContentRow }[] = [];
  const removedRows: { flagId: number; subject: ModeratedSubject; row: FlaggedContentRow }[] = [];

  for (const subject of subjects) {
    const row = content.get(subject.postId);
    if (!row) continue;
    if (row.deletedAt != null) {
      removedRows.push({ flagId: subject.key, subject, row });
    } else if (row.parentId != null) {
      commentRows.push({ flagId: subject.key, subject, row });
    } else {
      // A fresh object per subject: see the note above.
      const cardRow: FeedPostRow = { ...row };
      subjectOfRow.set(cardRow, subject);
      cardRowOfFlag.set(subject.key, cardRow);
    }
  }

  const cardRows = [...cardRowOfFlag.values()];
  const commentIds = commentRows.map((c) => c.row.id);

  const [cards, commentExtras, users] = await Promise.all([
    assembleCards(ctx, cardRows, viewer, {
      permalink: (row) => {
        const subject = subjectOfRow.get(row);
        // Unreachable: every row handed to `assembleCards` here was put in the
        // map above. Falling back to the queue rather than throwing keeps one
        // malformed link from taking down a whole page.
        return subject ? subject.permalink(row.groupId) : queuePermalink(row.groupId, 0);
      },
    }),
    loadCommentExtras(ctx, commentRows.map((c) => c.row)),
    /**
     * EVERY PERSON ON THE PAGE IN ONE READ — reporters, reviewers, and the
     * authors of removed content (whose stanza cannot come from
     * `assembleCards`, because a removed row is never assembled into a card).
     * `userSummariesByIds` is THE batched identity reader; nothing here
     * hand-rolls a second one.
     */
    usersRepo.userSummariesByIds(
      ctx,
      [
        ...userIds,
        ...removedRows.map(({ row }) => (row.isAnonymous ? null : row.authorId)),
      ].filter((id): id is number => id != null),
    ),
  ]);

  /**
   * `can.flag` on the EMBEDDED post, for the one viewer who can see a flag
   * without moderating: the reporter, reading back the 201 they just caused.
   * It has to be false for them — they have just flagged it — and the card
   * assembly above has already read that, but the detail shape below
   * RECOMPUTES `can` with the real `isHidden`, so the fact is needed here too.
   */
  const flaggedByViewer = await contentRepo.flaggedByViewerFor(ctx, [
    ...cardRows.map((r) => r.id),
    ...commentIds,
  ]);

  const cardOfFlag = new Map<number, (typeof cards)[number]>();
  cardRows.forEach((row, index) => {
    const card = cards[index];
    const subject = subjectOfRow.get(row);
    if (card && subject) cardOfFlag.set(subject.key, card);
  });

  const commentOfFlag = new Map<number, Flag["content"]>();
  for (const { flagId, subject, row } of commentRows) {
    const extras = commentExtras.get(row.id);
    if (!extras) continue;
    /**
     * `serializeComment` wants a thread row, and a thread row has a `depth`
     * and a `state`. The queue shows one comment out of context, so there is
     * no thread to be at a depth in — it is set to 0 to satisfy the shared
     * serializer and then omitted from the wire shape, rather than published
     * as a number that would mean nothing. `state` goes the same way and for
     * the same reason: this whole shape IS the queue's `"comment"` arm, so
     * repeating the word inside itself would say nothing (OSO-583). Reusing
     * the serializer is what keeps a comment in the queue and the same
     * comment in its thread identical in every other respect.
     */
    const { depth: _depth, state: _state, ...comment } = serializeComment(
      {
        row: {
          id: row.id,
          rootId: row.rootId,
          parentId: row.parentId,
          authorId: row.authorId,
          authorName: row.authorName,
          authorAvatarUploadId: row.authorAvatarUploadId,
          authorIsBot: row.authorIsBot,
          authorNameVerified: row.authorNameVerified,
          isAnonymous: row.isAnonymous,
          byAnonymousPostAuthor: row.byAnonymousPostAuthor,
          // OSO-2354: off the flagged row, which selects the one save rule.
          viewerBookmarked: row.viewerBookmarked,
          viewerMayBookmark: row.viewerMayBookmark,
          bodyHtml: row.bodyHtml,
          bodyBlocks: row.bodyBlocks,
          dismissedLinkPreviewUrl: row.dismissedLinkPreviewUrl,
          createdAt: row.createdAt,
          editedAt: row.editedAt,
          replyCount: row.replyCount,
          depth: 0,
          isHidden: row.hiddenAt != null,
          /**
           * NEVER A TOMBSTONE (OSO-583). This arm is the queue's live
           * `state: "comment"`; a flag whose subject has been deleted is
           * answered by the `removed` arm below, which is built from the row
           * directly and never reaches this serializer.
           */
          isDeleted: false,
          publishedAt: row.publishedAt,
        },
        attachments: extras.attachments,
        reactionCounts: extras.reactionCounts,
        currentUserReaction: extras.currentUserReaction,
        affiliation: extras.affiliation,
        publicUploads: extras.publicUploads,
        hasFlagged: flaggedByViewer.has(row.id),
      },
      viewer,
      row.groupId,
    );
    /**
     * THE CONTAINER AXIS AT COMMENT DEPTH — the events domain's own function.
     *
     * This used to rename the block into `PostAffordances`, run
     * `eventPostCard` over a bare `{ can }` and rename it back, so that the
     * per-operation answers lived in one place rather than in a third table
     * here. `eventPostCommentCan` is that same table, spoken at comment depth,
     * exported once the feed preview needed it too (OSO-538).
     *
     * A GROUP comment does not go through it: the withdrawal is a statement
     * about the container, and making it about a group row would be a `false`
     * over a route that answers.
     */
    const can =
      row.containerType === "event"
        ? eventPostCommentCan(comment.can, row)
        : comment.can;

    commentOfFlag.set(flagId, {
      state: "comment",
      container: flaggedContainer(row),
      comment: {
        ...comment,
        can,
        rootPostId: row.rootId,
        group: groupSummary(toGroupRow(row)),
        permalink: subject.permalink(row.groupId),
      },
    });
  }

  const removedOfFlag = new Map<number, Flag["content"]>();
  for (const { flagId, subject, row } of removedRows) {
    removedOfFlag.set(flagId, {
      state: "removed",
      removed: {
        id: row.id,
        isComment: row.parentId != null,
        rootPostId: row.rootId,
        group: groupSummary(toGroupRow(row)),
        // ANONYMITY IS THE ABSENCE OF AN AUTHOR here as everywhere else: the
        // field is null, not a placeholder, and deleting the post does not
        // un-anonymise it. `anonymousAuthorRef` below is the moderator's only
        // handle on who wrote it, and it names nobody.
        author:
          row.isAnonymous || row.authorId == null
            ? null
            : (users.get(row.authorId) ?? null),
        isAnonymous: row.isAnonymous,
        anonymousAuthorRef: anonymousAuthorRefFor(row, row.groupId, viewer),
        title: row.title,
        // A removed post is the one body-carrying shape that reaches the wire
        // without going through `serializePostCard`, so the emoji `<img>` its
        // author wrote needs the same relocation here (OSO-431).
        bodyHtml: ownImagesHtml(relocateEmojiHtml(row.bodyHtml)),
        excerpt: excerptFromHtml(row.bodyHtml) ?? "",
        createdAt: row.createdAt.toISOString(),
        deletedAt: row.deletedAt ? row.deletedAt.toISOString() : null,
        permalink: subject.permalink(row.groupId),
      },
    });
  }

  const contentOf = new Map<number, Flag["content"]>();
  for (const subject of subjects) {
    const card = cardOfFlag.get(subject.key);
    const cardRow = card ? content.get(subject.postId) : undefined;
    const content_: Flag["content"] =
      card && cardRow
        ? {
            state: "post",
            container: flaggedContainer(cardRow),
            post: (() => {
              const { comments: _thread, ...rest } = card;
              const isHidden = cardRow.hiddenAt != null;
              /**
               * TWO AXES, AND THE QUEUE IS THE ONE PLACE BOTH APPLY.
               *
               * `postCapabilities` answers "may this viewer", including the
               * HOLD (`react` goes false on a held row, because
               * `reactionsRepo.findVisiblePost` filters `hidden_at IS NULL`
               * for everyone). What it cannot answer is the CONTAINER: `edit`,
               * `hide` and `comment` are 404 on `/posts/{id}` for a
               * `container_type = 'event'` row, and this queue is the only
               * card assembly in the surface that admits one —
               * `hydrateFlaggedContent` widened into event containers on
               * purpose, so a moderator can read what they are ruling on.
               *
               * `eventPostCard` is that answer, and it is REUSED rather than
               * restated: it is the function `GET /events/{id}/posts` and the
               * event-post 201 already go through, and two files deciding what
               * an event post's `can` means is exactly how the last one of
               * these was born (see its own header). It withdraws and never
               * grants, so a group row passing through it would be a no-op —
               * it is applied only to an event row anyway, because the
               * withdrawal is a statement about the container and saying it
               * about a group post would be a lie in the other direction.
               */
              const draft = {
                ...rest,
                can: postCapabilities(
                  {
                    authorId: cardRow.authorId,
                    isAnonymous: cardRow.isAnonymous,
                    isHidden,
                    isPublished: cardRow.publishedAt != null,
                    hasFlagged: flaggedByViewer.has(cardRow.id),
                    isPinned: cardRow.pinnedAt != null,
                    isPublic: cardRow.isPublic,
                    mayBePublic: cardRow.mayBePublic,
                    isPublicStored: cardRow.isPublicStored,
                    // The card's own answer (`assembleCards` read the seat);
                    // only the hold is re-asked here.
                    inChatToShare: rest.can.shareInChat,
                    // Likewise the card's own answer, from the same row.
                    mayBookmark: rest.can.bookmark,
                  },
                  viewer,
                ),
              };
              const built =
                cardRow.containerType === "event"
                  ? eventPostCard(draft, cardRow)
                  : { ...draft, isHidden };
              return {
                ...built,
                // §2.6: the source travels with the post iff `can.edit`, which
                // is AUTHOR-ONLY. A moderator reviewing somebody else's post
                // gets `null` — correct, and pinned by a test so nobody
                // "fixes" it into a moderator-readable field.
                bodyMarkdown: built.can.edit ? cardRow.bodyRaw : null,
              };
            })(),
          }
        : (commentOfFlag.get(subject.key) ?? removedOfFlag.get(subject.key) ?? null);
    contentOf.set(subject.key, content_);
  }

  return { content: contentOf, rows: content, users };
}

/**
 * A page of flags, complete.
 *
 * `viewer` is ONE `PostViewer` rather than a function of the group, because
 * both callers are single-group by construction: the queue is
 * `/groups/{ref}/flags` and the 201 answer to `POST /posts/{id}/flags` is the
 * flag that was just filed. If a cross-group moderation surface ever exists it
 * takes the `viewersForGroups` shape, exactly as the home feed did.
 */
export async function assembleFlags(
  ctx: DataContext,
  flags: FlagRow[],
  viewer: PostViewer,
): Promise<Flag[]> {
  if (flags.length === 0) return [];

  const { content: contentOf, rows: content, users } = await assembleModeratedContent(
    ctx,
    flags.map((flag) => ({
      key: flag.id,
      postId: flag.postId,
      permalink: (groupId) => queuePermalink(groupId, flag.id),
    })),
    viewer,
    flags.flatMap((f) => [f.flaggedById, f.reviewedById]).filter((id): id is number => id != null),
  );

  return flags.map((flag) => {
    const content_ = contentOf.get(flag.id) ?? null;
    return {
      id: flag.id,
      group: groupSummary({ id: flag.groupId, name: flag.groupName }),
      status: flag.status,
      reason: flag.reason,
      reportedBy:
        flag.flaggedById == null
          ? null
          : (users.get(flag.flaggedById) ?? null),
      /**
       * THE RECORDED FACT, not `flaggedById == null`. The FK is
       * `ON DELETE SET NULL`, so the inference would call a human report
       * automatic the moment its reporter's row is erased — inverting the
       * audit trail rather than blurring it. See drizzle/0018.
       */
      isAutomatic: flag.isAutomatic,
      reviewedBy:
        flag.reviewedById == null
          ? null
          : (users.get(flag.reviewedById) ?? null),
      reviewNote: flag.reviewNote,
      reviewedAt: flag.reviewedAt ? flag.reviewedAt.toISOString() : null,
      createdAt: flag.createdAt.toISOString(),
      content: content_,
      /**
       * The cited rule (OSO-648). Position/title are live-joined, so a rule
       * deleted after the verdict nulls the whole reference — the audit row
       * stays, the citation reads "no rule", and the author's notification
       * keeps its own snapshot.
       */
      rule:
        flag.ruleId != null && flag.rulePosition != null && flag.ruleTitle != null
          ? { id: flag.ruleId, position: flag.rulePosition, title: flag.ruleTitle }
          : null,
      reportedRule:
        flag.reportedRuleId != null &&
        flag.reportedRulePosition != null &&
        flag.reportedRuleTitle != null
          ? {
              id: flag.reportedRuleId,
              position: flag.reportedRulePosition,
              title: flag.reportedRuleTitle,
            }
          : null,
      reportedCopy: reportedCopy(flag, content.get(flag.postId)),
      can: flagCapabilities(flag, viewer),
    };
  });
}

/**
 * WHERE A HIDDEN POST IS REVIEWED: its own row in the "Skjult" tab, for the
 * reason `queuePermalink` gives.
 */
export function hiddenPermalink(groupId: number, postId: number): string {
  return groupPath(groupId, `/admin/moderering?fane=post_hidden#skjult-${postId}`);
}

/** A page of the "Skjult" tab, complete: the queue's assembly, keyed by post. */
export async function assembleHiddenPosts(
  ctx: DataContext,
  rows: HiddenPostRow[],
  viewer: PostViewer,
): Promise<HiddenPost[]> {
  const { content, users } = await assembleModeratedContent(
    ctx,
    rows.map((row) => ({
      key: row.postId,
      postId: row.postId,
      permalink: (groupId) => hiddenPermalink(groupId, row.postId),
    })),
    viewer,
    rows.map((row) => row.hiddenById).filter((id): id is number => id != null),
  );

  return rows.map((row) => {
    const embedded = content.get(row.postId) ?? null;
    const unhide =
      embedded?.state === "post"
        ? embedded.post.can.unhide
        : embedded?.state === "comment"
          ? embedded.comment.can.unhide
          : false;
    return {
      id: row.postId,
      group: groupSummary({ id: row.groupId, name: row.groupName }),
      hiddenAt: row.hiddenAt.toISOString(),
      reason: row.hiddenReason,
      hiddenBy: row.hiddenById == null ? null : (users.get(row.hiddenById) ?? null),
      content: embedded,
      can: { unhide },
    };
  });
}

export function serializeBannedWord(
  row: BannedWordRow,
  viewer: { canModerate: boolean },
): BannedWord {
  return {
    id: row.id,
    word: row.word,
    createdAt: row.createdAt.toISOString(),
    can: bannedWordCapabilities(viewer),
  };
}

/**
 * THE COPY, AND THE THREE OCCASIONS IT IS WHAT A MODERATOR HAS TO READ.
 *
 * A report freezes the title and body it was filed against (drizzle/0054).
 * Publishing that beside content that still says the same thing would be the
 * same words twice, so it is published only where the content has stopped
 * being the evidence:
 *
 *   DELETED by its own author — the scrub erased the words (drizzle/0053),
 *                               and the removed row carries an empty body.
 *   EDITED since the report    — decided from `posts.edited_at`, which
 *                               `updatePostBody` writes alongside the body,
 *                               NOT from string equality alone: a mechanical
 *                               re-render of `body_html` is not the author's
 *                               act, and blaming them for it would be a lie
 *                               on every open report at once. The texts still
 *                               have to differ — an edit back to the reported
 *                               words needs no copy. A post a MODERATOR
 *                               removed after such an edit lands here too,
 *                               and "edited" is what happened to it.
 *   UNREADABLE row             — `hydrateFlaggedContent` returned nothing for
 *                               the flag's post, e.g. because its EVENT
 *                               container was soft-deleted
 *                               (`postContainerVisible` filters it). The flag
 *                               row itself carries the copy, and suppressing
 *                               it exactly when it is the only evidence left
 *                               would defeat the point of taking it.
 *
 * It names no author and no attachment: identity stays on the post row, which
 * the scrub leaves alone, and the copy is text — see `ReportedCopySchema`.
 */
function reportedCopy(
  flag: FlagRow,
  row: FlaggedContentRow | undefined,
): Flag["reportedCopy"] {
  if (flag.snapshotBodyHtml == null) return null;
  const copy = {
    title: flag.snapshotTitle,
    bodyHtml: ownImagesHtml(relocateEmojiHtml(flag.snapshotBodyHtml)),
  };
  if (!row) return { because: "unavailable", ...copy };
  if (row.deletedByAuthor) return { because: "deleted", ...copy };
  if (
    (row.bodyHtml !== flag.snapshotBodyHtml || row.title !== flag.snapshotTitle) &&
    row.editedAt != null &&
    row.editedAt >= flag.createdAt
  ) {
    return { because: "edited", ...copy };
  }
  return null;
}

/* -------------------------------------------------------------- internals */

function toGroupRow(row: FlaggedContentRow): { id: number; name: string } {
  return { id: row.groupId, name: row.groupName };
}

/** What a live COMMENT in the queue needs beyond its own row. */
interface CommentExtras {
  attachments: AttachmentRow[];
  reactionCounts: ReactionCountRow[];
  currentUserReaction: string | null;
  affiliation: AffiliationRow | null;
  /**
   * The queue page's `publicTierSet` — which of these uploads may be addressed
   * unsigned. Shared by every row on the page, resolved once; see
   * `PostCardExtras.publicUploads` in modules/content/serialize.ts.
   */
  publicUploads: ReadonlySet<number>;
}

/** The side-table reads a live COMMENT needs, batched for the page. */
async function loadCommentExtras(
  ctx: DataContext,
  rows: FlaggedContentRow[],
): Promise<Map<number, CommentExtras>> {
  const out = new Map<number, CommentExtras>();
  if (rows.length === 0) return out;
  const ids = rows.map((r) => r.id);

  const [attachments, reactionCounts, ownReactions, affiliations] =
    await Promise.all([
      contentRepo.attachmentsFor(ctx, ids),
      contentRepo.reactionCountsFor(ctx, ids),
      contentRepo.ownReactionsFor(ctx, ids),
      contentRepo.affiliationsFor(
        ctx,
        rows
          .filter((r) => !r.isAnonymous && r.authorId != null)
          .map((r) => ({ userId: r.authorId as number, groupId: r.groupId })),
      ),
    ]);

  /**
   * "SIGN THIS URL, OR DO NOT", for the whole queue page in one statement —
   * the attachments on the flagged comments, plus the upload ids parsed out of
   * the stored custom-emoji URLs on their reactions. A flagged comment lives
   * in a group whose privacy this function is holding, and deriving the tier
   * from it would be a second statement of `src/data/media.ts`'s predicate.
   */
  const publicUploads = await publicTierSet(ctx, [
    ...[...attachments.values()].flat().map((a) => a.uploadId),
    ...legacyMediaIds([...reactionCounts.values()].flat().map((r) => r.url)),
  ]);

  for (const row of rows) {
    out.set(row.id, {
      attachments: attachments.get(row.id) ?? [],
      reactionCounts: reactionCounts.get(row.id) ?? [],
      currentUserReaction: ownReactions.get(row.id) ?? null,
      publicUploads,
      affiliation:
        row.authorId == null
          ? null
          : (affiliations.get(`${row.authorId}:${row.groupId}`) ?? null),
    });
  }
  return out;
}
