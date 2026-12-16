import { keepPreviousData, useInfiniteQuery } from "@tanstack/react-query";
import { useNavigation } from "expo-router";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { AccessibilityInfo, FlatList, Pressable, StyleSheet, View } from "react-native";

import anonymousAuthor from "../../../next-app/lib/i18n/messages/cAnonymousAuthor";
import searchRows from "../../../next-app/lib/i18n/messages/cSearch";
import { useCommentMenu } from "../comments/CommentMenu";
import { separatorLabel, timeAgo } from "../dm/format";
import { useApi } from "../dm/hooks";
import { useDebounced } from "../group/ui";
import { useVisibleCards } from "../group/hooks";
import { useLocale, useT } from "../i18n";
import m from "../i18n/messages/bookmarks";
import common from "../i18n/messages/common";
import postMessages from "../i18n/messages/post";
import { AuthorAvatar, authorLabel } from "../post/Author";
import { commentText } from "../post/CommentRow";
import { savedKey, useSelfId } from "../post/hooks";
import { PostCard } from "../post/PostCard";
import type { CardComment, CardPost, SavedComment } from "../post/types";
import { useShell } from "../shell/Shell";
import { PullRefresh } from "../ui/HidingHeader";
import { Ionicons } from "../ui/icons";
import { CARD_INSET } from "../ui/layout";
import { LoadFailed } from "../ui/LoadFailed";
import { Arrive, Loader, LoadingScreen, useLoadGate } from "../ui/Loading";
import { MoreButton } from "../ui/MoreButton";
import { SearchField } from "../ui/SearchField";
import { Text } from "../ui/Text";
import { useTheme } from "../ui/theme";
import { useCardActions } from "./useCardActions";

type Row = { id: number; kind: "post"; post: CardPost } | { id: number; kind: "comment"; comment: SavedComment };

/**
 * GEMTE, NATIVE: the web's `/gemte`, opened from your own profile. The posts
 * and comments you saved from a ⋮ (`GET /me/saved`, OSO-2354), newest saved
 * first, in one list: a post as the feed draws it, a comment as a row that
 * opens its post at it. A search on top (the text, or its author's name) asks
 * the server, debounced as the other lists' are. Private: nobody else sees it.
 *
 * The rows are cached as the API sends them (`SavedItem`), so a card's or a
 * comment's writes reach them (`patchPostEverywhere`); one unsaved here or
 * anywhere else has `isBookmarked` false and leaves the list at once.
 */
