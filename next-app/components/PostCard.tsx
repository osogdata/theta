"use client";

import { opensElsewhere } from "@/lib/opensElsewhere";
import { useCallback, useEffect, useMemo, useState, useRef, useSyncExternalStore } from "react";
import Link from "next/link";
import { useQueryClient } from "@tanstack/react-query";
import { Avatar } from "./ui/Avatar";
import { ProfileHoverCard } from "./ProfileHoverCard";
import { profileHref } from "@/lib/profileHref";
import { AffiliationChip } from "./AffiliationChip";
import { VerificationBadge } from "./interop/VerificationBadge";
import { AppCard } from "./interop/AppCard";
import { AppLogo } from "./interop/AppLogo";
import { ViaAppChip } from "./interop/ViaAppChip";
import { HiddenChip } from "./HiddenChip";
import { EventFeedCard } from "./EventFeedCard";
import { CardTab, GroupTab } from "./GroupTab";
import { Badge } from "./ui/Badge";
import { BotBadge } from "./BotBadge";
import { NameBadge } from "./NameBadge";
import { OrganisationBadge } from "./OrganisationBadge";
import { BotTranscriptButton } from "./BotTranscriptButton";
import { TimeAgo, EditedLabel } from "./TimeAgo";
import { ReactionChips } from "./ReactionChips";
import { Notice } from "./Notice";
import { CommentThread } from "./CommentThread";
import { NewCommentsAnnouncer } from "./NewCommentsAnnouncer";
import { type RichTextInputHandle } from "./RichTextInput";
import { usePostReaction } from "@/lib/hooks/usePostReaction";
import { useTouchOpen } from "@/lib/hooks/useTouchOpen";
import { plainTextOf } from "@/lib/plainText";
import { useCurrentUser } from "@/lib/hooks/useCurrentUser";
import { useDraft } from "@/lib/hooks/useDraft";
import { useRouter } from "next/navigation";
import { SignInToComment } from "./thetaNews/SignInToComment";
import { useSignedIn } from "@/lib/hooks/useSignedIn";
import { PostEditor } from "./PostEditor";
import { useAttachments } from "@/lib/hooks/useAttachments";
import { GrouplessEventContext, grouplessEventOf, ThetaNewsContext, useContentUploadScope, useHiddenGroup } from "@/lib/hooks/useGrouplessEvent";
import { thetaNewsKey } from "@/lib/hooks/useThetaNews";
import { THETA_NEWS_PATH } from "@/lib/changelogCategories";
import { formatShortDateTime } from "@/lib/dates";
import thetaNewsMessages from "@/lib/i18n/messages/thetaNews";
import { mediaAttachments, readyAttachments, videoAttachments } from "@/lib/attachments";
import { AttachedFiles } from "./AttachedFiles";
import { showPostTitle } from "@/lib/postTitle";
import { errorText } from "@/lib/errors";
import { PostActionRow, postSharePath } from "./PostActionRow";
import { ChannelFooter, repliersOf } from "@/experiments/channels/ChannelFooter";
import { ClockTime } from "@/experiments/channels/ClockTime";
import { useContentModeration } from "@/lib/hooks/useContentModeration";
import { pinPost, setPostPublic, sharePostInChat, unpinPost } from "@/lib/api/posts";
import { showNotice } from "@/lib/notice";
import { patchPostCan } from "@/lib/patchPostCan";
import { conversationsKey } from "@/lib/hooks/useConversations";
import { ConfirmDialog } from "./ui/ConfirmDialog";
import { useRemoveFailedVideo } from "@/lib/hooks/useRemoveFailedVideo";
import { ImageLightbox } from "./ImageLightbox";
import { RichContent } from "./RichContent";
import { PollDisplay } from "./PollDisplay";
import { PostJoinPrompt } from "./PostJoinPrompt";
import { PostActionMenu } from "./PostActionMenu";
import { AddToDocuments, filableFiles } from "./AddToDocuments";
import { useNativeLongPress, type NativeMenuAction } from "@/lib/nativeMenu";
import { REACTION_EMOJI } from "@/lib/reactions";
import { RemoveContentDialog } from "./RemoveContentDialog";
import { PostCommentForm, CommentFormPlaceholder } from "./PostCommentForm";
import { anonymousRefused, OwnAnonymousPost, useNamedCommentCheck, useNamedReactionCheck } from "./OwnAnonymousPost";
import { isOwnAnonymousPost } from "@/lib/ownAnonymousPost";
import { ThetaError, type PostCard as V1PostCard } from "@theta/api-client";
import { useComments } from "@/lib/hooks/useComments";
import { isThreadComplete, isThreadRequested, subscribeToThreadRequests, threadCount, topLevelCommentCount } from "@/lib/thread";
import { useCreateComment } from "@/lib/hooks/useCreateComment";
import { enterThread, useThreadFocus } from "@/lib/hooks/useThreadFocus";
import { isUnreadComment, markRead, newestStamp, useUnreadSnapshot, withCarriedBaseline } from "@/lib/hooks/usePostReads";
import { carryBaseline, dropBaseline, waitForFreshRead } from "@/lib/unreadBaseline";
import { postKey } from "@/lib/hooks/useFeedItem";
import { groupPostsKey } from "@/lib/hooks/useGroupPage";
import { homeFeedKey } from "@/lib/hooks/useHomeFeed";
import { useSetPostMuted } from "@/lib/hooks/useNotificationMutes";
import { eventPostsPrefix } from "@/lib/hooks/useEvents";
import { MENTION_PILL } from "@/lib/mentionPill";
import { cn } from "./ui/cn";
import { useLocale, useT } from "@/lib/i18n/client";
import { commentCountLabel, reactionCountLabel } from "@/lib/counts";
import m from "@/lib/i18n/messages/cPost";
import cComments from "@/lib/i18n/messages/cComments";
import { Loader } from "./ui/Loading";
import cChannels from "@/experiments/channels/messages";
import common from "@/lib/i18n/messages/common";
import documentMessages from "@/lib/i18n/messages/groupDocuments";
import connectedApps from "@/lib/i18n/messages/connectedApps";
import { useContentReport } from "./ContentReport";
import { gridItem } from "@/components/ui/Gif";

/** The image gallery runs edge-to-edge in the card, so it has to break out of
    the content block's padding — RichContent renders it inline with the body. */
const GALLERY_BLEED =
  "[&>[data-testid=rich-content-gallery]]:-mx-gutter [&>[data-testid=rich-content-gallery]]:-mb-3";

/**
 * A POST TITLE LOOKS THE SAME WHEREVER IT IS DRAWN (OSO-576).
 *
 * One string for both arms below, because the two had drifted into two
 * different-looking titles for the same object, in two different ways:
 *
 *  - **No size at all.** Neither heading carried a `text-*`, so both inherited
 *    whatever the page around the card happened to set. That is fine right up
 *    until one of those pages changes, and it is invisible when it does —
 *    nothing in this file says what size a title is. `text-base` is what both
 *    render at today; pinning it is the whole point, not a new look.
 *  - **The display face on the detail page.** `h1 { font-family: … }`
 *    in `globals.css` (Neureal until 2026-12-08) is a page-heading rule, and a post title is content, not
 *    chrome — hence the Inter override, which has been on the `<h1>` since May
 *    and did nothing: the rule was UNLAYERED, and an unlayered declaration
 *    beats one in `@layer utilities` whatever its specificity. Moving that rule
 *    into `@layer base` is what makes the override here take effect, and it is
 *    why the class is on both arms rather than just the one that needs it.
 *
 * Deliberately NOT bigger on the detail page: the title is the same sentence
 * about the same post, the surrounding page already says which screen you are
 * on, and growing it is a design change nobody asked for.
 */
const POST_TITLE_CLASS =
  "text-base font-semibold text-foreground mt-2 [font-family:var(--font-inter)]";

/** Render plain text with @mentions styled inline */
function renderWithMentions(text: string) {
  const parts = text.split(/(@\S+)/g);
  if (parts.length === 1) return text;
  return parts.map((part, i) =>
    part.startsWith("@") && part.length > 1 ? (
      <span key={i} className="text-primary-muted-foreground bg-primary-muted px-1 py-0.5 rounded font-medium">
        {part}
      </span>
    ) : (
      part
    )
  );
}

/**
 * The post page's thread on its way (2026-10-23): the frame `CommentThread`
 * draws, with the loader in it.
 */
function CommentsLoading() {
  const t = useT(cComments);
  return (
    <div className="mx-gutter border-t border-border">
      <Loader fill={false} label={t.loadingComments} className="py-6" />
    </div>
  );
}

/**
 * A post, or — when it is an event's card in the feed (OSO-1209,
 * `post.event`) — the event's card, which has none of a post's parts. Split
 * here, before any hook, so every surface that draws a `PostCard` (the home
 * feed, a group's page, the post's own page) gets the event card without
 * knowing it exists.
 */
export function PostCard(props: Parameters<typeof PostCardBody>[0]) {
  const { post } = props;
  if (post.event) {
    return (
      <EventFeedCard post={post} event={post.event} showGroup={props.showGroup} groupTabStepsBack={props.variant === "detail"} />
    );
  }
  // A "Nyheder fra Theta" post (OSO-2326): its group is the blog's hidden one, wherever it is drawn.
  if (post.thetaNews) {
    return (
      <ThetaNewsContext value>
        <PostCardBody {...props} />
      </ThetaNewsContext>
    );
  }
  // A groupless event's discussion post says so itself (OSO-1643), wherever it is drawn.
  const grouplessEventId = grouplessEventOf(post);
  if (grouplessEventId != null) {
    return (
      <GrouplessEventContext value={grouplessEventId}>
        <PostCardBody {...props} />
      </GrouplessEventContext>
    );
  }
  return <PostCardBody {...props} />;
}

