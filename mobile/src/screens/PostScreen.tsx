import { useQueryClient } from "@tanstack/react-query";
import { useIsFocused, useNavigation, useRoute, useRouter } from "expo-router";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { FlatList, Pressable, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { CommentBox, type BoxTarget, type CommentBoxHandle } from "../comments/CommentBox";
import commentMessages from "../i18n/messages/comments";
import { gateBlocks } from "../verification/gate";
import { GatedCommentField } from "../verification/GatedField";
import { useVerificationGate } from "../verification/useVerificationGate";
import { useCommentMenu } from "../comments/CommentMenu";
import { GAP_MIDDLE, GapButton } from "../comments/GapButton";
import { Threaded, threadLine, type ThreadLine } from "../comments/ThreadLine";
import { GONE, isGone, useComments, usePost } from "../comments/hooks";
import { threadRows, useOwnComments, type ThreadRow } from "../comments/visibility";
import { GroupHeader } from "../group/GroupHeader";
import { useGroup } from "../group/hooks";
import { grouplessEventOf } from "../events/discussion";
import { SuspensionNotice } from "../group/SuspensionNotice";
import { FIXTURES } from "../config";
import { useApi, useOnScreen } from "../dm/hooks";
import { ChatScroll, StickyComposer, useKeyboardLift } from "../dm/keyboard";
import { useTheme } from "../ui/theme";
import { useAnnounceArrivals } from "../ui/LiveText";
import commentsWeb from "../../../next-app/lib/i18n/messages/cComments";
import { authorLabel } from "../post/Author";
import { CommentRow } from "../post/CommentRow";
import { markSeen, newestStamp, patchPostEverywhere, useSelfId } from "../post/hooks";
import { baselineFor, dropBaseline, isUnreadComment, waitForFreshRead } from "../../../next-app/lib/unreadBaseline";
import { useMarkOpenedRead } from "../notifications/hooks";
import { GUTTER } from "../ui/layout";
import { BarTitle, GroupBarTitle } from "../post/GroupTab";
import thetaNewsMessages from "../i18n/messages/thetaNews";
import { THETA_NEWS_PATH, useMarkThetaNewsSeen } from "../thetaNews/hooks";
import { PostCard } from "../post/PostCard";
import { isOwnAnonymousPost } from "../../../next-app/lib/ownAnonymousPost";
import type { Comment, GroupSummary, UserSummary } from "../post/types";
import { groupPageBelow } from "../shell/routes";
import { useShell } from "../shell/Shell";
import { useOffline } from "../auth/AuthProvider";
import { HiddenHeading, Text } from "../ui/Text";
import { Arrive, Loader, useLoadGate } from "../ui/Loading";
import { useCardActions } from "./useCardActions";
import { useLocale, useT } from "../i18n";
import m from "../i18n/messages/post";
import common from "../i18n/messages/common";
import { LoadFailed } from "../ui/LoadFailed";
import { usePageColor } from "../shell/sides";

type Item = { key: string; row?: ThreadRow<Comment>; line?: ThreadLine };
const POST_ITEM: Item = { key: "post" };

/**
 * THE POST SCREEN (spec 2026-09-24 §1): the card ("detail": selectable text,
 * no fold, no preview), the thread under it as the web's post page folds it
 * (the first 10, replies behind "Vis svar (N)" — src/comments/visibility.ts),
 * and the comment box at the bottom edge — the dock is hidden here
 * (DOCKLESS_SCREENS in src/tabs.ts).
 *
 * `slug` is set when the link named the group; `commentIds` are the comments
 * a link points at (`#kommentar-9,7,4`, a grouped notification's): always
 * shown, tinted, and the first scrolled to. `focusComposer` opens with the
 * keyboard up — and, with a comment (the feed card's "Svar"), as a reply to it;
 * `"edit"` opens that comment in the box (its ⋮ menu's Redigér in a card, OSO-1134).
 */
export function PostScreen({ id, slug, commentIds, focusComposer = false }: { id: number; slug?: string; commentIds?: number[]; focusComposer?: boolean | "edit" }) {
  const t = useTheme();
  // A white page: the side strips sideways are white too (src/shell/sides.tsx).
  usePageColor(t.bg);
  const locale = useLocale();
  const tm = useT(m);
  const tc = useT(common);
  // The web's words for what is said aloud, one wording on both.
  const tcw = useT(commentsWeb);
  const insets = useSafeAreaInsets();
  const tcm = useT(commentMessages);
  const tn = useT(thetaNewsMessages);
  const { readOnly } = useVerificationGate();
  const router = useRouter();
  const navigation = useNavigation();
  const focused = useIsFocused();
  const onScreen = useOnScreen(focused);
  const api = useApi();
  const shell = useShell();
  const selfId = useSelfId();
  const actions = useCardActions();
  const post = usePost(id, focused);
  const offline = useOffline();
  // A GROUPLESS event's post (OSO-1643) is filed under a hidden group that 404s to everybody: never asked for.
  const grouplessEventId = grouplessEventOf(post.data);
  // So is a "Nyheder fra Theta" post (OSO-2326): the blog stands in for its group.
  const news = post.data?.thetaNews;
  const groupHidden = grouplessEventId !== null || !!news;
  const group = useGroup(groupHidden ? undefined : (slug ?? post.data?.group.slug));
  // OSO-931: a non-member reading a PUBLIC post. Its thread is the group's
  // content and stays members-only, so it is not asked for (it would 404 on
  // every poll); the group's own header — join, apply — stands in for it.
  // An event's post is the event's to show, not its filing group's: a reader
  // from a co-hosting group reads it and its thread (the server let the post through).
  const eventPost = post.data?.permalink.startsWith("/begivenheder/") ?? false;
  const locked = !eventPost && group.data?.can.readContent === false;
  const thread = useComments(id, focused && !!post.data && !locked);
  const [target, setTarget] = useState<BoxTarget>(null);
  const [revealed, setRevealed] = useState<ReadonlySet<number>>(() => new Set());
  const reveal = (ids: number[]) => setRevealed((prev) => new Set([...prev, ...ids]));
  const box = useRef<CommentBoxHandle>(null);
  const list = useRef<FlatList<Item>>(null);
  const lift = useKeyboardLift();
  const me = useMemo(() => selfSummary(shell.me, selfId), [shell.me, selfId]);
  const menu = useCommentMenu<Comment>({ postId: id, group: news ? undefined : post.data?.group, onEdit: (c) => void (!gateBlocks() && setTarget({ kind: "edit", comment: c })) });

  const p = post.data;
  // Opening the post reads its notifications (OSO-1051), as on the web; its
  // group count drops through the read mark below (OSO-1049).
  useMarkOpenedRead(p ? { postId: p.id } : null);
  // A Nyt post opened is seen: its card leaves the feed (D8).
  const newsOut = !!p?.thetaNews?.published;
  const markNewsSeen = useMarkThetaNewsSeen();
  useEffect(() => {
    if (newsOut) markNewsSeen(id);
  }, [newsOut, markNewsSeen, id]);
  const rows = useMemo(() => thread.data ?? [], [thread.data]);
  // The same Set every time: a write marks it and then patches `rows`, which is what recomputes.
  const own = useOwnComments();
  // "1 ny kommentar" for a screen reader, when somebody else comments (WCAG 4.1.3).
  // No first look while `selfId` is still unknown (a comment of your own would
  // pass as somebody else's), nor before this opening's own read: a cached
  // thread from a feed card or the last visit would make what came in
  // meanwhile news.
  useAnnounceArrivals(selfId == null || !thread.isFetchedAfterMount ? undefined : thread.data, (c) => c.state !== "removed" && c.author?.id !== selfId && !own.has(c.id), tcw.newCommentsArrived);
  // What is new to this visit (OSO-633, the web's post page): the last
  // visit's mark, frozen from this visit's own read of the post — before this
  // screen's mark below moves it — and never moved again while it is open.
  // Offline there is no read to wait for: the cached copy is what there is.
  const [since, setSince] = useState<string | null | undefined>(undefined);
  if (since === undefined && p && ((post.isFetchedAfterMount && !post.isError) || offline || FIXTURES)) setSince(baselineFor(id, p.viewerLastSeenAt));
  useEffect(() => {
    if (since !== undefined) dropBaseline(id);
  }, [since, id]);
  // The read mark waits for that to be decided (the web's `waitForFreshRead`).
  const [markAnyway, setMarkAnyway] = useState(false);
  const markNow = useRef<() => void>(() => {});
  useEffect(() => {
    if (since !== undefined) return;
    const stop = waitForFreshRead(() => setMarkAnyway(true));
    return () => {
      if (stop()) markNow.current();
    };
  }, [since]);
  const unread = useMemo<ReadonlySet<number>>(() => {
    if (!since) return new Set();
    const at = Date.parse(since);
    // Never new to their author, an anonymous one included.
    return new Set(rows.filter((c) => isUnreadComment(c, selfId, at) && !own.has(c.id)).map((c) => c.id));
  }, [rows, since, selfId, own]);
  const targetKey = commentIds?.join(",") ?? "";
  const targets = useMemo<ReadonlySet<number>>(() => new Set(targetKey ? targetKey.split(",").map(Number) : []), [targetKey]);
  // No `totalTopLevel`: this thread is whole, and the post's count lags a delete here.
  const items = useMemo<Item[]>(
    () => {
      const thread = threadRows(rows, { targets, unread, revealed, screen: true }, own);
      return [POST_ITEM, ...thread.map((row, i) => ({ key: row.key, row, line: threadLine(thread, i) }))];
    },
    [rows, targets, unread, revealed, own],
  );
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const byId = useMemo(() => new Map(rows.map((c) => [c.id as number, c])), [rows]);

  // The card's group steps back when the group's page is right under this
  // screen, as it was left; otherwise it opens the group (the web's
  // `groupTabStepsBack`). Asked at the tap: the stack may have changed.
  const { key: routeKey } = useRoute();
  const openGroup = (g: GroupSummary) => {
    if (groupPageBelow(navigation.getState()?.routes ?? [], routeKey, g)) navigation.goBack();
    else actions.onOpenGroup(g);
  };
  const openGroupRef = useRef(openGroup);
  openGroupRef.current = openGroup;

  // A white page: a white bar above it (the stack's own is the grey page's).
  // The bar's title is the post's group, picture and name, as the web's post
  // page heads its card with the group's tab (OSO-1552): one band on top, not
  // a bar with the "‹" alone over a tab. An event's post shows no group: that
  // is the event's to show, as on the web.
  // A Nyt post's bar is the blog's (OSO-2326): stepping back to it when it is right under this screen.
  const g = eventPost || news ? undefined : p?.group;
  const inNews = !!news;
  const openNewsRef = useRef(() => {});
  openNewsRef.current = () => {
    const routes = navigation.getState()?.routes ?? [];
    const below = routes[routes.findIndex((r) => r.key === routeKey) - 1];
    if (below?.name === "om/nyheder/index") navigation.goBack();
    else actions.onOpenPath(THETA_NEWS_PATH);
  };
  useLayoutEffect(() => {
    navigation.setOptions({
      headerStyle: { backgroundColor: t.bg },
      title: g?.name ?? (inNews ? tn.title : ""),
      headerTitle: g
        ? () => <GroupBarTitle group={g} onPress={() => openGroupRef.current(g)} label={tm.openGroup(g.name)} />
        : inNews
          ? () => <BarTitle name={tn.title} label={tm.openGroup(tn.title)} onPress={() => openNewsRef.current()} />
          : () => null,
    });
  }, [navigation, g, inNews, t, tm, tn]);

  // The list does not shrink for the keyboard: it gets a content inset that
  // FlatList's own maths ignores, so a row put "at the bottom" sat under the
  // keyboard (OSO-1115). The offset moves it up by what the keyboard covers.
  const scrollToRow = (index: number, viewPosition: number) => {
    const covered = Math.max(0, -lift.value - insets.bottom);
    list.current?.scrollToIndex({ index, animated: true, viewPosition, viewOffset: -viewPosition * covered });
  };
  const scrollTo = (commentId: number, viewPosition: number) => {
    const index = itemsRef.current.findIndex((it) => it.row?.kind === "comment" && it.row.comment.id === commentId);
    if (index > 0) scrollToRow(index, viewPosition);
    return index > 0;
  };
  const toEnd = () => scrollToRow(itemsRef.current.length - 1, 1);

  // Arriving: jump to `#kommentar-N` once the thread has it; the keyboard, if
  // asked for. A cached (or cold-start) thread without N is not the answer —
  // the arrival waits for a read made since the screen opened.
  const arrived = useRef(false);
  /** The arrival focuses the box beside a linked comment: that focus must not scroll it away. */
  const keepPlace = useRef(false);
  useEffect(() => {
    if (arrived.current || !thread.data || !p) return;
    // The first id is the newest (the web scrolls to it); a cached thread may not have it yet.
    const ids = [...targets];
    if (ids.length && !byId.has(ids[0]) && !thread.isFetchedAfterMount) return;
    const target = ids.map((c) => byId.get(c)).find(Boolean);
    arrived.current = true;
    // Laid out first, then scrolled: a FlatList cannot scroll to a row it has not measured.
    // To the middle, as the web: the conversation around it stays in view.
    if (target) setTimeout(() => scrollTo(target.id, 0.5), 250);
    if (focusComposer === "edit") {
      if (target?.can.edit) setTarget({ kind: "edit", comment: target });
    } else if (focusComposer && p.can.comment) {
      if (target?.can.reply) setTarget({ kind: "reply", comment: target });
      else keepPlace.current = !!target;
      // Once the page has slid in: a field's focus before that gets no keyboard.
      setTimeout(() => box.current?.focus(), 450);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, on the first thread
  }, [thread.data, thread.isFetchedAfterMount, p]);

  // Read, as far as this screen showed: the post and its newest comment (a server instant).
  // And every cached copy of the post says so (the feed's card, a group's),
  // so no list freezes an unread baseline from the read state before this visit.
  const qc = useQueryClient();
  useEffect(() => {
    if (!p || !thread.data || p.publishedAt === null) return;
    const mark = () => {
      const seenAt = newestStamp({ createdAt: p.createdAt, comments: rows.filter((c) => c.id > 0) });
      markSeen(api, qc, id, seenAt, true);
      if (p.viewerLastSeenAt !== seenAt || p.unreadCommentCount) patchPostEverywhere(qc, id, { viewerLastSeenAt: seenAt, unreadCommentCount: 0 });
    };
    // Leaving before the read marks only what was on screen: the last
    // on-screen mark is kept (going Back blurs the screen before it unmounts).
    if (onScreen) markNow.current = mark;
    if (onScreen && (since !== undefined || markAnyway)) mark();
  }, [onScreen, p, thread.data, rows, api, id, qc, since, markAnyway]);

  // Deleted (or out of reach) while open: the next poll says so, over the last copy.
  const gone = post.isError && isGone(post.error);
  // Nothing for a second, then the loader; the post fades in (`ui/Loading`).
  const gate = useLoadGate(!!p || !post.isLoading);
  if (!p || gone || !gate.show) {
    if (!gone && !offline && (post.isLoading || !gate.show)) {
      return (
        <View style={[styles.center, { backgroundColor: t.bg }]}>
          <Loader />
        </View>
      );
    }
    const goneSay = { title: tm.postGone, text: tm.postGoneHint, icon: "document-outline" as const, action: { label: tc.back, onPress: () => router.back() } };
    return (
      <LoadFailed
        error={post.error}
        onRetry={() => post.refetch()}
        failed={{ title: tm.postLoadFailed }}
        answers={Object.fromEntries(GONE.map((status) => [status, goneSay]))}
        background={t.bg}
      />
    );
  }

  const canComment = p.can.comment && p.publishedAt !== null;
  // The post's own count, as its card and the web's heading say it.
  const commentCount = p.replyCount;

  const renderItem = ({ item }: { item: Item }) => {
    const r = item.row;
    if (!r) {
      return (
      <Arrive fade={gate.fade}>
        <View style={[styles.post, { borderBottomColor: t.border }]}>
          <PostCard
            post={p}
            variant="detail"
            active={focused}
            {...actions}
            onOpenGroup={openGroup}
            onOpenPost={() => box.current?.focus()}
            // Deleted or hidden from its own "…": there is nothing left to show here.
            onRemoved={() => router.back()}
          />
          {locked && group.data && (
            <View style={styles.locked}>
              <Text style={[styles.lockedTitle, { color: t.text }]} accessibilityRole="header">
                {tm.joinToReadComments}
              </Text>
              <GroupHeader group={group.data} routeRef={slug ?? group.data.slug} />
            </View>
          )}
          {!locked && thread.isLoading && <Loader fill={false} />}
          {!locked && thread.isLoadingError && (
            <Pressable onPress={() => thread.refetch()} style={styles.retry} accessibilityRole="button">
              <Text style={{ color: t.muted }}>{tm.commentsLoadFailed}</Text>
            </Pressable>
          )}
          {/* The thread's own heading, for a screen reader only (WCAG 2.4.6). */}
          {!locked && !thread.isLoading && commentCount > 0 && <HiddenHeading>{tcw.commentsHeading(commentCount)}</HiddenHeading>}
        </View>
      </Arrive>
      );
    }
    if (r.kind === "gap") {
      return (
        <View style={styles.comment}>
          <Threaded line={item.line!} bridge={ROW_GAP} at={GAP_MIDDLE} t={t}>
            <GapButton row={r} t={t} onReveal={reveal} />
          </Threaded>
        </View>
      );
    }
    const c = r.comment;
    return (
      <View style={styles.comment}>
        <Threaded line={item.line!} bridge={ROW_GAP} t={t}>
          <CommentRow
            reply={r.reply}
            comment={c}
            group={groupHidden ? null : p.group}
            selfId={selfId}
            t={t}
            unread={targets.has(c.id) || unread.has(c.id)}
            isNew={unread.has(c.id)}
            selectable
            active={focused}
            replyToName={r.replyTo && r.replyTo.state !== "removed" ? authorLabel(r.replyTo, selfId, locale).name : null}
            onReply={canComment ? () => void (!gateBlocks() && setTarget({ kind: "reply", comment: c })) : undefined}
            onMore={menu.open(c)}
            ownAnonymousPostId={isOwnAnonymousPost(p) ? p.id : null}
            onOpenGroup={actions.onOpenGroup}
            onOpenPath={actions.onOpenPath}
            onOpenProfile={actions.onOpenProfile}
          />
        </Threaded>
      </View>
    );
  };

  return (
    <View style={[styles.root, { backgroundColor: t.bg }]}>
      <FlatList
        ref={list}
        data={items}
        keyExtractor={(it) => it.key}
        renderItem={renderItem}
        // The post row and the highlight live outside `items`.
        extraData={{ p, targets, unread, focused, canComment, locked, commentCount, loading: thread.isLoading, failed: thread.isLoadingError }}
        renderScrollComponent={(props) => <ChatScroll {...props} inverted={false} bottomOffset={insets.bottom} />}
        keyboardDismissMode="interactive"
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ paddingBottom: canComment ? 12 : insets.bottom + 12 }}
        onScrollToIndexFailed={(info) => {
          list.current?.scrollToOffset({ offset: info.averageItemLength * info.index, animated: true });
          setTimeout(() => list.current?.scrollToIndex({ index: info.index, animated: true, viewPosition: 0.5 }), 300);
        }}
      />
      {/* OSO-2326 (D5): a Nyt post whose comments the team closed says so where the box would be. */}
      {!canComment && p.thetaNews?.commentsClosed && (
        <Text style={[styles.closed, { color: t.muted, paddingBottom: insets.bottom + 12 }]}>{tn.commentsClosed}</Text>
      )}
      {/* OSO-1105: where the box would be, the reason it is not. */}
      {!canComment && group.data?.viewerMembership?.suspendedUntil && (
        <View style={{ paddingHorizontal: GUTTER, paddingBottom: insets.bottom + 8 }}>
          <SuspensionNotice group={group.data} inset={false} />
        </View>
      )}
      {canComment && readOnly ? (
        // Read-only until verified (OSO-1577): the box's look, and the sheet at its press.
        <GatedCommentField ref={box} placeholder={tcm.writeCommentDots} bottomInset={insets.bottom} />
      ) : canComment && (
        <StickyComposer bottomInset={insets.bottom}>
          <CommentBox
            ref={box}
            post={p}
            // A groupless event's discussion takes no anonymous comments (OSO-1643), nor does Nyheder fra Theta (OSO-2326).
            allowAnonymous={groupHidden ? false : group.data ? group.data.allowAnonymousPosts : undefined}
            grouplessEventId={grouplessEventId ?? undefined}
            thetaNews={!!news}
            me={me}
            selfId={selfId}
            target={target}
            onTargetDone={() => setTarget(null)}
            onSent={(newId) => setTimeout(() => scrollTo(newId, 1) || toEnd(), 100)}
            // A new comment lands at the end, so writing one starts there; Svar
            // and Redigér keep the comment they are about in view. After the
            // keyboard is up, which is what the offset is measured from.
            onFocus={() => {
              if (!target && !keepPlace.current) setTimeout(toEnd, 300);
              keepPlace.current = false;
            }}
            bottomInset={insets.bottom}
            t={t}
          />
        </StickyComposer>
      )}
      {menu.sheets}
    </View>
  );
}

