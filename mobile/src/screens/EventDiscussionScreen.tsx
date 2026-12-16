import { gateBlocks } from "../verification/gate";
import verificationMessages from "../i18n/messages/verification";
import { useVerificationGate } from "../verification/useVerificationGate";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { useFocusEffect, useNavigation } from "expo-router";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { ActivityIndicator, FlatList, Pressable, StyleSheet, TextInput, View } from "react-native";

import { Avatar } from "../ui/Avatar";
import { useApi } from "../dm/hooks";
import { newIdempotencyKey } from "../dm/transport";
import type { UserSummary } from "../post/types";
import groupMessages from "../i18n/messages/group";
import { ApiError } from "../dm/transport";
import { useTheme } from "../ui/theme";
import { useVisibleCards } from "../group/hooks";
import { PostCard } from "../post/PostCard";
import { useShell } from "../shell/Shell";
import { useCardActions } from "./useCardActions";
import { PullRefresh } from "../ui/HidingHeader";
import { Text } from "../ui/Text";
import { LiveText } from "../ui/LiveText";
import { Arrive, Loader, LoadingScreen, useLoadGate } from "../ui/Loading";
import { useT } from "../i18n";
import m from "../i18n/messages/feed";
import common from "../i18n/messages/common";
import { Ionicons } from "../ui/icons";
import { LoadFailed } from "../ui/LoadFailed";

/**
 * AN EVENT'S DISCUSSION, NATIVE (spec 2026-09-24 §1 Event discussion): the
 * event page (native since 2026-09-25 §2.6) links here with its "Diskussion ·
 * N opslag" row.
 * The event's title and time lead back to that page; the posts are native
 * cards, oldest first as the API pages them.
 *
 * WRITING is the "Skriv noget…" field at the top (`WriteEventPost`), text
 * only: an event post is not a group post (`POST /events/{id}/posts`, its own
 * attachment rule), so the group's composer does not fit it.
 */
export function EventDiscussionScreen({ id }: { id: number }) {
  const t = useTheme();
  const tm = useT(m);
  const api = useApi();
  const navigation = useNavigation();
  const { dockSpace } = useShell();
  const nav = useCardActions();
  const cards = useVisibleCards();
  const [refreshing, setRefreshing] = useState(false);

  const event = useQuery({
    queryKey: ["event", id],
    queryFn: async () => (await api.event(id)).data,
    retry: (n, e) => !(e instanceof ApiError && e.status < 500) && n < 2,
  });
  const posts = useInfiniteQuery({
    queryKey: ["event", id, "posts"],
    initialPageParam: "",
    queryFn: async ({ pageParam }) => {
      const res = await api.eventPosts(id, { cursor: pageParam || undefined });
      return { rows: res.data, next: res.page?.nextCursor ?? null };
    },
    getNextPageParam: (last) => last.next ?? undefined,
    // A PUBLIC event opened by its link (OSO-785): the posts are a 404; older
    // servers send no `readDiscussion`, which is every reader's.
    enabled: !!event.data && event.data.can.readDiscussion !== false,
  });
  // Disabled once the reader may not read (removed, OSO-1643), a query keeps
  // what it had: nothing of it is shown then.
  const rows = event.data?.can.readDiscussion === false ? [] : (posts.data?.pages.flatMap((p) => p.rows) ?? []);

  useLayoutEffect(() => {
    navigation.setOptions({ title: tm.discussion, headerStyle: { backgroundColor: t.bg } });
  }, [navigation, tm]);

  // Back from the web discussion (where the reader may have written): fresh rows.
  const qc = useQueryClient();
  const seen = useRef(false);
  useFocusEffect(
    useCallback(() => {
      if (seen.current) void qc.invalidateQueries({ queryKey: ["event", id] });
      seen.current = true;
    }, [qc, id]),
  );

  const e = event.data;
  // Nothing for a second, then the loader; the discussion fades in (`ui/Loading`).
  const gate = useLoadGate(!!e || !event.isLoading);
  if (!gate.show) return <LoadingScreen label={tm.loadingEvent} />;
  if (!e) {
    return (
      <LoadFailed
        error={event.error}
        onRetry={() => event.refetch()}
        failed={{ title: tm.eventLoadFailed }}
        // As the web: a 404 is the answer, and all three reasons share it.
        answers={{ 404: { title: tm.eventNotFound } }}
        background={t.bg}
      />
    );
  }


  return (
    <Arrive fade={gate.fade} style={{ flex: 1 }}>
      <FlatList
        // The cards sit inset on the grey ground, as in the feed; the header stays white.
        style={{ backgroundColor: t.ground }}
        // A tap in a post's sheet (Send som besked) acts on the first tap, not only closes the keyboard (OSO-1468).
        keyboardShouldPersistTaps="handled"
        // The floating dock covers the bottom; the last card scrolls clear of it.
        contentContainerStyle={{ paddingBottom: dockSpace }}
        data={rows}
        keyExtractor={(p) => String(p.id)}
        ListHeaderComponent={
          <View style={[styles.listHead, { backgroundColor: t.bg }]}>
            {e.can.comment && <WriteEventPost eventId={id} onPosted={() => void Promise.all([event.refetch(), posts.refetch()])} />}
          </View>
        }
        renderItem={({ item }) => <PostCard post={item} active={cards.isActive(item.id)} {...nav} />}
        ItemSeparatorComponent={PostGap}
        ListEmptyComponent={
          e.can.readDiscussion === false ? (
            <Text style={[styles.muted, styles.footer, { color: t.subtle }]}>{tm.talkIsForParticipants}</Text>
          ) : posts.isLoading ? null : posts.isError ? (
            <LoadFailed style={styles.footer} error={posts.error} onRetry={() => posts.refetch()} busy={posts.isFetching} failed={{ title: tm.discussionFailed }} />
          ) : (
            <Text style={[styles.muted, styles.footer, { color: t.subtle }]}>{tm.noEventPostsYet}</Text>
          )
        }
        ListFooterComponent={posts.isLoading || posts.isFetchingNextPage ? <Loader fill={false} /> : null}
        onEndReached={() => posts.hasNextPage && !posts.isFetchingNextPage && posts.fetchNextPage()}
        refreshControl={
          <PullRefresh
            refreshing={refreshing}
            onRefresh={async () => {
              setRefreshing(true);
              await Promise.all([event.refetch(), posts.refetch()]);
              setRefreshing(false);
            }}
          />
        }
        {...cards.listProps}
      />
    </Arrive>
  );
}

