import type { VerificationBadge } from "../interop/verification/badges.ts";
import type { AppCardWire, ViaAppWire } from "../../schemas/app-cards.ts";
import type { FeedEvent } from "../../schemas/event-card.ts";
import type {
  AffiliationRow,
  AttachmentRow,
  FeedPostRow,
  PollRow,
  ReactionCountRow,
  CommentPreviewRow,
  ThreadCommentRow,
} from "../../data/content.ts";
import { filedKey } from "../../data/documents.ts";

import { userSummary } from "../users/serialize.ts";
import { RASTER_EXTENSIONS } from "../../lib/mime.ts";
import { relocateEmojiBlocks, relocateEmojiHtml, relocateEmojiUrl } from "../media/relocate.ts";
import { ownImagesBlocks, ownImagesHtml } from "../../lib/own-images.ts";
import { BODY_FORMAT } from "../../schemas/body-blocks.ts";
import { bunnyMediaUrl, displayRendition, mediaUrlV1, mediaUrlV1Variant } from "../media/sign-url.ts";
import { POSTER_VARIANT } from "../media/variants.ts";
import type { Comment, Post, PostCard, PostComment } from "../../schemas/posts.ts";
import type { z } from "zod";
import type { AttachmentSchema, ReactionSummarySchema, PollSchema } from "../../schemas/posts.ts";
import { groupPath } from "../groups/path.ts";
import { thetaNewsPath } from "../theta-news/names.ts";
import { groupSummary } from "../groups/serialize.ts";
import {
  commentCapabilities,
  postCapabilities,
  type PostViewer,
} from "./capabilities.ts";
import { pollCapabilities } from "../reactions/capabilities.ts";
import { pollIsClosed } from "../reactions/polls.ts";
import { anonymousAuthorRef } from "./anon-ref.ts";
import { excerptFromHtml } from "./excerpt.ts";

/**
 * THE /api/v1 POST CARD — spec §2.6 / §1.12
 *
 * `./serialize.ts` is the `/theta/*` feed item and is untouched. Everything
 * this file does differently is a decision the spec names:
 *
 *  - ANONYMITY IS THE ABSENCE OF AN AUTHOR, not a placeholder user. The old
 *    serializer substituted a fake `{id: 0, username: "anonym"}` stanza, which
 *    every consumer then had to recognise. `author: null` is checkable.
 *  - NO `image_urls` / `image_grid_urls`. One `attachments` array, with the
 *    grid as a RENDITION of each row (C16/U11), so the two cannot disagree
 *    about how many images a post has.
 *  - NO `current_user_role` ON EVERY ROW. The capability it existed to compute
 *    is computed here and shipped as `can` (D11), by the same function the
 *    routes call.
 *  - NO `first_post_id`. There is one post; `first_post_id ?? id` was the
 *    exact ambiguity D8 and §0.3 name as a bug class.
 *  - NO `top_comments`. §4's "Reshaped" bucket: the feed stops embedding
 *    threads. `replyCount` is here and `GET /posts/{id}/comments` is one
 *    independently-paged request away (D9).
 */

type Attachment = z.infer<typeof AttachmentSchema>;
type ReactionSummary = z.infer<typeof ReactionSummarySchema>;
type Poll = z.infer<typeof PollSchema>;

/**
 * The attachment's three URLs — v1-prefixed, and signed when they must be.
 *
 * This built `/theta/media/<id>` until now, with raw variant names (`thumb`,
 * `card`) spelled at the call site. Both halves were wrong on `/api/v1`:
 *
 *  - §2.14 DELETES `/theta/*` AT STEP 4. A post card whose every image dies
 *    with the legacy surface is not a contract, it is a countdown — the
 *    argument `http/serialize.ts#avatarObject` already makes, applied to the
 *    other nine emitters instead of only to avatars.
 *  - `mediaUrl()` IS TIER-BLIND. A DM attachment and a secret group's photo
 *    came out as the same unsigned, world-readable, CDN-cacheable address as a
 *    public avatar, authorized only by the legacy route's session check. D16
 *    puts the credential IN the URL, and `mediaUrlV1` is the builder that does
 *    it.
 *
 * `isPublic` IS AN ARGUMENT AND NEVER A LOOKUP. It comes from
 * `modules/media/tier.ts#publicTierSet`, ONE batched statement for the whole
 * page, resolved by the assembler. A serializer that awaited the tier per row
 * would be sixty statements on a feed page of sixty attachments; a serializer
 * that DERIVED it from the group's privacy — which the assembler is holding —
 * would be a second statement of a predicate `src/data/media.ts` exists to
 * state once, and would be wrong for the DM attachments that come through this
 * same function.
 *
 * THE RENDITION NAMES ARE THE WIRE'S, not the store's. `{thumb, grid}` is what
 * §1.11 fixes; the store ships `thumb` and `card`, and `RENDITION_VARIANTS` in
 * `modules/media/sign-url.ts` is the only place that knows `grid → card`
 * (quirk S0-13). This file used to restate it in two constants. It no longer
 * knows.
 */
