/**
 * THE NATIVE POST CARD — the web's components/PostCard.tsx, drawn natively
 * (spec: theta-internal/plans/superpowers/specs/2026-09-24-native-feed.md §1 "PostCard").
 *
 * Public API — what a screen passes:
 *
 *   post              PostCard | EventPostCard | Post (+ bodyBlocks once OSO-777 lands)
 *   variant           "feed" (default) — body folds at 800 chars, a tap on it opens
 *                     the post, long-press copies it, comment preview under the card
 *                     (a comment's long-press: its menu, as on the post screen);
 *                     "detail" — the post screen: selectable text, no fold, no preview.
 *   showGroup         the group tab across the card's top (the home feed).
 *   highlightUnread   the home feed only: a card with new comments shows only those,
 *                     tinted, and the card marks itself read after ~1 s on screen.
 *   baselineReady     whether the card's data may set the unread baseline. The home feed
 *                     passes "this row's page came from a network read since the screen
 *                     mounted" (its `fetchedAt`): a persisted or cached page is not — its
 *                     `viewerLastSeenAt` predates the last visit's marks. The baseline is
 *                     taken while the card is `active` and ready; dwell marking waits for
 *                     it. Default true; always true in fixture mode.
 *   memory            a list that remounts its cards (the feed keys them per post: FlashList
 *                     recycles cells) passes one Map per screen, so the frozen unread
 *                     baseline, "Vis mere" and what the comments' "+" buttons revealed
 *                     outlive a card's mount. The feed clears it for
 *                     a fresh visit (refresh, the "nye opslag" pill) and clears one post's
 *                     `frozen` when it opens the post. The post screen patches the post's
 *                     read state into every cached copy (and marks it at once), so the
 *                     card's next baseline — taken when it is on screen again — is read.
 *   showPinned        "Fastgjort" on a pinned post (the group page only).
 *   active            the list's "this card is on screen" (onViewableItemsChanged):
 *                     video/YouTube/audio pause when it goes false, dwell marking needs it.
 *
 *   onOpenPost(post, { focusComposer?, commentId? })  the title, the body, a comment
 *                     (commentId), "Kommenter"/"Svar" (focusComposer).
 *                     On the post screen ("detail") only "Kommenter" calls it: focus the box.
 *   onOpenGroup(group)       the group tab, the broadcast chip, an affiliation chip.
 *   onOpenProfile(userId)    an author, an @mention (the web profile page).
 *   onOpenPath(path)         an own-origin link in a body or a link card ("/grupper/…").
 *   onOpenWeb(path)          the bot transcript: push the WEB post page, not the native one.
 *   onEdit(post)             "…" → Redigér (the post composer).
 *   onRemoved?(post)         after a delete or hide: the card has already gone, and the post is
 *                     already out of every cached list (see `dropPostEverywhere` in hooks.ts
 *                     for the cache convention the screens must follow); a screen that holds
 *                     rows outside the query cache drops it here.
 *
 * Everything else the card does itself over `ApiContext`: reactions (optimistic,
 * spliced into every cached copy of the post), polls, "who reacted", the "…"
 * sheet (edit, hide/unhide, pin, report, delete), the Del sheet (copy link, the OS share
 * sheet — OSO-927), link previews, read marks.
 */
import { reportable } from "../report/routes";
import { grouplessEventOf } from "../events/discussion";
import { useSingleTap } from "../ui/useDoubleTap";
import { gateBlocks } from "../verification/gate";
import * as Clipboard from "expo-clipboard";
import * as Haptics from "../ui/haptics";
import { Fragment, useContext, useEffect, useRef, useState } from "react";
import { Alert, PixelRatio, Platform, Pressable, Share, StyleSheet, View } from "react-native";
import { useQueryClient, type Query } from "@tanstack/react-query";

import { showPostTitle } from "../../../next-app/lib/postTitle";
import { NOTICE_MS } from "../../../next-app/lib/notice";
import { FIXTURES, THETA_URL } from "../config";
import { separatorLabel, timeAgo } from "../dm/format";
import { conversationsKey, useApi } from "../dm/hooks";
import { groupKey } from "../group/hooks";
import { ReactionSheet } from "../dm/ReactionSheet";
import { useTheme, type Theme } from "../ui/theme";
import { useLook } from "../settings/appearance";
import { HiddenHeading, Text } from "../ui/Text";
import { ApiError } from "../dm/transport";
import { sayOnIos } from "../ui/LiveText";
import { useConfirm } from "../ui/confirm";
import { KeptShown } from "../ui/KeptPages";
import { CommentIcon, Ionicons, ShareIcon, SmilePlusIcon } from "../ui/icons";
import { openComposer } from "../compose/openComposer";
import { useCommentMenu } from "../comments/CommentMenu";
import { GAP_MIDDLE, GapButton } from "../comments/GapButton";
import { Threaded, threadLine } from "../comments/ThreadLine";
import { serverMessage, useComments } from "../comments/hooks";
import { threadRows, useOwnComments } from "../comments/visibility";
import { AppCard } from "./AppCard";
import { EventFeedCard } from "./EventFeedCard";
import { useReturnFocus } from "../ui/useReturnFocus";
import { AuthorAvatar, AuthorLine, authorLabel, HiddenChip } from "./Author";
import { BlockBody, blockImages, bodyLinks, plainText, previewLink, withoutTrailingLink, youtubeId } from "./blocks";
import { CommentRow } from "./CommentRow";
import { Fold } from "./Fold";
import { bookmarksKey, cancelFetchesHolding, dropPostEverywhere, LIKE, markSeen, newestStamp, patchPostEverywhere, readAgain, useReaction, useSelfId } from "./hooks";
import { isUnreadComment } from "../../../next-app/lib/unreadBaseline";
import { isOwnAnonymousPost } from "../../../next-app/lib/ownAnonymousPost";
import { LinkPreviewCard, useCardShown } from "./LinkPreviewCard";
import { filableFiles, useAddToDocuments } from "./AddToDocuments";
import { Attachments, CHROME_SCALE, splitMedia, YouTubeList } from "./Media";
import { GroupTab } from "./GroupTab";
import { CARD_INSET, GUTTER } from "../ui/layout";
import { PollCard } from "./PollCard";
import { ActionsSheet, GroupPickSheet, menuItems, ModerationSheet, ShareSheet, type MenuKey, type Moderation } from "./PostMenu";
import { useOpenReport } from "../report/openReport";
import { LikeButton, ReactionChips, type LikeButtonHandle } from "./Reactions";
import type { CardComment, CardPost, GroupSummary } from "./types";
import { useLocale, useT } from "../i18n";
import { commentCountLabel, reactionCountLabel } from "../../../next-app/lib/counts";
import { topLevelCommentCount } from "../../../next-app/lib/thread";
import m from "../i18n/messages/post";
import common from "../i18n/messages/common";
import events from "../i18n/messages/events";
import bookmarkMessages from "../i18n/messages/bookmarks";
import { SYSTEM_SAYS_COPIED, useToast } from "../ui/Toast";
import { useContentWidth } from "../shell/sides";