/**
 * "SKRIV NOGET…" — the group page's row (your picture, the rounded field), but
 * the field is the input itself: a tap puts the cursor in it, nothing opens.
 * Text only; the key is the box's own until the post lands, so a retry after a
 * lost answer is replayed, not posted twice.
 */
function WriteEventPost({ eventId, onPosted }: { eventId: number; onPosted: () => void }) {
  const t = useTheme();
  const tm = useT(m);
  const tg = useT(groupMessages);
  const tc = useT(common);
  const api = useApi();
  const { me } = useShell();
  const { readOnly } = useVerificationGate();
  const tv = useT(verificationMessages);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const key = useRef(newIdempotencyKey());
  const body = text.trim();

  const send = async () => {
    if (!body || sending) return;
    setSending(true);
    setError(null);
    try {
      await api.createEventPost(eventId, { bodyMarkdown: body }, key.current);
      key.current = newIdempotencyKey();
      setText("");
      onPosted();
    } catch {
      setError(tm.eventPostFailed);
    }
    setSending(false);
  };

  return (
    <View style={styles.writeWrap}>
      <View style={styles.writeRow}>
        <Avatar user={me ? { id: me.id as UserSummary["id"], name: me.name, avatar: me.avatar ?? NO_AVATAR, isBot: false, nameVerified: !!me.verifiedName } : null} size={36} />
        {readOnly ? (
          // Read-only until verified (OSO-1577): the field's look, and the sheet at its press.
          <Pressable onPress={() => void gateBlocks()} accessibilityRole="button" accessibilityLabel={tg.writeSomething} accessibilityHint={tv.gatedHint} style={[styles.writeField, styles.writeStub, { borderColor: t.border, backgroundColor: t.card }]}>
            <Text style={{ color: t.placeholder, fontSize: 15 }}>{tg.writeSomething}</Text>
          </Pressable>
        ) : (
        <TextInput
          disableFullscreenUI
          value={text}
          onChangeText={setText}
          placeholder={tg.writeSomething}
          placeholderTextColor={t.placeholder}
          accessibilityLabel={tg.writeSomething}
          multiline
          editable={!sending}
          style={[styles.writeField, { borderColor: t.border, backgroundColor: t.card, color: t.text }]}
        />
        )}
        {body.length > 0 && (
          <Pressable onPress={() => void send()} disabled={sending} accessibilityRole="button" accessibilityLabel={tm.sendEventPost} hitSlop={6} style={styles.sendButton}>
            {sending ? <ActivityIndicator color={t.primary} /> : <Ionicons name="send" size={22} color={t.primary} />}
          </Pressable>
        )}
      </View>
      {sending && <LiveText style={[styles.note, { color: t.muted }]}>{tc.sending}</LiveText>}
      {!!error && <LiveText style={[styles.note, { color: t.danger }]} accessibilityRole="alert">{error}</LiveText>}
    </View>
  );
}

const NO_AVATAR = { small: "", medium: "", large: "" };

const styles = StyleSheet.create({
  muted: { fontSize: 14, fontWeight: "400", textAlign: "center", lineHeight: 20 },

  // The header names the page ("Diskussion"); the field is the first thing under it.
  writeWrap: { paddingHorizontal: 16, paddingTop: 12, paddingBottom: 12, gap: 4 },
  writeRow: { flexDirection: "row", alignItems: "center", gap: 10 },
  writeField: { flex: 1, minHeight: 40, maxHeight: 140, borderWidth: 1, borderRadius: 20, paddingHorizontal: 14, paddingTop: 10, paddingBottom: 10, fontSize: 15 },
  writeStub: { justifyContent: "center" },
  sendButton: { minWidth: 44, minHeight: 44, alignItems: "center", justifyContent: "center" },
  note: { fontSize: 13, paddingLeft: 46 },
  gap: { height: 8 },
  listHead: { marginBottom: 8 },
  footer: { paddingVertical: 24 },
});

// A component of its own, not an arrow in the list's props: a new arrow each
// render is a new component, and the list rebuilt every gap on every render
// (seen switching group tabs, 2026-10-07).
function PostGap() {
  return <View style={styles.gap} />;
}
