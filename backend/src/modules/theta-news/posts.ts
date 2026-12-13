import type { DataContext } from "../../data/context.ts";
import { contentRepo, thetaNewsRepo } from "../../data/index.ts";
import { Problem } from "../../http/problems.ts";
import { t } from "../../lib/i18n.ts";
import sharedMessages from "../../messages/shared.ts";
import type { PostCard } from "../../schemas/posts.ts";
import { assembleCards } from "../content/assemble.ts";
import { publishPost } from "../content/publish.ts";
import { composePost, rejectBodyPolls } from "../content/write.ts";
import { thetaNewsPostViewer } from "./viewer.ts";

/**
 * "NYHEDER FRA THETA" POSTS (OSO-2326): written into the hidden system group
 * as ordinary posts (D2), with the blog's own facts beside them in
 * `theta_news_posts`.
 */

export interface NewThetaNewsPost {
  headline: string;
  bodyMarkdown: string;
  attachments?: { uploadId: number; altText?: string | null | undefined }[] | undefined;
  /** Absent or past: now. */
  publishAt?: string | undefined;
  commentsClosed?: boolean | undefined;
  dismissedLinkPreviewUrl?: string | null | undefined;
}

/**
 * Write one. The caller has checked the author is a site admin (D4); the RLS
 * policy `posts_theta_news` says the same. It is not moderated (a site
 * admin's), it notifies nobody now: the publisher pushes it at its time
 * (`theta-news-publish.ts`). A post whose video is still encoding is
 * published, and pushed, when the encode lands.
 */
export async function createThetaNewsPost(
  ctx: DataContext,
  authorId: number,
  input: NewThetaNewsPost,
): Promise<PostCard> {
  const groupId = await thetaNewsRepo.thetaNewsGroupId(ctx);
  const composed = await composePost(ctx, {
    raw: input.bodyMarkdown,
    anonymous: false,
    allowAnonymous: false,
    attachments: input.attachments?.map((a) => ({ upload_id: a.uploadId, alt_text: a.altText })),
    // No group to resolve custom emoji or `@[alle]` against: it has no members.
    attachmentScope: { scope: "theta_news", target: null },
    pollSource: "rows",
    polls: [],
  });

  const requested = input.attachments ?? [];
  if (requested.length !== composed.attachments.length) {
    const kept = new Set(composed.attachments.map((a) => a.uploadId));
    throw new Problem("attachmentNotOwned", {
      fields: requested
        .map((a, index) => ({ a, index }))
        .filter(({ a }) => !kept.has(a.uploadId))
        .map(({ index }) => ({
          path: `attachments.${index}.uploadId`,
          code: "notOwned" as const,
          message: t(sharedMessages).fileNotFoundOrNotOwned,
        })),
    });
  }
  rejectBodyPolls(composed.bodyPollCount);
  if (composed.bodyRaw.trim() === "" && composed.attachments.length === 0) {
    throw new Problem("bodyEmpty");
  }

  const post = await contentRepo.insertPost(
    ctx,
    {
      groupId,
      parentId: null,
      authorId,
      bodyRaw: composed.bodyRaw,
      bodyHtml: composed.bodyHtml,
      bodyBlocks: composed.bodyBlocks,
      title: null,
      isAnonymous: false,
      dismissedLinkPreviewUrl: input.dismissedLinkPreviewUrl ?? null,
      hidden: false,
    },
    composed.attachments,
    composed.mentionUserIds,
  );
  await thetaNewsRepo.insertThetaNewsPost(ctx, {
    postId: post.id,
    headline: input.headline,
    // Absent: now, on the database's clock (`publishAtSql`).
    publishAt: input.publishAt ? new Date(input.publishAt) : null,
    commentsClosed: input.commentsClosed ?? false,
    createdById: authorId,
  });
  if (!(await contentRepo.hasPendingAttachments(ctx, post.id))) {
    await publishPost(ctx, { postId: post.id, actorId: authorId, held: false });
  }

  const [card] = await thetaNewsCards(ctx, [post.id]);
  if (!card) throw new Problem("internalError");
  return card;
}

/**
 * The cards for these posts, as this viewer may read them (D7), in the order
 * asked. A Nyt viewer is the same for every one of them but for whether its
 * comments are closed, which the comment previews' `can.reply` reads off the
 * viewer: so the open cards and the closed ones are assembled apart, each
 * with its own, and put back in order.
 */
export async function thetaNewsCards(ctx: DataContext, postIds: number[]): Promise<PostCard[]> {
  if (postIds.length === 0) return [];
  const rows = await contentRepo.thetaNewsItems(ctx, postIds);
  const isClosed = (r: (typeof rows)[number]) => r.thetaNews?.commentsClosed === true;
  const [open, closed] = [rows.filter((r) => !isClosed(r)), rows.filter(isClosed)];
  const cards = [
    ...(await assembleCards(ctx, open, await thetaNewsPostViewer(ctx, { commentsClosed: false }))),
    ...(await assembleCards(ctx, closed, await thetaNewsPostViewer(ctx, { commentsClosed: true }))),
  ];
  const byId = new Map(cards.map((c) => [c.id, c]));
  return rows.map((r) => byId.get(r.id)).filter((c): c is PostCard => c != null);
}