export function BookmarksScreen() {
  const t = useTheme();
  const tm = useT(m);
  const tc = useT(common);
  const api = useApi();
  const navigation = useNavigation();
  const { dockSpace } = useShell();
  const nav = useCardActions();
  const cards = useVisibleCards();
  const selfId = useSelfId();
  const [refreshing, setRefreshing] = useState(false);
  const [query, setQuery] = useState("");
  const term = useDebounced(query.trim(), 300);

  const q = useInfiniteQuery({
    // A cursor is only good for its own search: each search pages on its own.
    queryKey: [...savedKey, term],
    initialPageParam: "",
    queryFn: async ({ pageParam }) => {
      const res = await api.saved({ cursor: pageParam || undefined, q: term || undefined });
      return { items: res.data ?? [], next: res.page?.nextCursor ?? null };
    },
    getNextPageParam: (last) => last.next ?? undefined,
    // The last answer stays while the next search is asked: the field and the list do not blink away.
    placeholderData: keepPreviousData,
  });
  const rows = useMemo(() => {
    const seen = new Set<number>();
    const out: Row[] = [];
    for (const item of q.data?.pages.flatMap((p) => p.items) ?? []) {
      const row: Row = item.kind === "post" ? { id: item.post.id, kind: "post", post: item.post } : { id: item.comment.id, kind: "comment", comment: item.comment };
      const saved = row.kind === "post" ? row.post.isBookmarked : row.comment.isBookmarked && (row.comment as CardComment).state !== "removed";
      if (seen.has(row.id) || !saved) continue;
      seen.add(row.id);
      out.push(row);
    }
    return out;
  }, [q.data]);

  useLayoutEffect(() => {
    navigation.setOptions({ title: tm.title });
  }, [navigation, tm]);

  // Nothing for a second, then the loader; the list fades in (`ui/Loading`). Only the first read waits so:
  // a search typed after a failed one (nothing kept to show meanwhile) keeps the field and its keyboard.
  const gate = useLoadGate(!q.isLoading || term !== "");
  // A search under way with no answer of its own yet: the rows on screen (or none) are an older search's.
  const searching = q.isLoading || q.isPlaceholderData;

  // What a search found, read out once as it settles (the inbox's way): not again for a further page.
  const settled = term !== "" && gate.show && !searching && !q.isError ? term : null;
  const found = rows.length ? tm.found(rows.length, q.hasNextPage) : tm.noMatches(term);
  const announced = useRef<string | null>(null);
  useEffect(() => {
    if (term === "") announced.current = null;
    else if (settled && settled !== announced.current) {
      announced.current = settled;
      AccessibilityInfo.announceForAccessibility(found);
    }
  }, [term, settled]);

  if (!gate.show) return <LoadingScreen background={t.ground} />;

  return (
    <Arrive fade={gate.fade} style={{ flex: 1 }}>
      <FlatList
        style={{ backgroundColor: t.ground }}
        // A tap in a post's sheet, or on the field's ✕, acts on the first tap, not only closes the keyboard (OSO-1468).
        keyboardShouldPersistTaps="handled"
        // The floating dock covers the bottom; the last card scrolls clear of it.
        contentContainerStyle={[styles.list, { paddingBottom: dockSpace }]}
        data={rows}
        keyExtractor={(r) => `${r.kind}${r.id}`}
        renderItem={({ item }) =>
          item.kind === "post" ? (
            <PostCard post={item.post} showGroup active={cards.isActive(item.id)} {...nav} />
          ) : (
            <SavedCommentRow comment={item.comment} selfId={selfId} />
          )
        }
        ItemSeparatorComponent={RowGap}
        ListHeaderComponent={<SearchField value={query} onChangeText={setQuery} placeholder={tm.search} maxLength={100} style={styles.search} />}
        ListEmptyComponent={
          q.isError ? (
            <LoadFailed style={styles.footer} error={q.error} onRetry={() => q.refetch()} busy={q.isFetching} failed={{ title: tc.pageFailed }} />
          ) : searching ? (
            <Loader fill={false} />
          ) : (
            <Text style={[styles.empty, { color: t.muted }]}>{term ? tm.noMatches(term) : tm.empty}</Text>
          )
        }
        ListFooterComponent={q.isFetchingNextPage ? <Loader fill={false} /> : null}
        onEndReached={() => q.hasNextPage && !q.isFetchingNextPage && q.fetchNextPage()}
        refreshControl={
          <PullRefresh
            refreshing={refreshing}
            onRefresh={async () => {
              setRefreshing(true);
              await q.refetch();
              setRefreshing(false);
            }}
          />
        }
        {...cards.listProps}
      />
    </Arrive>
  );
}

/** A post's address with its comment open in the comment box (the card's Redigér, `?fokus=rediger`). */
const editPath = (c: Pick<SavedComment, "permalink">) => {
  const [path, hash] = c.permalink.split("#");
  return `${path}?fokus=rediger${hash ? `#${hash}` : ""}`;
};

/**
 * A SAVED COMMENT: its author, its words (a few lines), when, and which post
 * it is on (the start of the post's text, never a title) in which group, in the web's words. A tap
 * opens the post at the comment (`#kommentar-N`, as a notification's link); its
 * ⋮ is the comment's own menu (CommentMenu), "Fjern fra gemte" first. Read out
 * as one: what it is and whose, when, the words, then where.
 */