export function serializeAttachment(
  row: AttachmentRow,
  /** From `publicTierSet`. Decides signed vs plain, and nothing else. */
  isPublic: boolean,
): Attachment {
  /**
   * RENDITIONS EXIST ONLY FOR THINGS SHARP CAN RESIZE — the same gate, and the
   * same reason, as `modules/uploads/serialize.ts`.
   *
   * `kind === "image"` was the test here, and it is WIDER than the raster
   * pipeline: `attachments.kind` is derived from `IMAGE_EXTENSIONS`, which
   * includes `svg` and `bmp`, and `RASTER_EXTENSIONS` — what `renderVariant`
   * will actually decode — does not. So an SVG attachment advertised
   * `renditions.thumb`, and `keyFor` answers a thumbnail request for a
   * non-raster upload with THE ORIGINAL: a client rendering the "128 px
   * thumbnail" of a 40 MB SVG downloaded the 40 MB SVG. Worse under a
   * signature, where the byte route refuses a rendition it cannot render
   * (`keyFor(row, size)?.size == null`) and the thumbnail simply 404s.
   *
   * `RASTER_EXTENSIONS` is shared with the `Upload` resource, so the two
   * cannot disagree about which files a rendition can be produced FROM.
   *
   * BOTH CONDITIONS, and neither on its own. `kind` is what the CLIENT renders
   * — a video answers `null` here and carries its still on `posterUrl` instead,
   * because a poster is a different KIND of thing from "the smaller versions of
   * this raster image" (§3.6) — and the extension is what the RENDERER can
   * decode. They agree for every row a live upload produces, because
   * `kind` is derived from the extension; where they can disagree is a
   * migrated row whose recorded kind and stored bytes were never reconciled,
   * and there the honest answer is the narrower one.
   */
  const raster =
    row.kind === "image" &&
    row.extension != null &&
    RASTER_EXTENSIONS.has(row.extension);

  /**
   * NOTHING IS ADDRESSABLE UNTIL THE UPLOAD IS `ready` — OSO-490 §4.
   *
   * A `processing` video has no MP4 and no poster in the store yet, and a
   * `failed` one never will; minting URLs for either would hand the author's
   * own client three addresses that 404 and nothing to tell it apart from a
   * genuinely broken file. `status` is what it renders instead.
   *
   * Only the author ever sees such a row — `attachmentsFor` and its DM and
   * gallery twins see to that — so this branch is never taken for a reader.
   */
  const ready = row.status === "ready";

  /**
   * A BUNNY VIDEO IS ADDRESSED DIFFERENTLY — OSO-645 V7. Its bytes are on
   * Bunny's CDN, so `url` is the MP4 fallback and `hlsUrl` the adaptive
   * playlist, both through `routes/v1/bunny-media.ts` rather than the variant
   * route; `posterUrl` is the CDN thumbnail. A local video keeps `url` as the
   * directly-playable MP4 and `hlsUrl` null, so the client never learns which
   * host a given video lives on — it prefers `hlsUrl` and falls back to `url`.
   */
  const bunnyVideo = ready && row.kind === "video" && row.host === "bunny";

  return {
    id: row.id,
    uploadId: row.uploadId,
    kind: row.kind,
    position: row.position,
    status: row.status,
    url: !ready
      ? null
      : bunnyVideo
        ? bunnyMediaUrl(row.uploadId, "mp4", isPublic)
        : mediaUrlV1(row.uploadId, "full", isPublic),
    hlsUrl: bunnyVideo ? bunnyMediaUrl(row.uploadId, "hls", isPublic) : null,
    renditions:
      raster && ready
        ? {
            thumb: mediaUrlV1(row.uploadId, "thumb", isPublic),
            grid: mediaUrlV1(row.uploadId, "grid", isPublic),
            display: mediaUrlV1(
              row.uploadId,
              displayRendition(row.extension, row.width, row.height),
              isPublic,
            ),
          }
        : null,
    /**
     * MINTED FOR EVERY VIDEO, WHETHER OR NOT THE STILL EXISTS. The serializer
     * has the row, not the store, and a HEAD per attachment to find out would
     * put a network round trip on every feed render. A video transcoded before
     * slice 7 has no poster object, its URL 404s, and `<video poster>` with a
     * 404 is exactly the black rectangle it showed before — so the honest
     * cheap answer and the correct expensive one look the same to the reader.
     */
    posterUrl:
      row.kind === "video" && ready
        ? bunnyVideo
          ? bunnyMediaUrl(row.uploadId, "poster", isPublic)
          : mediaUrlV1Variant(row.uploadId, POSTER_VARIANT, isPublic)
        : null,
    filename: row.filename,
    contentType: row.contentType,
    filesize: row.filesize,
    width: row.width,
    height: row.height,
    durationSeconds: row.durationSeconds,
    waveform: row.waveform,
    unplayable: row.kind === "audio" && row.unplayable,
    // Only ever written for an image (`resolveStructured`, `resolveAttachments`).
    altText: row.altText,
  };
}

