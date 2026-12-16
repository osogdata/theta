import { useInfiniteQuery } from "@tanstack/react-query";
import { Image } from "expo-image";
import { useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";

import { withAltText } from "../../../next-app/lib/altText";
import { Avatar, mediaUrl } from "../ui/Avatar";
import { GifCell, isGif } from "../ui/Gif";
import { timeAgo } from "../dm/format";
import { useApi } from "../dm/hooks";
import { useTheme } from "../ui/theme";
import { useAfterDismiss } from "../post/hooks";
import { Lightbox } from "../post/Lightbox";
import { useShell } from "../shell/Shell";
import { KeepColours } from "../ui/KeepColours";
import { Text } from "../ui/Text";
import type { GroupAttachment } from "./api";
import { groupKey } from "./hooks";
import { PageFooter, useRefresh, type TabProps, TabList } from "./ui";
import { Empty } from "../ui/Empty";
import { useLocale, useT } from "../i18n";
import m from "../i18n/messages/group";
import postMessages from "../i18n/messages/post";
import { CARD_INSET, GUTTER } from "../ui/layout";
import { Ionicons } from "../ui/icons";
import { Arrive, Loader, useLoadGate } from "../ui/Loading";
import { useContentWidth, usePageColor } from "../shell/sides";

const COLUMNS = 3;
const GAP = 2;

/**
 * GALLERI (next-app/app/grupper/[slug]/medier/page.tsx): the group's pictures
 * and videos as a square grid, newest first. A tap opens the native lightbox,
 * which plays videos too and says who shared it and when, with "Gå til
 * opslag" (divergence 49). Never the post's title (`postTitle`): in data from
 * before the port it is a UUID.
 */
export function GalleryTab({ group, header, refreshGroup }: TabProps) {
  const t = useTheme();
  // A white page: the side strips sideways are white too (src/shell/sides.tsx).
  usePageColor(t.bg);
  const locale = useLocale();
  const tm = useT(m);
  const tp = useT(postMessages);
  const api = useApi();
  const { openPath } = useShell();
  const width = useContentWidth();
  // What the lightbox shows is FROZEN when it opens: a refetch reshuffling
  // `media` underneath must not move its index to another picture. `shown`
  // hides it; it stays mounted so iOS can say when it is gone (useAfterDismiss)
  // before "Gå til opslag" pushes — a push under a closing modal is the race.
  // `at` keys the lightbox per opening: Android sends no onDismiss, so there
  // `box` is not cleared and the next opening must still start fresh.
  const [box, setBox] = useState<{ items: GroupAttachment[]; index: number; at: number } | null>(null);
  const [shown, setShown] = useState(false);
  const afterClose = useAfterDismiss();
  const dismissed = () => {
    afterClose.onDismiss(); // "Gå til opslag"'s push, now that the modal is gone
    setBox(null);
  };
  const openAt = (index: number) => {
    setBox({ items: media, index, at: Date.now() });
    setShown(true);
  };
  const query = useInfiniteQuery({
    queryKey: [...groupKey(group.slug), "attachments"],
    initialPageParam: "",
    queryFn: async ({ pageParam }) => {
      const res = await api.attachments(group.slug, pageParam || undefined);
      return { rows: res.data ?? [], next: res.page?.nextCursor ?? null };
    },
    getNextPageParam: (last) => last.next ?? undefined,
  });
  // Ready ones only (OSO-490): a video still encoding has no picture to tile.
  const media = (query.data?.pages.flatMap((p) => p.rows) ?? []).filter((a) => a.status === "ready" && a.url && (a.kind === "image" || a.kind === "video"));
  const refreshControl = useRefresh(query.refetch, refreshGroup);
  // Nothing for a second, then the loader; the rows fade in when they come.
  const gate = useLoadGate(!query.isLoading);
  const size = (width - GAP * (COLUMNS - 1)) / COLUMNS;

  const footer = (i: number) => {
    const a = box?.items[i];
    if (!a) return null;
    const name = a.author?.name ?? tp.anonymous;
    return (
      <View style={styles.footer}>
        <Avatar user={a.author} size={36} />
        <View style={{ flex: 1 }} accessible accessibilityLabel={`${name}, ${timeAgo(a.createdAt, locale)}`}>
          <Text numberOfLines={1} style={{ color: "#fff", fontSize: 15, fontWeight: "600" }}>
            {name}
          </Text>
          <Text style={{ color: "#fff", fontSize: 13, fontWeight: "400" }}>{timeAgo(a.createdAt, locale)}</Text>
        </View>
        <Pressable
          onPress={() => {
            setShown(false);
            afterClose.after(() => openPath(`/grupper/${encodeURIComponent(group.slug)}/opslag/${a.postId}`));
          }}
          accessibilityRole="link"
          style={styles.goto}
        >
          <Text style={{ color: "#fff", fontSize: 15, fontWeight: "600" }}>{tm.goToPost}</Text>
          <Ionicons name="chevron-forward" size={16} color="#fff" />
        </Pressable>
      </View>
    );
  };

  return (
    <>
      <TabList
        style={{ backgroundColor: t.bg }}
        data={gate.show ? media : []}
        numColumns={COLUMNS}
        columnWrapperStyle={{ gap: GAP }}
        keyExtractor={(a) => String(a.id)}
        ListHeaderComponent={
          <>
            {header}
            <Text style={[styles.intro, { color: t.subtle }]}>{tm.galleryIntro}</Text>
          </>
        }
        renderItem={({ item, index }) => (
          <Arrive fade={gate.fade}>
            <Tile a={item} size={size} onPress={() => openAt(index)} label={withAltText(tm.galleryItem(item.kind === "video" ? tp.video : tp.image, index + 1, media.length, item.author?.name ?? tp.anonymous), item.altText)} />
          </Arrive>
        )}
        ItemSeparatorComponent={RowGap}
        ListEmptyComponent={
          !gate.show ? <Loader /> : query.isError ? null : <Empty icon="images-outline" title={tm.noMediaYet} />
        }
        ListFooterComponent={<PageFooter loading={query.isFetchingNextPage} failed={query.isError} onRetry={() => query.refetch()} />}
        onEndReached={() => query.hasNextPage && !query.isFetchingNextPage && query.fetchNextPage()}
        onEndReachedThreshold={1}
        refreshControl={refreshControl}
      />
      {box && (
        <Lightbox key={box.at} images={box.items} index={box.index} visible={shown} onDismiss={dismissed} onClose={() => setShown(false)} footer={footer} />
      )}
    </>
  );
}

/** A square: the grid rendition (never the original), or a video's poster under a play badge. */
function Tile({ a, size, onPress, label }: { a: GroupAttachment; size: number; onPress: () => void; label: string }) {
  const t = useTheme();
  const uri = mediaUrl(a.kind === "video" ? a.posterUrl : (a.renditions?.grid ?? a.url));
  if (uri && a.kind !== "video" && isGif(a))
    return <GifCell uri={uri} fit="cover" style={{ width: size, height: size, backgroundColor: t.surface }} onPress={onPress} label={label} />;
  return (
    <Pressable onPress={onPress} accessibilityRole="imagebutton" accessibilityLabel={label} style={{ width: size, height: size, backgroundColor: t.surface }}>
      <KeepColours>
        {uri && <Image source={{ uri }} style={StyleSheet.absoluteFill} contentFit="cover" transition={120} recyclingKey={String(a.id)} />}
        {a.kind === "video" && (
          <View style={[StyleSheet.absoluteFill, styles.center]} pointerEvents="none">
            <View style={styles.play}>
              <Ionicons name="play" size={20} color="#fff" style={{ marginLeft: 2 }} />
            </View>
          </View>
        )}
      </KeepColours>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  intro: { fontSize: 13, fontWeight: "400", paddingHorizontal: CARD_INSET + GUTTER, paddingBottom: 10 },
  pad: { paddingVertical: 32 },
  center: { alignItems: "center", justifyContent: "center" },
  play: { width: 40, height: 40, borderRadius: 20, backgroundColor: "rgba(0,0,0,0.55)", alignItems: "center", justifyContent: "center" },
  footer: { flexDirection: "row", alignItems: "center", gap: 10 },
  goto: { flexDirection: "row", alignItems: "center", gap: 2, minHeight: 44, paddingLeft: 8 },
});

// A component of its own, not an arrow in the list's props: a new arrow each
// render is a new component, and the list rebuilt every gap on every render
// (seen switching group tabs, 2026-10-07).
function RowGap() {
  return <View style={{ height: GAP }} />;
}