function PostCardBody({
  post,
  showGroup,
  variant = "feed",
  allowAnonymousComments,
  commentAttachments = true,
  highlightUnread = false,
  highlightOnPage = false,
  freshAfterMount = true,
  showPinned = false,
  commentsLocked = false,
  onOpenThread,
  followOn: followOnProp = false,
  threadParent: threadParentProp = false,
  banner,
}: {
  post: V1PostCard;
  showGroup?: boolean;
  /** A line under the card's tab, above the post: the feed card's push question (OSO-2326). */
  banner?: React.ReactNode;
  /**
   * `channel` is channel mode's message row (OSO-855): no card frame, and one
   * "N svar" line in place of the action row and the comments, which open in
   * the channel's thread panel through `onOpenThread` instead.
   */
  variant?: "feed" | "detail" | "channel";
  onOpenThread?: () => void;
  /**
   * Channel rows only: this message continues the one above by the same
   * author (`isFollowOn`), so it drops the avatar and name and shows its time
   * in the gutter on hover, as Slack does.
   */
  followOn?: boolean;
  /**
   * With `variant="detail"`: the post heads channel mode's thread panel, so it
   * is drawn as a channel row (no frame, avatar gutter, reaction chips) with
   * its replies under it and the reply box docked to the panel's bottom.
   */
  threadParent?: boolean;
  /**
   * Whether a pinned post says so (OSO-876). A PROP for the same reason the
   * two below are: the pin sorts the GROUP's listing and nowhere else (the
   * home feed ignores it, OSO-802), so only the group page draws the chip —
   * a "Fastgjort" among unpinned home-feed cards would name an order that is
   * not the one on screen.
   */
  showPinned?: boolean;
  /**
   * The viewer may read this post but not its group's content — a PUBLIC post
   * (OSO-931) opened by a non-member. Its thread is members-only, so the card
   * neither asks for it (it would 404 once a second) nor draws an empty one,
   * and shows the way in instead.
   */
  commentsLocked?: boolean;
  /**
   * Whether this group takes anonymous comments.
   *
   * A PROP, because `PostCard` (the v1 representation) does not carry it and
   * a card is not a group: the group page knows, the home feed does not. See
   * `blockedOn`. ABSENT MEANS NOT KNOWN (the home feed): then only the author
   * of an anonymous post gets the switch (OSO-1663), their post being anonymous
   * the best guess there is, and a `422` corrects it.
   */
  allowAnonymousComments?: boolean;
  /**
   * May the comment box take files? An event post's comments go under the
   * event's `can.commentWithAttachment` (OSO-785: a non-member attendee's
   * upload would be refused).
   */
  commentAttachments?: boolean;
  /**
   * Whether new-to-you comments light up on this card (OSO-622).
   *
   * A PROP for the same reason `allowAnonymousComments` is: the surface
   * decides, not the payload. `viewerLastSeenAt` is on every card — group
   * feeds and the detail document carry it too — but only the HOME feed opts
   * into highlights (OSO-622 §6 keeps group feeds highlight-free; gating on
   * field presence would light them all). It also gates DWELL marking: a
   * quiet home-feed card still marks — creating the `post_reads` row is what
   * arms highlights for a cold-start viewer — while group-feed cards never
   * mark at all.
   */
  highlightUnread?: boolean;
  /**
   * A post page (group or event) lights the comments new since the last
   * visit (OSO-633). Not the channel thread panel: it renders a cached
   * listing copy, and has no fresh read to freeze from.
   */
  highlightOnPage?: boolean;
  /**
   * Whether the payload this card renders came from a fetch that COMPLETED
   * after the surrounding page mounted (OSO-622). The home feed passes
   * react-query's `isFetchedAfterMount`; while it is false the card is a warm
   * remount rendering CACHED data whose `viewerLastSeenAt` may predate marks
   * the last visit wrote — freezing the unread baseline off that would
   * re-highlight comments the viewer just read. See `useUnreadSnapshot`.
   * Defaults to true because every other surface (group feeds, the detail
   * page) never highlights, so a mount-time freeze there decides nothing.
   */
  freshAfterMount?: boolean;
}) {
  const t = useT(m);
  const t2 = useT(connectedApps);
  const tc = useT(common);
  const td = useT(documentMessages);
  const tch = useT(cChannels);
  const tComments = useT(cComments);
  const tn = useT(thetaNewsMessages);
  const locale = useLocale();
  /**
   * A "NYHEDER FRA THETA" POST (OSO-2326): the blog's tab instead of a group's,
   * its headline over the body, a Theta badge by the author, and nothing that
   * names or asks its hidden group (`ThetaNewsContext`, set by `PostCard`).
   */
  const news = post.thetaNews ?? null;
  const channel = variant === "channel";
  const followOn = channel && followOnProp;
  const threadParent = variant === "detail" && threadParentProp;
  // The channel row's LOOK, in the stream and at the head of its thread.
  const row = channel || threadParent;
  // The thread's parts span the panel rather than the row's indented column,
  // and its reply box stays in view at the bottom as a long thread scrolls.
  const unindent = (node: React.ReactNode) =>
    threadParent ? <div className="-ml-11">{node}</div> : node;
  const dock = (node: React.ReactNode) =>
    threadParent ? (
      <div data-bottom-bar className="sticky bottom-0 z-10 -ml-11 border-t border-border bg-muted [&_[role=textbox]]:bg-surface">
        {node}
      </div>
    ) : (
      node
    );
  const groupSlug = post.group.slug;
  const groupId = post.group.id;
  const { counts, mine, handleReact: reactNow, notice: reactionNotice } = usePostReaction(
    post.id,
    post.reactions
  );
  // OSO-1663: the author of an anonymous post comments anonymously in it by
  // default, and is asked before a reaction puts their name on it. The switch
  // shows for them on the home feed too, which does not know the group's
  // setting: their post being anonymous is the group allowing it.
  const ownAnonymous = isOwnAnonymousPost(post);
  // Set when the server refused an anonymous comment: the group has turned it off since.
  const [anonymousGone, setAnonymousGone] = useState(false);
  const anonymousAllowed = !anonymousGone && (allowAnonymousComments ?? ownAnonymous);
  const anonymousByDefault = ownAnonymous && anonymousAllowed;
  // The author where anonymity is not to be had: the first named send asks.
  const namedComment = useNamedCommentCheck(post.id, ownAnonymous && !anonymousAllowed);
  const ownAnonymousContext = useMemo(
    () => ({ own: ownAnonymous, byDefault: anonymousByDefault, refused: anonymousGone, refuse: () => setAnonymousGone(true) }),
    [ownAnonymous, anonymousByDefault, anonymousGone],
  );
  const namedReaction = useNamedReactionCheck(post.id, ownAnonymous, counts, reactNow);
  const handleReact = namedReaction.react;
  const { value: commentText, setValue: setCommentText } = useDraft(`comment:${post.id}`);
  const writeComment = (value: string) => {
    enterThread(post.id);
    setCommentText(value);
  };
  // Seeded once, at mount: `can` and the group's setting arrive with the post
  // and the page (server-rendered too), so they are known by then.
  const [commentAnonymous, setCommentAnonymous] = useState(anonymousByDefault);
  /**
   * THE THREAD IS THE QUERY, on both variants (OSO-563).
   *
   * A feed card seeds this entry with the comments its own payload carries and
   * never fetches; the post page reads the whole thread and polls it. Either
   * way there is ONE list, so a write reaches what is on screen without three
   * pieces of local state trying to stay in step with it.
   */
  /**
   * The post's own page is a live thread by the route alone; a card in a feed
   * becomes one by being written in or opened (`lib/threadFocus.ts`).
   */
  // Hoisted above `useThreadFocus` (hook order is stable either way) because
  // the dwell callback below needs to know whether anybody is logged in —
  // a logged-out mark would only be a 401 per card.
  // Unknown for the hydrating render — `useCurrentUser` holds it back (OSO-804,
  // OSO-938) — so the HTML's inert comment-form placeholder is what hydrates.
  const { data: currentUser } = useCurrentUser();
  const canMarkRead = !!currentUser;
  /**
   * A SIGNED-OUT READER OF A NYT POST GETS THE POST, NOT ITS COMMENTS
   * (OSO-2326): the server sends none, so there is no thread to draw, only
   * the way in. Not while `/me` is still answering: unknown is not signed out.
   */
  const signedIn = useSignedIn();
  const newsSignedOut = !!news && signedIn === false;
  const threadShut = commentsLocked || newsSignedOut;
  const queryClient = useQueryClient();
  /**
   * MEMOISED, AND LOAD-BEARING (OSO-622): `onDwell` sits in the dwell
   * observer's dependency list, and the poll re-renders this card every tick
   * that changes anything — a fresh function each render would tear the
   * observer down before its 1 s timer ever completed. `post` itself is a
   * safe dependency: the feed hands back the same object while nothing
   * changed, and when something DID change the stamp should be recomputed.
   */
  const onDwell = useCallback(
    () => markRead(post.id, newestStamp(post), canMarkRead, queryClient),
    [post, canMarkRead, queryClient],
  );
  const { live: threadFocused, cardRef } = useThreadFocus(
    post.id,
    // Dwell marking only where highlights are armed — the home feed. Group
    // feeds never mark (their unread state belongs to the home-feed visit).
    highlightUnread ? { onDwell } : {},
  );
  /**
   * NEEDS-BASED, NOT UNCONDITIONAL (OSO-646 comment-view redesign). A brief
   * "always live" starting point had every card on a page fetch its whole
   * thread the instant it mounted, so it could render with nothing folded
   * while the new default-visibility design was worked out — a group feed of
   * any real size fetched a dozen-plus full threads at once and blew through
   * the per-viewer rate limit (`u:*` bucket, `429` on `/me` alongside it, so
   * a reader on that feed looked logged out). That was scaffolding for the
   * design pass, never the target shape, so it's gone now that the target
   * shape (default-3/gap-buttons, `commentVisibility.ts`) is implemented.
   *
   * `seed: post.comments` still seeds the first paint from the feed's own
   * bounded preview — and the preview is now BUILT to cover the default view
   * (`commentPreviewsFor` on the backend picks the oldest 3 plus everything
   * unread, not "the newest N"), so seeding is correct on its own in the
   * ordinary case, not just fast. A card only upgrades to a real fetch when
   * the reader does something only a participant does — `enterThread`,
   * called from a gap button's reveal (`CommentGapButton`'s callers) same as
   * every other thread-focusing interaction below — or when the one case
   * below says the seed can't be trusted as-is.
   */
  /**
   * THE ONE CASE A SMART SEED CAN STILL FALL SHORT: MORE UNREAD THAN FITS.
   *
   * `commentPreviewsFor`'s budget is `FEED_COMMENT_LIMIT` (10) slots, shared
   * between the default-3 and every unread row. A viewer who has been away
   * long enough to rack up more unread comments on one busy thread than that
   * can still have some left off the free preview — and unlike "there's more
   * to see if you click a gap button" (fine, that's the whole point of a gap
   * button), an unread comment must NEVER be the thing behind one.
   *
   * Same predicate as `useUnreadSnapshot` below (`isUnreadComment`), just run
   * over the SEED rather than the frozen per-mount snapshot: this decides
   * whether to fetch more, not what to highlight, so it has no business
   * being its own copy of "is this comment unread" — and it errs toward
   * fetching regardless, since a false positive costs one extra request and
   * a false negative would silently hide an unread comment. Gated on
   * `highlightUnread` same as `showUnread` below: a surface that never shows
   * the highlight has no reason to fetch for it either.
   */
  const seedUnreadCount =
    variant === "detail" || !highlightUnread || post.viewerLastSeenAt == null
      ? 0
      : post.comments.filter((c) =>
          isUnreadComment(c, currentUser?.id ?? null, post.viewerLastSeenAt!),
        ).length;
  const unreadOverflow = highlightUnread && post.unreadCommentCount > seedUnreadCount;
  /**
   * THE WHOLE THREAD, FETCHED ONCE AND ONLY WHEN NEEDED.
   *
   * The preview's counts are the server's own (`topLevelCommentCount`, each
   * comment's `replyCount`), so a card does not need its thread just to
   * label its gap buttons, and a click on rows it lacks fetches them then
   * (`CommentGapButton`). It needs the thread up front only when something
   * would otherwise be wrong on screen: unread rows the preview could not
   * carry (`unreadOverflow`), or a gap button whose number cannot be known
   * from the preview (`requestFullThread`, from `gapCounts`).
   *
   * ONCE: after a full read (`isThreadComplete`) a remount does not fetch
   * again — fetching every busy card on every mount was a burst of the kind
   * the 429 incident above describes.
   */
  const threadRequested = useSyncExternalStore(
    subscribeToThreadRequests,
    () => isThreadRequested(post.id),
    () => false,
  );
  const fetchOnce =
    variant !== "detail" && (unreadOverflow || threadRequested) && !isThreadComplete(post.id);
  // OSO-901: a pinned post heads its group's page on every visit, and its
  // thread would with it. Its card shows only the count, which opens the post —
  // and commenting goes there too, or a new comment would vanish into a number.
  const countOnly = variant === "feed" && showPinned && post.isPinned;
  const { data: thread, isFetchedAfterMount: threadFetched } = useComments(post.id, {
    ...(variant === "detail" ? {} : { seed: post.comments }),
    live:
      !threadShut &&
      !countOnly &&
      (variant === "detail" || threadFocused || (fetchOnce && "once")),
  });
  const [showPostMenu, setShowPostMenu] = useState(false);
  const router = useRouter();
  const [deleted, setDeleted] = useState(false);
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);
  const mentionRef = useRef<RichTextInputHandle>(null);
  // Files attached to the comment being written. Shared with the lightbox,
  // which posts through the same mutation.
  const commentFiles = useAttachments(useContentUploadScope(groupId));

  /**
   * EVERY AFFORDANCE ON THIS CARD IS `can`
   *
   * There were three checks here — `isMod` (from `current_user_role`),
   * `isMember` (the same field, read as a boolean) and `canFlag` (a formula
   * over both plus `isAuthor`) — and `current_user_role` reached this
   * component through a compat derivation because D11 took it off the wire.
   * It was taken off precisely BECAUSE recomputing capabilities from it was
   * its only use, and a client's copy of an authorisation rule is the copy
   * that disagrees with the server. `post.can` comes from the same predicate
   * the route enforces.
   */
  const can = post.can;
  /**
   * THREE ANONYMOUS CASES, AND THEY ARE READ OFF `author` BEING NULL — never
   * off a `"anonym"` sentinel in a handle (O-21). The server withholds the
   * author from anybody who may not see through the anonymity, so:
   *
   *   author is null            -> "Anonym", to everyone it is anonymous to.
   *   author is me              -> "Dig (anonymt)".
   *   author is somebody else   -> the server DE-ANONYMISED it for this
   *                                viewer (a moderator). Say "Anonym" and put
   *                                the name beside it, as the comment row
   *                                does — never the plain name, which would
   *                                make a moderator's view look like the
   *                                author had posted openly.
   */
  const isHiddenAnon = post.isAnonymous && !post.author;
  const isOwnAnon =
    post.isAnonymous && !!post.author && !!currentUser && post.author.id === currentUser.id;
  const isRevealedAnon = post.isAnonymous && !isHiddenAnon && !isOwnAnon;
  /**
   * A POST A CONNECTED APP WROTE AS ITSELF (contracts §4): the byline is the
   * app — its name and logo — not its bot account with a generic bot badge,
   * and it links nowhere (the account has no profile worth opening).
   */
  const byApp = post.viaApp?.postedAsApp ? post.viaApp : null;
  const authorName = byApp ? byApp.name : (post.author?.name ?? t.anonymous);
  /** Who a screen reader hears the post is by: its heading and its ⋮'s name. */
  const spokenAuthor = isOwnAnon ? t.youAnonymous : post.isAnonymous ? t.anonymous : authorName;
  /**
   * THE PROFILE ADDRESS IS THE ID (ruling O-21a): `/profil/{id}`, never
   * `/profil/{username}`, because ten real accounts carry a numeric username
   * equal to a DIFFERENT user's id and a username-addressed route serves the
   * wrong person for them.
   *
   * Null when there is nobody to link to — an author whose account is gone.
   * The anonymous cases never reach it; they are branched on above.
   */
  const authorHref = byApp ? null : profileHref(post.author?.id ?? null);
  /**
   * OSO-1047's "Skriv til deltagerne". `can.react` is the predicate its route
   * enforces (an active member, on a post still in circulation), on a group
   * post (it 404s an event's), when the card shows somebody else is there: an
   * author it names who is not me, or a comment. Exactly who is the server's.
   */
  const canMessageParticipants =
    can.react &&
    // Not the blog's readers (OSO-2326): a Nyt post is read by everyone.
    !news &&
    !post.permalink?.startsWith("/begivenheder/") &&
    ((!post.isAnonymous && !!post.author && post.author.id !== currentUser?.id) || post.replyCount > 0);
  // `can.comment` implies a signed-in member (`can` is viewer-scoped and in
  // the server-rendered HTML, OSO-673), so the ⋮-menu does not pop in when the
  // browser's first `GET /me` later confirms what the seeded read already
  // said. A signed-in NON-member with no other capability still waits for it.
  /**
   * THE ⋮ COLUMN ONLY WHEN THE MENU HAS A ROW — the same conditions
   * `PostActionMenu` draws its rows from. A signed-in reader always has "Gå
   * til opslag" except on the post's own page; otherwise a row comes only
   * through `can`. (Kopiér link is in the Del button.)
   */
  // OSO-1255: "Tilføj til dokumenter" is a ⋮ row, for the files not in yet.
  const [filingOpen, setFilingOpen] = useState(false);
  const [filed, setFiled] = useState<number[]>([]);
  const filable = can.addToDocuments ? filableFiles(post.attachments, filed) : [];
  // OSO-1640: anyone signed in who can see a published post can silence it.
  const canMuteNotifications = !!currentUser && post.publishedAt !== null;
  // OSO-1634, a ⋮ row. `=== true`: a server from before the field (a rolling deploy).
  const canShareInChat = can.shareInChat === true;
  const showMenu =
    (!!currentUser && variant !== "detail") ||
    canMuteNotifications ||
    canMessageParticipants ||
    filable.length > 0 ||
    can.edit ||
    can.delete ||
    can.hide ||
    can.unhide ||
    can.pin ||
    can.unpin ||
    canShareInChat ||
    can.makePublic ||
    can.makePrivate ||
    can.flag ||
    // `=== true`: a server from before the field (a rolling deploy).
    can.reportIllegal === true;
  const [showJoinPrompt, setShowJoinPrompt] = useState(false);
  // A hidden group (a groupless event's, the blog's) has nothing to join.
  const inGrouplessDiscussion = useHiddenGroup();
  const grouplessRefusal = [!can.react && t.cantReact, !can.comment && t.cantComment].filter(Boolean).join(". ");

  // ONE `attachments` ARRAY (C16/U11): the gallery and the grid variants come
  // from the same ordered list, so they cannot disagree about how many images
  // the post has — which is what `image_urls` + `image_grid_urls` could.
  // Ready images AND ready videos share the grid, in attachment order (OSO-919);
  // a video cell is its poster and opens the lightbox, which plays it. Only a
  // VIDEO is ever `processing` (`needsProcessing` is an extension test).
  // A LONE ready video keeps its inline player instead: it is drawn big, the
  // way a lone image is.
  const ready = readyAttachments(mediaAttachments(post.attachments));
  const media = ready.length === 1 && ready[0].kind === "video" ? [] : ready;
  // The rest of the videos are players (OSO-490): a clip that is still
  // encoding — or one that failed — is exactly what the player has to draw a
  // placeholder or an error chip for. None starts on its own (OSO-437).
  const videos = videoAttachments(post.attachments).filter((a) => !media.some((m) => m.id === a.id));

  /**
   * NOT EVERYBODY'S POST YET — OSO-490 §5. `publishedAt === null` means the
   * post is held back for a video, and the server hands such a row to its
   * AUTHOR ALONE. So this branch is only ever taken by the person who wrote
   * it, and the interactive parts are withheld either way: there is nobody to
   * react to it or reply to it yet.
   *
   * TWO KINDS OF HELD BACK, AND THEY DO NOT GET THE SAME CARD.
   *
   * A wait: the clip is encoding, the post goes out on its own, and there is
   * nothing to do. The line under the post says so, and the video's own box
   * says "Behandler video…".
   *
   * `blockedByFailure` is not a wait — the transcode will never finish and the
   * post will never publish until the member acts. Telling them "Udgives, når
   * videoen er klar" there would be a straight lie, so it says what is
   * actually wrong.
   *
   * NEITHER IS DIMMED (OSO-1698): a faded name, time and text fell below
   * 4.5:1, and the post is the member's own words, to be read while it waits.
   */
  const pending = post.publishedAt === null;
  /**
   * `?fokus=1` (OSO-1612, as the app's own): arriving from a chat card's
   * Kommenter, the caret is in the comment field. Once the field is there (it
   * waits for `GET /me`), on the post's own page only. Read off the address,
   * not `useSearchParams`: a card is also drawn on pages rendered ahead.
   */
  const commentFieldShown = variant === "detail" && !pending && !!currentUser && can.comment;
  useEffect(() => {
    if (commentFieldShown && new URLSearchParams(window.location.search).get("fokus") === "1") {
      mentionRef.current?.focus();
    }
  }, [commentFieldShown]);
  const blockedByFailure =
    pending && post.attachments.some((a) => a.status === "failed");

  /**
   * WITHDRAWN FROM CIRCULATION, AND ON YOUR PAGE ANYWAY — OSO-582.
   *
   * `isHidden` used to reach this component only on the detail document; the
   * feed never contained a held row, so the chip below was guarded with
   * `"isHidden" in post`. It is on `PostCard` now, and the server hands the
   * row to exactly two principals — the author, and a moderator of the group
   * — so this branch is only ever taken by somebody who is meant to see it.
   *
   * NOT DIMMED: the Skjult chip beside the timestamp says it, and the post
   * stays readable (faded text was below 4.5:1, OSO-1339).
   */

  /**
   * THE PARENT IS THE URL (C4): a top-level comment is posted to the post's
   * own id, so `postedTo` and `rootPostId` are the same number here. A reply
   * differs only in that first argument — see `CommentComposer`.
   */
  const submitCommentMutation = useCreateComment({
    rootPostId: post.id,
    postedTo: post.id,
  });

  // One submit path for the card's comment box and the lightbox's, so an image
  // attached in either place ends up on the comment.
  const submitComment = () => {
    if (commentFiles.isUploading || submitCommentMutation.isPending) return;
    const text = (mentionRef.current?.getRaw() ?? commentText).trim();
    // A comment carrying only a photo is a perfectly good comment: the files
    // travel as rows, so an empty body is no longer an empty request.
    if (!text && !commentFiles.hasContent) return;
    // The text and the tray travel as VARIABLES, read here and not inside the
    // mutation (OSO-539): the box is emptied on the next line, and a
    // `mutationFn` that reached back for them would assemble its request from
    // a tray that had just been cleared. Every picture pasted into a comment
    // was dropped in silence for exactly that reason.
    enterThread(post.id);
    // Captured before the box is emptied, so a refusal can put them back.
    const tray = commentFiles.attachments;
    // What the box shows: never anonymous where the group no longer takes it.
    const anonymous = commentAnonymous && anonymousAllowed;
    submitCommentMutation.mutate(
      {
        bodyMarkdown: text,
        attachments: commentFiles.uploadIds,
        trayAttachments: tray,
        mentionLabels: mentionRef.current?.getMentionLabels(),
        isAnonymous: anonymous,
        ownAnonymousPost: ownAnonymous,
      },
      {
        /**
         * A REFUSED COMMENT PUTS EVERYTHING BACK, not just the text.
         *
         * The tray is emptied on send so the picture appears once — on the
         * comment — rather than twice. But a write that fails after that had
         * silently dropped the attachments, and the author, handed their text
         * back, would press send again and post without them. The anonymous
         * box is the same shape and worse: unticked on send, it would post the
         * retry under their real name.
         */
        onError: (error) => {
          setCommentText(text);
          commentFiles.restore(tray);
          // The author refused for being anonymous (OSO-1663): the switch
          // goes off and away, and the box says the next send carries their
          // name, which it asks about first (`namedComment`).
          const refused = ownAnonymous && anonymousRefused(error);
          if (refused) setAnonymousGone(true);
          setCommentAnonymous(anonymous && !refused);
        },
      },
    );
    setCommentText("");
    commentFiles.reset();
    mentionRef.current?.clearMentions();
    setCommentAnonymous(anonymousByDefault);
  };

  const canSubmitComment =
    (commentText.trim().length > 0 || commentFiles.hasContent) &&
    !commentFiles.isUploading &&
    !submitCommentMutation.isPending;

  /** Both boxes' send: through the author's question first, when there is one to ask. */
  const sendComment = () => {
    if (commentFiles.isUploading || submitCommentMutation.isPending) return;
    if (!(mentionRef.current?.getRaw() ?? commentText).trim() && !commentFiles.hasContent) return;
    namedComment.check(submitComment);
  };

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
    postId: post.id,
    groupId,
    kind: "post",
    // Both feeds read /api/v1 now. Their conditional polls would catch a
    // deletion on page one within the second, but somebody who has scrolled
    // into history is not polling at all, and a card that stays after being
    // deleted looks like the delete failed.
    invalidateOnRemove: [groupPostsKey(groupSlug), homeFeedKey],
    onDeleted: () => setDeleted(true),
    onHidden: () => setDeleted(true),
    // The detail page reads `postKey`, which is not in the feed list above —
    // and unlike hide, the card stays on screen, so it must be re-read to drop
    // the Skjult chip and offer Skjul instead of Vis igen.
    onUnhidden: () => {
      queryClient.invalidateQueries({ queryKey: postKey(post.id) });
      queryClient.invalidateQueries({ queryKey: eventPostsPrefix });
    },
  });
  // Anmeld: a dialog, or on a phone its own page (OSO-1532).
  // Anmeld is offered by either route (OSO-1594): the group's own, or Theta's for anybody who reads it.
  const report = useContentReport({
    postId: post.id,
    groupId,
    kind: "post",
    can: { rules: can.flag, illegal: can.reportIllegal === true },
  });
  const flagDone = report.done;

  // THE SERVER'S ADDRESS FOR THIS POST, not one built here. A group post's is
  // `/grupper/{slug}/opslag/{id}` — what this used to build — but an event
  // discussion post has no page of its own: its permalink is its place on the
  // own page under the event (`/begivenheder/{id}/opslag/{id}`). Building the group address
  // for it sent "Gå til opslag" to "Opslaget findes ikke".
  const postUrl = post.permalink || `/grupper/${groupSlug}/opslag/${post.id}`;
  /** Opening the post from a home-feed card hands the card's baseline on (OSO-633). */
  function carryToPost() {
    if (highlightUnread && unreadSince && unreadCount > 0) carryBaseline(post.id, unreadSince);
  }

  /**
   * "Gå til opslag" OPENS the post (OSO-882); the post's own page has nowhere
   * to go, so it does not draw the row.
   */
  const handleOpenPost = () => {
    setShowPostMenu(false);
    carryToPost();
    router.push(postUrl);
  };

  const handleMessageParticipants = () => {
    setShowPostMenu(false);
    router.push(`/beskeder/ny?opslag=${post.id}`);
  };

  const handleStartEdit = () => {
    setShowPostMenu(false);
    startEdit();
  };

  const handleSavedEdit = () => {
    setIsEditing(false);
    queryClient.invalidateQueries({ queryKey: groupPostsKey(groupSlug) });
    queryClient.invalidateQueries({ queryKey: homeFeedKey });
    queryClient.invalidateQueries({ queryKey: postKey(post.id) });
    // An event's discussion and its post page read their own keys.
    queryClient.invalidateQueries({ queryKey: eventPostsPrefix });
    // And the blog its own (OSO-2326).
    if (news) queryClient.invalidateQueries({ queryKey: thetaNewsKey });
  };

  // "Fjern video" — the same three keys an edit re-reads, because that is what
  // this is: publishing the post is a side effect of the edit (OSO-490 §2).
  const { removeFailed, removing, removeError, emptiesTheRow } =
    useRemoveFailedVideo({
      postId: post.id,
      bodyHtml: post.bodyHtml,
      attachments: post.attachments,
      invalidate: [groupPostsKey(groupSlug), homeFeedKey, postKey(post.id)],
    });

  /**
   * A moderator removing somebody else's content is the one removal the
   * server notifies the author of (OSO-663) — the dialog's notice and rule
   * picker follow the same line, drawn from `can` and nothing else (D11).
   *
   * THE SERVER SAYS IT (OSO-672). Worked out here from `can.hide`/`can.edit`,
   * this promised a notice on a post whose author's account is gone, which
   * the producer then drops: such a post arrives with `author: null`, exactly
   * as an anonymous one does (whose author IS told), so no client arithmetic
   * can tell the two apart. Comparing `post.author?.id` to the viewer, before
   * that, got a moderator's own anonymous post backwards for the same reason.
   */
  const moderatingRemoval = can.removalNotifiesAuthor;

  const handleDelete = () => {
    setShowPostMenu(false);
    remove();
  };

  const handleHide = () => {
    setShowPostMenu(false);
    hide();
  };

  const handleUnhide = () => {
    setShowPostMenu(false);
    unhide();
  };

  /**
   * PIN / UNPIN — OSO-876. No dialog: it is reversible from the same menu, and
   * nobody is notified. On the group page the card stays where it is until
   * the listing re-reads — invalidated here, because the sort is the server's
   * — and the post's own document re-reads so the menu flips to Frigør. A
   * FEED card away from the group page goes to the group instead (OSO-882).
   */
  const [menuError, setMenuError] = useState<string | null>(null);
  /**
   * "Slå notifikationer fra / til for opslaget" (OSO-1640), like the event's
   * "…": no dialog, the same row turns it back, and `notificationsMuted` is
   * the server's answer once the post is read again.
   */
  const postMute = useSetPostMuted(post.id);
  const toggleNotifications = () => {
    setMenuError(null);
    postMute.mutate(!post.notificationsMuted, { onError: () => setMenuError(t.notificationsFailed) });
  };
  const togglePin = async (pin: boolean) => {
    setShowPostMenu(false);
    setMenuError(null);
    try {
      await (pin ? pinPost(post.id) : unpinPost(post.id));
      // The same three keys every other write re-reads: the home feed too,
      // or an admin pinning from there keeps a card still offering Fastgør.
      queryClient.invalidateQueries({ queryKey: groupPostsKey(groupSlug) });
      queryClient.invalidateQueries({ queryKey: homeFeedKey });
      queryClient.invalidateQueries({ queryKey: postKey(post.id) });
      // OSO-882. On a FEED surface that shows no pin — the home feed ignores
      // it (OSO-802) — nothing on screen would change, so go to where it is
      // visible: the group's listing, with the post now first and chipped.
      // The post's own page stays put; its menu flips and that is the answer.
      if (variant === "feed" && !showPinned) router.push(`/grupper/${groupSlug}`);
    } catch {
      setMenuError(pin ? t.pinFailed : t.unpinFailed);
    }
  };

  /**
   * OSO-1634 — "Del i gruppechatten": the post as a card in its group's chat.
   * The answer's `can` is written into every cached copy (`patchPostCan`), as
   * the feeds' polls would not see the change, so the row goes once used. A
   * 409 (shared by somebody else first, or held) takes the row away too.
   */
  const shareInChat = async () => {
    setShowPostMenu(false);
    setMenuError(null);
    try {
      const shared = await sharePostInChat(post.id);
      patchPostCan(queryClient, post.id, shared.can);
      showNotice(t.sharedInChat);
    } catch (err) {
      // 409 (shared by somebody first, or held) or 403 (no seat, or
      // suspended): retrying cannot help, so the row goes and the server says why.
      if (err instanceof ThetaError && (err.status === 409 || err.status === 403)) {
        patchPostCan(queryClient, post.id, { ...can, shareInChat: false });
        showNotice(err.message || t.alreadyInChat);
      } else setMenuError(t.shareInChatFailed);
    }
    // The chat moved too: the inbox's order and line, and its thread.
    queryClient.invalidateQueries({ queryKey: conversationsKey });
    queryClient.invalidateQueries({ queryKey: groupPostsKey(groupSlug) });
    queryClient.invalidateQueries({ queryKey: homeFeedKey });
    queryClient.invalidateQueries({ queryKey: postKey(post.id) });
  };

  /**
   * OSO-931 — the author makes the post public, or members-only again. Going
   * public asks first (`confirmingPublic`), because names, pictures and
   * mentions become visible to everyone; going back does not. The card
   * re-reads like a pin: the badge and the menu both come from the server.
   */
  const [confirmingPublic, setConfirmingPublic] = useState(false);
  const [publicPending, setPublicPending] = useState(false);
  const togglePublic = async (makePublic: boolean) => {
    setShowPostMenu(false);
    setMenuError(null);
    setPublicPending(true);
    try {
      await setPostPublic(post.id, makePublic);
      queryClient.invalidateQueries({ queryKey: groupPostsKey(groupSlug) });
      queryClient.invalidateQueries({ queryKey: homeFeedKey });
      queryClient.invalidateQueries({ queryKey: postKey(post.id) });
    } catch {
      setMenuError(makePublic ? t.makePublicFailed : t.makePrivateFailed);
    } finally {
      setPublicPending(false);
      setConfirmingPublic(false);
    }
  };

  const displayComments = thread ?? [];
  /**
   * THE POST PAGE READS ITS THREAD AFTER THE CARD PAINTS (it has no seed), so
   * for a moment it has no rows — and an empty thread reads as "no comments
   * yet". A post that HAS comments shows placeholders in their shape instead.
   */
  const commentsLoading = variant === "detail" && thread === undefined && post.replyCount > 0;
  /**
   * THE TOP LINE'S COUNTS (OSO-1600, Hans: a screen reader reaches the
   * comments only after the whole post, so how lively it is should be said
   * before it). Comments on the post itself, not replies or deleted ones.
   */
  const commentCount = topLevelCommentCount(post.id, post.topLevelCommentCount, displayComments);
  const reactionCount = counts.reduce((n, c) => n + c.count, 0);
  const replyCount = threadCount(post.id, post.replyCount, displayComments);
  /**
   * The frozen per-pageview unread snapshot (OSO-622) — see
   * `useUnreadSnapshot` for why the latch-once freeze is the whole sticky
   * requirement, and why it waits for `freshAfterMount` on the home feed.
   *
   * OWN ACTIVITY NEEDS NO CLIENT WORK, deliberately: the server advances the
   * mark when this viewer comments (route-level hook), and client-side the
   * frozen baseline plus the snapshot's `author != viewer` exclusion keep
   * their own NAMED rows unhighlighted. The one gap is the viewer's own
   * ANONYMOUS comment — it arrives `author: null` to its author too, so the
   * exclusion cannot see it; the server never counts it, and the residual
   * same-pageview self-highlight is accepted (see `useUnreadSnapshot`). So
   * `useCreateComment` and `usePostReaction` stay untouched — do not "fix"
   * them to write the mark.
   */
  const { unreadIds, unreadCount, since: unreadSince, frozen: unreadFrozen } = useUnreadSnapshot(
    highlightOnPage ? withCarriedBaseline(post) : post,
    currentUser?.id ?? null,
    displayComments,
    freshAfterMount,
  );
  /**
   * The post page lights what is new too (OSO-633), from the mark it froze
   * before its own mount-mark moved it. A home-feed card hands its baseline
   * on when the post is opened from it (`carryToPost`), so the page lights
   * what the card lit; the page drops it once frozen, so a later visit goes
   * by the server's mark.
   */
  const showUnread = (highlightUnread || highlightOnPage) && unreadCount > 0;
  useEffect(() => {
    if (highlightOnPage && unreadFrozen) dropBaseline(post.id);
  }, [highlightOnPage, unreadFrozen, post.id]);
  /**
   * The detail page marks on MOUNT instead of on dwell: opening the post IS
   * reading it (design 2b). Living here rather than in `SinglePostClient`
   * covers both detail routes (`/opslag/{id}` and the group-scoped one) with
   * one effect.
   *
   * THE STAMP FOLDS THE RENDERED THREAD IN. The detail payload never embeds
   * comments (`SinglePostClient` hands the card `comments: []`), so
   * `newestStamp(post)` alone would echo `post.createdAt` — reading a thread
   * here would never clear its unread count, and a cold-start viewer's first
   * mark would ARM every existing comment as unread for content they just
   * read. `thread` is in the dependency list ON PURPOSE: the effect re-runs
   * as the thread loads and as the 1 Hz poll delivers new rows, and each
   * newer stamp re-reports — reading more IS seeing more. The ledger in
   * `usePostReads` makes the repeats free, and the mark advance moving the
   * detail token is the accepted A4 trade-off.
   */
  // On a page that lights what is new, the mark waits for that to be decided
  // (OSO-633, `waitForFreshRead`).
  const [markAnyway, setMarkAnyway] = useState(false);
  const markNow = useRef(() => {});
  useEffect(() => {
    markNow.current = () => markRead(post.id, newestStamp(post, thread ?? []), canMarkRead, queryClient);
  }, [post, thread, canMarkRead, queryClient]);
  const waiting = highlightOnPage && !unreadFrozen;
  useEffect(() => {
    if (!waiting) return;
    const stop = waitForFreshRead(() => setMarkAnyway(true));
    return () => {
      if (stop()) markNow.current();
    };
  }, [waiting]);
  useEffect(() => {
    if (variant !== "detail" || (highlightOnPage && !unreadFrozen && !markAnyway)) return;
    markRead(post.id, newestStamp(post, thread ?? []), canMarkRead, queryClient);
  }, [variant, highlightOnPage, unreadFrozen, markAnyway, post, thread, canMarkRead, queryClient]);

  /**
   * The excerpt no longer needs cleaning: a `[photo.jpeg]` remnant was a
   * markdown attachment token the server had left in the body text, and
   * attachments are not in the body any more (§1.12).
   *
   * The UUID-title guard is gone with it. `title` is `string | null` and means
   * it (C3) — the 55,049 `crypto.randomUUID()` titles that existed only
   * because a post required a topic and a topic required a title are not on
   * the v1 wire, so there is nothing to detect.
   */
  const excerptText = (post.excerpt || "").trim();
  const showTitle = showPostTitle(post);

  /**
   * IN THE APP, A LONG-PRESS ON THE POST OPENS THE APP'S OWN MENU — the ⋮
   * menu's actions plus the quick reactions, drawn natively (`nativeMenu.ts`).
   * Kopiér link and Del left it for the row's Del button (OSO-927).
   * The same `can` flags gate both, and `editLoading` holds Redigér back in
   * both, as the ⋮ row's `disabled` does. Only
   * the post itself listens: the comments and the comment box below keep the
   * ordinary long-press, text selection included.
   */
  const pressRef = useRef<HTMLDivElement>(null);
  // A FINGER'S TAP OPENS THE POST, A HOLD COPIES ITS TEXT (Thea, 2026-11-24),
  // as in the app. On its own page a tap has nowhere to go.
  const touch = useTouchOpen({
    href: variant === "feed" && !pending ? postUrl : null,
    text: () => (post.bodyHtml ? plainTextOf(post.bodyHtml) : excerptText),
    copiedLabel: tc.copied,
    onOpen: carryToPost,
  });
  useNativeLongPress(
    pressRef,
    () => {
      const text =
        pressRef.current?.querySelector<HTMLElement>(".prose")?.innerText.trim() || excerptText;
      const actions: NativeMenuAction[] = [
        ...(text ? [{ key: "copyText", label: t.copyText, copy: text }] : []),
        ...(can.edit && !editLoading ? [{ key: "edit", label: tc.edit }] : []),
        ...(filable.length > 0 ? [{ key: "addToDocuments", label: td.addToDocumentsAction }] : []),
        ...(can.hide ? [{ key: "hide", label: tc.hide }] : []),
        ...(can.unhide ? [{ key: "unhide", label: t.showAgain }] : []),
        ...(can.pin ? [{ key: "pin", label: t.pin }] : []),
        ...(can.unpin ? [{ key: "unpin", label: t.unpin }] : []),
        ...(canShareInChat ? [{ key: "shareInChat", label: t.shareInChat }] : []),
        ...(report.offered && !flagDone ? [{ key: "flag", label: t.report }] : []),
        ...(can.delete ? [{ key: "delete", label: tc.delete, destructive: true }] : []),
      ];
      return {
        reactions:
          !pending && can.react
            ? { options: Object.values(REACTION_EMOJI), current: post.reactions.mine }
            : undefined,
        actions,
      };
    },
    ({ key, emoji }) => {
      if (key === "react" && emoji) handleReact(emoji);
      else if (key === "edit" && !editLoading) handleStartEdit();
      else if (key === "addToDocuments") setFilingOpen(true);
      else if (key === "hide") handleHide();
      else if (key === "unhide") handleUnhide();
      else if (key === "pin") void togglePin(true);
      else if (key === "unpin") void togglePin(false);
      else if (key === "shareInChat") void shareInChat();
      else if (key === "delete") handleDelete();
      else if (key === "flag") report.start();
    },
  );

  if (deleted) return null;

  /**
   * The group is a tab across the card's top (`GroupTab`), in a feed and on
   * the post's own page alike (OSO-774/OSO-1315): there it is the way to the
   * group (a step back when the group is the page behind), so the page has no
   * "‹ Haven" chip pointing the other way at the same place.
   */
  const groupTab = !!showGroup;

  // The height of the first line on the left, which the dots centre on.
  const dotsRowHeight = post.broadcast?.parent
      ? "h-[22px]"
      : post.isAnonymous
        ? "h-9"
        : "h-8";

  return (
    <OwnAnonymousPost.Provider value={ownAnonymousContext}>
    <div
      ref={cardRef}
      // A link to the post itself (its title, its time) opens it from the card too.
      // A plain click only: a new tab has its own memory and never takes it.
      onClickCapture={highlightUnread ? (e) => {
        if (opensElsewhere(e)) return;
        const href = (e.target as Element).closest?.("a")?.getAttribute("href");
        if (!href) return;
        try {
          if (new URL(href, location.href).pathname === new URL(postUrl, location.href).pathname) carryToPost();
        } catch {
          // A link in the post's own text that is no URL at all: not the post.
        }
      } : undefined}
      // A Nyt post (OSO-2326) is framed in violet, so the team's word stands
      // out from the members' posts around it.
      className={channel ? "group/row relative pl-11 hover:bg-muted transition-colors" : threadParent ? "relative pl-11" : news ? "bg-surface rounded-card border border-primary" : groupTab ? "bg-surface rounded-card border border-border max-sm:border-feed-edge" : "bg-surface rounded-card border border-border"}
      data-pending={pending || undefined}
      data-pending-reason={pending ? (blockedByFailure ? "failed" : "processing") : undefined}
    >
      {groupTab &&
        (news ? (
          // The blog is a Nyt post's home (OSO-2326), never its hidden group.
          <CardTab href={THETA_NEWS_PATH} name={tn.title} stepsBack={variant === "detail"} />
        ) : (
          <GroupTab group={post.group} stepsBack={variant === "detail"} />
        ))}
      {banner}
      {actionError && (
        <p className="px-gutter pt-3 text-xs text-destructive">{actionError}</p>
      )}
      {removeError && <p className="px-gutter pt-3 text-xs text-destructive">{removeError}</p>}
      {menuError && <p role="alert" className="px-gutter pt-3 text-xs text-destructive">{menuError}</p>}
      {/* Header + Content. In the app a long-press here is the native menu's,
          so the browser's own — selection, link preview, callout — is off.
          `touch-manipulation`: no double-tap zoom, so a tap answers at once.
          Fields inside get selection back: WebKit will not let you type
          into a field under a `user-select: none` parent. */}
      <div
        ref={pressRef}
        {...touch.bind}
        className={`px-gutter ${followOn ? "pt-1 pr-12" : "pt-4"} pb-3 ${GALLERY_BLEED} touch-manipulation native-menus:select-none native-menus:[-webkit-touch-callout:none] native-menus:[&_input]:select-text native-menus:[&_textarea]:select-text pointer-coarse:select-none pointer-coarse:[-webkit-touch-callout:none] pointer-coarse:[&_[contenteditable]]:select-text pointer-coarse:[&_input]:select-text pointer-coarse:[&_textarea]:select-text`}
      >
        {/* THE DOTS SIT IN THEIR OWN COLUMN, PINNED TO THE TOP, CENTRED ON
            THE FIRST LINE ON THE LEFT. They used to be the last item in the
            author row, so a broadcast chip above that row pushed them down.
            Here the column starts at the card's top padding and is exactly as
            tall as whatever comes first — the broadcast chip (22px), else the
            author row (the avatar's 32px, 36px anonymous) — so the dots'
            centre is that line's centre. See `dotsRowHeight`. The group is
            the tab above all this (`GroupTab`), never the first line. */}
        <div className="flex items-start gap-2">
        <div className="flex-1 min-w-0">
        {/* One heading per post that only a screen reader finds (OSO-1600):
            most posts have no title, so without it "next heading" skips them.
            It lands just above the name, and the counts follow the time. On
            the post's own page it is the page's h1, title included, and the
            visible title is no second heading (OSO-1339). */}
        {variant === "detail" ? (
          <h1 className="sr-only">{t.postByTitled(spokenAuthor, news ? news.headline : showTitle ? (post.title ?? null) : null)}</h1>
        ) : (
          <h2 className="sr-only">{t.postBy(spokenAuthor)}</h2>
        )}
        {post.broadcast?.parent && (
          <Link
            href={`/grupper/${post.broadcast.parent.slug}`}
            className="inline-flex items-center gap-1.5 self-start rounded-full bg-success-muted px-2 py-0.5 text-xs font-medium text-success-muted-foreground border border-havgroen-200 dark:border-havgroen-700 hover:bg-havgroen-100 dark:hover:bg-havgroen-900 dark:hover:text-havgroen-200 transition-colors mb-1"
            title={t.broadcastFrom(post.broadcast.parent.name)}
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="m3 11 18-5v12L3 14v-3z" />
              <path d="M11.6 16.8a3 3 0 1 1-5.8-1.6" />
            </svg>
            {t.fromGroup(post.broadcast.parent.name)}
          </Link>
        )}
        {/* A follow-on's gutter holds its time instead of an avatar, shown on
            hover; its menu floats at the row's top right (hence the wider
            right padding above; an edited or held post is never a
            follow-on, so no mark widens it), and its name stays for screen
            readers. */}
        {followOn && (
          <div className="absolute left-gutter top-3 w-9 text-center opacity-0 transition-opacity group-hover/row:opacity-100 group-focus-within/row:opacity-100">
            <ClockTime date={post.createdAt} />
          </div>
        )}
        <div className={followOn ? "absolute right-gutter top-1 flex items-center gap-2" : "flex items-center gap-2.5"}>
          {!followOn && (
          <>
          {/* In a channel the avatar hangs in the row's left gutter and
              everything else is indented beside it, as in Slack; `contents`
              leaves the card's header row exactly as it was. */}
          <div className={row ? "absolute left-gutter top-4" : "contents"}>
          {post.isAnonymous ? (
            <div className="shrink-0 w-9 h-9 rounded-full bg-muted flex items-center justify-center">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-muted-foreground">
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
            <ProfileHoverCard userId={post.author?.id ?? null} categoryId={groupId}>
              {authorHref ? (
                // A row's avatar is a mouse target only, as in Slack: the name
                // beside it is the same link, so keyboard and screen reader
                // meet the author once.
                <Link
                  href={authorHref}
                  className="shrink-0"
                  tabIndex={row ? -1 : undefined}
                  aria-hidden={row || undefined}
                >
                  <Avatar
                    url={post.author?.avatar.medium ?? null}
                    name={authorName}
                    size="sm"
                  />
                </Link>
              ) : (
                <span className="shrink-0">
                  <Avatar
                    url={post.author?.avatar.medium ?? null}
                    name={authorName}
                    size="sm"
                  />
                </span>
              )}
            </ProfileHoverCard>
          )}
          </div>
          </>
          )}
          {/* Wraps rather than pushing the time out of the card: at a larger
              text size (OSO-1243) the name, chips and time no longer fit
              one line on a phone. */}
          <div className="flex-1 min-w-0 flex flex-wrap items-center gap-x-2 gap-y-0.5">
            {followOn ? (
              <span className="sr-only">{authorName}</span>
            ) : (
            <>
            {isOwnAnon ? (
              <span className="font-semibold text-muted-foreground text-sm">
                {t.youAnonymous}
              </span>
            ) : isHiddenAnon ? (
              <span className="font-semibold text-muted-foreground text-sm">
                {t.anonymous}
              </span>
            ) : isRevealedAnon ? (
              <span className="font-semibold text-muted-foreground text-sm">
                {t.anonymous}
                <span className="ml-1 text-subtle-foreground font-normal" title={t.onlyVisibleToYou}>
                  ({authorName})
                </span>
              </span>
            ) : byApp ? (
              <span className="font-semibold text-foreground text-sm truncate py-1" title={t2.postedByApp(byApp.name)}>
                {authorName}
              </span>
            ) : (
              <ProfileHoverCard userId={post.author?.id ?? null} categoryId={groupId}>
                {authorHref ? (
                  <Link href={authorHref} className="font-semibold text-foreground text-sm hover:underline truncate py-1">
                    {authorName}
                  </Link>
                ) : (
                  <span className="font-semibold text-foreground text-sm truncate py-1">
                    {authorName}
                  </span>
                )}
              </ProfileHoverCard>
            )}
            {!isOwnAnon && !isHiddenAnon && !isRevealedAnon && !byApp && (
              <NameBadge nameVerified={post.author?.nameVerified} className="-ml-1" />
            )}
            {/* The team writes as itself (OSO-2326, D4): the badge says it is Theta speaking. */}
            {news && (
              <Badge tone="primary" title={tn.badgeHint} className="shrink-0">
                {tn.badge}
                <span className="sr-only">: {tn.badgeHint}</span>
              </Badge>
            )}
            {post.author?.isOrganisation && !byApp && <OrganisationBadge className="shrink-0" />}
            {post.author?.isBot && !byApp && (
              <>
                <BotBadge className="shrink-0" />
                <BotTranscriptButton postId={post.id} />
              </>
            )}
            {/* OSO-1460: the overgruppe chip shrinks and ellipses within
                its line, so at a larger text size it never runs past the time
                and under the menu. */}
            {post.authorAffiliation && (
              <AffiliationChip affiliation={post.authorAffiliation} inherited compact={row} className="min-w-0 max-w-full" />
            )}
            {/* The badge gives way (it truncates) on a narrow screen, so the
                "via" chip and the time beside it stay readable. */}
            <VerificationBadge badge={post.authorBadge} className="min-w-0 shrink overflow-hidden" />
            <ViaAppChip viaApp={post.viaApp} />
            </>
            )}
            {/* The time, the counts and "redigeret" are ONE line of text
                (OSO-1600): they move under the name together, the "·"s are
                plain characters with plain spaces — flex gaps around them took
                so much room that "redigeret" fell to a line of its own on a
                phone (Thea, 2026-11-24) — and a narrow line breaks only between
                the parts, never inside "3 kommentarer". On a phone it is a
                row of its own under the name, and runs on under the ⋮ — the
                dots stand on the name's row only — so the whole line fits.
                A follow-on row (channel) has no time or counts: only its
                "redigeret", in the top-right corner. */}
            {followOn ? (
              <EditedLabel at={post.editedAt} />
            ) : (
              <span
                className={cn(
                  "text-xs text-subtle-foreground",
                  showMenu ? "max-sm:shrink-0 max-sm:basis-[calc(100%+2rem)] max-sm:-mr-8" : "max-sm:basis-full",
                )}
              >
                {channel ? (
                  <ClockTime date={post.createdAt} />
                ) : (
                  // A Nyt post is dated by when it came out (OSO-2326), not when it was written.
                  <TimeAgo date={news?.published ? news.publishAt : post.createdAt} />
                )}
                <PostActivity comments={commentCount} reactions={reactionCount} />
                {/* OSO-592: what you are reading is not what was posted. After
                    the counts since OSO-1600, so who, when and how lively come
                    first. */}
                {post.editedAt && <span aria-hidden="true"> · </span>}
                <EditedLabel at={post.editedAt} />
              </span>
            )}
            {/* OSO-582: the card says it too now, and the feed does serve a
                held row — to its author and to a moderator of the group. */}
            {post.isHidden && <HiddenChip />}
            {/* OSO-2326: a scheduled Nyt post, which only site admins see. */}
            {news && !news.published && (
              <Badge tone="warning" className="shrink-0">
                {tn.scheduledFor(formatShortDateTime(news.publishAt, locale))}
              </Badge>
            )}
            {/* OSO-931: anybody with the link can read this one, though its
                group is private or Skjult — on every surface, since that is
                true wherever the card is drawn. */}
            {post.isPublic && (
              <span
                className="inline-flex items-center gap-1 text-xs text-muted-foreground shrink-0"
                title={t.publicBadgeHint}
              >
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <circle cx="12" cy="12" r="10" />
                  <path d="M2 12h20" />
                  <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
                </svg>
                {t.publicBadge}
                <span className="sr-only">: {t.publicBadgeHint}</span>
              </span>
            )}
            {/* OSO-876: the group page only — see `showPinned`. */}
            {showPinned && post.isPinned && (
              <span className="inline-flex items-center gap-1 text-xs text-muted-foreground shrink-0">
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M12 17v5" />
                  <path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z" />
                </svg>
                {t.pinned}
              </span>
            )}
            <RemoveContentDialog
              action={removal}
              kind="post"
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
        </div>
        </div>
        {showMenu && (
          <div className={`shrink-0 flex items-center ${dotsRowHeight}`}>
            <PostActionMenu
              authorName={spokenAuthor}
              open={showPostMenu}
              setOpen={setShowPostMenu}
              onOpenPost={variant === "detail" ? null : handleOpenPost}
              onMessageParticipants={canMessageParticipants ? handleMessageParticipants : null}
              onAddToDocuments={filable.length > 0 ? () => setFilingOpen(true) : null}
              canEdit={can.edit}
              onStartEdit={handleStartEdit}
              editLoading={editLoading}
              canHide={can.hide}
              onHide={handleHide}
              canUnhide={can.unhide}
              onUnhide={handleUnhide}
              canPin={can.pin}
              onPin={() => void togglePin(true)}
              canUnpin={can.unpin}
              onUnpin={() => void togglePin(false)}
              onShareInChat={canShareInChat ? () => void shareInChat() : null}
              canMakePublic={can.makePublic}
              onMakePublic={() => {
                setShowPostMenu(false);
                setConfirmingPublic(true);
              }}
              canMakePrivate={can.makePrivate}
              onMakePrivate={() => void togglePublic(false)}
              notificationsMuted={canMuteNotifications ? !!post.notificationsMuted : null}
              onToggleNotifications={toggleNotifications}
              canDelete={can.delete}
              onDelete={handleDelete}
              canFlag={report.offered}
              flagDone={flagDone}
              onFlag={report.start}
            />
          </div>
        )}
        </div>
        {news && (
          variant === "detail" ? (
            <p className={POST_TITLE_CLASS}>{news.headline}</p>
          ) : (
            <Link href={postUrl}>
              <h3 className={`${POST_TITLE_CLASS} hover:text-primary transition-colors`}>{news.headline}</h3>
            </Link>
          )
        )}
        {showTitle && (
          variant === "detail" ? (
            <p className={POST_TITLE_CLASS}>{post.title}</p>
          ) : (
            <Link href={postUrl}>
              <h3
                className={`${POST_TITLE_CLASS} hover:text-primary transition-colors`}
              >
                {post.title}
              </h3>
            </Link>
          )
        )}
        {!post.bodyHtml && excerptText && (
          <p className="text-muted-foreground text-content mt-2 leading-relaxed">
            {renderWithMentions(excerptText)}
          </p>
        )}
        {/* Body, link previews, YouTube, audio and the bounded image gallery */}
        <RichContent
          density="post"
          /* Folded in a feed, never on the post's own page (OSO-606) — you
             opened that page to read the whole thing. */
          collapsible={variant !== "detail"}
          html={post.bodyHtml}
          // OSO-568: the author closed this link's card in the composer, so it
          // is not re-derived here.
          dismissedLinkPreviewUrl={post.dismissedLinkPreviewUrl}
          images={media.map((a) => a.url)}
          videos={videos.map((a) => ({
            altText: a.altText,
            url: a.url,
            hlsUrl: a.hlsUrl,
            filename: a.filename,
            posterUrl: a.posterUrl,
            width: a.width,
            height: a.height,
            status: a.status,
            // Only the author can be looking at a failed row at all, and
            // `can.edit` is the server's own answer for whether they may issue
            // the edit that removes it (D11) — not a guess from `authorId`.
            //
            // AND WHAT THE ACTION IS depends on what would be left. Often a
            // post has a body and this is the edit — but a post may be only
            // its attachments (OSO-1189), so a video with no text is a COMMON
            // shape, as is a poll with a video and no text. Taking the failed
            // clip off either leaves the empty body + no attachments that
            // `PATCH /posts/{id}` refuses (`bodyEmpty` — a poll is not an
            // attachment). There the only way out is the delete, and the
            // button says so. Not an edge case: keep `emptiesTheRow`.
            onRemove: emptiesTheRow
              ? can.delete
                ? handleDelete
                : undefined
              : can.edit
                ? removeFailed
                : undefined,
            removeLabel: emptiesTheRow ? t.deletePost : t.removeVideo,
            removeBusy: removing,
          }))}
          /* `renditions` is NULL for anything that is not a raster image, so
             the grid falls back to the original rather than reading `.grid`
             off null. A video's cell is its poster, never the clip. */
          gridImages={media.map((a) =>
            a.kind === "video" ? { poster: a.posterUrl } : gridItem(a, a.renditions?.grid ?? a.url),
          )}
          gridAlts={media.map((a) => a.altText)}
          onImageClick={setLightboxIndex}
          categoryId={groupId}
          layout={row ? "chat" : "card"}
          className={cn(
            "text-gray-600 dark:text-gray-300 text-content mt-2 leading-relaxed prose max-w-none wrap-anywhere",
            MENTION_PILL,
            "[&_a]:text-primary",
          )}
        />
        {/* Audio and files come off `attachments`, not out of the body: the
            composer sends rows and writes no token for `RichContent`'s strip
            pass to find (§1.12), so an MP3 or a PDF was submitted and then
            drawn by nobody. `MessageBubble` has had this since DMs got it. */}
        <AttachedFiles attachments={post.attachments} gap={row ? "mt-3 max-w-xl" : "mt-3"} />
        {(filingOpen || filable.length > 0) && (
          <AddToDocuments
            files={filable}
            target={{ groupId, groupSlug }}
            open={filingOpen}
            onClose={() => setFilingOpen(false)}
            onFiled={(uploadId) => setFiled((ids) => [...ids, uploadId])}
          />
        )}
      </div>

      {/* Contracts §4.1: a connected app's card, right under the body —
          capped and at the left in a channel, like the polls below. */}
      {post.appCard && (
        <div className={row ? "mt-2 mb-3 max-w-xl px-gutter" : "mb-3 px-gutter"}>
          <AppCard card={post.appCard} postId={post.id} />
        </div>
      )}

      {/* Polls — capped and at the left in a channel, like the blocks above. */}
      {post.polls.length > 0 && (
        <div className={row ? "mt-2 max-w-xl" : "mt-2"}>
          {post.polls.map((poll) => (
            <PollDisplay key={poll.id} poll={poll} postId={post.id} groupId={groupId} />
          ))}
        </div>
      )}

      {/* The reaction pills, one per emoji (OSO-1242). Nothing has happened to a post nobody has
          seen — and the counts are the PUBLISHED ones for the author too, so
          drawing an empty row here would be a row that never fills.
          No comment-count link here any more (OSO-646 comment-view redesign,
          starting point): comments always render in full below, so a
          shortcut to "go see them on the post's own page" has nothing left
          to shortcut past. */}
      {!pending && !row && (
        <ReactionChips
          className="mx-gutter py-2.5 flex flex-wrap items-center gap-1"
          // At most four lines of pills, then "Vis flere" (Thea, 2026-11-24).
          rows={4}
          source={{ kind: "post", id: post.id }}
          groupId={groupId}
          counts={counts}
          onReact={handleReact}
          canReact={can.react}
          onBlocked={() => setShowJoinPrompt(true)}
        />
      )}
      {/* The lightbox, over the card, shows its own (one live region at a time). */}
      <Notice notice={lightboxIndex === null ? reactionNotice : null} />
      {lightboxIndex === null && namedReaction.dialog}
      {lightboxIndex === null && namedComment.dialog}
      <Notice notice={touch.notice} />

      {/* ONE LINE INSTEAD OF THE CONTROLS, while the post is held back (§5).
          React, comment and the thread are all things a reader would do, and
          there is no reader yet: this post is the author's alone until the
          worker settles it. Saying so is what stops it reading as a broken
          card — but only the encoding case may say "when the video is ready",
          because a failed transcode is never going to be ready and the post
          will sit here until the member removes the clip. */}
      {pending ? (
        <p
          className={`mx-gutter py-3 text-sm border-t border-border ${
            blockedByFailure ? "text-destructive" : "text-subtle-foreground"
          }`}
        >
          {!blockedByFailure
            ? t.pendingVideo
            : emptiesTheRow
              ? t.videoFailedNothingElse
              : t.videoFailedRemoveIt}
        </p>
      ) : row ? (
        <ChannelFooter
          postId={post.id}
          groupId={groupId}
          counts={counts}
          onReact={handleReact}
          canReact={can.react}
          canComment={can.comment}
          onBlocked={() => setShowJoinPrompt(true)}
          replyCount={replyCount}
          repliers={repliersOf(displayComments)}
          lastReplyAt={post.bumpedAt}
          onOpenThread={onOpenThread}
        />
      ) : (
      <PostActionRow
        groupId={groupId}
        mine={mine}
        onReact={handleReact}
        share={{ path: postSharePath(post), groupSlug, isPublic: news ? news.published : post.isPublic }}
        onComment={() => {
          if (countOnly) {
            router.push(postUrl);
            return;
          }
          enterThread(post.id);
          mentionRef.current?.focus();
        }}
        canReact={can.react}
        canComment={can.comment}
        onBlocked={() => setShowJoinPrompt(true)}
      />
      )}

      {/* Comments */}
      <ConfirmDialog
        open={confirmingPublic}
        title={t.confirmPublicTitle}
        description={t.confirmPublicBody}
        confirmLabel={t.makePublic}
        variant="primary"
        pending={publicPending}
        onConfirm={() => void togglePublic(true)}
        onCancel={() => setConfirmingPublic(false)}
      />
      {report.dialog}

      {/* OSO-931: a public post's thread is members-only — the way in, not
          an empty list. */}
      {!pending && !channel && commentsLocked && (
        <PostJoinPrompt
          groupSlug={groupSlug}
          canReact={can.react}
          canComment={can.comment}
          heading={t.joinToReadComments}
        />
      )}
      {!pending && !channel && !threadShut && commentsLoading && unindent(
        <CommentsLoading />
      )}
      {!pending && countOnly && replyCount > 0 && (
        <Link href={postUrl} className="block mx-gutter border-t border-border py-3 text-sm text-muted-foreground hover:underline">
          {t.comments(replyCount)}
        </Link>
      )}
      {/* Only once the page's own read has landed: the cache may hold a feed
          card's preview, and the whole thread arriving on top of it is not news. */}
      {variant === "detail" && (
        <NewCommentsAnnouncer comments={threadFetched && isThreadComplete(post.id) ? thread : undefined} currentUserId={currentUser?.id ?? null} />
      )}
      {!pending && !channel && !threadShut && !commentsLoading && !countOnly && replyCount > 0 && (
        // The comments' own heading, for a screen reader's "next heading"
        // (OSO-1339): one level under the post's.
        variant === "detail" ? (
          <h2 className="sr-only">{tComments.commentsHeading(replyCount)}</h2>
        ) : (
          <h3 className="sr-only">{tComments.commentsHeading(replyCount)}</h3>
        )
      )}
      {!pending && !channel && !threadShut && !commentsLoading && !countOnly && unindent(
      <CommentThread
        comments={displayComments}
        postId={post.id}
        groupId={groupId}
        groupSlug={groupSlug}
        currentUserId={currentUser?.id ?? null}
        unreadIds={showUnread ? unreadIds : undefined}
        totalTopLevelCount={post.topLevelCommentCount}
        postPage={variant === "detail"}
        row={threadParent}
        postHref={variant === "feed" ? postUrl : null}
      />
      )}

      {/* The card for a refused react or comment — not always a membership one */}
      {/* A groupless event's discussion (OSO-1643) has no group to join (its
          host is hidden): what was refused, said plainly, and nothing read. */}
      {showJoinPrompt &&
        (inGrouplessDiscussion ? (
          grouplessRefusal && (
          <div className="mx-gutter mb-3 flex items-start gap-2 rounded-xl border border-border bg-surface-2 px-3 py-2 text-sm text-muted-foreground">
            <p className="min-w-0 flex-1">{grouplessRefusal}.</p>
            <button
              type="button"
              onClick={() => setShowJoinPrompt(false)}
              aria-label={tc.close}
              className="shrink-0 rounded-control text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" />
              </svg>
            </button>
          </div>
          )
        ) : (
          <PostJoinPrompt
            groupSlug={groupSlug}
            canReact={can.react}
            canComment={can.comment}
            onClose={() => setShowJoinPrompt(false)}
          />
        ))}

      {/* Comment input. Gated on `can.comment` FIRST (OSO-675): `can` is
          viewer-scoped and arrives WITH the post — in the server-rendered
          HTML (OSO-673) — while `currentUser` waits on the browser's first
          `GET /me`. Until that answers (and through it erroring or being
          paused offline), the form's own frame holds its place with inert
          pills — the pill copies the real input's padding and type metrics,
          so the two heights cannot drift apart — and the card neither grows
          nor shrinks under the reader at hydration. `can.comment` implies a
          signed-in member, so the placeholder resolves into the form; a
          signed-out viewer has `can.comment: false` and never sees either. */}
      {/* OSO-2326 (D5): the author closed a Nyt post's comments; what is there stays readable. */}
      {!pending && !channel && news?.commentsClosed && (
        <p className="mx-gutter border-t border-border py-3 text-sm text-muted-foreground">{tn.commentsClosed}</p>
      )}
      {/* Closed with nothing in it: nothing to sign in for. */}
      {!pending && !channel && newsSignedOut && !(news.commentsClosed && replyCount === 0) && <SignInToComment readOnly={news.commentsClosed} />}
      {!pending && !channel && !countOnly && can.comment && !currentUser && dock(
        <CommentFormPlaceholder className={threadParent ? "border-t-0" : undefined} />
      )}
      {!pending && !channel && !countOnly && currentUser && can.comment && dock(
        <PostCommentForm
          mentionRef={mentionRef}
          currentUser={currentUser}
          commentAnonymous={commentAnonymous && anonymousAllowed}
          setCommentAnonymous={setCommentAnonymous}
          commentText={commentText}
          setCommentText={writeComment}
          groupId={groupId}
          groupSlug={groupSlug}
          submitComment={sendComment}
          commentFiles={commentFiles}
          canAttach={commentAttachments}
          isSubmitting={submitCommentMutation.isPending}
          canSubmitComment={canSubmitComment}
          anonymousAllowed={anonymousAllowed}
          placeholder={threadParent ? tch.replyPlaceholder : undefined}
          className={threadParent ? "border-t-0" : undefined}
          error={
            submitCommentMutation.isError
              ? ownAnonymous && anonymousRefused(submitCommentMutation.error)
                ? null // said by the box's own line (`NamedCommentLine`)
                : errorText(submitCommentMutation.error, t.commentSendFailed)
              : null
          }
        />
      )}
      {/* Edit modal — text plus add/remove/reorder of the post's images */}
      {isEditing && (
        <PostEditor
          postId={post.id}
          initialText={editText}
          initialBodyHtml={editBodyHtml}
          initialAttachments={editAttachments}
          hidden={post.isHidden}
          groupId={groupId}
          groupSlug={groupSlug}
          onClose={() => setIsEditing(false)}
          onSaved={handleSavedEdit}
        />
      )}
      {/* Image lightbox */}
      {lightboxIndex !== null && media.length > 0 && (
        <ImageLightbox
          items={media}
          initialIndex={lightboxIndex}
          post={post}
          onClose={() => setLightboxIndex(null)}
          mine={mine}
          reactionCounts={counts}
          onReact={handleReact}
          reactionNotice={reactionNotice}
          cardDialogs={<>{namedReaction.dialog}{namedComment.dialog}</>}
          comments={displayComments}
          replyCount={replyCount}
          currentUser={currentUser ?? null}
          commentsHref={countOnly ? postUrl : undefined}
          // The card's highlights, from the Forside; a post page lights its own.
          unreadIds={highlightUnread && showUnread ? unreadIds : undefined}
          commentText={commentText}
          // The lightbox composes into the same box, so typing in it is the
          // same participation.
          setCommentText={writeComment}
          onSubmitComment={sendComment}
          commentFiles={commentFiles}
          canAttach={commentAttachments}
          isSubmittingComment={submitCommentMutation.isPending}
          commentAnonymous={commentAnonymous && anonymousAllowed}
          setCommentAnonymous={setCommentAnonymous}
          canSubmitComment={canSubmitComment}
          anonymousAllowed={anonymousAllowed}
        />
      )}
    </div>
    </OwnAnonymousPost.Provider>
  );
}

/**
 * The counts after the time (OSO-1600): plain text in the time's own size and
 * grey, not a button — it is said, not pressed. A screen reader always hears
 * both, nought too; the eye gets "· 3 kommentarer" only when there are any,
 * and never the reactions, which stand as pills under the post.
 */
function PostActivity({ comments, reactions }: { comments: number; reactions: number }) {
  const locale = useLocale();
  return (
    <>
      <span className={cn(comments === 0 && "sr-only")}>
        <span aria-hidden="true"> · </span>
        <span className="whitespace-nowrap">{commentCountLabel(comments, locale)}</span>
      </span>
      <span className="sr-only">
        {", "}
        <span>{reactionCountLabel(reactions, locale)}</span>
      </span>
    </>
  );
}