/**
 * A post's or comment's attachment, plus `inDocuments` on a file when the
 * assembler looked (OSO-1255). Not in `serializeAttachment`, which messages
 * and galleries share and which has no group to ask about.
 */
function contentAttachment(
  row: AttachmentRow,
  extras: { publicUploads: ReadonlySet<number>; filedUploads?: ReadonlySet<string> },
  groupId: number,
): Attachment {
  const out = serializeAttachment(row, extras.publicUploads.has(row.uploadId));
  if (row.kind !== "file" || !extras.filedUploads) return out;
  return { ...out, inDocuments: extras.filedUploads.has(filedKey(groupId, row.uploadId)) };
}

/**
 * The authoritative reaction summary (§2.6 #58/#59), complete enough that a
 * client splices it in rather than recomputing a swap — which is what deletes
 * `usePostReaction`'s 22-line count reimplementation and the pending-mutation
 * guard it needed to stop that reimplementation racing the server.
 */
export function serializeReactions(
  /**
   * Structural, not `ReactionCountRow`, because two repositories produce this
   * aggregate with the same four fields and one of them also carries the post
   * id (it batches a page). Naming the four fields the wire needs lets both
   * call it without either widening its row type for the other's benefit.
   */
  counts: readonly { emoji: string; count: number; url: string | null; mine: boolean }[],
  mine: string | null,
  /**
   * The page's `publicTierSet`. `url` is a STORED COLUMN
   * (`reactions.custom_emoji_url`), minted by `mediaUrl()` at reaction time and
   * written down — so it carries the `/theta/media` prefix Step 4 deletes and
   * no signature, and no serializer can rebuild it from an upload id it does
   * not have. `relocateEmojiUrl` parses the row back out of the string and
   * rebuilds it on the v1 builder at the tier this set reports; see
   * `modules/media/relocate.ts`. A standard emoji has no image and stays null.
   */
  publicUploads: ReadonlySet<number>,
): ReactionSummary {
  return {
    counts: counts.map((row) => ({
      emoji: row.emoji,
      count: row.count,
      url: relocateEmojiUrl(row.url, publicUploads),
      mine: row.mine,
    })),
    mine,
  };
}

/**
 * `viewer` is REQUIRED, and that is the change §2.6 #56 forced.
 *
 * A poll now carries `can.vote` (D11: every representation carries `can`, from
 * the SAME predicate the route enforces), and voting is a membership act on
 * the post's group — a fact a poll row does not have and the card's viewer
 * does. Making it a second argument rather than defaulting it is deliberate:
 * a default would let a new call site ship a poll whose `can` was computed
 * from nothing, and the button drawn from it would 403.
 */
export function serializePoll(
  row: PollRow,
  viewer: PostViewer,
  subject: { postIsHidden: boolean },
): Poll {
  const closed = pollIsClosed({ status: row.status, closeAt: row.closeAt });
  /**
   * THE DERIVED STATUS, not the column (OSO-548). `pollIsClosed` is `status`
   * OR a `closeAt` that has passed, and it is what `pollResultsVisibleTo`,
   * `pollCapabilities` and the vote endpoint all decide on. Sending the raw
   * column while those three read the derivation put the client on the other
   * side of the same question: `PollDisplay` computes `isClosed` from this
   * field alone, so a poll past its closing time still drew an open ballot
   * whose vote the server then refused.
   *
   * Decided ONCE, on one clock: `can.vote` below is computed from this value
   * rather than from a second `pollIsClosed` call a tick later, so the two
   * fields cannot straddle the closing instant. (`voterCount` was decided in
   * the repository, on the query's clock — a poll closing between the two
   * reads shows as closed with the result still withheld until the next
   * fetch, which is the safe side.)
   */
  const status = closed ? "closed" : row.status;
  return {
    id: row.id,
    name: row.name,
    type: row.type,
    status,
    /**
     * For display only — "Lukker 4. sep.", and the date inside "Resultatet
     * vises, når afstemningen lukker". `status` above is the answer to
     * whether it IS closed; this is when.
     */
    closeAt: row.closeAt ? row.closeAt.toISOString() : null,
    results: row.results,
    chartType: row.chartType,
    votersVisible: row.votersVisible,
    min: row.min,
    max: row.max,
    // `null` — not 0 — when the reader may not see the result (OSO-462).
    // Zero is indistinguishable from a poll nobody answered; the absence is
    // the honest answer, and the client renders a line for it. The rule is
    // `pollResultsVisibleTo`, applied where the row was built.
    voterCount: row.resultsVisible ? row.voters : null,
    options: row.options.map((option) => ({
      // `id` on the row IS the digest — the public option id (§1.12). Renamed
      // on the wire because "id" alongside every other numeric entity id in
      // this contract would read as one.
      digest: option.id,
      html: ownImagesHtml(option.html, { words: true }),
      voteCount: row.resultsVisible ? option.votes : null,
      // Already empty wherever the viewer may not see the ballot — the
      // repository applied `pollVotersVisibleTo` and never read the rows. No
      // conditional here, so there is nothing to get wrong.
      voters: option.voters.map((voter) =>
        userSummary({
          id: voter.userId,
          name: voter.name,
          avatarUploadId: voter.avatarUploadId,
          // A bot never votes in v1 — nothing calls the poll-vote write path
          // as the bot, so this is a fact rather than a shortcut.
          isBot: false,
          nameVerified: voter.nameVerified,
        }),
      ),
    })),
    myVotes: row.currentUserVotes,
    can: pollCapabilities(
      {
        status,
        closeAt: row.closeAt,
        postIsHidden: subject.postIsHidden,
      },
      viewer,
    ),
  };
}

