import type { CallRow } from "../../data/calls.ts";
import {
  NEWS_SYSTEM_CODES,
  type ConversationV1View,
  type MessageAttachmentRow,
  type MessageV1Row,
  type ReactionTotal,
  type ReportRow,
  type UserRef,
} from "../../data/dms.ts";
import { serializeAttachment } from "../content/serialize.ts";
import { relocateEmojiBlocks, relocateEmojiHtml, relocateEmojiUrl } from "../media/relocate.ts";
import { ownImagesBlocks, ownImagesHtml } from "../../lib/own-images.ts";
import { BODY_FORMAT } from "../../schemas/body-blocks.ts";
import type { Block } from "../../lib/body-blocks.ts";
import { renderBody } from "../../lib/markdown.ts";
import { t } from "../../lib/i18n.ts";
import conversationMessages from "../../messages/conversations.ts";
import type { PostCard } from "../../schemas/posts.ts";
import { appUrl } from "../mail/templates.ts";
import { defaultPermalink } from "../content/serialize.ts";
import { groupSummary } from "../groups/serialize.ts";
import { userSummary } from "../users/serialize.ts";
import { displayName } from "../users/display-name.ts";
import { avatarObject, deletedPersonAvatarObject, groupAvatarObject } from "../../http/serialize.ts";
import { mediaUrlV1Variant } from "../media/sign-url.ts";
import { SQUARE_VARIANT, SQUARE_VARIANT_2X } from "../media/variants.ts";
import type {
  Conversation,
  DmReport,
  Message,
  MessageReaction,
  Participation,
} from "../../schemas/dms.ts";
import {
  conversationCapabilities,
  type ConversationViewer,
} from "./capabilities.ts";

/**
 * THE /api/v1 DM SERIALIZERS
 *
 * `src/routes/dms.ts`'s serializers are the `/theta/*` shape and are untouched.
 * What is different here is what the spec names:
 *
 *  - NO `seq` ANYWHERE. `post_number`, `highest_post_number`,
 *    `last_read_post_number`, `reply_to_post_number` and the two paging
 *    ordinals are gone (§2.14, SQ 3); every one of them is a message ID now.
 *  - NO `username`, NO hand-rolled participant stanza. Every person is
 *    `userSummary()` (ruling O-21), which is the ONE builder, so a row with a
 *    null `name` gets a label rather than an empty string.
 *  - ONE `attachments` ARRAY instead of `image_urls`. `serializeAttachment` is
 *    the CONTENT domain's, reused verbatim, so a DM attachment and a post
 *    attachment are one `Attachment` in the contract rather than two shapes a
 *    client has to know apart.
 *  - `can`, from `conversationCapabilities()` — the same function the routes
 *    enforce with (D11).
 */

/**
 * Rendered HTML to a plain one-line summary.
 *
 * PORTED VERBATIM from routes/dms.ts, `<img>` stripping and all, and it is not
 * `excerptFromHtml` from the content domain for one reason that matters: this
 * function's output is FROZEN INTO `dm_reports.messages_snapshot` at report
 * time. Changing how it renders would change what a moderator reads back for
 * cases filed before the change, and the snapshot is evidence.
 *
 * `<img>` goes first so an image-only message summarises as `""` rather than
 * as its alt text. The clients draw that case themselves: the REPLY PREVIEW a
 * kind (`MessageQuote.tsx`, `"🎵 Lyd"` from `replyTo.attachmentKind`), the INBOX ROW an icon and the
 * kind's name from `lastMessage.attachmentKind` (OSO-708).
 *
 * THREE CALLERS, and they are not equally forgiving:
 *
 *   the inbox row      `serializeConversation`      — cosmetic
 *   the reply preview  `serializeMessage.replyTo`   — cosmetic, has the chip
 *   the REPORT SNAPSHOT `routes/v1/conversations.ts` — frozen evidence a group
 *     admin reads when judging an abuse report, and the reason the emoji rule
 *     below is not a nicety. A reported message that was a custom emoji
 *     reached the moderator as a blank line, with no way to tell that anything
 *     had been there at all.
 *
 * EXCEPT A CUSTOM EMOJI, WHICH KEEPS ITS ALT — OSO-501
 * An attachment and an emoji are both `<img>` and nothing else about them is
 * alike. An attachment is a FILE the message carries — its filename is not
 * what the message SAID, so dropping it is right (and where a caller wants to
 * show that something was attached, that is the chip's job, not the
 * excerpt's). An emoji is TEXT the author typed: strip it
 * and a message that is only an emoji summarises as nothing at all, which is
 * what the inbox showed after custom emoji started rendering in DM bodies
 * (PR #184). Before that the shortcode survived as literal text, so this
 * restores what the excerpt used to say rather than inventing a new rule.
 *
 * `alt` IS the shortcode — `:brosten:`, set by the emoji rule in
 * `src/lib/markdown.ts` — so the excerpt reads the way the author typed it.
 *
 * THIS ALSO REACHES `dm_reports.messages_snapshot`, which is frozen evidence
 * and is why this function is shared rather than forked. Snapshots taken from
 * here on will contain `:brosten:` where older ones dropped it. That is a
 * change in what a moderator reads, and it is the right direction: the older
 * behaviour showed them a blank line where a member had written something.
 */
