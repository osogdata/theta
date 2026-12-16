import { Image } from "expo-image";
import { router, useNavigation } from "expo-router";
import { useEffect, useLayoutEffect, useRef } from "react";
import { Pressable, ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { conversationTitle } from "../dm/format";
import { useConversations } from "../dm/hooks";
import { GroupTile } from "../groups/GroupTile";
import { useMyGroups } from "../groups/hooks";
import { useLocale, useT } from "../i18n";
import common from "../i18n/messages/common";
import m from "../i18n/messages/share";
import { incomingLink } from "../shell/routes";
import { ConversationAvatar } from "../ui/Avatar";
import { HeaderStart, pullBearing } from "../ui/HeaderButtons";
import { Ionicons } from "../ui/icons";
import { CARD_INSET, GUTTER } from "../ui/layout";
import { LiveText } from "../ui/LiveText";
import { Text } from "../ui/Text";
import { useTheme } from "../ui/theme";
import { gateBlocks } from "../verification/gate";
import { dropWaiting, sendTo, sharePageOpen, useWaitingShare } from "./incoming";

const THUMB = 64;
const FACE = 40;
/** How many recent conversations are offered: the newest, as Beskeder lists them. */
const RECENT = 8;

/**
 * "DEL I THETA" (OSO-1585): the pictures and videos shared from another app on
 * top, and under them where they can go — the latest conversations and the
 * member's groups. A conversation opens with them in its composer, ready to
 * send; a group opens the post composer with them attached. Nothing is sent
 * from this page, so a wrong tap costs nothing: the composer's ✕ takes it back.
 */
export function ShareTargetScreen() {
  const t = useTheme();
  const tm = useT(m);
  const tc = useT(common);
  const locale = useLocale();
  const insets = useSafeAreaInsets();
  const navigation = useNavigation();
  const files = useWaitingShare();
  const conversations = useConversations(true);
  const groups = useMyGroups();
  // Left by a choice: the files have a place, and are not dropped as the page goes.
  const chosen = useRef(false);

  const close = () => (router.canGoBack() ? router.back() : router.replace("/"));

  useLayoutEffect(() => {
    navigation.setOptions({
      title: tm.title,
      headerLeft: () => (
        <HeaderStart>
          <Pressable onPress={close} hitSlop={12} accessibilityRole="button" accessibilityLabel={tc.close}>
            <Ionicons name="close" size={26} color={t.text} style={pullBearing(6)} />
          </Pressable>
        </HeaderStart>
      ),
    });
  }, [navigation, t, tm, tc]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    sharePageOpen(true);
    return () => {
      sharePageOpen(false);
      if (!chosen.current) dropWaiting();
    };
  }, []);

  // Read-only until verified (OSO-1577): the sheet says so; the files stay for after.
  const toConversation = (id: number) => {
    // A second tap before the page has gone.
    if (chosen.current || gateBlocks()) return;
    chosen.current = true;
    sendTo(`dm:${id}`);
    // Back to the tabs, past a post composer that may be open under this page:
    // a link is not opened over a modal (the shell holds it until it closes).
    if (router.canDismiss()) router.dismissAll();
    else close();
    // Once the page is on its way out: the thread opens on the Beskeder tab.
    setTimeout(() => incomingLink.open?.(`/beskeder/${id}`), 0);
  };
  const toGroup = (slug: string) => {
    if (chosen.current || gateBlocks()) return;
    chosen.current = true;
    // Named for this share alone: a composer for the same group may be open underneath.
    const share = String(Date.now());
    sendTo(`post:${slug}:${share}`);
    // The composer takes this page's place: one modal, not one over another.
    router.replace(`/skriv?slug=${encodeURIComponent(slug)}&share=${share}` as never);
  };

  const writable = conversations.data?.filter((c) => !c.isRequest && c.can.reply).slice(0, RECENT);
  const postable = groups.data?.filter((g) => g.can.createPost);
  const loading = (conversations.isLoading && !conversations.data) || (groups.isLoading && !groups.data);
  const failed = !writable && !postable && (conversations.error || groups.isError);
  const videos = files.filter((f) => f.type.startsWith("video/")).length;

  return (
    <ScrollView style={{ backgroundColor: t.bg }} contentContainerStyle={{ paddingBottom: insets.bottom + 24 }} keyboardShouldPersistTaps="handled">
      {files.length > 0 && (
        <ScrollView
          horizontal
          keyboardShouldPersistTaps="handled"
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.tray}
          accessible
          accessibilityRole="image"
          accessibilityLabel={tm.sharedCount(files.length - videos, videos)}
        >
          {files.map((f) =>
            f.type.startsWith("video/") ? (
              <View key={f.uri} style={[styles.thumb, styles.video, { backgroundColor: t.surface, borderColor: t.border }]}>
                <Ionicons name="videocam" size={24} color={t.muted} />
              </View>
            ) : (
              <View key={f.uri} style={[styles.thumb, { backgroundColor: t.surface, borderColor: t.border }]}>
                <Image accessibilityIgnoresInvertColors source={{ uri: f.uri }} style={StyleSheet.absoluteFill} contentFit="cover" />
              </View>
            ),
          )}
        </ScrollView>
      )}
      <Text style={[styles.where, { color: t.text }]} accessibilityRole="header">
        {tm.where}
      </Text>

      {writable?.length ? (
        <>
          <Text style={[styles.section, { color: t.muted }]} accessibilityRole="header">
            {tm.conversations}
          </Text>
          {writable.map((c) => {
            const name = conversationTitle(c, locale);
            return (
              <Pressable
                key={c.id}
                onPress={() => toConversation(c.id)}
                style={({ pressed }) => [styles.row, pressed && { backgroundColor: t.surface }]}
                accessibilityRole="button"
                accessibilityLabel={tm.toConversation(name)}
              >
                <ConversationAvatar c={c} size={FACE} />
                <Text style={[styles.name, { color: t.text }]} numberOfLines={1}>
                  {name}
                </Text>
              </Pressable>
            );
          })}
        </>
      ) : null}

      {postable?.length ? (
        <>
          <Text style={[styles.section, { color: t.muted }]} accessibilityRole="header">
            {tm.groups}
          </Text>
          {postable.map((g) => (
            <Pressable
              key={g.id}
              onPress={() => toGroup(g.slug)}
              style={({ pressed }) => [styles.row, pressed && { backgroundColor: t.surface }]}
              accessibilityRole="button"
              accessibilityLabel={tm.toGroup(g.name)}
            >
              <GroupTile id={g.id} name={g.name} cover={g.coverSquareUrl2x ?? g.coverImageUrl} size={FACE} />
              <Text style={[styles.name, { color: t.text }]} numberOfLines={1}>
                {g.name}
              </Text>
            </Pressable>
          ))}
        </>
      ) : null}

      {!writable?.length && !postable?.length ? (
        <LiveText changesOnly style={[styles.note, { color: t.muted }]}>
          {loading ? tm.loading : failed ? tm.loadFailed : tm.nowhere}
        </LiveText>
      ) : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  tray: { gap: 8, paddingHorizontal: CARD_INSET + GUTTER, paddingTop: 12 },
  thumb: { width: THUMB, height: THUMB, borderRadius: 10, borderWidth: StyleSheet.hairlineWidth, overflow: "hidden" },
  video: { alignItems: "center", justifyContent: "center" },
  where: { fontSize: 18, fontWeight: "600", paddingHorizontal: CARD_INSET + GUTTER, paddingTop: 16 },
  section: { fontSize: 13, fontWeight: "600", paddingHorizontal: CARD_INSET + GUTTER, paddingTop: 20, paddingBottom: 4 },
  row: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: CARD_INSET + GUTTER, paddingVertical: 8, minHeight: 56 },
  name: { flex: 1, fontSize: 16, fontWeight: "500" },
  note: { paddingHorizontal: CARD_INSET + GUTTER, paddingTop: 24, fontSize: 15 },
});