/**
 * WHO IS ALLOWED TO SEE AN ANONYMOUS AUTHOR'S REF — the one gate, stated once
 *
 * §6.1 ruling 1 grants a MODERATOR the ability to tell that three anonymous
 * posts came from one person. It grants nobody else anything, so the ref is
 * emitted under exactly two conditions and is `null` otherwise:
 *
 *   1. THE POST IS ANONYMOUS. On a signed post the author is named two fields
 *      above; adding a second, stable identifier for them would hand every
 *      reader a correlation handle across the group for no purpose the ruling
 *      names. (It would also be the one case where the ref could be RESOLVED,
 *      by anybody who saw the same person's signed post — the ref is only
 *      opaque because nothing else on the wire ties it to a name.)
 *   2. THE VIEWER MODERATES THIS GROUP — `PostViewer.isGroupModerator`, which
 *      is an effective admin or moderator OF THIS GROUP. It was split from
 *      `canModerate` when that one still granted PLATFORM STAFF everywhere,
 *      which handed a site admin who moderates nothing the same stable
 *      per-(author, group) handle the group's real moderator gets, on every
 *      public group on the platform. OSO-517 removed the staff arm from
 *      `canModerate` too, so today the two agree; the field stays its own
 *      thing because ruling 1 grants KNOWLEDGE of who somebody is to the
 *      group's moderators specifically, and an action rule that widens
 *      later must not widen this with it.
 *
 * IT IS A FUNCTION AND NOT AN INLINE TERNARY at each of the four call sites
 * because "anonymity is the feature": a call site that spells the condition
 * itself is a call site that can spell it wrong, and the failure mode is
 * silent — a correct-looking string in a payload that should have been null.
 */
export function anonymousAuthorRefFor(
  subject: { isAnonymous: boolean; authorId: number | null },
  groupId: number,
  viewer: PostViewer,
): string | null {
  if (!subject.isAnonymous) return null;
  if (!viewer.isGroupModerator) return null;
  // An anonymous post whose author row is gone has nothing to be stable about.
  if (subject.authorId == null) return null;
  return anonymousAuthorRef(subject.authorId, groupId);
}

export interface PostCardExtras {
  attachments: AttachmentRow[];
  reactionCounts: ReactionCountRow[];
  currentUserReaction: string | null;
  polls: PollRow[];
  affiliation: AffiliationRow | null;
  /** Contracts §6 — `authorBadgesFor`, batched for the page. Absent: none. */
  badge?: VerificationBadge | null;
  /** Contracts §4 — `connectedAppsRepo.appExtrasFor`, batched for the page. Absent: none. */
  viaApp?: ViaAppWire | null;
  /** Contracts §4.1 — the app's card, already cut down to this viewer's buttons. */
  appCard?: AppCardWire | null;
  /** OSO-1209 — the event this card announces, when the viewer may list it. */
  event?: FeedEvent | undefined;
  /** `contentRepo.flaggedByViewerFor`, batched for the page. Drives `can.flag`. */
  hasFlagged: boolean;
  /** `contentRepo.sharableInChatFor`, batched for the page. Drives `can.shareInChat` (OSO-1634). */
  inChatToShare: boolean;
  /**
   * THE HOLD, PER ROW. It used to be hardcoded `false` right here in the card
   * serializer, on the argument that "a hidden post is never in a feed" — true
   * of the feeds, and false of the two card assemblies that exist BECAUSE a
   * held row has to be rendered: the moderation queue (`assembleFlags`) and
   * the detail read. Both then patched `can` afterwards and neither patched
   * the POLLS, so a held post's ballot advertised `can.vote: true` over a 404.
   * Required, like `hasFlagged`, for the same reason.
   */
  isHidden: boolean;
  /**
   * OSO-622 — the card's "N nye kommentarer" number, computed by
   * `commentPreviewsFor`'s whole-thread pass in `assembleCards`. On the
   * extras and not the row because it is a fact about the COMMENTS the page
   * just fetched, not a column the hydrate selects; 0 whenever the row's
   * `viewerLastSeenAt` is null.
   */
  unreadCommentCount: number;
  /**
   * OSO-646 — how many TOP-LEVEL comments this post has in total, computed
   * the same place and the same pass as `unreadCommentCount` above
   * (`commentPreviewsFor`'s whole-thread walk). NOT `row.replyCount`, which
   * counts every nested reply too: this is what a card's trailing "+N
   * kommentarer" button needs to show an honest number without holding
   * every id — N is this minus however many top-level comments `comments`
   * actually carries.
   */
  topLevelCommentCount: number;
  /**
   * WHICH OF THIS PAGE'S UPLOADS ARE PUBLIC TIER — one statement, per page
   * `modules/media/tier.ts#publicTierSet`, resolved by the assembler over
   * EVERY upload id the page names — the attachments on the posts, the
   * attachments on their preview comments, and the ids parsed out of the
   * stored custom-emoji URLs — in ONE batched call. It is on the extras and
   * not a serializer-local lookup for the reason the whole file is shaped this
   * way: a feed of sixty attachments must cost one tier statement, not sixty.
   *
   * A MISSING ID IS PROTECTED. The set carries only affirmative verdicts, so
   * every way of getting this wrong ends in a signature nobody needed rather
   * than in an unsigned URL for a DM photo.
   */
  publicUploads: ReadonlySet<number>;
  /** OSO-1255: `documentsRepo.filedUploadsFor` for the page. Absent: nobody looked. */
  filedUploads?: ReadonlySet<string>;
  /** Oldest first, already selected and ancestor-closed by the repository. */
  comments: PostCommentExtras[];
}

