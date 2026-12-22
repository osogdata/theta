"use client";

import { useState } from "react";
import Link from "next/link";
import { useQueryClient } from "@tanstack/react-query";
import { Avatar } from "./ui/Avatar";
import { ProfileHoverCard } from "./ProfileHoverCard";
import { profileHref } from "@/lib/profileHref";
import { AffiliationChip } from "./AffiliationChip";
import { VerificationBadge } from "./interop/VerificationBadge";
import { ViaAppChip } from "./interop/ViaAppChip";
import { AppLogo } from "./interop/AppLogo";
import { HiddenChip } from "./HiddenChip";
import { PostAuthorChip, useNamedReactionCheck, useOwnAnonymousPost } from "./OwnAnonymousPost";
import { BotBadge } from "./BotBadge";
import { NameBadge } from "./NameBadge";
import { OrganisationBadge } from "./OrganisationBadge";
import { BotTranscriptButton } from "./BotTranscriptButton";
import { TimeAgo, EditedLabel } from "./TimeAgo";
import { EmojiReactionPicker } from "./EmojiReactionPicker";
import { PHONE_ICON_ONLY, ReplyIcon, SmilePlusIcon } from "./PostActionRow";
import { ActionMenu, ActionMenuItem, ActionMenuNote } from "@/components/ui/ActionMenu";
import { Notice } from "./Notice";
import { CommentComposer } from "./CommentComposer";
import { useContentReport } from "./ContentReport";
import { RemoveContentDialog } from "./RemoveContentDialog";
import { CommentEditor } from "./CommentEditor";
import { usePostReaction } from "@/lib/hooks/usePostReaction";
import { useTouchOpen } from "@/lib/hooks/useTouchOpen";
import { plainTextOf } from "@/lib/plainText";
import { commentsKey } from "@/lib/hooks/useComments";
import { dropLocalComment, requestFullThread } from "@/lib/thread";
import { enterThread } from "@/lib/hooks/useThreadFocus";
import { groupPostsPrefix } from "@/lib/hooks/useGroupPage";
import { eventPostsPrefix } from "@/lib/hooks/useEvents";
import { homeFeedKey } from "@/lib/hooks/useHomeFeed";
import { useContentModeration } from "@/lib/hooks/useContentModeration";
import { useRemoveFailedVideo } from "@/lib/hooks/useRemoveFailedVideo";
import { RichContent } from "./RichContent";
import { ImageLightbox } from "./ImageLightbox";
import { CommentLightboxSidebar } from "./CommentLightboxSidebar";
import { imageAttachments, readyAttachments, videoAttachments } from "@/lib/attachments";
import { AttachedFiles } from "./AttachedFiles";
import { AddToDocuments, filableFiles } from "./AddToDocuments";
import documentMessages from "@/lib/i18n/messages/groupDocuments";
import type { Comment, PostComment } from "@theta/api-client";
import { MENTION_PILL } from "@/lib/mentionPill";
import { Dot } from "@/components/UnreadMarker";
import { cn } from "./ui/cn";
import { useT } from "@/lib/i18n/client";
import common from "@/lib/i18n/messages/common";
import m from "@/lib/i18n/messages/cComments";
import connectedApps from "@/lib/i18n/messages/connectedApps";
import { CommentGapButton } from "./CommentGapButton";
import { computeVisibility, EMPTY_ID_SET, gapCounts, withGuaranteed } from "@/lib/commentVisibility";
import { useOwnComments } from "@/lib/hooks/useOwnComments";
import { ReactionChips } from "./ReactionChips";
import { ClockTime } from "@/experiments/channels/ClockTime";
import { RevealIn } from "./ui/RevealIn";
import { gridItem } from "@/components/ui/Gif";
import { useVerificationGate } from "@/lib/hooks/useVerification";
import { useSetBookmarked } from "@/lib/hooks/useBookmarks";
import bookmarks from "@/lib/i18n/messages/bookmarks";

/** Replies have no positional default — none show unless unread — but an
 *  unread reply brings its own lead-in: the 3 replies right before it. */
const REPLY_CONTEXT_BEFORE = 3;

/**
 * A row in a thread.
 *
 * TWO SHAPES, ONE COMPONENT. `GET /posts/{id}/comments` answers `Comment`; a
 * feed card embeds `PostComment`, the bounded preview, which differs by
 * `depth` and `state` — the preview carries `isHidden` too since OSO-582,
 * because a feed can now contain a held comment. Both carry `can` — the
 * preview did not until OSO-538, and every affordance below being `can` meant
 * the whole row went inert in a feed rather than degrading (D11 is only
 * satisfied if the server actually answers).
 *
 * `state: "removed"` IS A TOMBSTONE (OSO-583): a deleted comment kept because
 * a reply under it survives. The thread always has `state`; a feed preview
 * carries it only on the tombstone above a reply it shows (OSO-1048).
 */
export type ThreadComment = Comment | PostComment;

