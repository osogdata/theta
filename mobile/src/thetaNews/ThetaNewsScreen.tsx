import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { Image } from "expo-image";
import { useNavigation } from "expo-router";
import { useLayoutEffect, useState } from "react";
import { FlatList, Pressable, StyleSheet, View } from "react-native";

import { useApi } from "../dm/hooks";
import { translate, useLocale, useT, type Locale } from "../i18n";
import feed from "../i18n/messages/feed";
import m from "../i18n/messages/thetaNews";
import common from "../i18n/messages/common";
import time from "../i18n/messages/time";
import { splitMedia } from "../post/Media";
import type { CardPost } from "../post/types";
import { useShell } from "../shell/Shell";
import { Avatar, mediaUrl } from "../ui/Avatar";
import { Chip } from "../ui/Chip";
import { PullRefresh } from "../ui/HidingHeader";
import { CARD_INSET, GUTTER } from "../ui/layout";
import { LoadFailed } from "../ui/LoadFailed";
import { Arrive, Loader, LoadingScreen, useLoadGate } from "../ui/Loading";
import { Text } from "../ui/Text";
import { useTheme } from "../ui/theme";
import { CHANGELOG_PATH, THETA_NEWS_LIST_KEY, THETA_NEWS_SETTINGS_KEY, thetaNewsPostPath } from "./hooks";
import { ThetaNewsSwitches } from "./Switches";

/**
 * NYHEDER FRA THETA, NATIVE (OSO-2326): the web's `/om/nyheder` at phone
 * width. The member's two switches at the top, then an index of the team's
 * articles, newest first, and the changelog's link at the bottom, a web page.
 * No composer: the team writes on the web. An article opens as the web's
 * page inside the app (`/om/nyheder/N`, src/shell/routes.ts).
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
        renderItem={({ item }) => <ArticleCard post={item} onOpen={() => openPath(thetaNewsPostPath(item.id))} />}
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
      />
    </Arrive>
  );
}

/**
 * AN ARTICLE IN THE INDEX: its first picture, the headline, the author with
 * the Theta badge and the date, and the excerpt. One link to a screen reader.
 */
function ArticleCard({ post, onOpen }: { post: CardPost; onOpen: () => void }) {
  const t = useTheme();
  const tm = useT(m);
  const locale = useLocale();
  const headline = post.thetaNews?.headline ?? post.title ?? "";
  const date = articleDate(post.thetaNews?.publishAt ?? post.createdAt, locale);
  const author = post.author?.name ?? tm.badge;
  const picture = splitMedia(post.attachments).grid.find((a) => a.kind === "image");
  const pictureUrl = picture && mediaUrl(picture.renditions?.display ?? picture.url);
  const excerpt = post.excerpt.trim();
  return (
    <Pressable
      onPress={onOpen}
      style={({ pressed }) => [styles.card, { backgroundColor: pressed ? t.fill : t.card, borderColor: t.cardBorder }]}
      accessibilityRole="link"
      accessibilityLabel={[tm.articleLabel(headline, author, date), excerpt].filter(Boolean).join(". ")}
    >
      {pictureUrl ? (
        <Image
          accessibilityIgnoresInvertColors
          source={{ uri: pictureUrl }}
          style={[styles.picture, { backgroundColor: t.fill, aspectRatio: picture.width && picture.height ? Math.max(4 / 3, picture.width / picture.height) : 16 / 9 }]}
          contentFit="cover"
        />
      ) : null}
      <View style={styles.body}>
        <Text style={[styles.headline, { color: t.text }]}>{headline}</Text>
        <View style={styles.byline}>
          <Avatar user={post.author} size={24} />
          <Text style={[styles.author, { color: t.text }]} numberOfLines={1}>
            {author}
          </Text>
          <Chip label={tm.badge} tone="primary" />
          <Text style={[styles.date, { color: t.subtle }]}>{date}</Text>
        </View>
        {excerpt ? (
          <Text style={[styles.excerpt, { color: t.muted }]} numberOfLines={3}>
            {excerpt}
          </Text>
        ) : null}
      </View>
    </Pressable>
  );
}

/** "2. okt." this year, "2. okt. 2025" before: when the article came out. */
function articleDate(iso: string, locale: Locale, now = new Date()): string {
  const d = new Date(iso);
  return translate(time, locale).date(d, d.getFullYear() !== now.getFullYear());
}

// A component of its own, as the event discussion's: a new arrow each render rebuilt every gap.
function PostGap() {
  return <View style={styles.gap} />;
}

const styles = StyleSheet.create({
  head: { paddingTop: 4 },
  gap: { height: 8 },
  // The feed's cards' inset on the grey ground.
  card: { marginHorizontal: CARD_INSET, borderRadius: 12, borderWidth: StyleSheet.hairlineWidth, overflow: "hidden" },
  picture: { width: "100%" },
  body: { paddingHorizontal: GUTTER, paddingVertical: 14, gap: 8 },
  headline: { fontSize: 18, lineHeight: 24, fontWeight: "600" },
  byline: { flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" },
  author: { fontSize: 14, fontWeight: "600", flexShrink: 1 },
  date: { fontSize: 13 },
  excerpt: { fontSize: 15, lineHeight: 21 },
  empty: { fontSize: 14, textAlign: "center", paddingVertical: 24 },
  link: { minHeight: 44, alignItems: "center", justifyContent: "center", marginTop: 16, marginBottom: 8 },
  linkText: { fontSize: 14, textDecorationLine: "underline" },
});