function SavedCommentRow({ comment: c, selfId }: { comment: SavedComment; selfId: number | null }) {
  const t = useTheme();
  const tm = useT(m);
  const tp = useT(postMessages);
  const ts = useT(searchRows);
  const ta = useT(anonymousAuthor);
  const locale = useLocale();
  const { openPath } = useShell();
  const menu = useCommentMenu<SavedComment>({ postId: c.post.id, group: c.group, onEdit: (x) => openPath(editPath(x)) });
  const label = authorLabel(c, selfId, locale);
  // "Forfatter til opslaget" (OSO-1663), as the thread says it beside the name.
  const name = c.byAnonymousPostAuthor ? `${label.name}, ${ta.postAuthor}` : label.name;
  const text = commentText(c).trim();
  const excerpt = c.post.excerpt?.replace(/\s+/g, " ").trim();
  // The web's words for the same two lines (its search rows', cSearch).
  const on = excerpt ? ts.commentOn(excerpt) : tm.commentOnAPost;
  const where = ts.commentInGroup(c.group.name);
  const more = menu.open(c);
  return (
    <View style={[styles.card, { backgroundColor: t.card, borderColor: t.cardBorder }]}>
      <Pressable
        onPress={() => openPath(c.permalink)}
        accessibilityRole="button"
        accessibilityLabel={[tm.commentBy(name), separatorLabel(c.createdAt, locale), text, on, where].filter(Boolean).join(", ")}
        style={({ pressed }) => [styles.comment, pressed && { backgroundColor: t.surface }]}
      >
        <AuthorAvatar anon={label.anon} user={c.author} size={32} t={t} app={label.app} />
        <View style={styles.commentBody}>
          <Text numberOfLines={1} style={{ color: t.text, fontSize: 15 }}>
            <Text style={{ fontWeight: "600" }}>{name}</Text>
            <Text style={{ color: t.muted }}>{` · ${timeAgo(c.createdAt, locale)}`}</Text>
          </Text>
          {text !== "" && (
            <Text numberOfLines={4} style={[styles.text, { color: t.text }]}>
              {text}
            </Text>
          )}
          {/* Which post, then where: each on a line of its own, so a long start of the post never hides the group. */}
          <View style={styles.context}>
            <Ionicons name="chatbubble-outline" size={14} color={t.muted} style={styles.contextIcon} />
            <Text numberOfLines={1} style={[styles.contextText, { color: t.muted }]}>
              {on}
            </Text>
          </View>
          <View style={styles.context}>
            <Ionicons name="people-outline" size={14} color={t.muted} style={styles.contextIcon} />
            <Text numberOfLines={1} style={[styles.contextText, { color: t.muted }]}>
              {where}
            </Text>
          </View>
        </View>
      </Pressable>
      {more && <MoreButton label={tp.commentActions(label.name)} onPress={more} style={styles.more} />}
      {menu.sheets}
    </View>
  );
}

const styles = StyleSheet.create({
  list: { paddingTop: 8 },
  search: { marginHorizontal: CARD_INSET, marginTop: 0, marginBottom: 8 },
  gap: { height: 8 },
  footer: { paddingVertical: 24 },
  empty: { fontSize: 14, lineHeight: 20, textAlign: "center", paddingVertical: 24, paddingHorizontal: 24 },
  // A card's frame, as PostCard's in a list: the comment stands among the posts as one of them.
  card: { flexDirection: "row", marginHorizontal: CARD_INSET, borderRadius: 12, borderWidth: StyleSheet.hairlineWidth, overflow: "hidden" },
  comment: { flex: 1, flexDirection: "row", alignItems: "flex-start", gap: 10, paddingVertical: 12, paddingLeft: 12, paddingRight: 4 },
  commentBody: { flex: 1, minWidth: 0, gap: 4 },
  text: { fontSize: 15, lineHeight: 21 },
  context: { flexDirection: "row", alignItems: "flex-start", gap: 6 },
  contextIcon: { marginTop: 2 },
  contextText: { flex: 1, fontSize: 13, lineHeight: 18 },
  more: { width: 44, height: 44, marginTop: 4 },
});

// A component of its own, not an arrow in the list's props: a new arrow each render is a new component.
function RowGap() {
  return <View style={styles.gap} />;
}