export function htmlExcerpt(html: string | null, length: number): string {
  if (!html) return "";
  const text = html
    .replace(/<img\b[^>]*>/gi, (tag) =>
      /\bclass="theta-emoji"/.test(tag)
        ? (/\balt="([^"]*)"/.exec(tag)?.[1] ?? "")
        : "",
    )
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#(?:39|x27);/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
  if (text.length <= length) return text;
  return `${text.slice(0, Math.max(0, length - 3)).trimEnd()}...`;
}

/** The inbox row is the only place a message is summarised, so it runs long. */
export const EXCERPT_LENGTH = 120;
/** Each frozen snapshot line, per quirk D7/Q11. */
export const SNAPSHOT_TEXT_LENGTH = 1000;

/** The `ConversationViewer` every capability and both serializers are built from. */
export function viewerOf(
  view: ConversationV1View,
  viewerId: number,
): ConversationViewer {
  return {
    viewerId,
    seatState: view.viewer.state,
    preview: view.viewer.preview,
    participantCount: view.participantCount,
    // `can.rename` reads this: a thread that HAS a name stays renameable even
    // after it shrinks below the group threshold — see the capability.
    name: view.name,
    isGroupChat: view.groupId != null,
    suspendedInGroup: view.viewer.suspendedUntil != null,
    isSelfConversation: isSelfConversation(view, viewerId),
    isGroup: view.isGroup,
    strangersRevoked: view.viewer.strangersRevoked,
    callsEnabledForViewer: view.viewer.callsEnabled,
    callableOthers: view.callableOthers,
  };
}

/**
 * A NOTE-TO-SELF CONVERSATION: no group's chat, not a group conversation (one
 * started for its invite link holds only its creator at first, OSO-1713), and
 * every seat it has ever had — the left ones too — is the viewer's own. Counting `formerSeats` is what
 * keeps a 1:1 whose other half walked out from being called one: that thread
 * is still WITH the person who left (`titleUsers`). `dmsRepo`'s
 * `findSelfConversationId` draws the same line in SQL.
 */
export function isSelfConversation(
  view: Pick<ConversationV1View, "seats" | "formerSeats" | "deletedSeatCount" | "groupId" | "isGroup">,
  viewerId: number,
): boolean {
  return (
    view.groupId == null &&
    !view.isGroup &&
    view.formerSeats.length === 0 &&
    view.deletedSeatCount === 0 &&
    view.seats.length === 1 &&
    view.seats[0]!.user.id === viewerId
  );
}

/** The viewer's own seat, as its own resource (D10b). */
export function serializeParticipation(
  view: ConversationV1View,
  viewerId: number,
): Participation {
  const state = view.viewer.state;
  return {
    conversationId: view.id,
    /**
     * `left` REACHES THE WIRE, on exactly one response: `POST
     * /conversations/{id}/leave` answers 200 with the conversation (§2.10 #93)
     * and by then the viewer's own seat IS `left`. Reporting it as anything
     * else would make the one response that exists to confirm the act say the
     * act did not happen. Every other read 404s a left seat before it gets
     * here.
     */
    state,
    isRequest: state === "pending",
    muted: view.viewer.muted,
    mutedUntil: view.viewer.mutedUntil?.toISOString() ?? null,
    postCardPush: view.viewer.postCardPush,
    // A MUTED CONVERSATION STILL REPORTS ITS TRUE COUNT. Muting is subtracted
    // from the header badge (`unreadSummary`) and from nothing else.
    unreadCount: view.unreadCount,
    /**
     * THE SIGNAL BESIDE THE COUNT, never folded into it (OSO-549/550). A
     * rename and a reaction are not messages, and `unreadCount` counts
     * messages — see `unreadRows`. The client draws a marker; the number keeps
     * saying how many messages are waiting.
     */
    hasUnseenActivity: view.viewer.hasUnseenActivity,
    lastReadMessageId: view.viewer.lastReadMessageId,
    stateChangedAt: view.viewer.stateChangedAt?.toISOString() ?? null,
    leftAt: view.viewer.leftAt?.toISOString() ?? null,
    can: conversationCapabilities(viewerOf(view, viewerId)),
  };
}