/** One preview comment plus the per-comment lookups the card batches for it. */
export interface PostCommentExtras {
  row: CommentPreviewRow;
  attachments: AttachmentRow[];
  reactionCounts: ReactionCountRow[];
  currentUserReaction: string | null;
  affiliation: AffiliationRow | null;
  /** Contracts §6 — `authorBadgesFor`, batched for the page. Absent: none. */
  badge?: VerificationBadge | null;
  /** Contracts §4 — "via <app>", from `appFieldsFor`. Absent: none. */
  viaApp?: ViaAppWire | null;
  /** `contentRepo.flaggedByViewerFor`, batched for the page. Drives `can.flag`. */
  hasFlagged: boolean;
  /** The page's `publicTierSet` — see `PostCardExtras.publicUploads`. */
  publicUploads: ReadonlySet<number>;
  /** The page's `filedUploadsFor` — see `PostCardExtras.filedUploads`. */
  filedUploads?: ReadonlySet<string>;
}

/**
 * A comment under a feed card.
 *
 * Anonymity is applied on exactly the same terms as a post's — the author is
 * ABSENT, not masked, and not recoverable by a staff viewer. A second rule
 * here would be a second place for it to be got wrong.
 */
export function serializePostComment(
  extras: PostCommentExtras,
  /**
   * REQUIRED, for the same reason `serializePoll`'s is: the comment now
   * carries `anonymousAuthorRef`, which is a fact about the VIEWER's
   * relationship to the group and not about the row. A default would let a new
   * call site emit a ref computed from nothing — and the failure mode of
   * getting that wrong is a partial identity leaked to a reader who was never
   * granted one.
   */
  viewer: PostViewer,
  /** The group the comment lives in — its root post's. The ref is scoped to it. */
  groupId: number,
): PostComment {
  const { row } = extras;
  // The preview's only deleted rows are parents of replies it shows (OSO-1048).
  if (row.isDeleted) return tombstone(row);
  const anonymous = row.isAnonymous;

  return {
    id: row.id,
    parentId: row.parentId,
    author:
      anonymous || row.authorId == null
        ? null
        : userSummary({
            id: row.authorId,
            name: row.authorName,
            avatarUploadId: row.authorAvatarUploadId,
            isBot: row.authorIsBot ?? false,
            nameVerified: row.authorNameVerified ?? false,
            isOrganisation: row.authorIsOrganisation,
          }),
    anonymousAuthorRef: anonymousAuthorRefFor(row, groupId, viewer),
    // OSO-1663. The row's own `isAnonymous` again, so a named comment cannot carry it whatever the row says.
    byAnonymousPostAuthor: anonymous && row.byAnonymousPostAuthor,
    authorAffiliation:
      anonymous || extras.affiliation == null
        ? null
        : {
            ...groupSummary({
              id: extras.affiliation.parentGroupId,
              name: extras.affiliation.parentName,
            }),
          },
    authorBadge: anonymous ? null : (extras.badge ?? null),
    viaApp: extras.viaApp ?? null,
    isAnonymous: anonymous,
    // A `:shortcode:` custom emoji was expanded at write time and the stored
    // `<img>` carries the internal `/theta/media` address; it is rebuilt on
    // the v1 builder here, exactly as the reaction below is (OSO-431).
    bodyHtml: ownImagesHtml(relocateEmojiHtml(row.bodyHtml)),
    bodyFormat: BODY_FORMAT,
    bodyBlocks: ownImagesBlocks(relocateEmojiBlocks(row.bodyBlocks)),
    dismissedLinkPreviewUrl: row.dismissedLinkPreviewUrl,
    attachments: extras.attachments.map((a) =>
      contentAttachment(a, extras, groupId),
    ),
    createdAt: row.createdAt.toISOString(),
    publishedAt: row.publishedAt ? row.publishedAt.toISOString() : null,
    editedAt: row.editedAt ? row.editedAt.toISOString() : null,
    reactions: serializeReactions(
      extras.reactionCounts,
      extras.currentUserReaction,
      extras.publicUploads,
    ),
    replyCount: row.replyCount,
    /**
     * FROM THE ROW SINCE OSO-582. It used to be a hardcoded `false` here, and
     * `serializeComment` overrode both this and `can` below because a thread
     * was the only list that could hold a held comment. A feed card's preview
     * can hold one now — for its author and for a moderator, dimmed and
     * marked — so the fact travels on `CommentPreviewRow` and both shapes read
     * it from the same place. D11: it is also the second axis on `can.react`,
     * which the route refuses for a hidden row whoever asks.
     */
    isHidden: row.isHidden,
    isBookmarked: row.viewerBookmarked,
    can: commentCapabilities(
      {
        authorId: row.authorId,
        isAnonymous: row.isAnonymous,
        isHidden: row.isHidden,
        isPublished: row.publishedAt != null,
        hasFlagged: extras.hasFlagged,
        mayBookmark: row.viewerMayBookmark,
      },
      viewer,
    ),
  };
}