type CardMemo = { frozen?: { since: string | null; count: number }; expanded?: boolean; revealed?: ReadonlySet<number>; thread?: boolean };
/** Per-post UI state a list keeps across its cards' mounts, by post id (the `memory` prop). */
export type CardMemory = Map<number, CardMemo>;

/** `focusComposer: "edit"` with a `commentId`: that comment, open in the post's comment box (OSO-1134). */
export type OpenPostOptions = { focusComposer?: boolean | "edit"; commentId?: number };

export type PostCardProps = {
  post: CardPost;
  variant?: "feed" | "detail";
  showGroup?: boolean;
  highlightUnread?: boolean;
  showPinned?: boolean;
  active?: boolean;
  baselineReady?: boolean;
  memory?: CardMemory;
  onOpenPost: (post: CardPost, options?: OpenPostOptions) => void;
  onOpenGroup: (group: GroupSummary) => void;
  onOpenProfile: (userId: number) => void;
  onOpenPath: (path: string) => void;
  onOpenWeb: (path: string) => void;
  onEdit: (post: CardPost) => void;
  onRemoved?: (post: CardPost) => void;
};

const postPermalink = (post: Pick<CardPost, "id" | "permalink" | "group">) =>
  new URL(post.permalink || `/grupper/${post.group.slug}/opslag/${post.id}`, THETA_URL).toString();

/**
 * Copied and shared, the post's short address (OSO-883, as the web's): the web redirects it to where the post is.
 * An event discussion post keeps its event address — the short route only knows group posts.
 * Also what a card in a group's chat copies (OSO-1610).
 */
export const postShareUrl = (post: Pick<CardPost, "id" | "permalink" | "group">) =>
  post.permalink?.startsWith("/begivenheder/") ? postPermalink(post) : `${THETA_URL}/opslag/${post.id}`;

/** How much body a feed card shows before "Vis mere" (the web's `foldFloorChars` / line-clamp-12). */
const FOLD_CHARS = 800;
const FOLD_LINES = 12;

/**
 * A post, or — when it is an event's card (OSO-1209, `post.event`) — the
 * event's card, which has none of a post's parts. Split before any hook, so
 * the feed, a group's Diskussion and the post screen all draw it.
 */
export function PostCard(props: PostCardProps) {
  const { post } = props;
  if (post.event) {
    return (
      <EventFeedCard
        post={post}
        event={post.event}
        showGroup={props.showGroup}
        onOpenPath={props.onOpenPath}
        onOpenProfile={props.onOpenProfile}
        onOpenGroup={props.onOpenGroup}
      />
    );
  }
  return <PostCardBody {...props} />;
}

