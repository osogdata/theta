import type { DataContext } from "../../data/context.ts";
import { contentRepo, dmsRepo, groupsRepo } from "../../data/index.ts";
import type { MessageRangePage } from "../../data/dms.ts";
import type { Conversation, Message } from "../../schemas/dms.ts";
import { legacyMediaIds } from "../media/relocate.ts";
import { publicTierSet } from "../media/tier.ts";
import { assembleCards, viewersForGroups } from "../content/assemble.ts";
import { localDisplayName } from "../users/display-name.ts";
import {
  postCardFallbackBody,
  serializeConversation,
  serializeMessage,
  type PostCardPayload,
} from "./serialize.ts";

/**
 * BATCHED PAGE ASSEMBLY — no N+1, on the two reads that are polled
 *
 * Both DM collections are pollable (§1.10): the inbox at 5 s and the thread at
 * 1 Hz. A per-row query on either is a per-row query PER VIEWER PER SECOND, so
 * everything a page needs is read in a fixed number of statements regardless
 * of how many rows it has — the same rule `modules/content/assemble.ts`
 * follows for the feed.
 *
 * `conversationViewsV1` already batches the conversation side (seats, last
 * messages, unread counts, creators and the tenured shared groups, five
 * queries for any page size). What is left here is the MESSAGE side, whose
 * one remaining per-row read — attachments — is batched by
 * `messageAttachmentsFor`.
 */

export async function assembleConversations(
  ctx: DataContext,
  ids: number[],
  viewerId: number,
  opts: { includeLeft?: boolean } = {},
): Promise<Conversation[]> {
  const views = await dmsRepo.conversationViewsV1(ctx, ids, opts);
  return views.map((view) => serializeConversation(view, viewerId));
}

export async function assembleMessages(
  ctx: DataContext,
  /**
   * A `messagesRange` page: its rows, the keys their text opened with, and
   * whether it was read as a group chat's preview (then so is everything
   * hanging off it, and no message offers the viewer anything to do).
   */
  page: Pick<MessageRangePage, "items" | "keys"> & Partial<Pick<MessageRangePage, "preview">>,
  viewerId: number,
  /**
   * `postCards`: the client asked for cards (`?kinds=post_card`) and gets the
   * post inside the message. Without it a card is served as a regular message
   * with words and a link (`postCardFallbackBody`), which is what every client
   * from before the card can draw.
   */
  opts: { postCards?: boolean } = {},
): Promise<Message[]> {
  if (page.items.length === 0) return [];
  const cards = await postCardPayloads(ctx, page.items, viewerId, opts.postCards ?? false);
  // A card whose post did not come back is one the thread's own filter let
  // through and the feed's reader did not; the feed's reader wins.
  const rows = page.items.filter((r) => r.kind !== "post_card" || cards.has(r.id));
  if (rows.length === 0) return [];
  const preview = page.preview ?? false;
  const attachments = await dmsRepo.messageAttachmentsFor(
    ctx,
    rows.map((r) => r.id),
    page.keys,
    { preview },
  );

  /**
   * THE SECOND BATCHED READ: the tier for every upload this page names.
   *
   * `mediaUrlV1` needs one bit per upload — "public, or sign it" — and the bit
   * is `src/data/media.ts`'s anonymous verdict, a query rather than a column.
   * ONE statement for the whole page, in front of a memo, so a thread of forty
   * photos costs one and not forty on a collection polled at 1 Hz.
   *
   * Both classes go in: the attachments themselves, and the upload ids parsed
   * back out of the stored `message_reactions.custom_emoji_url` strings, which
   * name a custom emoji in a group and can be either tier.
   */
  const publicUploads = await publicTierSet(ctx, [
    ...[...attachments.values()].flat().map((a) => a.uploadId),
    ...legacyMediaIds(rows.flatMap((r) => r.reactions.map((x) => x.url))),
  ]);

  // OSO-1105: in a group's own chat, a suspended member reads and does not
  // write — not by editing, not by reacting. One probe per conversation.
  const suspended = new Set<number>();
  for (const id of new Set(rows.map((r) => r.conversationId))) {
    if (await dmsRepo.groupChatSuspendedUntil(ctx, id)) suspended.add(id);
  }

  return rows.map((row) =>
    serializeMessage(
      row,
      viewerId,
      attachments.get(row.id) ?? [],
      publicUploads,
      suspended.has(row.conversationId),
      cards.get(row.id),
      preview,
    ),
  );
}

/**
 * THE POSTS BEHIND A PAGE'S CARDS (OSO-1610), by message id — read by the
 * feed's own code (`feedItemsByIds`, `assembleCards`), under this viewer, so
 * the reactions, the comment count, the event block, `can`, anonymity and the
 * hold are the post's and are decided where they always were. A fixed number
 * of statements for the page, like everything else here.
 */
async function postCardPayloads(
  ctx: DataContext,
  rows: MessageRangePage["items"],
  viewerId: number,
  asCards: boolean,
): Promise<Map<number, PostCardPayload>> {
  const out = new Map<number, PostCardPayload>();
  const cardRows = rows.filter((r) => r.kind === "post_card" && r.postId != null);
  if (cardRows.length === 0) return out;

  const posts = await contentRepo.feedItemsByIds(ctx, cardRows.map((r) => r.postId as number));
  if (posts.length === 0) return out;

  if (!asCards) {
    const byId = new Map(posts.map((p) => [p.id, p]));
    for (const row of cardRows) {
      const post = byId.get(row.postId as number);
      if (post) {
        const sharer = row.sharedBy ? localDisplayName(row.sharedBy) : null;
        out.set(row.id, { fallback: postCardFallbackBody(post, sharer) });
      }
    }
    return out;
  }

  const access = await groupsRepo.loadGroupAccessMany(ctx, posts.map((p) => p.groupId));
  const cards = await assembleCards(ctx, posts, viewersForGroups(access, viewerId));
  const byId = new Map(cards.map((c) => [c.id, c]));
  for (const row of cardRows) {
    const post = byId.get(row.postId as number);
    if (post) out.set(row.id, { post });
  }
  return out;
}