/**
 * WHO A CONVERSATION IS WITH, for its title and its face: the others still
 * seated, or — once every one of them has left — the others who were. The
 * clients' `titleParticipants` (web) / `titleUsers` (app), in roster order.
 */
function titleUsers(
  view: Pick<ConversationV1View, "seats" | "formerSeats">,
  viewerId: number,
): UserRef[] {
  const others = (seats: ConversationV1View["seats"]) =>
    seats.filter((s) => s.user.id !== viewerId).map((s) => s.user);
  const here = others(view.seats.filter((s) => s.state !== "left"));
  return here.length > 0 ? here : others(view.formerSeats);
}

/**
 * A CONVERSATION'S AVATAR AS `viewerId` SEES IT (OSO-949) — what the app's
 * inbox drew: a group shows the first two title people as one composite
 * (`groupAvatarObject`), anything else the first one's own avatar, a note to
 * yourself your own, and a thread whose others have all gone without a trace
 * a `?` (the app's `LetterAvatar` of no name) — unless one of them was a
 * deleted account, whose face is the grey person (drizzle/0108).
 * The push for a direct message uses this too, so the notification and the
 * inbox row show the same face.
 */
export function conversationAvatar(
  view: Pick<ConversationV1View, "seats" | "formerSeats" | "isGroup"> &
    Partial<Pick<ConversationV1View, "group" | "deletedSeatCount">>,
  viewerId: number,
): { small: string; medium: string; large: string } {
  // A group's own chat (OSO-1016) wears the group's cover, signed: the group
  // may be closed, and everyone seated is a member who may see it. Its square
  // crop, the one the group's rows draw (`coverSquareUrl`, OSO-1429), so the
  // chat's rounded square is the group's own (OSO-1633). No cover: the group's
  // initial, as for a person without a picture.
  if (view.group) {
    const cover = view.group.coverImageId;
    if (cover == null) return avatarObject({ name: view.group.name, avatarUploadId: null });
    const large = mediaUrlV1Variant(cover, SQUARE_VARIANT_2X, false);
    return { small: mediaUrlV1Variant(cover, SQUARE_VARIANT, false), medium: large, large };
  }
  const title = titleUsers(view, viewerId);
  if (title.length === 0 && (view.deletedSeatCount ?? 0) > 0) return deletedPersonAvatarObject();
  // Nobody else, ever: a note to yourself wears your own face.
  const faces = title.length > 0 || view.formerSeats.length > 0 ? title : view.seats.map((s) => s.user);
  const [first, second] = faces.map((u) => ({
    name: displayName(u),
    avatarUploadId: u.avatarUploadId,
  }));
  if (view.isGroup && first && second) {
    return groupAvatarObject(first, second);
  }
  return avatarObject(first ?? { name: "", avatarUploadId: null });
}