function PostCardBody(props: PostCardProps) {
  const { variant = "feed", showGroup, highlightUnread, showPinned, active: listActive = true, baselineReady = true, memory, onEdit, onRemoved } = props;
  // A feed card is one screen-reader element: whatever it opens, closing that
  // puts VoiceOver back on this card, not at the top of the list (useReturnFocus).
  const back = useReturnFocus(`post:${props.post.id}`, variant === "feed");
  const onOpenPost: PostCardProps["onOpenPost"] = (p, o) => (back.leave(), props.onOpenPost(p, o));
  const onOpenGroup: PostCardProps["onOpenGroup"] = (g) => (back.leave(), props.onOpenGroup(g));
  const onOpenProfile: PostCardProps["onOpenProfile"] = (id) => (back.leave(), props.onOpenProfile(id));
  const onOpenPath: PostCardProps["onOpenPath"] = (path) => (back.leave(), props.onOpenPath(path));
  const onOpenWeb: PostCardProps["onOpenWeb"] = (url) => (back.leave(), props.onOpenWeb(url));
  // On a page KeptPages holds out of sight (the feed's Grupper behind Nyheder, a group's other tab) the
  // card is not on screen, whatever its list last said: that page is frozen, but its context still reaches here.
  const keptShown = useContext(KeptShown);
  const openReport = useOpenReport();
  const active = listActive && keptShown !== false;
  const t = useTheme();
  const look = useLook();
  const locale = useLocale();
  const tm = useT(m);
  const te = useT(events);
  const tc = useT(common);
  const tb = useT(bookmarkMessages);
  const api = useApi();
  const qc = useQueryClient();
  const selfId = useSelfId();
  const appToast = useToast();

  // An unhide answers the new `isHidden`/`can`; held until the screen's copy agrees.
  const [local, setLocal] = useState<{ base: CardPost; patch: Partial<CardPost> } | null>(null);
  const post = local && local.base === props.post ? { ...props.post, ...local.patch } : props.post;

  // OSO-1663: the author of an anonymous post is asked before a reaction names them.
  const ownAnonymousPostId = isOwnAnonymousPost(post) ? post.id : null;
  const { summary, toggle, like } = useReaction(post.id, post.reactions, ownAnonymousPostId);
  const [gone, setGone] = useState(false);
  const [menu, setMenu] = useState(false);
  const [sharing, setSharing] = useState(false);
  // The bar's width follows from the screen's and the card's fixed margins,
  // so it is right on the FIRST frame: measuring it (onLayout) drew icons and
  // then popped the words in on a wide screen, again on every recycled card.
  const screenW = useContentWidth();
  const barW = screenW - (variant === "detail" ? 0 : 2 * CARD_INSET) - 2 * GUTTER;
  // The labels' size as Text sets it: the phone's scale × Udseende's, within the chrome's cap.
  const labels = barW / 3 >= LABEL_MIN_THIRD * Math.min(PixelRatio.getFontScale() * look.scale, CHROME_SCALE);
  // `null` until first asked for: its sheet reads the reader's groups, which a card never shown it should not.
  const [pickingGroup, setPickingGroup] = useState<boolean | null>(null);
  const [moderation, setModeration] = useState<Exclude<Moderation, "flag"> | null>(null);
  const [flagged, setFlagged] = useState(false);
  /** The who-reacted sheet, open on one emoji's tab (a held pill) or on all. */
  const [who, setWho] = useState<{ emoji: string | null } | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // OSO-1255: "Tilføj til dokumenter" is a "…" row, for the files not in yet.
  const [filed, setFiled] = useState<number[]>([]);
  const filing = useAddToDocuments(post.group.slug, (id) => setFiled((ids) => [...ids, id]));
  const filable = post.can.addToDocuments ? filableFiles(post.attachments, [...filed, ...filing.pending]) : [];
  const { confirm } = useConfirm();
  // The unread baseline — the last visit's mark AND its count — is frozen for
  // the card's life (the web's useUnreadSnapshot), so marking it read does not
  // un-highlight or shrink what the reader is looking at; and it is taken only
  // from fresh data (`baselineReady`), never from a stale cached page.
  // A list that remounts its cards (the feed keys them per post) hands in
  // `memory`, so the baseline and the fold outlive the card's mount.
  const ready = baselineReady || FIXTURES;
  const remember = (patch: CardMemo) => memory?.set(post.id, { ...memory.get(post.id), ...patch });
  const freeze = () => {
    const f = { since: post.viewerLastSeenAt, count: post.unreadCommentCount };
    remember({ frozen: f });
    return f;
  };
  // With `memory` the list owns the baseline (it forgets it for a post it
  // opened); without, the card does, for its life. Taken on screen only: a
  // card redrawn while the reader is away (on that post) would otherwise take
  // it from the read state before the post screen's patch.
  const take = ready && active;
  const [ownFrozen, setOwnFrozen] = useState(() => (!memory && take ? freeze() : null));
  if (!memory && ownFrozen === null && take) setOwnFrozen(freeze());
  const frozen = memory ? (memory.get(post.id)?.frozen ?? (take ? freeze() : null)) : ownFrozen;
  const [expanded, setExpandedState] = useState(() => memory?.get(post.id)?.expanded ?? false);
  const setExpanded = (e: boolean) => {
    setExpandedState(e);
    remember({ expanded: e });
  };

  const feed = variant === "feed";
  // OSO-901, as the web: a pinned post heads its group's page on every visit, so
  // its card there shows only the comment count, which opens the post.
  const countOnly = feed && !!showPinned && post.isPinned;

  // --- the comments: the web's view (OSO-646, src/comments/visibility.ts) -----
  const own = useOwnComments();
  const [revealed, setRevealed] = useState<ReadonlySet<number>>(() => memory?.get(post.id)?.revealed ?? new Set());
  const [asked, setAsked] = useState(() => memory?.get(post.id)?.thread ?? false);
  const seed = post.comments ?? [];
  const sinceMs = frozen?.since ? Date.parse(frozen.since) : null;
  const isUnread = (c: CardComment) => !!highlightUnread && sinceMs !== null && isUnreadComment(c, selfId, sinceMs);
  const seedUnread = seed.filter(isUnread).length;
  // May grow (new comments while reading), never shrinks (our own dwell mark zeroes the live count).
  const unreadCount = highlightUnread && frozen ? Math.max(frozen.count, post.unreadCommentCount, seedUnread) : 0;
  const view = (rows: readonly CardComment[]) =>
    threadRows(rows, { unread: new Set(rows.filter(isUnread).map((c) => c.id)), revealed, totalTopLevel: post.topLevelCommentCount }, own);
  const seedRows = feed ? view(seed) : [];
  // The preview is built to cover the default view; the whole thread is read
  // (once, not polled) only when it cannot: a "+" was tapped, more is new than
  // the preview carries, or a button's number is not knowable from it.
  const needThread = feed && !countOnly && (asked || unreadCount > seedUnread || seedRows.some((r) => r.kind === "gap" && r.count === null));
  const thread = useComments(post.id, false, { enabled: needThread, staleTime: 60_000 });
  // A comment written on the post screen is in the cached thread, not in this preview.
  // A feed card only: on the post screen that thread is drawn below this card (OSO-911).
  const wroteHere = feed && !!thread.data?.some((c) => own.has(c.id) && !seed.some((s) => s.id === c.id));
  const cardComments = (needThread || wroteHere) && thread.data ? thread.data : seed;
  const commentRows = cardComments === seed ? seedRows : view(cardComments);
  // OSO-1411, as the web's CommentThread: a card showing new comments says
  // "N nye" over the first comment that is new or holds a new reply (when
  // something comes before it), and its leading fold reads "Vis N tidligere
  // kommentarer". The line stays put when the earlier ones unfold above it.
  const newInRows = commentRows.filter((r) => r.kind === "comment" && isUnread(r.comment)).length;
  let newLineAt = -1;
  if (newInRows > 0) {
    let branchStart = -1;
    for (let i = 0; i < commentRows.length && newLineAt < 0; i++) {
      const r = commentRows[i]!;
      if (r.kind !== "comment") continue;
      if (!r.reply) branchStart = i;
      if (isUnread(r.comment)) newLineAt = branchStart;
    }
  }
  // OSO-1134: a preview comment's long-press is the post screen's menu, here; Redigér opens the post with it in the box.
  // A tap on the post opens it; a double tap does nothing (Thea, 2026-11-24).
  const tap = useSingleTap();
  const commentMenu = useCommentMenu({ postId: post.id, group: post.group, onEdit: (c) => onOpenPost(post, { focusComposer: "edit", commentId: c.id }) });
  const reveal = (ids: number[]) => {
    const next = new Set([...revealed, ...ids]);
    setRevealed(next);
    setAsked(true);
    remember({ revealed: next, thread: true });
  };

  const pending = post.publishedAt === null;
  const failed = pending && post.attachments.some((a) => a.status === "failed");
  // Reagér's bar, for the "Reagér" in the post's menu to open.
  const likeButton = useRef<LikeButtonHandle>(null);
  const label = authorLabel(post, selfId, locale);
  const text = Array.isArray(post.bodyBlocks) ? plainText(post.bodyBlocks) : post.excerpt.trim();
  // Blocks with no text can still draw (a picture, a rule); an empty paragraph cannot.
  const hasBody = !!text.trim() || blockImages(post.bodyBlocks) > 0 || !!post.bodyBlocks?.some((b) => b.type === "rule");
  const permalink = postPermalink(post);
  const eventPost = !!post.permalink?.startsWith("/begivenheder/");
  // A groupless event's post (OSO-1643): its group is hidden, never asked for.
  const groupless = grouplessEventOf(post) !== null;
  const shareUrl = postShareUrl(post);
  // As the web: the YouTube links become a player (and rows, OSO-1520); the card is for the first OTHER link.
  const links = bodyLinks(post);
  const youtubeIds = [...new Set(links.map(youtubeId).filter((id): id is string => !!id))];
  const preview = previewLink(links, post.dismissedLinkPreviewUrl);
  const hideLink = useCardShown(preview) ? preview : null;
  // A body that was only the link draws nothing above its card (the web's `HidingBody`).
  const onlyTheLink = !!hideLink && Array.isArray(post.bodyBlocks) && withoutTrailingLink(post.bodyBlocks, hideLink).length === 0;
  const foldable = feed && text.length > FOLD_CHARS;
  const replyCount = post.replyCount;
  const hasReactions = summary.counts.some((c) => c.count > 0);
  /**
   * THE TOP LINE'S COUNTS (OSO-1600, Hans: a screen reader reaches the
   * comments only after the whole post). Comments on the post itself, not
   * replies or deleted ones (the web's `topLevelCommentCount`, on the rows
   * this card holds); nought is said too. The web's words and thousands separator.
   * Said, not all shown: the line draws the comments only when there are any,
   * and never the reactions, which stand as pills under the post.
   */
  const commentCount = topLevelCommentCount(post.id, post.topLevelCommentCount, cardComments);
  const activity = [
    commentCountLabel(commentCount, locale),
    reactionCountLabel(summary.counts.reduce((n, c) => n + c.count, 0), locale),
  ];
  // The card's last block is a picture, a video or a YouTube player, full width: no poll or file chip after it.
  // What `Attachments` actually draws (`splitMedia`), not the raw kinds: a picture still processing draws nothing.
  const drawn = splitMedia(post.attachments);
  const mediaLast =
    post.polls.length === 0 &&
    drawn.files.length === 0 &&
    // Several YouTube links end in their rows (OSO-1520), which keep the bar's line.
    (youtubeIds.length === 1 || drawn.grid.length + drawn.videos.length > 0);

  // Dwell marking (OSO-622), home feed only: a second on screen is a read.
  useEffect(() => {
    if (!highlightUnread || !active || pending || !frozen) return;
    const timer = setTimeout(() => markSeen(api, qc, props.post.id, newestStamp(props.post)), 1000);
    return () => clearTimeout(timer);
  }, [highlightUnread, active, pending, frozen, api, qc, props.post]);

  useEffect(() => () => {
    if (toastTimer.current) clearTimeout(toastTimer.current);
  }, []);

  if (gone) return null;

  const say = (message: string) => {
    setToast(message);
    // The toast's live region is Android's alone. Said at each press, so a
    // second "Kopieret" while the first still shows is said too.
    sayOnIos(message);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), NOTICE_MS);
  };

  const copyBody = () => {
    if (!text) return;
    Clipboard.setStringAsync(text).catch(() => {});
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    if (!SYSTEM_SAYS_COPIED) say(tm.textCopied);
  };

  const pick = (key: MenuKey) => {
    setMenu(false);
    switch (key) {
      case "participants":
        // Ny besked picks them, and puts the post's link in the next composer's draft.
        return onOpenPath(`/beskeder/ny?opslag=${post.id}`);
      case "mute":
      case "unmute": {
        // OSO-1640: flipped once the server has it, as a pin.
        const muted = key === "mute";
        return void api
          .mutePost(post.id, muted)
          .then(() => {
            const patch = { notificationsMuted: muted };
            setLocal({ base: props.post, patch });
            patchPostEverywhere(qc, post.id, patch);
          })
          .catch(() => say(te.muteFailed));
      }
      case "bookmark":
      case "unbookmark": {
        // Gemte opslag: flipped at once on every copy (the list drops an unsaved one), put back if
        // the server did not take it. The app's toast, not the card's: unsaved on the list, the card goes.
        // A read under way of a list holding the post (or of the list itself) would bring the old flag
        // back over the flip: called off, as a reaction's are, and read again once the answer is in.
        const on = key === "bookmark";
        const flip = (isBookmarked: boolean) => {
          setLocal({ base: props.post, patch: { isBookmarked } });
          patchPostEverywhere(qc, post.id, { isBookmarked });
        };
        const stopped = new Set<Query>();
        void cancelFetchesHolding(qc, post.id, stopped, bookmarksKey);
        flip(on);
        appToast(on ? tb.saved : tb.removed);
        return void api
          .setBookmarked(post.id, on)
          .then(async () => {
            await cancelFetchesHolding(qc, post.id, stopped, bookmarksKey);
            // A save puts a post in the list that may not be in it yet; an unsave's row is already filtered out.
            if (on) void qc.invalidateQueries({ queryKey: bookmarksKey });
          })
          .catch(() => {
            flip(!on);
            appToast(on ? tb.failed : tb.removeFailed);
          })
          .finally(() => readAgain(qc, stopped));
      }
      case "edit":
        return onEdit(post);
      case "addToDocuments":
        return filing.start(filable);
      case "unhide":
        return void api
          .unhidePost(post.id)
          .then(({ data }) => {
            const patch = { isHidden: data.isHidden, can: data.can };
            setLocal({ base: props.post, patch });
            patchPostEverywhere(qc, post.id, patch);
            // Off the moderation screen's Skjult tab (`adminKey`), in every group that lists it.
            qc.invalidateQueries({ queryKey: ["admin"] });
          })
          .catch(() => say(tm.unhideFailed));
      case "pin":
      case "unpin":
        // OSO-876. The row is patched in place so the menu flips at once; the
        // group's listing is the server's order, so it is re-read rather than
        // re-sorted here.
        return void (key === "pin" ? api.pinPost(post.id) : api.unpinPost(post.id))
          .then(({ data }) => {
            const patch = { isPinned: data.isPinned, can: data.can };
            setLocal({ base: props.post, patch });
            patchPostEverywhere(qc, post.id, patch);
            qc.invalidateQueries({ queryKey: [...groupKey(post.group.slug), "posts"] });
            // OSO-882, as on the web: a feed row away from the group page
            // (`showPinned`) shows no pin, so go to the group's listing, where
            // it does.
            if (variant === "feed" && !showPinned) onOpenGroup(post.group);
          })
          .catch(() => say(key === "pin" ? tm.pinFailed : tm.unpinFailed));
      case "shareInChat":
        // OSO-1634, as the web: the card in the group's chat, and the row
        // gone from the menu.
        return void api
          .sharePostInChat(post.id)
          .then(({ data }) => {
            const patch = { can: data.can };
            setLocal({ base: props.post, patch });
            patchPostEverywhere(qc, post.id, patch);
            // The chat moved too: the inbox's order and line, and its thread.
            void qc.invalidateQueries({ queryKey: conversationsKey });
            say(tm.sharedInChat);
          })
          .catch((err) => {
            // 409 (shared by somebody first, or held) or 403 (no seat, or
            // suspended): retrying cannot help, so the row goes from every
            // copy of the post, and the server says why.
            if (err instanceof ApiError && (err.status === 409 || err.status === 403)) {
              const patch = { can: { ...post.can, shareInChat: false } };
              setLocal({ base: props.post, patch });
              patchPostEverywhere(qc, post.id, patch);
              say(serverMessage(err, tm.alreadyInChat));
            } else say(tm.shareInChatFailed);
          });
      case "makePublic":
      case "makePrivate": {
        // OSO-931, as the web: patched in place like a pin; going public asks
        // first, because names, pictures and mentions become visible to all.
        const makePublic = key === "makePublic";
        const write = () =>
          void api
            .setPostPublic(post.id, makePublic)
            .then(({ data }) => {
              const patch = { isPublic: data.isPublic, can: data.can };
              setLocal({ base: props.post, patch });
              patchPostEverywhere(qc, post.id, patch);
            })
            .catch(() => say(makePublic ? tm.makePublicFailed : tm.makePrivateFailed));
        if (!makePublic) return write();
        return confirm(tm.confirmPublicTitle, tm.confirmPublicBody, tm.menu("makePublic"), write);
      }
      case "flag":
        // Its own page, over this one: the card says "Anmeldt ✓" once it is sent.
        // The group only for its rules, which only its route uses: a groupless event's post (OSO-1643)
        // goes to Theta alone (`can.flag` false), and its group is hidden.
        return openReport({ kind: "post", id: post.id, groupId: post.can.flag ? post.group.id : undefined }, () => {
          setFlagged(true);
          say(tm.reported);
        });
      default:
        return setModeration(key);
    }
  };

  const copyLink = () => {
    setSharing(false);
    Clipboard.setStringAsync(shareUrl).catch(() => {});
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    if (!SYSTEM_SAYS_COPIED) say(tm.copied);
  };
  const shareOut = () => {
    setSharing(false);
    Share.share(Platform.OS === "ios" ? { url: shareUrl } : { message: shareUrl }).catch(() => {});
  };
  // Del → the group picker → that group's composer; the drawer brings the picker up once Del is down.
  const shareToGroup = () => {
    setSharing(false);
    // Read-only until verified (OSO-1577): sharing into a group is a post.
    if (gateBlocks()) return;
    setPickingGroup(true);
  };
  const pickGroup = (slug: string) => {
    setPickingGroup(false);
    openComposer({ mode: "create", slug, text: shareUrl });
  };
  // Ny besked with the link in its message and nobody picked yet: the reader chooses who, and lands in that chat.
  // A post only members may read is offered to its group's members alone (the web's rule too).
  const sendAsMessage = (membersOnly: boolean) => {
    setSharing(false);
    const within = membersOnly ? `&blandt=${encodeURIComponent(post.group.slug)}` : "";
    onOpenPath(`/beskeder/ny?link=${encodeURIComponent(shareUrl)}${within}`);
  };

  const removedBy = () => {
    setGone(true);
    // A list that scrolls this row out and back remounts it from its cached page.
    dropPostEverywhere(qc, post.id);
    onRemoved?.(post);
  };

  const blocked = (what: "react" | "comment") =>
    Alert.alert(what === "react" ? tm.cannotReact : tm.cannotComment);

  // The group tab is a feed card's top edge; the post screen has no card to head.
  const groupTab = showGroup && variant !== "detail";
  // Read anew when a report went through (`flagged` is set then): one filed leaves the other route on offer.
  const canReport = reportable(post.id, post.can);
  const items = menuItems(post, canReport, selfId, filable.length > 0);
  const hasMenu = items.length > 0 || flagged;
  const images = post.attachments.filter((a) => a.kind === "image" && a.status === "ready").length + blockImages(post.bodyBlocks);
  const a11yLabel = [
    showGroup ? post.group.name : null,
    `${label.name}${label.revealed ? ` (${label.revealed})` : ""}, ${separatorLabel(post.createdAt, locale)}`,
    activity.join(", "),
    post.isHidden ? tm.hidden : null,
    showPostTitle(post) ? post.title : null,
    text.length > 600 ? `${text.slice(0, 600)}…` : text,
    images ? tm.images(images) : null,
    post.attachments.some((a) => a.kind === "video") ? tm.video : null,
    // A file- or sound-only post (OSO-1189) still says what it carries.
    post.attachments.some((a) => a.kind === "audio") ? tm.audio : null,
    post.attachments.some((a) => a.kind === "file") ? tm.file : null,
    post.polls.length ? tm.poll : null,
  ]
    .filter(Boolean)
    .join(". ");

  // Feed: ONE VoiceOver element per card, its verbs as actions (spec §1 "Other").
  const a11y = feed
    ? {
        accessible: true,
        // A heading, so "next heading" goes card to card (OSO-1600): most
        // posts have no title, and the card's label opens with who, when and
        // how lively — the web's hidden "Opslag af …" heading, in one.
        accessibilityRole: "header" as const,
        accessibilityLabel: a11yLabel,
        accessibilityHint: tm.opensPost,
        // VoiceOver's double-tap presses the card: iOS hands it to `onAccessibilityTap`
        // alone. Without it, iOS tapped the card's middle instead, so whatever lay
        // there (a picture, a poll answer, a reaction, empty space) took the press,
        // and the post opened only sometimes. Android's TalkBack sends "activate";
        // on iOS that would only be an extra, unnamed entry among the actions.
        onAccessibilityTap: () => onOpenPost(post),
        accessibilityActions: [
          ...(Platform.OS === "android" ? [{ name: "activate" }] : []),
          ...(!pending && post.can.react ? [{ name: "like", label: summary.counts.some((c) => c.emoji === LIKE && c.mine) ? tm.removeReaction : tc.likeIt }] : []),
          ...(!pending && post.can.react ? [{ name: "react", label: tm.react }] : []),
          ...(!pending && post.can.comment ? [{ name: "comment", label: tm.comment }] : []),
          ...(!pending ? [{ name: "share", label: tm.sharePost }] : []),
          ...(hasReactions ? [{ name: "who", label: tm.seeWhoReacted }] : []),
          ...(showGroup ? [{ name: "group", label: tm.openGroup(post.group.name) }] : []),
          ...(items.length ? [{ name: "more", label: tc.moreActions }] : []),
        ],
        onAccessibilityAction: (e: { nativeEvent: { actionName: string } }) => {
          const n = e.nativeEvent.actionName;
          if (n === "activate") onOpenPost(post);
          else if (n === "like") like();
          else if (n === "react") likeButton.current?.open();
          else if (n === "comment") onOpenPost(post, { focusComposer: true });
          else if (n === "share") setSharing(true);
          else if (n === "who") setWho({ emoji: null });
          else if (n === "group") onOpenGroup(post.group);
          else if (n === "more") setMenu(true);
        },
      }
    : {};

  const body = <BlockBody blocks={post.bodyBlocks} fallback={post.excerpt.trim()} t={t} links={{ onOpenPath, onOpenProfile }} selectable={!feed} hideLink={hideLink} />;

  return (
    <View
      style={[styles.card, groupTab && styles.underTab, variant === "detail" ? { backgroundColor: t.bg } : [styles.inset, { backgroundColor: t.card, borderColor: groupTab ? t.feedEdge : t.cardBorder }]]}
      {...a11y}
      ref={back.ref}
    >
      {/* The post screen's heading (WCAG 1.3.1), as the web's sr-only h1: most posts have no title, so it is who wrote it, and the title after that. */}
      {variant === "detail" && <HiddenHeading>{tm.postByTitled(label.name, showPostTitle(post) ? post.title : null)}</HiddenHeading>}
      {groupTab && <GroupTab group={post.group} onPress={() => onOpenGroup(post.group)} style={styles.tab} />}
      <View style={styles.head}>
        {post.broadcast?.parent && (
          <Pressable onPress={() => onOpenGroup(post.broadcast!.parent!)} style={[styles.broadcast, { backgroundColor: t.greenBg }]} hitSlop={6} accessibilityRole="link">
            <Ionicons name="megaphone-outline" size={12} color={t.green} />
            <Text style={[styles.broadcastText, { color: t.green }]} maxFontSizeMultiplier={CHROME_SCALE}>
              {tm.fromGroup(post.broadcast.parent.name)}
            </Text>
          </Pressable>
        )}
        <View style={styles.authorRow}>
          <AuthorAvatar anon={label.anon} user={post.author} size={40} t={t} app={label.app} onPress={post.author && !label.anon ? () => onOpenProfile(post.author!.id) : undefined} />
          <View style={styles.authorText}>
            <AuthorLine
              label={label}
              author={post.author}
              affiliation={post.authorAffiliation}
              t={t}
              size={15}
              onOpenProfile={onOpenProfile}
              onOpenGroup={onOpenGroup}
              onOpenTranscript={() => onOpenWeb(new URL(permalink).pathname)}
              viaApp={post.viaApp}
            />
            <View style={styles.metaRow}>
              {/* ONE LINE OF TEXT (OSO-1600): the time, the counts and "redigeret"
                  flow as words, so they fit one line on a phone where separate
                  pieces with gaps between them pushed "redigeret" to a second
                  (Thea, 2026-11-24). */}
              <Text style={[styles.meta, { color: t.subtle }]} maxFontSizeMultiplier={CHROME_SCALE}>
                {timeAgo(post.createdAt, locale)}
                {commentCount > 0 ? ` · ${activity[0].replace(" ", "\u00a0")}` : ""}
                {post.editedAt ? " · " : ""}
                {post.editedAt ? <Text style={{ fontStyle: "italic" }}>{tm.edited}</Text> : null}
              </Text>
              {post.isHidden && <HiddenChip t={t} />}
              {/* OSO-931: readable by anyone with the link, on every surface. */}
              {post.isPublic && (
                <View style={styles.pinned} accessible accessibilityLabel={`${tm.publicBadge}: ${tm.publicBadgeHint}`}>
                  <Ionicons name="globe-outline" size={12} color={t.muted} />
                  <Text style={[styles.meta, { color: t.muted }]} maxFontSizeMultiplier={CHROME_SCALE}>
                    {tm.publicBadge}
                  </Text>
                </View>
              )}
              {showPinned && post.isPinned && (
                <View style={styles.pinned}>
                  <Ionicons name="pin" size={12} color={t.muted} />
                  <Text style={[styles.meta, { color: t.muted }]} maxFontSizeMultiplier={CHROME_SCALE}>
                    {tm.pinned}
                  </Text>
                </View>
              )}
            </View>
          </View>
          {hasMenu && <View style={styles.moreRoom} />}
        </View>
        {/* The web's ⋮: level with the head's top line — the broadcast chip
            or the author's name — not centred on the avatar. In a feed the
            group is the tab above the head (`GroupTab`). */}
        {hasMenu && (
          <Pressable onPress={() => setMenu(true)} style={styles.more} hitSlop={{ top: 10, bottom: 10, left: 6, right: 6 }} accessibilityRole="button" accessibilityLabel={tm.postActions(label.name)}>
            <Ionicons name="ellipsis-vertical" size={18} color={t.muted} />
          </Pressable>
        )}

        {showPostTitle(post) && (
          <Text style={[styles.title, { color: t.text }]} onPress={feed ? tap(() => onOpenPost(post)) : undefined} accessibilityRole={variant === "detail" ? undefined : "header"}>
            {post.title}
          </Text>
        )}

        {hasBody && !onlyTheLink && (
          <Fold long={foldable} lines={FOLD_LINES} expanded={expanded} onToggle={() => setExpanded(!expanded)} fadeTo={variant === "detail" ? t.bg : t.card} t={t}>
            {feed ? (
              <Pressable onPress={tap(() => onOpenPost(post))} onLongPress={copyBody} delayLongPress={400} accessibilityRole="button" accessibilityHint={tm.opensPost}>
                {body}
              </Pressable>
            ) : (
              body
            )}
          </Fold>
        )}
        {/* Beside the post's own pictures, the small card: they are the big picture (OSO-1675). */}
        {preview && <LinkPreviewCard url={preview} t={t} onOpenPath={onOpenPath} compact={drawn.grid.length + drawn.videos.length + youtubeIds.length > 0} />}
      </View>

      <View style={styles.media}>
        {youtubeIds.length > 0 && <YouTubeList ids={youtubeIds} active={active} t={t} rowsStyle={styles.gutter} />}
        <Attachments attachments={post.attachments} active={active} t={t} edge />
        {/* OSO-1192: a connected app's card, right under the body (the web's place for it). */}
        {post.appCard && (
          <View style={styles.gutter}>
            <AppCard card={post.appCard} postId={post.id} t={t} onOpenPath={onOpenPath} />
          </View>
        )}
        {post.polls.map((p) => (
          <View key={p.id} style={styles.gutter}>
            <PollCard poll={p} postId={post.id} t={t} />
          </View>
        ))}
      </View>

      {pending ? (
        <Text style={[styles.pending, { color: failed ? t.danger : t.subtle, borderTopColor: t.border }]}>
          {!failed
            ? tm.publishedWhenVideoReady
            : !text && post.attachments.every((a) => a.kind === "video" && a.status === "failed")
              ? tm.videoFailedOnly
              : tm.videoFailedRemove}
        </Text>
      ) : (
        <>
          {/* Reactions only: the comments, or a pinned card's count (OSO-901), are right below. */}
          {/* Always mounted, empty without reactions: the pills animate in and out (OSO-1242). */}
          <View style={hasReactions && styles.summary}>
            <ReactionChips counts={summary.counts} t={t} rows={4} onToggle={post.can.react ? toggle : (emoji) => setWho({ emoji })} onWho={(emoji) => setWho({ emoji })} />
          </View>
          {/* ICONS ONLY WHERE A THIRD IS TOO NARROW FOR ITS WORD (Niels,
              2026-10-07: "cluttered and tight" on a phone). The word comes
              back on a wide screen; the accessibility names never leave. */}
          {/* No rule straight under edge-to-edge media with no reactions between: it read as the picture's border (OSO-1190). */}
          <View style={[styles.bar, { borderTopColor: t.border }, mediaLast && !hasReactions && { borderTopWidth: 0 }]}>
            <LikeButton
              ref={likeButton}
              summary={summary}
              group={groupless ? null : post.group}
              t={t}
              onPick={toggle}
              disabled={!post.can.react}
              onBlocked={() => blocked("react")}
              style={styles.third}
            >
              <BarButton t={t} active={false} icon={<SmilePlusIcon color={t.muted} />} label={labels ? tm.react : null} />
            </LikeButton>
            <Pressable
              onPress={() => (post.can.comment ? onOpenPost(post, { focusComposer: true }) : blocked("comment"))}
              style={styles.third}
              accessibilityRole="button"
              accessibilityLabel={tm.comment}
            >
              <BarButton t={t} active={false} icon={<CommentIcon color={t.muted} />} label={labels ? tm.comment : null} />
            </Pressable>
            {/* Reagér · Kommenter · Del in equal thirds (OSO-927). */}
            <Pressable onPress={() => setSharing(true)} style={styles.third} accessibilityRole="button" accessibilityLabel={tm.sharePost}>
              <BarButton t={t} active={false} icon={<ShareIcon color={t.muted} />} label={labels ? tm.share : null} />
            </Pressable>
          </View>

          {countOnly ? (
            replyCount > 0 && (
              <Pressable onPress={() => onOpenPost(post)} style={[styles.preview, { borderTopColor: t.border }]} accessibilityRole="link">
                <Text style={[styles.barLabel, { color: t.muted }]} maxFontSizeMultiplier={CHROME_SCALE}>
                  {tm.comments(replyCount)}
                </Text>
              </Pressable>
            )
          ) : commentRows.length > 0 && (
            <View style={[styles.preview, { borderTopColor: t.border }]}>
              {commentRows.map((r, i) =>
                r.kind === "gap" ? (
                  <Threaded key={r.key} line={threadLine(commentRows, i)} bridge={PREVIEW_GAP} at={GAP_MIDDLE} t={t}>
                    <GapButton row={r} t={t} onReveal={reveal} earlier={newInRows > 0 && i === 0 && r.level === "comment"} />
                  </Threaded>
                ) : (
                  <Fragment key={r.key}>
                  {i === newLineAt && i > 0 && (
                    <View style={styles.newLine}>
                      <Text style={[styles.newLineText, { color: t.primary }]} maxFontSizeMultiplier={CHROME_SCALE}>
                        {tm.newSince(newInRows)}
                      </Text>
                      <View style={[styles.newLineRule, { borderTopColor: t.primary }]} />
                    </View>
                  )}
                  <Threaded line={threadLine(commentRows, i)} bridge={PREVIEW_GAP} t={t}>
                    <CommentRow
                      reply={r.reply}
                      comment={r.comment}
                      group={groupless ? null : post.group}
                      selfId={selfId}
                      t={t}
                      unread={isUnread(r.comment)}
                      active={active}
                      replyToName={r.replyTo && r.replyTo.state !== "removed" ? authorLabel(r.replyTo, selfId, locale).name : null}
                      onPress={() => onOpenPost(post, { commentId: r.comment.id })}
                      onReply={() => onOpenPost(post, { focusComposer: true, commentId: r.comment.id })}
                      onMore={commentMenu.open(r.comment)}
                      ownAnonymousPostId={ownAnonymousPostId}
                      onOpenGroup={onOpenGroup}
                      onOpenPath={onOpenPath}
                      onOpenProfile={onOpenProfile}
                    />
                  </Threaded>
                  </Fragment>
                ),
              )}
            </View>
          )}
        </>
      )}

      {toast && (
        <View style={styles.toastWrap} pointerEvents="none" accessibilityLiveRegion="polite">
          <View style={[styles.toast, { backgroundColor: t.text }]}>
            <Text style={{ color: t.bg, fontWeight: "500" }}>{toast}</Text>
          </View>
        </View>
      )}

      {commentMenu.sheets}
      {filable.length > 0 && filing.sheet}
      <ActionsSheet open={menu} items={items} flagged={flagged && !canReport} t={t} onClose={() => setMenu(false)} onPick={pick} />
      {!pending && (
        <ShareSheet
          open={sharing}
          // Not a groupless event's hidden group (OSO-1643), which 404s to everybody.
          groupSlug={groupless ? undefined : post.group.slug}
          isPublic={post.isPublic}
          t={t}
          onClose={() => setSharing(false)}
          onCopy={copyLink}
          onShare={shareOut}
          onShareToGroup={eventPost ? undefined : shareToGroup}
          onSendAsMessage={eventPost ? undefined : sendAsMessage}
        />
      )}
      {pickingGroup !== null && (
        <GroupPickSheet open={pickingGroup} ownSlug={post.group.slug} t={t} onClose={() => setPickingGroup(false)} onPick={pickGroup} />
      )}
      {moderation && <ModerationSheet mode={moderation} post={post} t={t} onClose={() => setModeration(null)} onDone={removedBy} />}
      {who && (
        <ReactionSheet subject={{ kind: "post", id: post.id, reactions: summary.counts }} startOn={who.emoji} selfId={selfId} t={t} canReact={post.can.react} onClose={() => setWho(null)} onToggleMine={toggle} />
      )}
    </View>
  );
}

