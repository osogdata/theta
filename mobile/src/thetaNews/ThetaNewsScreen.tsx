import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigation } from "expo-router";
import { useLayoutEffect, useState } from "react";
import { FlatList, Pressable, StyleSheet, View } from "react-native";

import { useApi } from "../dm/hooks";
import { useVisibleCards } from "../group/hooks";
import { useT } from "../i18n";
import feed from "../i18n/messages/feed";
import m from "../i18n/messages/thetaNews";
import common from "../i18n/messages/common";
import { PostCard } from "../post/PostCard";
import { useCardActions } from "../screens/useCardActions";
import { useShell } from "../shell/Shell";
import { PullRefresh } from "../ui/HidingHeader";
import { LoadFailed } from "../ui/LoadFailed";
import { Arrive, Loader, LoadingScreen, useLoadGate } from "../ui/Loading";
import { Text } from "../ui/Text";
import { useTheme } from "../ui/theme";
import { CHANGELOG_PATH, THETA_NEWS_LIST_KEY, THETA_NEWS_SETTINGS_KEY } from "./hooks";
import { ThetaNewsSwitches } from "./Switches";

/**
 * NYHEDER FRA THETA, NATIVE (OSO-2326, D16): the web's `/om/nyheder` at phone
 * width. The member's two switches at the top (D12), then the team's posts as
 * cards, newest first, and the changelog's link at the bottom (D1), a web page.
 * No composer: the team writes on the web. A post opens the post screen
 * (`/om/nyheder/N`, src/shell/routes.ts).
 */
export function ThetaNewsScreen() {
  const t = useTheme();
  const tm = useT(m);
  const tf = useT(feed);
  const tc = useT(common);
  const api = useApi();
  const qc = useQueryClient();
  const navigation = useNavigation();
  const { dockSpace, openPath } = useShell();
  const nav = useCardActions();
  const cards = useVisibleCards();
  const [refreshing, setRefreshing] = useState(false);

  const posts = useInfiniteQuery({
    queryKey: THETA_NEWS_LIST_KEY,
    initialPageParam: "",
    queryFn: async ({ pageParam }) => {
      const res = await api.thetaNews(pageParam ? { cursor: pageParam } : {});
      return { rows: res.data ?? [], next: res.page?.nextCursor ?? null };
    },
    getNextPageParam: (last) => last.next ?? undefined,
  });
  const rows = posts.data?.pages.flatMap((p) => p.rows) ?? [];

  useLayoutEffect(() => {
    navigation.setOptions({ title: tm.title });
  }, [navigation, tm]);

  const gate = useLoadGate(!posts.isLoading);
  if (!gate.show) return <LoadingScreen background={t.ground} />;
  if (!posts.data) {
    return <LoadFailed error={posts.error} onRetry={() => posts.refetch()} busy={posts.isFetching} failed={{ title: tc.pageFailed }} background={t.ground} />;
  }

  return (
    <Arrive fade={gate.fade} style={{ flex: 1 }}>
      <FlatList
        // The cards inset on the grey ground, as in the feed.
        style={{ backgroundColor: t.ground }}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ paddingBottom: dockSpace }}
        data={rows}
        keyExtractor={(p) => String(p.id)}
        ListHeaderComponent={
          <View style={styles.head}>
            <ThetaNewsSwitches />
          </View>
        }
        renderItem={({ item }) => <PostCard post={item} active={cards.isActive(item.id)} {...nav} />}
        ItemSeparatorComponent={PostGap}
        ListEmptyComponent={<Text style={[styles.empty, { color: t.subtle }]}>{tm.empty}</Text>}
        ListFooterComponent={
          posts.isFetchingNextPage ? (
            <Loader fill={false} label={tc.loading} />
          ) : posts.isFetchNextPageError ? (
            <Pressable onPress={() => posts.fetchNextPage()} style={styles.link} accessibilityRole="button">
              <Text style={[styles.linkText, { color: t.muted }]}>{tf.moreFailed}</Text>
            </Pressable>
          ) : posts.hasNextPage ? null : (
            // Subtle, as on the web: the changelog moved here from the blog's place (D1).
            <Pressable onPress={() => openPath(CHANGELOG_PATH)} style={styles.link} accessibilityRole="link" hitSlop={4}>
              <Text style={[styles.linkText, { color: t.muted }]}>{tm.allChanges}</Text>
            </Pressable>
          )
        }
        onEndReached={() => posts.hasNextPage && !posts.isFetchingNextPage && posts.fetchNextPage()}
        refreshControl={
          <PullRefresh
            refreshing={refreshing}
            onRefresh={async () => {
              setRefreshing(true);
              await Promise.all([posts.refetch(), qc.invalidateQueries({ queryKey: THETA_NEWS_SETTINGS_KEY })]);
              setRefreshing(false);
            }}
          />
        }
        {...cards.listProps}
      />
    </Arrive>
  );
}

// A component of its own, as the event discussion's: a new arrow each render rebuilt every gap.
function PostGap() {
  return <View style={styles.gap} />;
}

const styles = StyleSheet.create({
  head: { paddingTop: 4 },
  gap: { height: 8 },
  empty: { fontSize: 14, textAlign: "center", paddingVertical: 24 },
  link: { minHeight: 44, alignItems: "center", justifyContent: "center", marginTop: 16, marginBottom: 8 },
  linkText: { fontSize: 14, textDecorationLine: "underline" },
});