export function serializeConversation(
  view: ConversationV1View,
  viewerId: number,
): Conversation {
  const seat = serializeParticipation(view, viewerId);
  return {
    id: view.id,
    /**
     * THE ONE TITLE ON THIS SURFACE THAT IS SAFE TO RENDER. Every other
     * "title" the old system carried on a DM was a generated UUID; this one
     * was typed by a participant, and the client falls back to the participant
     * names whenever it is `null` — which is the normal case.
     */
    // A group's own chat is called what the group is called (OSO-1016), and
    // follows a rename of it: it has no name of its own (`can.rename` is off).
    name: view.name ?? view.group?.name ?? null,
    avatar: conversationAvatar(view, viewerId),
    isGroup: view.isGroup || view.groupId != null,
    isSelfConversation: isSelfConversation(view, viewerId),
    group: view.group ? groupSummary(view.group) : null,
    createdBy: view.createdBy ? userSummary(view.createdBy) : null,
    addedBy: view.viewer.addedBy ? userSummary(view.viewer.addedBy) : null,
    /**
     * The roster carries NO per-seat state — see `ConversationParticipantSchema`.
     * Left seats travel separately, as `formerParticipants`; the filter here
     * is belt-and-braces over `conversationViewsV1`'s own split.
     */
    participants: view.seats
      .filter((s) => s.state !== "left")
      .map((s) => ({
        user: userSummary(s.user),
        isSelf: s.user.id === viewerId,
      })),
    formerParticipants: view.formerSeats.map((s) => ({
      user: userSummary(s.user),
      isSelf: s.user.id === viewerId,
    })),
    deletedParticipantCount: view.deletedSeatCount,
    participantCount: view.participantCount,
    lastMessageAt: view.lastMessageAt.toISOString(),
    lastMessage: view.lastMessage
      ? {
          id: view.lastMessage.id,
          excerpt: view.lastMessage.postCard
            ? postCardExcerpt(view.lastMessage.postCard)
            : htmlExcerpt(view.lastMessage.bodyHtml, EXCERPT_LENGTH),
          createdAt: view.lastMessage.createdAt.toISOString(),
          author: view.lastMessage.author
            ? userSummary(view.lastMessage.author)
            : null,
          isMine: view.lastMessage.author?.id === viewerId,
          attachmentKind: view.lastMessage.attachmentKind,
          actionCode: newsCode(view.lastMessage.actionCode),
        }
      : null,
    lastReaction: view.lastReaction
      ? {
          emoji: view.lastReaction.emoji,
          createdAt: view.lastReaction.createdAt.toISOString(),
          author: userSummary(view.lastReaction.reactor),
          isMine: view.lastReaction.reactor.id === viewerId,
          messageId: view.lastReaction.messageId,
          excerpt: htmlExcerpt(view.lastReaction.bodyHtml, EXCERPT_LENGTH),
          attachmentKind: view.lastReaction.attachmentKind,
        }
      : null,
    sharedGroups: view.sharedGroups.map((group) => ({
      group: groupSummary(group),
      members: group.members.map((m) => ({
        // A shared-group member excerpt, not a DM author/participant — out of
        // the v1 isBot-threading scope (a bot is never shown here today).
        user: userSummary({
          id: m.userId,
          name: m.name,
          avatarUploadId: m.avatarUploadId,
          isBot: false,
          nameVerified: m.nameVerified,
        }),
        joinedAt: m.joinedAt?.toISOString() ?? null,
      })),
    })),
    // OSO-1655: the ringing or active call, for the Join pill. `null` for a
    // viewer without the `calls` experiment.
    activeCall: view.activeCall,
    senderContext: view.senderContext
      ? {
          mitIdVerified: view.senderContext.mitIdVerified,
          thetaVerified: view.senderContext.thetaVerified,
          memberSince: view.senderContext.memberSince.toISOString(),
          event: view.senderContext.event,
        }
      : null,
    state: seat.state,
    isRequest: seat.isRequest,
    muted: seat.muted,
    mutedUntil: seat.mutedUntil,
    postCardPush: seat.postCardPush,
    unreadCount: seat.unreadCount,
    hasUnseenActivity: seat.hasUnseenActivity,
    lastReadMessageId: seat.lastReadMessageId,
    preview: view.viewer.preview,
    can: seat.can,
  };
}

/**
 * THE INBOX ROW'S LINE FOR A POST'S CARD (OSO-1610), made here in the reader's
 * language so no client needs a field for it: "Peter lavede et opslag:
 * Arbejdsdag i haven…", "Nyt opslag: …" when the post is anonymous (the name
 * is then not in `card` at all), "Ny begivenhed: Sommerfest" for an event,
 * "Peter delte et opslag: …" for a post a member shared by hand (OSO-1634).
 */
export function postCardExcerpt(card: NonNullable<ConversationV1View["lastMessage"]>["postCard"] & object): string {
  const m = t(conversationMessages);
  const lead =
    card.eventTitle != null
      ? m.lastEvent
      : card.sharedByName != null
        ? m.lastPostSharedBy(card.sharedByName)
        : card.authorName != null
          ? m.lastPostBy(card.authorName)
          : m.lastPost;
  const text = card.eventTitle ?? card.excerpt;
  const line = text === "" ? lead : `${lead}: ${text}`;
  return line.length <= EXCERPT_LENGTH ? line : `${line.slice(0, EXCERPT_LENGTH - 1).trimEnd()}…`;
}