/**
 * `viewer` carries the GROUP-level facts, resolved once per request from the
 * one `GroupAccessRow` the route's visibility guard already loaded — not
 * re-derived per row. A feed page is one group, so a per-row membership lookup
 * would be the same answer twenty times.
 */
/**
 * WHERE A POST LIVES — the ONE override this serializer takes
 *
 * A post's canonical address is `/grupper/{slug}/opslag/{id}` and that is what
 * `defaultPermalink` builds. But the same card is embedded in surfaces that
 * are not the group feed:
 *
 *   the MODERATION queue   a flagged post is reviewed at
 *                          `/grupper/{slug}/moderation`, and a link that
 *                          navigates the moderator out of the queue loses
 *                          their place in it
 *   an EVENT's discussion  a post whose container is an event is not under
 *                          `/opslag/` at all
 *
 * Without a hook here each of those forks the serializer, and then a card
 * differs between the feed it came from and the screen it is shown on — which
 * is the exact drift `assembleCards` exists to prevent, one field down.
 *
 * So: ONE optional function, applied to every card in the page, defaulting to
 * the canonical form. It takes the ROW, not a string, because a page spans
 * many posts and many groups — a constant would be wrong for all but one of
 * them.
 */
export interface PostCardOptions {
  /** Overrides `defaultPermalink` for every card in this page. */
  permalink?: ((row: FeedPostRow) => string) | undefined;
}

/** C13: the post's own address, so nothing resolves a group slug to build it. */
export function defaultPermalink(row: { id: number; groupId: number; inThetaNews?: boolean }): string {
  // OSO-2326 (D1): a Nyt post's page is the blog's, never its hidden group's.
  if (row.inThetaNews) return thetaNewsPath(row.id);
  return groupPath(row.groupId, `/opslag/${row.id}`);
}

const EVENT_CARD_CAN: PostCard["can"] = Object.freeze({
  edit: false,
  delete: false,
  hide: false,
  unhide: false,
  react: false,
  comment: false,
  flag: false,
  reportIllegal: false,
  pin: false,
  unpin: false,
  makePublic: false,
  makePrivate: false,
  addToDocuments: false,
  shareInChat: false,
  removalNotifiesAuthor: false,
  bookmark: false,
});