/** Who a placeholder comment is by: the session's user (in fixture mode, the fixtures' "Jakob"). */
function selfSummary(me: { id: number; name: string | null; avatar: UserSummary["avatar"] | null; verifiedName?: unknown } | null, selfId: number | null): UserSummary | null {
  const noAvatar = { small: "", medium: "", large: "" };
  if (me) return { id: me.id as UserSummary["id"], name: me.name, avatar: me.avatar ?? noAvatar, isBot: false, nameVerified: !!me.verifiedName };
  return FIXTURES && selfId ? { id: selfId as UserSummary["id"], name: "Jakob Ørum", avatar: noAvatar, isBot: false, nameVerified: false } : null; // i18n-ignore: a fixture person's name
}

/** The space between two comment rows (`styles.comment`'s padding), which the thread line crosses. */
const ROW_GAP = 8;

const styles = StyleSheet.create({
  root: { flex: 1 },
  locked: { marginTop: 16, gap: 12 },
  lockedTitle: { fontSize: 15, fontWeight: "600", paddingHorizontal: GUTTER },
  center: { flex: 1, alignItems: "center", justifyContent: "center", gap: 10, paddingHorizontal: 32 },
  post: { borderBottomWidth: StyleSheet.hairlineWidth, paddingBottom: 8, marginBottom: 8 },
  retry: { padding: GUTTER, minHeight: 44 },
  closed: { paddingHorizontal: GUTTER, paddingTop: 12, fontSize: 14, textAlign: "center" },
  comment: { paddingHorizontal: GUTTER, paddingVertical: ROW_GAP / 2 },
});
