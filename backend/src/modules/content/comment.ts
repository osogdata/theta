import { readPostCards } from "../dms/post-cards.ts";
import type { DataContext } from "../../data/context.ts";
import { contentRepo, eventsRepo, postReadsRepo } from "../../data/index.ts";
import { Problem } from "../../http/problems.ts";
import { t } from "../../lib/i18n.ts";
import postMessages from "../../messages/posts.ts";
import thetaNewsMessages from "../../messages/theta-news.ts";
import sharedMessages from "../../messages/shared.ts";
import { suspendedProblem } from "../groups/suspension.ts";
import { notifyModerationVerdict } from "../notifications/producers.ts";
import type { PostViewer } from "./capabilities.ts";
import { viewerForPost } from "./postViewer.ts";
import { publishPost } from "./publish.ts";
import { requireReadableThread } from "./thread-access.ts";
import { composePost, pictureDescriptions, moderationVerdict, rejectBodyPolls } from "./write.ts";
import { refuseEventCard } from "../events/announcement.ts";

/**
 * WRITE A COMMENT — the one implementation (OSO-1192). `POST /posts/{id}/
 * comments` and the App API both call it, so the moderation, notification
 * and mention rules cannot drift between them. Callers keep their own
 * request parsing, idempotency and response shaping, and call it inside
 * their transaction.
 */
export interface CreateCommentInput {
  /** THE PARENT IS THE URL: a root post's id is a top-level comment, a comment's id a reply. */
  parentId: number;
  authorId: number;
  bodyMarkdown: string;
  attachments: { uploadId: number; altText?: string | null | undefined }[];
  /**
   * `undefined` is not `false`: absent, the body's own anonymous marker
   * decides (`composePost`), as it always has on the route.
   */
  isAnonymous: boolean | undefined;
  dismissedLinkPreviewUrl: string | null;
  /** The connected app it came in through (`posts.via_app_id`). Absent: an ordinary comment. */
  viaAppId?: number | null;
  /**
   * `false` skips the group's moderation (approval mode, word list): only for
   * a connected app's OWN comment, written by its bot, trusted as the group's
   * configuration the way its posts are (interop/apps/posts.ts). Absent: moderated.
   */
  moderate?: boolean;
}

export interface CreatedComment {
  id: number;
  rootId: number;
  groupId: number;
  /** Held for review: hidden from everyone but its author and the moderators. */
  held: boolean;
  /**
   * What the route's read-back needs: the parent's container and the
   * author's standing on it, loaded before the first refusal. The group
   * cannot change inside the transaction, so the caller does not read them
   * again.
   */
  containerType: "group" | "event";
  viewer: PostViewer;
}

/**
 * Everything the route did between reading the parent and answering:
 * readable-thread check, membership, compose, moderation verdict, insert,
 * flag + verdict notice, `publishPost`, read mark. Throws the route's Problems.
 */