export function serializePostCard(
  row: FeedPostRow,
  extras: PostCardExtras,
  viewer: PostViewer,
  options: PostCardOptions = {},
): PostCard {
  const anonymous = row.isAnonymous;

  return {
    id: row.id,
    group: groupSummary({ id: row.groupId, name: row.groupName }),
    ...(row.discussionEvent ? { discussionEvent: row.discussionEvent } : {}),
    ...(row.thetaNews
      ? {
          thetaNews: {
            headline: row.thetaNews.headline,
            publishAt: row.thetaNews.publishAt.toISOString(),
            published: row.thetaNews.publishAt.getTime() <= Date.now(),
            commentsClosed: row.thetaNews.commentsClosed,
            canManage: viewer.thetaNews?.siteAdmin === true,
          },
        }
      : {}),
    author:
      anonymous || row.authorId == null
        ? null
        : userSummary({
            id: row.authorId,
            name: row.authorName,
            avatarUploadId: row.authorAvatarUploadId,
            isBot: row.authorIsBot ?? false,
            nameVerified: row.authorNameVerified ?? false,
            isOrganisation: row.authorIsOrganisation,
          }),
    authorAffiliation:
      anonymous || extras.affiliation == null
        ? null
        : {
            ...groupSummary({
              id: extras.affiliation.parentGroupId,
              name: extras.affiliation.parentName,
            }),
          },
    authorBadge: anonymous ? null : (extras.badge ?? null),
    isAnonymous: anonymous,
    anonymousAuthorRef: anonymousAuthorRefFor(row, row.groupId, viewer),

    // NEVER a generated UUID. `posts.title` is the heading the author actually
    // typed, and is null for almost every post (quirk Q1/C3).
    title: row.title,
    // See `serializePostComment`: the emoji `<img>` written at compose time
    // names an upload row, and the address it names is not served (OSO-431).
    bodyHtml: ownImagesHtml(relocateEmojiHtml(row.bodyHtml)),
    bodyFormat: BODY_FORMAT,
    bodyBlocks: ownImagesBlocks(relocateEmojiBlocks(row.bodyBlocks)),
    // `null` for an empty body; the contract says a string, and "" is the
    // honest rendering of "there is no text" for a picture-only post.
    excerpt: excerptFromHtml(row.bodyHtml) ?? "",
    // OSO-568. Not derived from anything here — it is the author's own answer,
    // carried through so the client does not re-draw a card they closed.
    dismissedLinkPreviewUrl: row.dismissedLinkPreviewUrl,
    attachments: extras.attachments.map((a) =>
      contentAttachment(a, extras, row.groupId),
    ),
    polls: extras.polls.map((poll) =>
      serializePoll(poll, viewer, { postIsHidden: extras.isHidden }),
    ),
    viaApp: extras.viaApp ?? null,
    appCard: extras.appCard ?? null,
    ...(extras.event ? { event: extras.event } : {}),

    createdAt: row.createdAt.toISOString(),
    publishedAt: row.publishedAt ? row.publishedAt.toISOString() : null,
    bumpedAt: row.bumpedAt.toISOString(),
    editedAt: row.editedAt ? row.editedAt.toISOString() : null,

    replyCount: row.replyCount,
    reactions: serializeReactions(
      extras.reactionCounts,
      extras.currentUserReaction,
      extras.publicUploads,
    ),
    comments: extras.comments.map((comment) =>
      serializePostComment(comment, viewer, row.groupId),
    ),

    isPinned: row.pinnedAt != null,
    // OSO-931 — readable by anyone with the link right now; the "Offentligt"
    // badge. The share sheet can treat it like a public group's post.
    isPublic: row.isPublic,
    isBookmarked: row.viewerBookmarked,
    notificationsMuted: row.viewerMutedNotifications,
    // OSO-622 — the pair the unread highlights hang off. The mark comes off
    // the row (every hydrate selects it); the count off the extras (computed
    // where the page's comments were fetched). See `PostCard.viewerLastSeenAt`
    // for the null-means-quiet contract.
    viewerLastSeenAt: row.viewerLastSeenAt ? row.viewerLastSeenAt.toISOString() : null,
    unreadCommentCount: extras.unreadCommentCount,
    topLevelCommentCount: extras.topLevelCommentCount,
    /**
     * OSO-582 — from the extras, which take it from the row. A feed used to
     * contain no held row and this field lived on `Post` alone; it is on the
     * card now, and the SAME value is what withdraws `can.react` below and
     * `can.vote` on every poll above.
     */
    isHidden: extras.isHidden,

    broadcast:
      row.broadcastId == null
        ? null
        : {
            id: row.broadcastId,
            parent:
              // Both null when the parent is not listed to the viewer (a
              // Skjult parent they are not in — OSO-932), so it is `null`.
              row.broadcastParentId == null || row.broadcastParentName == null
                ? null
                : groupSummary({
                    id: row.broadcastParentId,
                    name: row.broadcastParentName,
                  }),
          },

    /**
     * AN EVENT'S CARD TAKES NOTHING OF ITS OWN (OSO-1209): no comment, no
     * reaction, no edit, and no removal but the event's own — it is a doorway
     * to the event, whose discussion is where people write, and it follows
     * the event's edits and deletion (`syncEventAnnouncements`). The post
     * routes refuse the same set (`refuseEventCard` in routes/v1/posts.ts).
     * Keyed on the ROW, not on `extras.event`, so a card the viewer cannot
     * resolve to its event is just as closed.
     */
    can: row.eventId != null ? EVENT_CARD_CAN : postCapabilities(
      {
        authorId: row.authorId,
        isAnonymous: anonymous,
        isHidden: extras.isHidden,
        isPublished: row.publishedAt != null,
        hasFlagged: extras.hasFlagged,
        isPinned: row.pinnedAt != null,
        isPublic: row.isPublic,
        mayBePublic: row.mayBePublic,
        isPublicStored: row.isPublicStored,
        inChatToShare: extras.inChatToShare,
        mayBookmark: row.viewerMayBookmark,
        commentsClosed: row.thetaNews?.commentsClosed === true,
        thetaNewsRoot: row.thetaNews != null,
      },
      viewer,
    ),
    // C13: the post carries its own address, so nothing has to resolve a group
    // slug in order to build a link to it.
    permalink: (options.permalink ?? defaultPermalink)(row),
  };
}