/**
 * A POST'S CARD FOR A CLIENT THAT DOES NOT KNOW CARDS (OSO-1610).
 *
 * An installed app can be weeks old: its generated `kind` is closed, and it
 * draws anything that is not `regular` as a grey "updated the conversation"
 * line. So without `?kinds=post_card` a card is served as a regular message
 * whose body is made here, in the reader's language: one line and the post's
 * link, which those clients already draw their post preview under. It names
 * no author, so it cannot say who wrote an anonymous post; a post shared by
 * hand names its sharer, as the card does (OSO-1634). Same idea as
 * `announcementBody` for an event's card in the feed.
 */
export function postCardFallbackBody(post: {
  id: number;
  groupId: number;
  groupName: string;
  eventId?: number | null;
}, sharedBy: string | null = null): { bodyHtml: string; bodyBlocks: Block[] } {
  const m = t(conversationMessages);
  const line =
    post.eventId != null
      ? m.eventCardFallback(post.groupName)
      : sharedBy != null
        ? m.postCardSharedFallback(sharedBy, post.groupName)
        : m.postCardFallback(post.groupName);
  const url = appUrl(post.eventId != null ? `/begivenheder/${post.eventId}` : defaultPermalink(post));
  // The group's name is its admins' text, not markup.
  const plain = line.replace(/[\\`*_[\]<>#~|]/g, (c) => `\\${c}`);
  const { bodyHtml, bodyBlocks } = renderBody(`${plain}\n\n${url}`);
  return { bodyHtml, bodyBlocks };
}

/** The inbox row's `actionCode`: a news line's code (`NEWS_SYSTEM_CODES`), else `null`. */
function newsCode(code: string | null): (typeof NEWS_SYSTEM_CODES)[number] | null {
  return NEWS_SYSTEM_CODES.find((c) => c === code) ?? null;
}

/**
 * A CALL ITEM'S CALL (OSO-1655, spec §8.1), as `viewerId` sees it. Nobody is
 * in a call that has ended, whatever its seats still say (a cancelled call
 * leaves the caller's `joined`).
 */
function messageCall(call: CallRow, viewerId: number): NonNullable<Message["call"]> {
  const live = call.state !== "ended";
  const inIt = call.participants.filter((p) => p.state === "joined");
  return {
    id: call.id,
    kind: call.kind,
    media: call.media,
    state: call.state,
    endReason: call.endReason,
    createdBy: call.createdBy,
    participantCount: live ? inIt.length : 0,
    joined: live && inIt.some((p) => p.userId === viewerId),
  };
}

/** What a card's row carries besides the row: the post itself, or the words that stand in for it. */
export type PostCardPayload =
  | { post: PostCard }
  | { fallback: { bodyHtml: string; bodyBlocks: Block[] } };

const NO_MESSAGE_CAN: Message["can"] = Object.freeze({ react: false, quote: false, delete: false, edit: false });

/**
 * A card. THE ROW HAS NOTHING OF ITS OWN TO SERVE: no author, no text. Who
 * wrote the post is whatever the embedded post says (it may be anonymous),
 * so `author` is null and `isMine` false for everyone. Reacting, commenting
 * and deleting act on the post.
 */
function serializePostCardMessage(row: MessageV1Row, payload: PostCardPayload): Message {
  const fallback = "fallback" in payload ? payload.fallback : null;
  return {
    id: row.id,
    conversationId: row.conversationId,
    kind: fallback ? "regular" : "post_card",
    post: "post" in payload ? payload.post : null,
    call: null,
    actionCode: null,
    actionText: null,
    author: null,
    sharedBy: !fallback && row.sharedBy ? userSummary(row.sharedBy) : null,
    importedAuthorName: null,
    bodyHtml: fallback?.bodyHtml ?? null,
    bodyFormat: BODY_FORMAT,
    bodyBlocks: fallback?.bodyBlocks ?? null,
    bodyMarkdown: null,
    createdAt: row.createdAt.toISOString(),
    publishedAt: row.publishedAt ? row.publishedAt.toISOString() : null,
    updatedAt: row.updatedAt.toISOString(),
    editedAt: null,
    replyToMessageId: null,
    replyTo: null,
    reactions: [],
    attachments: [],
    isMine: false,
    can: NO_MESSAGE_CAN,
  };
}

export function serializeMessageReactions(
  totals: readonly ReactionTotal[],
  /**
   * The page's `publicTierSet`. `url` is `message_reactions.custom_emoji_url`
   * — a STORED `/theta/media/<id>` string, written at reaction time — so it
   * has to be parsed back to the upload row and rebuilt on the v1 builder.
   * See `modules/media/relocate.ts`; a standard emoji has no image at all.
   */
  publicUploads: ReadonlySet<number>,
): MessageReaction[] {
  return totals.map((r) => ({
    emoji: r.emoji,
    count: r.count,
    mine: r.mine,
    url: relocateEmojiUrl(r.url, publicUploads),
  }));
}

/**
 * `serializeAttachment` takes the CONTENT domain's `AttachmentRow`, whose only
 * field a message attachment has no analogue for is `postId` — and which the
 * serializer never reads (see modules/content/serialize.ts).
 *
 * Adapting here, in one line, is the deliberate alternative to the two things
 * that would otherwise happen: editing another domain's serializer, or
 * inventing a second `Attachment` shape so that a DM photo and a post photo
 * are different types in the generated client. Neither is worth it for a key
 * nothing reads.
 */
function messageAttachment(row: MessageAttachmentRow, isPublic: boolean) {
  return serializeAttachment({ ...row, postId: row.messageId }, isPublic);
}

export function serializeMessage(
  row: MessageV1Row,
  viewerId: number,
  attachments: MessageAttachmentRow[],
  /**
   * THE TIER, BATCHED BY `assembleMessages` — and here it is almost always
   * "protected", which is the whole reason it is not assumed
   * A DM attachment's only reference is `message_attachments`, whose predicate
   * is `conversationReadable` — never true for the anonymous viewer — so
   * `publicTierSet` answers "not public" for every one of them and every URL
   * below is signed. That is exactly the answer we want, and it is still read
   * from the ONE predicate rather than hardcoded: an image sent in a DM AND
   * posted in a public group is public tier through the other reference, and
   * the derived rule knows that while a hardcoded `false` would not.
   *
   * The failure direction is the important half. A wrong "public" here
   * publishes the most private content on the platform as an unsigned,
   * world-readable, CDN-cacheable URL; `publicTierSet` cannot produce one,
   * because an id it has no answer for is treated as protected.
   */
  publicUploads: ReadonlySet<number>,
  /** OSO-1105: the viewer is suspended in the group whose chat this is. */
  suspendedInGroup = false,
  /** For a `post_card` row: see `PostCardPayload`. */
  postCard?: PostCardPayload,
  /**
   * Read as a group chat's PREVIEW (drizzle/0193): no seat, so nothing here
   * is the viewer's to do — the message routes refuse a previewer at the seat.
   */
  preview = false,
): Message {
  if (row.kind === "post_card") {
    if (!postCard) throw new Error("a post_card row was serialized without its post");
    return serializePostCardMessage(row, postCard);
  }
  const live = row.kind === "regular";
  const mine = row.author?.id === viewerId;
  // ONE PREDICATE, TWO FIELDS: `can.edit` and the `bodyMarkdown` the editor is
  // seeded from say the same thing, so a client cannot be offered an edit it
  // has no source for — or a source for an edit it may not make.
  const editable = live && mine && row.publishedAt != null && !preview;
  return {
    id: row.id,
    conversationId: row.conversationId,
    kind: row.kind,
    post: null,
    // A call the viewer may no longer see is `null`: the generic line.
    call: row.call ? messageCall(row.call, viewerId) : null,
    actionCode: row.actionCode,
    /**
     * The system line's one variable, READ OFF THE ROW and never off the
     * conversation: "Niels ændrede samtalens navn til 'X'" records what
     * happened, so a second rename must not rewrite the first line. `null` on
     * `renamed_conversation` is the CLEAR, which the client renders as its own
     * sentence.
     */
    actionText: row.actionText,
    author: row.author ? userSummary(row.author) : null,
    sharedBy: null,
    importedAuthorName: row.importedAuthorName,
    /**
     * A system line has no body of its own; the client renders `actionCode`.
     *
     * `relocateEmojiHtml` rebuilds the `/theta/media/<id>` src a custom emoji
     * was rendered with at write time into the signed v1 builder — the same
     * step `modules/content/serialize.ts` takes on a post body. Without it a
     * `:shortcode:` in a DM would come out pointing at an address §2.14
     * deletes. It is a no-op on a body with no emoji in it.
     */
    bodyHtml: live ? ownImagesHtml(relocateEmojiHtml(row.bodyHtml)) : null,
    bodyFormat: BODY_FORMAT,
    bodyBlocks: live ? ownImagesBlocks(relocateEmojiBlocks(row.bodyBlocks)) : null,
    // The unrendered source, for the author's own editor. `bodyHtml` above is
    // what everybody reads; this is what it was written from.
    bodyMarkdown: editable ? (row.bodyRaw ?? "") : null,
    createdAt: row.createdAt.toISOString(),
    publishedAt: row.publishedAt ? row.publishedAt.toISOString() : null,
    updatedAt: row.updatedAt.toISOString(),
    editedAt: row.editedAt?.toISOString() ?? null,
    replyToMessageId: row.replyToMessageId,
    replyTo: row.replyPreview
      ? {
          id: row.replyPreview.id,
          author:
            row.replyPreview.userId == null
              ? null
              : userSummary({
                  id: row.replyPreview.userId,
                  name: row.replyPreview.name,
                  avatarUploadId: row.replyPreview.avatarUploadId,
                  isBot: row.replyPreview.isBot ?? false,
                  nameVerified: row.replyPreview.nameVerified ?? false,
                }),
          // The quoted bubble's own fallback: a Messenger name nobody has claimed.
          importedAuthorName: row.replyPreview.userId == null ? row.replyPreview.importedAuthorName : null,
          excerpt: htmlExcerpt(row.replyPreview.bodyHtml, EXCERPT_LENGTH),
          attachmentKind: row.replyPreview.attachmentKind,
        }
      : null,
    reactions: serializeMessageReactions(row.reactions, publicUploads),
    attachments: attachments.map((a) =>
      messageAttachment(a, publicUploads.has(a.uploadId)),
    ),
    isMine: mine,
    can: {
      // The reaction routes resolve a REGULAR, non-deleted message and 404
      // otherwise, so these two are the capability form of that refusal.
      react: live && !suspendedInGroup && !preview,
      // Quoting is replying, which a preview cannot.
      quote: live && !preview,
      // AND THE AUTHOR'S ALONE (OSO-564). `DELETE /messages/{id}` refuses
      // every other seat with a 403, and a system line with a 404 — this is
      // that predicate, published. A message still held back by a transcode
      // is deletable: it is the case the route exists for.
      delete: live && mine && !preview,
      // ONE CONDITION MORE THAN `delete` (OSO-607): the message has to have
      // been delivered. Rewriting the text of one a failed transcode is
      // holding back would not release it, so `delete` stays the only way out
      // of that state and `PATCH /messages/{id}` refuses it with a 409.
      edit: editable && !suspendedInGroup,
    },
  };
}

/**
 * A report, as a group's moderators read it.
 *
 * `messagesSnapshot` is jsonb written by this service (`isoRequired`) and, for
 * migrated rows, by the ETL. The timestamp is re-normalised through `Date`
 * before it reaches the wire so a row whose stored string is not ISO-8601 with
 * an offset degrades to a usable value rather than failing response
 * serialization for the whole page — the schema IS the serializer here, and a
 * single bad legacy row would otherwise 500 the queue.
 */
export function serializeDmReport(
  row: ReportRow,
  users: Map<number, UserRef>,
  can: { resolve: boolean },
): DmReport {
  const person = (id: number | null) => {
    if (id == null) return null;
    const user = users.get(id);
    return user ? userSummary(user) : null;
  };
  const snapshot = row.messagesSnapshot ?? [];
  return {
    id: row.id,
    status: row.status,
    createdAt: row.createdAt.toISOString(),
    reason: row.reason,
    reportedUser: person(row.reportedUserId),
    reportedBy: person(row.reportedById),
    messages: snapshot.map((m) => ({
      createdAt: isoOrNow(m.created_at, row.createdAt),
      text: m.text,
      pictureDescriptions: m.pictures ?? [],
    })),
    messageCount: snapshot.length,
    handledBy: person(row.handledById),
    handledAt: row.handledAt?.toISOString() ?? null,
    note: row.note,
    can,
  };
}

function isoOrNow(value: string, fallback: Date): string {
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime())
    ? fallback.toISOString()
    : parsed.toISOString();
}