export async function createComment(
  ctx: DataContext,
  input: CreateCommentInput,
): Promise<CreatedComment> {
  const parent = await contentRepo.findPostForWrite(ctx, input.parentId);
  if (!parent || parent.deletedAt) throw new Problem("notFound");
  /**
   * A POST IN AN EVENT'S DISCUSSION TAKES COMMENTS TOO, under the same
   * rules as a group post: `findPostForWrite` already carries the
   * EVENT's visibility (`postReadable`), and the membership check below
   * is the event's own comment rule — an active member of the group the
   * discussion is filed under (`eventCapabilities.comment`), which is
   * `parent.groupId`. The comment is stored in the event like its root
   * (`container` below), so the event's rule covers it as well.
   */

  /**
   * YOU MAY ONLY ANSWER A THREAD YOU MAY READ — and it comes BEFORE the
   * membership 403, not after
   * `findPostForWrite` carries no `hidden_at` filter at all, so this
   * route used to answer 201 on a parent the viewer is answered 404 for
   * on every read. MEASURED before this fix, public group G, member `m`
   * who is not the author and not a moderator:
   *
   *   GET  /api/v1/posts/{heldRoot}            -> 404
   *   GET  /api/v1/posts/{heldRoot}/comments   -> 404
   *   POST /api/v1/posts/{heldRoot}/comments   -> 201   <- the door
   *   POST /api/v1/posts/{missingId}/comments  -> 404
   *
   * Post ids are one global sequence, so the 201-vs-404 split is a
   * per-id existence oracle for withdrawn content (§1.5, D7) — and the
   * reply then renders in the thread for the two principals who CAN read
   * it, as an answer with no question above it.
   *
   * ORDERING IS PART OF THE FIX. The membership check below answers 403,
   * which is correct for a thread the viewer may read (§1.5) and is
   * itself an oracle for one they may not: a non-member got 403 on a
   * held post and 404 on a missing id. `requireReadableThread` runs
   * first, so "may not read it" is settled before "may not write here".
   *
   * It is the same function `GET /posts/{id}` and `GET /posts/{id}/
   * comments` go through, so the read and the write cannot drift.
   */
  const viewer = await viewerForPost(ctx, parent, input.authorId);
  await requireReadableThread(ctx, parent, viewer);
  // OSO-1209: an event's card takes no comments — the event's discussion does.
  refuseEventCard(parent);

  /**
   * Ruling 4: participating in a group is membership, in a PUBLIC group
   * too. 403 and not 404 — the viewer is reading the thread they are
   * trying to answer, so its existence is not a secret from them.
   */
  /**
   * AN EVENT POST IS HELD TO ITS EVENT (2026-10-07): anyone who can
   * attend may answer it — a member of any group the event is shared in
   * (`viewer.isActiveMember`, from `viewerForPost`) — and the strictest
   * rule among those groups applies: approval if any asks for it,
   * anonymity only if all allow it, every group's word list.
   */
  const eventRules =
    parent.containerType === "event"
      ? await eventsRepo.eventWriteRules(ctx, parent.containerId)
      : null;
  // OSO-2326: a Nyt post's readers take part without a membership (D6).
  const isMember = eventRules || parent.inThetaNews ? viewer.isActiveMember : parent.viewerStatus === "active";
  const allowAnonymous = eventRules ? eventRules.allowAnonymous : parent.allowAnonymousPosts;

  if (!isMember) {
    throw new Problem("membershipRequired", {
      message: t(postMessages).memberToComment,
    });
  }
  // OSO-1105: a member, suspended. `can.comment` says the same.
  if (viewer.suspendedUntil != null) throw suspendedProblem(viewer.suspendedUntil);
  // OSO-2326 (D5): the author closed the comments. `can.comment` and `can.reply` say the same.
  if (parent.thetaNewsCommentsClosed) {
    throw new Problem("forbidden", { message: t(thetaNewsMessages).commentsClosed });
  }

  const composed = await composePost(ctx, {
    raw: input.bodyMarkdown,
    title: null,
    anonymous: input.isAnonymous,
    attachments: input.attachments.map((a) => ({
      upload_id: a.uploadId,
      alt_text: a.altText,
    })),
    allowAnonymous,
    // The group whose `:shortcode:` custom emoji resolve (OSO-431).
    groupId: parent.groupId,
    // §1.11: owned, unconsumed AND scope-compatible. See findUploads.
    // OSO-1643: a groupless event's discussion takes files under `event`.
    attachmentScope: parent.inThetaNews
      ? { scope: "theta_news", target: null }
      : viewer.groupless
        ? { scope: "event", target: parent.containerId }
        : { scope: "group", target: parent.groupId },
    /**
     * §1.12, and here it closes a SILENT DROP rather than a side
     * channel. `CreateCommentBody` has no `polls` field and this route
     * never called `replacePolls`, so a `[poll]` block in a comment was
     * parsed out of the text and thrown away: the author's words
     * disappeared and no ballot appeared. It is a 422 now — and there is
     * still no `polls` field on a comment, because §2.6 gives a poll to
     * a post and a comment is not one.
     */
    pollSource: "rows",
  });

  /**
   * `"comment"`, and the argument is the whole point: the shared refusal
   * used to tell this author to "send the poll in the `polls` field",
   * which `CreateCommentBodySchema` does not have — so obeying it earned
   * a `400 unknownParameter` under §1.4. The message names what a
   * comment author can actually do instead.
   */
  rejectBodyPolls(composed.bodyPollCount, "comment");

  if (composed.bodyRaw.trim() === "" && composed.attachments.length === 0) {
    throw new Problem("bodyEmpty", { message: t(sharedMessages).commentEmpty });
  }
  if (input.isAnonymous === true && !allowAnonymous) {
    throw new Problem("anonymousNotAllowed");
  }

  const verdict =
    input.moderate === false
      ? null
      : await moderationVerdict(ctx, {
          groupId: parent.groupId,
          moderationMode: eventRules
            ? eventRules.approval ? "approval_mode" : "flag_mode"
            : parent.moderationMode,
          role: eventRules ? eventRules.role : parent.viewerRole,
          text: composed.bodyRaw,
          descriptions: pictureDescriptions(composed),
          ...(eventRules ? { words: eventRules.words } : {}),
        });
  const held = verdict?.hold ?? false;

  const comment = await contentRepo.insertPost(
    ctx,
    {
      groupId: parent.groupId,
      // The URL's post IS the parent — no thread walk, no post number.
      parentId: parent.id,
      container: { type: parent.containerType, id: parent.containerId },
      authorId: input.authorId,
      bodyRaw: composed.bodyRaw,
      bodyHtml: composed.bodyHtml,
      bodyBlocks: composed.bodyBlocks,
      title: null,
      isAnonymous: composed.isAnonymous,
      // OSO-568: the author's own answer, stored rather than re-derived.
      // `null` when they left the card alone, or never had one.
      dismissedLinkPreviewUrl: input.dismissedLinkPreviewUrl,
      hidden: held,
      viaAppId: input.viaAppId ?? null,
    },
    composed.attachments,
    composed.mentionUserIds,
  );

  if (verdict) {
    await contentRepo.flagPostForReview(ctx, {
      postId: comment.id,
      groupId: parent.groupId,
      reason: verdict.reason,
    });
    // Which of the two queue sentences is `notifyModerationVerdict`'s
    // call to make, and it is the only caller's job to hand it the
    // verdict — see there for why the dispatch does not live here.
    await notifyModerationVerdict(ctx, {
      postId: comment.id,
      groupId: parent.groupId,
      verdict,
    });
  }
  /**
   * PUBLISH IT — the notifications (reply, the group-wide opt-in,
   * co-comment and mention, all suppressed while held, quirk NP5) and the
   * thread's denormalised counters, which a held comment must not bump.
   * Both used to stand here inline; OSO-490 moved them behind the
   * `published_at` claim so the transcode job can run exactly the same
   * effects, exactly once, when a comment's video lands.
   *
   * A comment carrying a video that is still encoding is skipped here
   * and published by `settleReferrers` instead. Until then the thread's
   * reply count does not move either, which is the point: a comment
   * nobody but its author can see must not make the post look answered.
   */
  if (!(await contentRepo.hasPendingAttachments(ctx, comment.id))) {
    await publishPost(ctx, {
      postId: comment.id,
      actorId: input.authorId,
      held,
    });
  }

  /**
   * OSO-622: writing a comment is proof the author had the thread on
   * screen, so their read mark on the ROOT advances to the comment's
   * own instant — never further, so comments OTHERS wrote in between
   * still count as unread for them.
   *
   * HERE, AT THE WRITE, and deliberately NOT inside `publishPost`:
   * the transcode job re-runs `publishPost` minutes later (as the
   * author, `withData({id: upload.userId})`), and an advance THERE
   * would stamp everything written during the encode as seen. The
   * moment the author demonstrably saw the thread is the moment they
   * pressed send — that is this function, held or pending alike.
   * (No hook on the reaction routes: a reaction creates no unread
   * content, and the `author != viewer` predicate already keeps own
   * activity out of the count.)
   */
  await postReadsRepo.advanceOwnMark(ctx, parent.rootId, comment.createdAt);
  // The same proof reads the post's card in the group chat (OSO-1610).
  await readPostCards(ctx, [parent.rootId]);

  return {
    id: comment.id,
    rootId: parent.rootId,
    groupId: parent.groupId,
    held,
    containerType: parent.containerType,
    viewer,
  };
}