/**
 * ONE POST at its own address (§2.6 #45/#51).
 *
 * Built from the card so the two cannot drift — a post rendered in a feed and
 * the same post on its detail page are the same object with one field added
 * and one removed. The `can` block is re-run only because this signature lets
 * a caller pass a hold the card's extras did not carry; when the two agree —
 * which is every caller since OSO-582 put `isHidden` on the card itself — it
 * recomputes the identical answer.
 */
export function serializePost(
  row: FeedPostRow,
  extras: Omit<PostCardExtras, "comments">,
  viewer: PostViewer,
  detail: { bodyMarkdown: string | null; isHidden: boolean },
  options: PostCardOptions = {},
): Post {
  const { comments: _thread, ...card } = serializePostCard(
    row,
    { ...extras, comments: [] },
    viewer,
    options,
  );

  const can = postCapabilities(
    {
      authorId: row.authorId,
      isAnonymous: row.isAnonymous,
      isHidden: detail.isHidden,
      isPublished: row.publishedAt != null,
      hasFlagged: extras.hasFlagged,
      isPinned: row.pinnedAt != null,
      isPublic: row.isPublic,
      mayBePublic: row.mayBePublic,
      isPublicStored: row.isPublicStored,
      inChatToShare: extras.inChatToShare,
      mayBookmark: row.viewerMayBookmark,
      commentsClosed: row.thetaNews?.commentsClosed === true,
      thetaNewsRoot: row.thetaNews != null,
    },
    viewer,
  );

  return {
    ...card,
    can,
    isHidden: detail.isHidden,
    /**
     * §2.6: the source travels with the post IFF the viewer may edit it, so
     * the editor needs no second read. For everyone else it is `null` — the
     * markdown of somebody else's post is not a thing the API owes a reader,
     * and `bodyHtml` is what renders.
     */
    bodyMarkdown: can.edit ? detail.bodyMarkdown : null,
  };
}

/**
 * A comment in the paged thread: the preview shape, plus `depth` and `state`.
 *
 * It used to re-derive `isHidden` and re-run `commentCapabilities` on top of
 * the preview, because a moderator's thread view was the ONE read that could
 * hand back a held comment and the preview hardcoded `isHidden: false`. Since
 * OSO-582 the preview carries the real one, so the override would be a second
 * spelling of a rule that is now answered upstream — the shape is genuinely
 * "the preview plus a depth" again.
 *
 * …EXCEPT FOR A TOMBSTONE (OSO-583), which is not the preview plus anything.
 */
export function serializeComment(
  extras: PostCommentExtras & { row: ThreadCommentRow },
  viewer: PostViewer,
  groupId: number,
): Comment {
  if (extras.row.isDeleted) return { ...tombstone(extras.row), depth: extras.row.depth };
  return {
    ...serializePostComment(extras, viewer, groupId),
    depth: extras.row.depth,
    state: "comment",
  };
}

/**
 * A DELETED COMMENT THAT STILL HOLDS A PLACE — OSO-583.
 *
 * `threadPage` keeps a deleted row when something under it survived, so that
 * deleting one comment does not delete the five answers to it. What it keeps
 * is the SHAPE: an id to nest by, a depth to indent by, and the number of
 * replies under it. Everything else is gone, and it is written out here rather
 * than filtered out of the live serializer, so that a field added to
 * `PostComment` later cannot leak into this row by default — the compiler asks
 * for it and the answer has to be "empty, deliberately".
 *
 * IT IS BUILT FROM THE ROW ALONE and takes no `extras`. That is the check that
 * matters: attachments and reactions cannot be shipped by accident because
 * they are not in scope. (`app_can_see_post` filters `deleted_at`, so the
 * batched reads return nothing for this id anyway — but "the policy happened
 * to be empty" is not the same guarantee as "the code cannot say it".)
 *
 * `createdAt` STAYS. The tombstone sits between two comments the reader can
 * see, so its position in time is already on the screen; withholding it would
 * only leave the row with nothing to render beside the sentence. `editedAt`
 * does not: an edit to something nobody can read is not a fact about anything.
 */
function tombstone(row: CommentPreviewRow): PostComment & { state: "removed" } {
  return {
    id: row.id,
    parentId: row.parentId,
    state: "removed",
    author: null,
    authorAffiliation: null,
    authorBadge: null,
    anonymousAuthorRef: null,
    byAnonymousPostAuthor: false,
    isAnonymous: false,
    bodyHtml: "",
    bodyFormat: BODY_FORMAT,
    bodyBlocks: [],
    dismissedLinkPreviewUrl: null,
    attachments: [],
    createdAt: row.createdAt.toISOString(),
    publishedAt: row.publishedAt ? row.publishedAt.toISOString() : null,
    editedAt: null,
    reactions: { counts: [], mine: null },
    replyCount: row.replyCount,
    isHidden: false,
    isBookmarked: false,
    can: {
      edit: false,
      delete: false,
      hide: false,
      unhide: false,
      react: false,
      reply: false,
      flag: false,
      reportIllegal: false,
      addToDocuments: false,
      removalNotifiesAuthor: false,
      bookmark: false,
    },
  };
}
