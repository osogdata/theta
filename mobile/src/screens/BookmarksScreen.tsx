import { useInfiniteQuery } from "@tanstack/react-query";
import { useNavigation } from "expo-router";
import { useLayoutEffect, useMemo, useState } from "react";
import { FlatList, StyleSheet, View } from "react-native";

import { useApi } from "../dm/hooks";
import { useVisibleCards } from "../group/hooks";
import { useT } from "../i18n";
import m from "../i18n/messages/bookmarks";
import common from "../i18n/messages/common";
import { bookmarksKey } from "../post/hooks";
import { PostCard } from "../post/PostCard";
import type { CardPost } from "../post/types";
import { useShell } from "../shell/Shell";
import { PullRefresh } from "../ui/HidingHeader";
import { LoadFailed } from "../ui/LoadFailed";
import { Arrive, Loader, LoadingScreen, useLoadGate } from "../ui/Loading";
import { Text } from "../ui/Text";
import { useTheme } from "../ui/theme";
import { useCardActions } from "./useCardActions";

/**
 * GEMTE OPSLAG, NATIVE: the web's `/gemte`, opened from your own profile. The
 * posts you saved from a card's ⋮ (`GET /me/bookmarks`), newest saved first, as
 * the feed draws them (the server leaves an event's card out). Private: nobody else sees it.
 *
 * The rows are cached as the API sends them (`FeedEntry`), so a card's writes
 * reach them (`patchPostEverywhere`); one unsaved here or anywhere else has
 * `isBookmarked` false and leaves the list at once.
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
  const [refreshing, setRefreshing] = useState(false);

  const q = useInfiniteQuery({
    queryKey: bookmarksKey,
    initialPageParam: "",
    queryFn: async ({ pageParam }) => {
      const res = await api.bookmarks({ cursor: pageParam || undefined });
      return { entries: res.data ?? [], next: res.page?.nextCursor ?? null };
    },
    getNextPageParam: (last) => last.next ?? undefined,
  });
  const posts = useMemo(() => {
    const seen = new Set<number>();
    const out: CardPost[] = [];
    for (const e of q.data?.pages.flatMap((p) => p.entries) ?? []) {
      if (seen.has(e.post.id) || !e.post.isBookmarked) continue;
      seen.add(e.post.id);
      out.push(e.post);
    }
    return out;
  }, [q.data]);

  useLayoutEffect(() => {
    navigation.setOptions({ title: tm.title });
  }, [navigation, tm]);

  // Nothing for a second, then the loader; the list fades in (`ui/Loading`).
  const gate = useLoadGate(!q.isLoading);
  if (!gate.show) return <LoadingScreen background={t.ground} />;

  return (
    <Arrive fade={gate.fade} style={{ flex: 1 }}>
      <FlatList
        style={{ backgroundColor: t.ground }}
        // A tap in a post's sheet acts on the first tap, not only closes the keyboard (OSO-1468).
        keyboardShouldPersistTaps="handled"
        // The floating dock covers the bottom; the last card scrolls clear of it.
        contentContainerStyle={[styles.list, { paddingBottom: dockSpace }]}
        data={posts}
        keyExtractor={(p) => String(p.id)}
        renderItem={({ item }) => <PostCard post={item} showGroup active={cards.isActive(item.id)} {...nav} />}
        ItemSeparatorComponent={PostGap}
        ListEmptyComponent={
          q.isError ? (
            <LoadFailed style={styles.footer} error={q.error} onRetry={() => q.refetch()} busy={q.isFetching} failed={{ title: tc.pageFailed }} />
          ) : (
            <Text style={[styles.empty, { color: t.muted }]}>{tm.empty}</Text>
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

const styles = StyleSheet.create({
  list: { paddingTop: 8 },
  gap: { height: 8 },
  footer: { paddingVertical: 24 },
  empty: { fontSize: 14, lineHeight: 20, textAlign: "center", paddingVertical: 24, paddingHorizontal: 24 },
});

// A component of its own, not an arrow in the list's props: a new arrow each render is a new component.
function PostGap() {
  return <View style={styles.gap} />;
}