export function CommentItem({
  comment,
  postId,
  groupId,
  groupSlug,
  currentUserId,
  replies,
  unreadIds,
  revealTargetIds = EMPTY_ID_SET,
  row = false,
  followOn = false,
  postHref = null,
}: {
  comment: ThreadComment;
  /** The post the thread hangs off — what a new reply is invalidated against. */
  postId: number;
  groupId?: number;
  /** The group's slug, for the @alle capability lookup (OSO-681). */
  groupSlug?: string;
  currentUserId?: number | null;
  replies?: ThreadComment[];
  /**
   * Which comment ids are new-to-this-viewer (OSO-622) — the frozen per-mount
   * set from `useUnreadSnapshot`, present only on home-feed cards that opted
   * in. A SET, not a boolean, because it has to travel through the recursive
   * render sites below: an unread nested reply lights up while its read
   * parent, rendered as context by the ancestor-closed preview, does not.
   */
  unreadIds?: ReadonlySet<number>;
  /** A notification link's targets (`#kommentar-N,M`), from `CommentThread` —
   *  forced visible among this comment's replies (with the same lead-in an
   *  unread reply gets) and drawn with the unread look. */
  revealTargetIds?: ReadonlySet<number>;
  /** Channel mode's thread panel: a plain row like the stream's — no bubble,
   *  the time beside the name, reactions as chips with an add-reaction chip. */
  row?: boolean;
  /** With `row`: this reply continues the one above by the same author, so it
   *  drops the avatar and name and shows its time in the gutter on hover, as
   *  the stream's follow-on rows do. */
  followOn?: boolean;
  /** The post's page: a finger's tap on the comment opens it there, at the comment (null on that page). */
  postHref?: string | null;
}) {
  const { counts, mine, handleReact: reactNow, notice: reactionNotice } = usePostReaction(
    comment.id,
    comment.reactions
  );
  // OSO-1663: asked once per post, as on the post itself.
  const namedReaction = useNamedReactionCheck(postId, useOwnAnonymousPost().own, counts, reactNow);
  const handleReact = namedReaction.react;
  const t = useT(m);
  const tc = useT(common);
  const td = useT(documentMessages);
  const tApps = useT(connectedApps);
  const tb = useT(bookmarks);
  const queryClient = useQueryClient();
  const [showReply, setShowReply] = useState(false);
  const { intercept } = useVerificationGate();
  const [showMenu, setShowMenu] = useState(false);
  const [localBodyHtml, setLocalBodyHtml] = useState<string | null>(null);
  const [deleted, setDeleted] = useState(false);
  // Ids the viewer has written this tab — always guaranteed visible, same as
  // the comment-level equivalent in CommentThread. See lib/ownComments.ts.
  const ownIds = useOwnComments();
  // Ids revealed by clicking a reply-level gap button this mount — see
  // `revealedIds` in CommentThread for the comment-level equivalent and for
  // why this also calls `enterThread`.
  const [revealedReplyIds, setRevealedReplyIds] = useState<Set<number>>(() => new Set());
  const revealReplies = (ids: number[]) => {
    enterThread(postId);
    setRevealedReplyIds((prev) => {
      const next = new Set(prev);
      ids.forEach((id) => next.add(id));
      return next;
    });
  };
  /**
   * A REMOVED COMMENT LEAVES THE THREAD, NOT JUST THIS COMPONENT (OSO-563).
   *
   * Hiding the row locally is not enough now that the thread is a cache: on a
   * feed card `invalidateOnRemove`'s `commentsKey` is a no-op — that query is
   * disabled — so the row survived in the cache, and if it was one the viewer
   * had just written, `mergeSeed` protected it from every later snapshot as
   * well. Navigating away and back inside `gcTime` brought the deleted comment
   * back, and nothing ever took it away again.
   */
  const dropFromThread = () => {
    setDeleted(true);
    dropLocalComment(postId, comment.id);
    queryClient.setQueryData<ThreadComment[]>(commentsKey(postId), (thread) =>
      thread?.filter((row) => row.id !== comment.id),
    );
  };
  /**
   * DELETING A COMMENT THAT HAS REPLIES NO LONGER REMOVES IT (OSO-583).
   *
   * The server answers the next read with a tombstone in its place, so taking
   * the row off the screen here would take its replies with it until that read
   * lands and then put them back — the flicker the change exists to remove.
   * The LEDGER still forgets it either way: a locally-written row that has
   * since been deleted must never be re-injected as a live one (OSO-563), and
   * a tombstone arrives from the server under the same id.
   *
   * The test is deliberately generous — a `replyCount` the walk knows about
   * but this page has not reached yet still counts — because being wrong
   * towards "let the server say" costs one refetch, and being wrong the other
   * way empties a branch the reader was looking at.
   *
   * Hiding still drops unconditionally: a hidden comment DOES prune its
   * subtree, deliberately, so that the replies do not reproduce what was
   * withheld (see `threadPage`'s header).
   */
  const afterDelete = () => {
    dropLocalComment(postId, comment.id);
    if ((replies?.length ?? 0) > 0 || comment.replyCount > 0) {
      queryClient.invalidateQueries({ queryKey: commentsKey(postId) });
      return;
    }
    dropFromThread();
  };

  /**
   * EVERY AFFORDANCE BELOW IS `can`, from the same predicate the route
   * enforces. There is no `userRole` prop any more and no
   * `role === "admin" || role === "moderator"` anywhere: D11 removed the role
   * from the wire precisely because recomputing a capability from it was its
   * only use, and a client's copy of the rule is the copy that goes stale.
   */
  const {
    edit: canEdit,
    delete: canDelete,
    hide: canHide,
    unhide: canUnhide,
    flag: canFlag,
    react: canReact,
    reply: canReply,
  } = comment.can;
  // OSO-1255: the comment's files go to the documents from its ⋮, as a post's do.
  const [filingOpen, setFilingOpen] = useState(false);
  const [filed, setFiled] = useState<number[]>([]);
  const documents =
    comment.can.addToDocuments && groupId != null && groupSlug ? { groupId, groupSlug } : null;
  const filable = documents ? filableFiles(comment.attachments, filed) : [];
  // Anmeld by either route (OSO-1594). `=== true`: a server from before the field (a rolling deploy).
  const canReport = canFlag || comment.can.reportIllegal === true;
  // Gem kommentar (OSO-2354), as on a post: saving is the server's word, and a
  // saved comment can always be taken off again. `=== true`: an older server.
  const canSave = comment.isBookmarked || comment.can.bookmark === true;
  const bookmark = useSetBookmarked(comment.id, { rootId: postId });
  const hasMenu = canEdit || canDelete || canHide || canUnhide || canReport || canSave || filable.length > 0;
  /**
   * A comment the viewer just wrote (still optimistic, negative id) has no
   * `can` yet — D11, nothing is offered on a row no route can answer for —
   * so `canReact`/`canReply` below are gated on this too, same shape as the
   * menu.
   */
  const isOptimistic = (comment.id as number) < 0;

  /**
   * THE PROFILE ADDRESS IS THE ID (ruling O-21a): `/profil/{id}`, never
   * `/profil/{username}` — ten real accounts carry a numeric username equal to
   * a DIFFERENT user's id, so the old route served the wrong person for them.
   * Null when the comment has no attributable author: anonymous, or an account
   * that has since been deleted.
   */
  const authorId = comment.author?.id ?? null;
  /**
   * A COMMENT A CONNECTED APP WROTE AS ITSELF, as PostCard draws such a post:
   * the app's name and logo, linking nowhere, with no AI badge or transcript
   * (its bot account is the app speaking, not an AI).
   */
  const byApp = comment.viaApp?.postedAsApp ? comment.viaApp : null;
  const authorHref = byApp ? null : profileHref(authorId);
  const authorName = byApp ? byApp.name : (comment.author?.name ?? t.anonymous);
  /**
   * Whether the server DE-ANONYMISED this comment for us.
   *
   * This used to be `comment.username !== "anonym"` — an anonymity guarantee
   * resting on a string comparison against a sentinel (O-21 names this exact
   * line). On /api/v1 an anonymous author is simply `null` for anybody who may
   * not see through it, and a populated `author` on an anonymous comment IS
   * the server saying "you may". Nothing is inferred from a magic word.
   */
  const deanonymised = comment.isAnonymous && comment.author !== null;
  const hiddenAnonymous = comment.isAnonymous && comment.author === null;

  /**
   * WHO Svar TAGS FOR YOU (OSO-596) — nobody, unless there is a name that may
   * be written into a public body.
   *
   * NEVER AN ANONYMOUS COMMENT, and `deanonymised` is exactly why the test is
   * `isAnonymous` and not `author == null`: a moderator who may see through
   * the anonymity would otherwise be handed a tag that publishes the name to
   * everybody. Not a deleted account either (no id), and not yourself — the
   * producer drops a self-mention anyway, so it would only be noise.
   */
  const replyTag =
    !comment.isAnonymous && authorId != null && authorId !== currentUserId
      ? { id: authorId, name: authorName }
      : null;

  const {
    isEditing,
    setIsEditing,
    editText,
    editBodyHtml,
    editAttachments,
    editLoading,
    startEdit,
    remove,
    hide,
    unhide,
    removal,
    removalRuleId,
    setRemovalRuleId,
    removalPending,
    confirmRemoval,
    cancelRemoval,
    removalRules,
    rulesLoading,
    actionError,
  } = useContentModeration({
    postId: comment.id,
    groupId,
    kind: "comment",
    invalidateOnRemove: [commentsKey(postId), groupPostsPrefix, homeFeedKey],
    onDeleted: () => afterDelete(),
    onHidden: () => dropFromThread(),
  });
  // Anmeld: a dialog, or on a phone its own page (OSO-1532).
  // The group only offers its rules: a comment without one is reported all the same.
  const report = useContentReport({
    postId: comment.id,
    groupId,
    kind: "comment",
    can: { rules: canFlag, illegal: comment.can.reportIllegal === true },
  });

  /** See `PostCard`'s `moderatingRemoval` — the same server-said fact, on the
   *  comment's `can`, including why it is not worked out from `author`. */
  const moderatingRemoval = comment.can.removalNotifiesAuthor;

  /**
   * FADE THE MENU BUTTON IN ON HOVER — but only where there is a hover to wait
   * for. `lg:` was standing in for "desktop", and a tablet held in landscape is
   * `lg` with a coarse pointer that never hovers, so the button sat at
   * `opacity-0` with nothing on the device able to reveal it. `pointer-fine:`
   * asks the question the styling actually depends on. `focus-within` is the
   * keyboard's way in, and an open menu stays lit whatever the pointer has done
   * since.
   */
  const menuRevealClass = showMenu
    ? ""
    : "pointer-fine:lg:opacity-0 pointer-fine:lg:group-hover/comment:opacity-100 pointer-fine:lg:focus-within:opacity-100";

  const handleStartEdit = () => {
    setShowMenu(false);
    startEdit();
  };
  const handleDelete = () => {
    setShowMenu(false);
    remove();
  };
  const handleHide = () => {
    setShowMenu(false);
    hide();
  };
  const handleUnhide = () => {
    setShowMenu(false);
    unhide();
  };

  /**
   * THE REPLIES ARE THE ONES THE THREAD ALREADY HAS (OSO-563).
   *
   * There was a second read here — `?depth=1` on this comment's own id —
   * completing a branch the feed's bounded preview had truncated. It is gone
   * because `PostCard` now always reads the whole thread live
   * (`useComments({live: true})`), so `replies` is never a partial view by
   * the time it renders here.
   */

  // ONE `attachments` ARRAY (C16/U11). The gallery reads the images out of it
  // rather than a separate `image_urls`, so the two can no longer disagree.
  // Images: ready ones only. Videos: ALL of them, because a clip that is still
  // encoding is exactly what the player draws a placeholder for — see the same
  // two lines in `PostCard` (OSO-490).
  const images = readyAttachments(imageAttachments(comment.attachments));
  // Videos get their own player rather than a gallery cell, and it never
  // starts on its own (OSO-437).
  const videos = videoAttachments(comment.attachments);

  /**
   * NOT IN THE THREAD FOR ANYBODY ELSE YET (OSO-490 §5). Its author sees it
   * inert — nobody can have reacted to a comment nobody has read, and the
   * root's `replyCount` does not count it either.
   *
   * NEVER DIMMED (OSO-1698), as `PostCard`: a failed transcode is not "come
   * back later", it is "this will not publish until you act", and a wait is
   * said by the line under it and the video's own "Behandler video…".
   */
  const pending = comment.publishedAt === null;
  const blockedByFailure =
    pending && comment.attachments.some((a) => a.status === "failed");
  /**
   * A TOMBSTONE — OSO-583. The server kept this row because replies to it
   * survived, and stripped everything else: no author, no body, no
   * attachments, no reactions, and every `can` false. So the branches below
   * that read those fields render nothing on their own; what this flag decides
   * is the three that would otherwise render a PLACEHOLDER — the avatar falls
   * back to initials, the name falls back to "Anonym", and the body would be
   * an empty bubble. One sentence replaces all three.
   */
  const removed = "state" in comment && comment.state === "removed";

  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);
  // As the reaction button below: it enters the thread too. `canReact` is
  // false on a tombstone and on the optimistic placeholder (D11).

  /** One pill per emoji (OSO-1242), the channel row's and the card's alike. */
  const chips = (
    <ReactionChips
      className={row ? "flex flex-wrap items-center gap-1" : "ml-2 mt-1 flex flex-wrap items-center gap-1"}
      source={{ kind: "post", id: comment.id }}
      // Two lines of pills, then "Vis flere" (Thea, 2026-11-24).
      rows={2}
      groupId={groupId}
      counts={counts}
      onReact={(emoji, customEmojiUrl) => {
        if (isOptimistic) return;
        enterThread(postId);
        // BOTH arguments: the second is the custom emoji's image, and
        // `usePostReaction` draws the optimistic pill from it.
        handleReact(emoji, customEmojiUrl);
      }}
      canReact={canReact || isOptimistic}
      // A channel row has no "Reagér" of its own; the chips end in one.
      addChip={row}
    />
  );

  const bodyHtml = localBodyHtml ?? comment.bodyHtml;
  // A finger's tap opens the comment at its place on the post's page, a hold
  // copies its text (Thea, 2026-11-24).
  const touch = useTouchOpen({
    href: postHref && !pending ? `${postHref}#kommentar-${comment.id}` : null,
    text: () => (bodyHtml ? plainTextOf(bodyHtml) : ""),
    copiedLabel: tc.copied,
  });

  /**
   * "Fjern video" on a comment is the same edit as on a post — a comment IS a
   * post row, at the same `/posts/{id}` (OSO-490 §2).
   *
   * BUT A COMMENT CAN BE THE VIDEO AND NOTHING ELSE. `CommentComposer` submits
   * on "text OR attachments", so an attachment-only comment is a shape it
   * produces on purpose; take its one failed clip away and the edit composes
   * to an empty body with no attachments, which `PATCH /posts/{id}` refuses
   * with `bodyEmpty`. That is the one row where the way out is the DELETE the
   * menu already has, and `emptiesTheRow` is what tells them apart. `bodyHtml`
   * and not `comment.bodyHtml`: a just-saved edit is the current source.
   */
  const { removeFailed, removing, removeError, emptiesTheRow } =
    useRemoveFailedVideo({
      postId: comment.id,
      bodyHtml,
      attachments: comment.attachments,
      invalidate: [commentsKey(postId), groupPostsPrefix, homeFeedKey],
    });

  /**
   * THE BUBBLE IS WHAT HIGHLIGHTS, NOT THE ROW (OSO-622): the bubble is the
   * comment's own surface, and tinting the whole row would swallow the reply
   * strip and the nested replies under it. The tint alone marks it — no bar
   * on its left — and it is sky in both schemes (`--highlight-muted`); the
   * body's foreground colours pass on both, so the text is left alone. Høj
   * kontrast and Windows high contrast add an edge (globals.css,
   * `.bg-highlight-muted`), and every theme a dot by the time. A
   * notification's `#kommentar-N` target wears the same look — it is what
   * the notification was about, so it reads as new wherever it opens.
   */
  const isNew = unreadIds?.has(comment.id) ?? false;
  const unread = isNew || revealTargetIds.has(comment.id);
  const joined = row && followOn;
  /**
   * THE TINT, SAID WITHOUT COLOUR (WCAG 1.4.1): a dot by the time. Without
   * colour, the dark tint and the grey are alike. Wherever the tint is, the
   * dot is — a notification's target too, in every theme. It holds 3:1 on
   * what it sits on (globals.css `--new-dot`); under Windows high contrast it
   * keeps the text's colour. aria-hidden: a screen reader hears "Ny" by the
   * name instead, but only on a comment that is truly new (`isNew`), not on
   * a notification's target that has been read before.
   */
  const newDot =
    unread && !removed ? (
      <Dot className="size-2 bg-new-dot forced-colors:forced-color-adjust-none forced-colors:bg-[color:CanvasText]" />
    ) : null;

  if (deleted) return null;

  return (
    <div
      id={`kommentar-${comment.id}`}
      // `flow-root` keeps the row's hover padding and its offsetting margins
      // inside this box — collapsed through it they grew every row by 8px.
      className={cn("scroll-mt-20", row && "flow-root", joined && "-mt-2")}
      data-pending={pending || undefined}
      data-pending-reason={pending ? (blockedByFailure ? "failed" : "processing") : undefined}
    >
      {/* A row goes a step darker than the grey thread panel on hover, as the
          stream's rows go grey on white — it is what ties a joined row's
          gutter clock and ⋮ to their line. Not over an unread row's highlight. */}
      <div
        className={cn(
          "flex items-start group/comment",
          row
            ? cn("gap-3 -mx-2 -my-1 px-2 py-1 rounded-md transition-colors", !unread && "pointer-fine:hover:bg-foreground/[0.04]")
            : "gap-2",
        )}
      >
        {joined ? (
          <div className="shrink-0 w-8 pt-0.5 text-center opacity-0 transition-opacity group-hover/comment:opacity-100 group-focus-within/comment:opacity-100">
            <ClockTime date={comment.createdAt} />
          </div>
        ) : removed ? (
          /* No face for a deleted comment, but its column stays: the thread
             line (OSO-1107) runs down the middle of it, and a kept tombstone
             always has replies below it. */
          <div aria-hidden className="shrink-0 w-8" />
        ) : hiddenAnonymous ? (
          <div className="shrink-0 w-8 h-8 rounded-full bg-muted flex items-center justify-center">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-muted-foreground">
              <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
              <circle cx="9" cy="7" r="4" />
              <line x1="23" y1="11" x2="17" y2="11" />
            </svg>
          </div>
        ) : byApp ? (
          <span className="shrink-0">
            <AppLogo name={byApp.name} logoUrl={byApp.logoUrl} size="sm" />
          </span>
        ) : (
          <ProfileHoverCard userId={authorId} categoryId={groupId}>
            {authorHref ? (
              <Link
                href={authorHref}
                className="shrink-0"
                tabIndex={row ? -1 : undefined}
                aria-hidden={row || undefined}
              >
                <Avatar url={comment.author?.avatar.medium ?? ""} name={authorName} size="sm" />
              </Link>
            ) : (
              <span className="shrink-0">
                <Avatar url={comment.author?.avatar.medium ?? ""} name={authorName} size="sm" />
              </span>
            )}
          </ProfileHoverCard>
        )}
        <div className="flex-1 min-w-0">
          <div
            className={
              row
                ? "relative"
                : // A code block's long line scrolls inside it (OSO-858), which
                  // takes its line out of the bubble's width: a bubble with
                  // one is the column's width, or it would shrink to nothing.
                  "relative inline-block max-w-full has-[.youtube-embed]:block has-[pre]:block"
            }
          >
            <div
              data-bubble-of={comment.id}
              {...touch.bind}
              // A row's tint pads the text, and the negative margins give the
              // padding back, so the text stays in its neighbours' column.
              // A joined row has no header to hold the ⋮ menu's room, so the
              // text keeps it clear.
              // `touch-manipulation`: no double-tap zoom, so a tap answers at once.
              className={row ? cn("touch-manipulation pointer-coarse:select-none pointer-coarse:[-webkit-touch-callout:none] pointer-coarse:[&_[contenteditable]]:select-text", unread && "bg-highlight-muted rounded-lg unread-flash -mx-2 -my-1 px-2 py-1", joined && (unread ? "pr-7" : "pr-5")) : cn(
                "touch-manipulation pointer-coarse:select-none pointer-coarse:[-webkit-touch-callout:none] pointer-coarse:[&_[contenteditable]]:select-text px-2.5 pt-2 pb-2 sm:px-3 rounded-2xl",
                unread ? "bg-highlight-muted unread-flash" : "bg-muted",
              )}
            >
              {/*
               * OSO-585 — the "..." button hangs over this row's right edge,
               * so the author line is the one that reserves width for it.
               *
               * UNCONDITIONAL, on every comment, not just ones with menu
               * rights right now. Two earlier passes here tried to reserve it
               * only when it would plausibly be needed — `hasMenu`, then
               * `hasMenu || isOptimistic` — and both still jumped, because
               * `can` (menu rights) can settle a beat after a comment's OWN
               * id is already real: this isn't only the brief optimistic
               * placeholder window, it's genuinely possible for a freshly
               * loaded comment to render once before its `can` block is
               * final. Reserving the padding on every comment, always, means
               * there's no "before" state for it to jump away from — the
               * button fading in later costs nothing else.
               *
               * OSO-1474: in a bubble the line itself is `text-xs` too. The
               * name is 12px, but the line it sits on was the page's 16px at
               * line-height 1.5, so a 24px line with the name on its baseline:
               * 5px of empty line above the name in Chrome and Firefox, more in
               * Safari. Sized like the name, the line is the name's height.
               */}
              {joined ? (
                <span className="sr-only">{authorName}</span>
              ) : (
              <div className={cn("pr-5", !row && "text-xs")}>
                {removed ? null : comment.isAnonymous ? (
                  <span className="font-semibold text-xs text-muted-foreground">
                    {t.anonymous}
                    {deanonymised && (
                      <span className="ml-1 text-subtle-foreground font-normal" title={t.onlyVisibleToYou}>
                        ({authorName})
                      </span>
                    )}
                    {comment.byAnonymousPostAuthor && <PostAuthorChip className="ml-1.5 font-medium" />}
                  </span>
                ) : byApp ? (
                  <span
                    className={cn("font-semibold text-foreground", row ? "text-sm" : "text-xs")}
                    title={tApps.commentedByApp(byApp.name)}
                  >
                    {authorName}
                  </span>
                ) : (
                  <>
                    <ProfileHoverCard userId={authorId} categoryId={groupId}>
                      {authorHref ? (
                        <Link href={authorHref} className={cn("font-semibold text-foreground hover:underline", row ? "text-sm" : "text-xs")}>
                          {authorName}
                        </Link>
                      ) : (
                        <span className={cn("font-semibold text-foreground", row ? "text-sm" : "text-xs")}>{authorName}</span>
                      )}
                    </ProfileHoverCard>
                    <NameBadge nameVerified={comment.author?.nameVerified} className="ml-1" />
                    {comment.author?.isOrganisation && <OrganisationBadge className="ml-1.5 align-middle" />}
                    {comment.author?.isBot && (
                      <>
                        <BotBadge className="ml-1.5 align-middle" />
                        <BotTranscriptButton
                          postId={comment.id}
                          className="ml-1.5 align-middle inline-flex"
                        />
                      </>
                    )}
                    {comment.authorAffiliation && (
                      <AffiliationChip
                        affiliation={comment.authorAffiliation}
                        inherited
                        compact={row}
                        className="ml-1.5 align-middle"
                      />
                    )}
                    <VerificationBadge badge={comment.authorBadge} className="ml-1.5 align-middle" />
                    <ViaAppChip viaApp={comment.viaApp} className="ml-1.5 align-middle" />
                  </>
                )}
                {/* The word for "new", for a screen reader: only a comment that is new, not
                    a notification's target the reader has seen — the dot marks both. */}
                {newDot && isNew && (
                  <span className="sr-only">{t.newComment}</span>
                )}
                {row && (
                  <span className="ml-1.5 inline-flex items-center gap-1.5 align-middle">
                    {newDot}
                    <TimeAgo date={comment.createdAt} />
                    <EditedLabel at={comment.editedAt} />
                  </span>
                )}
              </div>
              )}
              {removed ? (
                /* OSO-583. One line, in the muted colour and italic, so the
                   row reads as a placeholder rather than as somebody's very
                   short comment. `bg-muted` still draws the bubble, because
                   what the tombstone is FOR is holding the shape of the
                   thread — an unstyled line would not look like a place. */
                <p className="text-content italic text-subtle-foreground my-0.5">
                  {t.commentDeleted}
                </p>
              ) : isEditing ? (
                <CommentEditor
                  commentId={comment.id}
                  groupSlug={groupSlug}
                  initialText={editText}
                  initialBodyHtml={editBodyHtml}
                  initialAttachments={editAttachments}
                  hidden={comment.isHidden}
                  groupId={groupId}
                  onCancel={() => setIsEditing(false)}
                  onSaved={(updated) => {
                    setLocalBodyHtml(updated.bodyHtml);
                    setIsEditing(false);
                    queryClient.invalidateQueries({ queryKey: commentsKey(postId) });
                    queryClient.invalidateQueries({ queryKey: eventPostsPrefix });
                  }}
                />
              ) : (
                /* Body, link previews, YouTube, audio and the bounded
                   image gallery — all at the comment density. */
                <RichContent
                  density="comment"
                  /* Everywhere, unlike a post (OSO-606): a comment has no page
                     of its own to be read in full on. */
                  collapsible
                  html={bodyHtml}
                  // OSO-568 — a comment's dismissal is the post's rule.
                  dismissedLinkPreviewUrl={comment.dismissedLinkPreviewUrl}
                  images={images.map((a) => a.url)}
                  gridImages={images.map((a) => gridItem(a, a.renditions?.grid ?? a.url))}
                  gridAlts={images.map((a) => a.altText)}
                  videos={videos.map((a) => ({
                    altText: a.altText,
                    url: a.url,
                    hlsUrl: a.hlsUrl,
                    filename: a.filename,
                    posterUrl: a.posterUrl,
                    width: a.width,
                    height: a.height,
                    status: a.status,
                    // `canEdit` gates the edit; the empty-row case issues a
                    // DELETE instead, so it is gated on `canDelete` — the
                    // server's own answer, not on `edit` implying it (it
                    // does today: `delete: isAuthor || canModerate`).
                    onRemove: emptiesTheRow
                      ? canDelete
                        ? handleDelete
                        : undefined
                      : canEdit
                        ? removeFailed
                        : undefined,
                    removeLabel: emptiesTheRow
                      ? t.deleteComment
                      : t.removeVideo,
                    removeBusy: removing,
                  }))}
                  onImageClick={setLightboxIndex}
                  categoryId={groupId}
                  className={cn(
                    "prose text-content text-foreground mt-0.5 wrap-anywhere [&_a:not(.mention)]:text-primary [&_a:not(.mention)]:underline [&_a:not(.mention):hover]:text-primary-muted-foreground [&_a:not(.mention):hover]:decoration-2 [&_.youtube-embed]:w-[min(100%,360px)]",
                    MENTION_PILL,
                  )}
                />
              )}
              {/* Audio and files come off `attachments`, not out of the body:
                  the composer sends rows and writes no token for
                  `RichContent`'s strip pass to find (§1.12), so an MP3 or a
                  PDF was submitted and then drawn by nobody. Withheld while
                  editing, like the body it hangs off — `CommentEditor` draws
                  the same rows in its own tray. */}
              {!isEditing && <AttachedFiles attachments={comment.attachments} />}
              {documents && (filingOpen || filable.length > 0) && (
                <AddToDocuments
                  files={filable}
                  target={documents}
                  open={filingOpen}
                  onClose={() => setFilingOpen(false)}
                  onFiled={(uploadId) => setFiled((ids) => [...ids, uploadId])}
                />
              )}
            </div>
            {/*
             * OSO-585 — ABSOLUTE, NOT A FLEX SIBLING.
             *
             * As a sibling the button took its ~30 px plus the gap off the
             * bubble in EVERY comment, whether or not it was on screen:
             * `menuRevealClass` only fades it, and only under `pointer-fine:lg:`.
             * Hung off the wrapper instead — already `relative`, and already what
             * the dropdown below is positioned against — the bubble gets the whole
             * column back, and the only width still spent on the button is the
             * `pr-5` on the author line.
             */}
            {hasMenu && !isEditing && (
              <ActionMenu
                label={t.actionsFor(authorName)}
                size="sm"
                panelClassName="min-w-48"
                open={showMenu}
                onOpenChange={setShowMenu}
                className={`absolute right-0 top-0 z-10 transition-opacity ${menuRevealClass}`}
              >
                {canEdit && (
                  <ActionMenuItem onSelect={handleStartEdit} disabled={editLoading}>
                    {tc.edit}
                  </ActionMenuItem>
                )}
                {filable.length > 0 && (
                  <ActionMenuItem onSelect={() => setFilingOpen(true)}>
                    {td.addToDocumentsAction}
                  </ActionMenuItem>
                )}
                {canHide && <ActionMenuItem onSelect={handleHide}>{tc.hide}</ActionMenuItem>}
                {canUnhide && <ActionMenuItem onSelect={handleUnhide}>{t.showAgain}</ActionMenuItem>}
                {canSave && (
                  <ActionMenuItem onSelect={() => bookmark.mutate(!comment.isBookmarked)}>
                    {comment.isBookmarked ? tb.unsave : tb.saveComment}
                  </ActionMenuItem>
                )}
                {/* In the menu, as on a post: Anmeld is a dialog, or on a phone its own page. */}
                {canReport &&
                  (report.done ? (
                    <ActionMenuNote>{t.reported}</ActionMenuNote>
                  ) : (
                    <ActionMenuItem onSelect={report.start}>{t.report}</ActionMenuItem>
                  ))}
                {canDelete && (
                  <ActionMenuItem onSelect={handleDelete} destructive>
                    {tc.delete}
                  </ActionMenuItem>
                )}
              </ActionMenu>
            )}
            <RemoveContentDialog
              action={removal}
              kind="comment"
              moderating={moderatingRemoval}
              rules={removalRules}
              rulesLoading={rulesLoading}
              ruleId={removalRuleId}
              setRuleId={setRemovalRuleId}
              pending={removalPending}
              error={actionError}
              onConfirm={() => void confirmRemoval()}
              onCancel={cancelRemoval}
            />
          </div>
          {/* While the removal dialog is open, IT shows the error. */}
          {actionError && !isEditing && !removal && (
            <p className="ml-3 mt-1 text-xs text-destructive">{actionError}</p>
          )}
          {removeError && <p className="ml-3 mt-1 text-xs text-destructive">{removeError}</p>}
          <div className={row ? "flex flex-wrap items-center gap-x-3 gap-y-1 mt-1.5" : "flex flex-wrap items-center gap-x-3 gap-y-1 ml-3 mt-1"}>
            {row && !pending && chips}
            {!row && (
              <span className="inline-flex items-center gap-1.5">
                {newDot}
                <TimeAgo date={comment.createdAt} />
              </span>
            )}
            {!row && <EditedLabel at={comment.editedAt} />}
            {pending && (
              <span
                className={`text-xs ${
                  blockedByFailure ? "text-destructive" : "text-subtle-foreground"
                }`}
              >
                {!blockedByFailure
                  ? t.publishedWhenVideoReady
                  : emptiesTheRow
                    ? t.videoFailedOnly
                    : t.videoFailedRemove}
              </span>
            )}
            {comment.isHidden && <HiddenChip />}
            {/*
             * SAME REASON AS THE ⋮ MENU'S RESERVED PADDING: `canReact`/
             * `canReply` are false on the optimistic placeholder too (D11 —
             * nothing is offered on a row no route can answer for), so these
             * two popped in right alongside the menu once the real row
             * landed, widening the row below the bubble the menu fix alone
             * didn't cover. Same markup either way, not a second copy of
             * it — only the click is gated, so there's nothing to keep in
             * sync between an "optimistic" and a "real" version of the text.
             */}
            {!pending && !row && (canReact || isOptimistic) && (
              <EmojiReactionPicker
                groupId={groupId}
                selected={mine}
                onSelect={(emoji, customEmojiUrl) => {
                  if (isOptimistic) return;
                  enterThread(postId);
                  // BOTH arguments: the second is the custom emoji's image,
                  // and `usePostReaction` draws the optimistic chip from it.
                  // Dropping it rendered the bare shortcode until the server
                  // answered.
                  handleReact(emoji, customEmojiUrl);
                }}
                // A click OPENS the quick bar, as the post's Reagér does
                // (OSO-927) — there is no one-click like any more.
              >
                {/* Always the plain "Reagér" (OSO-1242): the pills show which are yours. */}
                <button
                  type="button"
                  className="text-xs font-semibold transition-colors py-1 text-muted-foreground hover:text-gray-700 dark:hover:text-gray-300"
                >
                  <span className="flex items-center gap-1">
                    <SmilePlusIcon size={14} />
                    <span className={PHONE_ICON_ONLY}>{t.react}</span>
                  </span>
                </button>
              </EmojiReactionPicker>
            )}
            {!pending && (canReply || isOptimistic) && !showReply && (
              <button
                onClick={() => {
                  // OSO-1577: read-only until verified; the sheet, not a reply field.
                  if (isOptimistic || intercept()) return;
                  enterThread(postId);
                  setShowReply(true);
                }}
                className="flex items-center gap-1 text-xs text-muted-foreground hover:text-gray-700 dark:hover:text-gray-300 font-semibold transition-colors py-1"
              >
                <ReplyIcon size={14} />
                {t.reply}
              </button>
            )}
            <Notice notice={reactionNotice} />
            <Notice notice={touch.notice} />
          </div>
          {/* The time, Reagér and Svar right under the bubble, then the pills
              on a line of their own (Thea, 2026-11-24: they swapped, so the
              buttons sit under the words they answer). */}
          {!pending && !row && chips}
          {report.dialog}
          {namedReaction.dialog}
          {showReply && (
            <div className="mt-2 mb-2">
              {/* THE PARENT IS THE URL: a reply is a comment posted to THIS
                  comment's id, so there is no reply_to_post_number to carry. */}
              <CommentComposer
                parentId={comment.id}
                groupSlug={groupSlug}
                postId={postId}
                replyTo={replyTag}
                groupId={groupId}
                currentUserId={currentUserId}
                onCancel={() => setShowReply(false)}
                onSuccess={() => setShowReply(false)}
              />
            </div>
          )}
        </div>
      </div>

      {/* Replies — none show by default; an unread reply brings its own 3
          preceding replies as context, and any other gap sits behind one
          "Method C" button (OSO-646 comment-view redesign). */}
      {replies !== undefined && (replies.length > 0 || comment.replyCount > 0) && (() => {
        /**
         * `replies !== undefined` (not just non-empty) is the gate: it is
         * what `CommentThread` sets when THIS is a top-level branch it owns
         * a reply section for, even an empty one. A reply-of-a-reply is
         * rendered recursively below with no `replies` prop at all — this
         * app nests one level only, every deeper descendant already sits
         * flattened in the top branch's own `replies` array — so without
         * this gate a grandchild reply's nonzero `replyCount` would draw a
         * gap button here that can never resolve to anything: nothing ever
         * assigns ITS replies to this deeper instance's `replies` prop.
         */
        const localReplies = replies;
        const repliesById = new Map(localReplies.map((r) => [r.id, r]));
        const { segments: rawSegments } = computeVisibility(
          localReplies.map((r) => r.id),
          withGuaranteed(unreadIds ?? EMPTY_ID_SET, revealTargetIds, ownIds),
          // Every reply in channel mode's thread panel, as its top level does.
          row ? localReplies.length : 0,
          REPLY_CONTEXT_BEFORE,
          revealedReplyIds,
        );
        /**
         * A FEED-CARD SEED CAN KNOW A COMMENT HAS REPLIES WITHOUT HOLDING ANY
         * OF THEM — `comment.replyCount` survives the preview's row budget
         * even when every one of the replies it counts did not (OSO-646 bug
         * report: two of three shown comments offered no reply indicator at
         * all, because their local list was empty and the old guard above
         * — `replies.length > 0` — never let this block render). Same
         * honesty pass as `CommentThread`'s top-level gaps — see
         * `gapCounts`. Clicking the button it produces reveals nothing
         * LOCALLY when the local list is empty (there is nothing local yet
         * to reveal), but `revealReplies` still calls `enterThread`, which
         * is what actually fetches the rows the click asked for.
         */
        const { segments: replySegments, counts } = gapCounts(
          rawSegments,
          comment.replyCount,
          localReplies.length > 0 ? localReplies[localReplies.length - 1]!.id : null,
        );
        return (
          // Thread lines as in the app (OSO-1107, globals.css), not in channel mode's panel.
          // Room above each reply (Thea, 2026-11-24): a comment's time, Reagér and Svar
          // read as the reply's when the reply came close under them.
          <div className={cn("ml-10 mt-3 space-y-4", !row && "thread-replies")}>
            {replySegments.map((seg, i) =>
              seg.kind === "item" ? (
                <RevealIn key={seg.id} revealed={revealedReplyIds.has(seg.id)}>
                  <CommentItem
                    comment={repliesById.get(seg.id)!}
                    postId={postId}
                    groupId={groupId}
                    groupSlug={groupSlug}
                    currentUserId={currentUserId}
                    unreadIds={unreadIds}
                    revealTargetIds={revealTargetIds}
                    row={row}
                    postHref={postHref}
                  />
                </RevealIn>
              ) : (
                <CommentGapButton
                  key={`gap-${seg.gap.beforeId ?? "start"}-${seg.gap.afterId ?? "end"}`}
                  gap={seg.gap}
                  kind="reply"
                  count={counts[i] ?? null}
                  onCountUnknown={() => requestFullThread(postId)}
                  onReveal={revealReplies}
                />
              ),
            )}
          </div>
        );
      })()}

      {/* Image lightbox — the shared one, with the comment itself as sidebar */}
      {lightboxIndex !== null && images.length > 0 && (
        <ImageLightbox
          items={images}
          initialIndex={lightboxIndex}
          onClose={() => setLightboxIndex(null)}
          sidebar={<CommentLightboxSidebar comment={comment} bodyHtml={bodyHtml} />}
        />
      )}
    </div>
  );
}