/** One of the card's Reagér · Kommenter · Del (also Udseende's sample, AppearanceSample). */
export function BarButton({ t, active, icon, label }: { t: Theme; active: boolean; icon: React.ReactNode; label: string | null }) {
  return (
    <View style={styles.barButton}>
      {icon}
      {label !== null && (
        <Text style={[styles.barLabel, { color: active ? t.primary : t.muted }]} maxFontSizeMultiplier={CHROME_SCALE} numberOfLines={1}>
          {label}
        </Text>
      )}
    </View>
  );
}

/** A third narrower than this (at the reader's text size) draws its icon alone. */
const LABEL_MIN_THIRD = 120;
/** The space between the preview's comment rows (`styles.preview`), which the thread line crosses. */
const PREVIEW_GAP = 10;

const styles = StyleSheet.create({
  card: { paddingTop: 12, paddingBottom: 4 },
  // The group tab (`GroupTab`) is the card's top edge; the card's padding goes under it.
  underTab: { paddingTop: 0 },
  tab: { marginBottom: 12 },
  // In a list, the web's card (PostCard.tsx: rounded-card, border): inset on the
  // grey ground so each post reads as one thing. The post screen fills the width.
  inset: { marginHorizontal: CARD_INSET, borderRadius: 12, borderWidth: StyleSheet.hairlineWidth },
  head: { paddingHorizontal: GUTTER, gap: 8 },
  broadcast: { flexDirection: "row", alignItems: "center", gap: 5, alignSelf: "flex-start", borderRadius: 999, paddingHorizontal: 8, paddingVertical: 3 },
  broadcastText: { fontSize: 12, fontWeight: "500" },
  authorRow: { flexDirection: "row", alignItems: "center", gap: 10 },
  authorText: { flex: 1, minWidth: 0, gap: 1 },
  metaRow: { flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" },
  meta: { fontSize: 12 },
  pinned: { flexDirection: "row", alignItems: "center", gap: 3 },
  // The web's ⋮: upright, level with the card's top line, not centred on the avatar.
  more: { position: "absolute", top: 0, right: GUTTER - 8, width: 32, height: 22, alignItems: "center", justifyContent: "center" },
  // What the ⋮ covers, kept clear on the lines it sits beside.
  moreRoom: { width: 16 },
  title: { fontSize: 16, fontWeight: "600" },
  media: { marginTop: 10, gap: 10 },
  gutter: { paddingHorizontal: GUTTER },
  pending: { marginHorizontal: GUTTER, marginTop: 10, paddingVertical: 12, fontSize: 14, borderTopWidth: StyleSheet.hairlineWidth },
  summary: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: GUTTER, paddingTop: 10, minHeight: 32 },
  bar: { flexDirection: "row", marginHorizontal: GUTTER, marginTop: 8, borderTopWidth: StyleSheet.hairlineWidth },
  third: { flex: 1 },
  barButton: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, minHeight: 44 },
  barLabel: { fontSize: 14, fontWeight: "500" },
  preview: { marginHorizontal: GUTTER, borderTopWidth: StyleSheet.hairlineWidth, paddingVertical: 10, gap: PREVIEW_GAP },
  // "N nye" over a card's new comments (OSO-1411): the web's text-xs semibold primary, and a faint rule after it.
  newLine: { flexDirection: "row", alignItems: "center", gap: 8 },
  newLineText: { fontSize: 12, fontWeight: "600" },
  newLineRule: { flex: 1, borderTopWidth: StyleSheet.hairlineWidth * 2, opacity: 0.3 },
  toastWrap: { position: "absolute", left: 0, right: 0, top: "40%", alignItems: "center" },
  toast: { borderRadius: 999, paddingHorizontal: 16, paddingVertical: 8, opacity: 0.92 },
});
