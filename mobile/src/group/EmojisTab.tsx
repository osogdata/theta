import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigation } from "expo-router";
import { Image } from "expo-image";
import { ImageManipulator, SaveFormat } from "expo-image-manipulator";
import * as ImagePicker from "expo-image-picker";
import { useLayoutEffect, useRef, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, View } from "react-native";

import { MAX_EMOJI_BYTES, sanitizeEmojiName, slugifyEmojiName } from "../../../next-app/lib/emoji/upload";
import { mediaUrl } from "../ui/Avatar";
import { useApi } from "../dm/hooks";
import { useTheme } from "../ui/theme";
import { Button } from "../ui/Button";
import type { LocalFile } from "../dm/transport";
import { useConfirm } from "../ui/confirm";
import { ButtonRow, ListScreen } from "../ui/List";
import { Text, TextInput } from "../ui/Text";
import { LiveText, sayOnIos } from "../ui/LiveText";
import type { CustomEmoji, OwnEmoji } from "./api";
import { groupKey, useGroup } from "./hooks";
import { useDebounced, useRefresh, type TabProps, TabList } from "./ui";
import { Empty } from "../ui/Empty";
import { SearchField } from "../ui/SearchField";
import { useT } from "../i18n";
import m from "../i18n/messages/group";
import common from "../i18n/messages/common";
import { CARD_INSET, GUTTER } from "../ui/layout";
import { Ionicons } from "../ui/icons";
import { Arrive, Loader, LoadingScreen, useLoadGate } from "../ui/Loading";
import { useSettingsPush } from "../settings/hooks";
import { PerlerBoard, clearPerlerDraft } from "./PerlerBoard";
import perler from "../../../next-app/lib/i18n/messages/cPerler";
import { usePageColor } from "../shell/sides";

/** A search above this many (the web's). */
const SEARCH_ABOVE = 5;

/**
 * EMOJIS (next-app/app/grupper/[slug]/emojis/page.tsx): the group's own
 * emoji, "Tilføj emoji" for whoever may add one, delete where the emoji's
 * `can.delete` says so. Whether the group has its own emoji, and who may add
 * them, are set on the admin's Faner (OSO-1420, as on the web).
 */
export function EmojisTab({ group, header, refreshGroup }: TabProps) {
  const t = useTheme();
  // A white page: the side strips sideways are white too (src/shell/sides.tsx).
  usePageColor(t.bg);
  const tm = useT(m);
  const tc = useT(common);
  const { confirm, sayFailed } = useConfirm();
  const api = useApi();
  const [search, setSearch] = useState("");
  const push = useSettingsPush();
  const key = emojisKey(group.slug);
  const query = useQuery({ queryKey: key, queryFn: async () => (await api.emojis(group.slug)).data ?? [] });
  const refreshControl = useRefresh(query.refetch, refreshGroup);
  // Nothing for a second, then the loader; the rows fade in when they come.
  const gate = useLoadGate(!query.isLoading);

  const admin = group.can.administer;
  const enabled = group.customEmojisEnabled;
  const canAdd = enabled && (admin || (group.customEmojisWhoCanAdd === "members" && group.viewerMembership?.status === "active"));
  const emojis = query.data ?? [];
  const q = search.trim().toLowerCase();
  const shown = q ? emojis.filter((e) => e.shortcode.includes(q)) : emojis;

  const changed = useEmojisChanged(group);
  const remove = (e: CustomEmoji) =>
    confirm(tm.deleteEmojiTitle, tm.deleteEmojiBody(e.shortcode), tc.delete, async () => {
      try {
        await api.deleteEmoji(group.slug, e.shortcode);
        changed();
      } catch {
        sayFailed(tm.emojiDeleteFailed);
      }
    });

  const top = (
    <>
      {header}
      <View style={styles.intro}>
        <Text accessibilityRole="header" style={{ color: t.text, fontSize: 17, fontWeight: "700" }}>
          {tm.customEmojis}
        </Text>
        <Text style={{ color: t.muted, fontSize: 13, fontWeight: "400" }}>{tm.emojisIntro}</Text>
      </View>
      {canAdd && <ButtonRow icon="add-circle-outline" label={tm.addEmoji} onPress={() => push(`/grupper/${encodeURIComponent(group.slug)}/emojis-tilfoej`)} />}
      {enabled && emojis.length > SEARCH_ABOVE && <SearchField value={search} onChangeText={setSearch} placeholder={tm.searchEmojis} />}
    </>
  );

  return (
    <TabList
      style={{ backgroundColor: t.bg }}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      data={gate.show && enabled ? shown : []}
      keyExtractor={(e) => String(e.id)}
      ListHeaderComponent={top}
      renderItem={({ item: e }) => (
        <Arrive fade={gate.fade}>
        <View style={styles.row} accessible={!e.can.delete} accessibilityLabel={tm.emojiA11y(e.shortcode, e.createdBy?.name ?? tc.unknown)}>
          <Image source={{ uri: mediaUrl(e.url)! }} style={styles.emoji} contentFit="contain" accessibilityIgnoresInvertColors />
          <View style={{ flex: 1 }}>
            <Text style={{ color: t.text, fontSize: 16, fontWeight: "500" }}>:{e.shortcode}:</Text>
            <Text numberOfLines={1} style={{ color: t.muted, fontSize: 13, fontWeight: "400" }}>
              {tm.addedBy(e.createdBy?.name ?? tc.unknown)}
            </Text>
          </View>
          {e.can.delete && (
            <Pressable onPress={() => remove(e)} hitSlop={6} style={styles.trash} accessibilityRole="button" accessibilityLabel={tm.deleteEmoji(e.shortcode)}>
              <Ionicons name="trash-outline" size={20} color={t.subtle} />
            </Pressable>
          )}
        </View>
        </Arrive>
      )}
      ItemSeparatorComponent={RowSeparator}
      ListEmptyComponent={
        !enabled ? (
          <Empty title={tm.emojisOff} />
        ) : !gate.show ? <Loader /> : emojis.length === 0 ? (
          <Empty title={tm.noEmojisYet(canAdd)} />
        ) : (
          <Empty title={tm.noEmojisMatch} />
        )
      }
      refreshControl={refreshControl}
    />
  );
}

const emojisKey = (slug: string) => [...groupKey(slug), "emojis"];

/** After an emoji came or went: the tab's list, and the composers' and the reaction picker's copy of the group's emoji. */
function useEmojisChanged(group: { id: number; slug: string }) {
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: emojisKey(group.slug) });
    void qc.invalidateQueries({ queryKey: ["dm", "groupEmojis", group.id] });
    // "Dine emojis" hides the pictures a group already has.
    void qc.invalidateQueries({ queryKey: ["own-emojis"] });
  };
}

/**
 * A picked picture as an emoji file. A phone photo is megabytes and an emoji
 * is drawn at 16–28 px, so anything over the server's 2 MB (or a HEIC) is
 * scaled to 128 px PNG here rather than refused (the web's `emojiFileError`
 * has nothing left to catch); a small PNG/GIF/WebP goes as it is, so
 * transparency and animation survive.
 */
async function pickEmojiFile(): Promise<LocalFile | null> {
  const res = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ["images"], quality: 1 });
  if (res.canceled) return null;
  const a = res.assets[0];
  const name = a.fileName ?? `emoji-${Date.now()}.png`;
  const type = a.mimeType ?? "image/jpeg";
  if ((a.fileSize ?? Infinity) <= MAX_EMOJI_BYTES && /^image\/(png|gif|webp|jpeg)$/.test(type)) {
    return { uri: a.uri, name, type };
  }
  const ctx = ImageManipulator.manipulate(a.uri);
  ctx.resize(a.width >= a.height ? { width: 128, height: null } : { width: null, height: 128 });
  const saved = await (await ctx.renderAsync()).saveAsync({ format: SaveFormat.PNG });
  return { uri: saved.uri, name: name.replace(/\.[^.]+$/, "") + ".png", type: "image/png" };
}

/**
 * "Tilføj emoji", a task page over the tab (OSO-1311): picture → shortcode
 * (prefilled from the file name) → Tilføj, then back to the list.
 */
export function AddEmojiScreen({ slug: route }: { slug: string }) {
  const group = useGroup(route).data;
  if (!group) return <LoadingScreen />;
  return <AddEmoji group={group} />;
}

function AddEmoji({ group }: { group: { id: number; slug: string } }) {
  const t = useTheme();
  const tm = useT(m);
  const api = useApi();
  const navigation = useNavigation();
  const slug = group.slug;
  const added = useEmojisChanged(group);
  const [name, setName] = useState("");
  const [preview, setPreview] = useState<string | null>(null);
  const [uploadId, setUploadId] = useState<number | null>(null);
  // OSO-1530: one of your own emoji from another group, which the server copies.
  const [fromEmojiId, setFromEmojiId] = useState<number | null>(null);
  // The latest pick: an upload that finishes after a newer pick is dropped.
  const pickSeq = useRef(0);
  const [uploading, setUploading] = useState(false);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const tp = useT(perler);
  // "Lav med perler" swaps the form for the perleplade on this page.
  const [beads, setBeads] = useState(false);
  // The picture came off the perleplade, whose draft goes once the emoji exists.
  const [fromBeads, setFromBeads] = useState(false);

  useLayoutEffect(() => {
    navigation.setOptions({ title: beads ? tp.title : tm.addEmoji });
  }, [navigation, beads, tp, tm]);

  // "Dine emojis": your own from other groups, minus the pictures this one has.
  const own = useQuery({
    queryKey: ["own-emojis", group.id],
    queryFn: async () => (await api.ownEmojis(group.id)).data ?? [],
    staleTime: 60_000,
  });

  const debounced = useDebounced(name.trim(), 300);
  const check = useQuery({
    queryKey: ["emoji-shortcode", slug, debounced],
    queryFn: async () => (await api.shortcode(slug, debounced)).data,
    enabled: debounced.length >= 2,
    staleTime: 10_000,
  });
  const unavailable =
    debounced === name.trim() && check.data && !check.data.available
      ? check.data.conflict
        ? tm.shortcodeConflict(check.data.conflict)
        : tm.shortcodeUnavailable
      : null;

  const pick = async () => {
    setError(null);
    const file = await pickEmojiFile().catch(() => null);
    if (!file) return;
    await accept(file, false);
  };

  const reuse = (e: OwnEmoji) => {
    pickSeq.current++;
    setError(null);
    setUploading(false);
    setUploadId(null);
    setFromBeads(false);
    setFromEmojiId(e.id);
    setPreview(mediaUrl(e.url)!);
    setName(e.shortcode);
  };

  const accept = async (file: LocalFile, beads: boolean) => {
    const seq = ++pickSeq.current;
    setError(null);
    setPreview(file.uri);
    if (!name) setName(slugifyEmojiName(file.name));
    setUploading(true);
    setUploadId(null);
    setFromEmojiId(null);
    try {
      const id = (await api.uploadFile(file, { type: "emoji", id: group.id })).id;
      if (seq !== pickSeq.current) return;
      setUploadId(id);
      // With the upload it describes (as on the web): an earlier pick that
      // finishes last must not be taken for the beads.
      setFromBeads(beads);
    } catch {
      if (seq !== pickSeq.current) return;
      setPreview(null);
      setError(tm.imageUploadFailed);
      sayOnIos(tm.imageUploadFailed);
    } finally {
      if (seq === pickSeq.current) setUploading(false);
    }
  };

  const source = fromEmojiId != null ? { fromEmojiId } : uploadId != null ? { uploadId } : null;
  const add = async () => {
    if (!source || !name.trim() || unavailable) return;
    setCreating(true);
    try {
      await api.createEmoji(slug, { ...source, shortcode: name.trim() });
      if (fromBeads) clearPerlerDraft();
      added();
      navigation.goBack();
    } catch {
      setError(tm.emojiCreateFailed);
      // Said at each press: a second failure leaves the same text standing.
      sayOnIos(tm.emojiCreateFailed);
      setCreating(false);
    }
  };

  const ready = !!source && !!name.trim() && !uploading && !creating && !unavailable;
  // The board is not in a scroll view: one would fight the finger for every drag.
  if (beads) {
    return (
      <View style={[styles.form, { flex: 1, backgroundColor: t.ground }]}>
        <PerlerBoard
          onBack={() => setBeads(false)}
          onUse={(file) => {
            setBeads(false);
            void accept(file, true);
          }}
        />
      </View>
    );
  }
  return (
    <ListScreen contentContainerStyle={styles.form}>
      <View style={styles.formRow}>
        <Pressable
          onPress={pick}
          accessibilityRole="button"
          accessibilityLabel={preview ? tm.chooseOtherImage : tm.chooseImage}
          style={[styles.pick, { borderColor: t.border }]}
        >
          {uploading ? (
            <ActivityIndicator />
          ) : preview ? (
            <Image accessibilityIgnoresInvertColors source={{ uri: preview }} style={StyleSheet.absoluteFill} contentFit="contain" />
          ) : (
            <Ionicons name="image-outline" size={26} color={t.subtle} />
          )}
        </Pressable>
        <View style={{ flex: 1, gap: 4 }}>
          <Text style={{ color: t.muted, fontSize: 13, fontWeight: "500" }}>{tm.shortcode}</Text>
          <View style={[styles.field, { borderColor: t.border, backgroundColor: t.surface }]}>
            <Text style={{ color: t.subtle, fontSize: 16 }}>:</Text>
            <TextInput
              value={name}
              onChangeText={(v) => setName(sanitizeEmojiName(v))}
              placeholder={tm.shortcodePlaceholder}
              autoCapitalize="none"
              autoCorrect={false}
              accessibilityLabel={tm.shortcode}
              accessibilityHint={tm.shortcodeHelp}
              style={{ flex: 1, color: t.text, fontSize: 16, paddingVertical: 8 }}
            />
            <Text style={{ color: t.subtle, fontSize: 16 }}>:</Text>
          </View>
          <Text style={{ color: t.subtle, fontSize: 12 }}>{tm.shortcodeHelp}</Text>
        </View>
      </View>
      {own.data && own.data.length > 0 ? (
        <View style={{ gap: 4 }}>
          <Text style={{ color: t.muted, fontSize: 13, fontWeight: "500" }}>{tm.yourEmojis}</Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: 4 }}>
            {own.data.map((e) => (
              <Pressable
                key={e.id}
                onPress={() => reuse(e)}
                disabled={uploading}
                accessibilityRole="button"
                accessibilityLabel={tm.reuseEmoji(e.shortcode)}
                style={styles.ownEmoji}
              >
                <Image source={{ uri: mediaUrl(e.url)! }} style={styles.emoji} contentFit="contain" accessibilityIgnoresInvertColors />
              </Pressable>
            ))}
          </ScrollView>
        </View>
      ) : null}
      <View style={styles.beadsRow}>
        <Button label={tp.makeWithBeads} variant="outline" size="small" icon="color-palette-outline" onPress={() => setBeads(true)} />
      </View>
      {error ? (
        <LiveText quietOnIos style={{ color: t.danger, fontSize: 14 }}>
          {error}
        </LiveText>
      ) : unavailable ? (
        // From a check while you type the shortcode.
        <LiveText quietOnIos style={{ color: t.warn, fontSize: 14 }}>
          {unavailable}
        </LiveText>
      ) : null}
      <View style={styles.buttons}>
        <Button label={creating ? tm.creating : tm.add} onPress={add} disabled={!ready && !creating} busy={creating} />
      </View>
    </ListScreen>
  );
}

const styles = StyleSheet.create({
  intro: { paddingHorizontal: CARD_INSET + GUTTER, paddingTop: 8, paddingBottom: 4, gap: 2 },
  row: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: CARD_INSET + GUTTER, paddingVertical: 8, minHeight: 56 },
  emoji: { width: 36, height: 36 },
  trash: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  sep: { height: StyleSheet.hairlineWidth, marginLeft: CARD_INSET + GUTTER + 48 },
  form: { padding: 16, gap: 14 },
  formRow: { flexDirection: "row", alignItems: "flex-end", gap: 12 },
  pick: { width: 64, height: 64, borderRadius: 12, borderWidth: 2, borderStyle: "dashed", alignItems: "center", justifyContent: "center", overflow: "hidden" },
  field: { flexDirection: "row", alignItems: "center", gap: 2, borderWidth: 1, borderRadius: 10, paddingHorizontal: 10 },
  buttons: { flexDirection: "row", justifyContent: "flex-end", gap: 8 },
  beadsRow: { flexDirection: "row" },
  ownEmoji: { width: 44, height: 44, borderRadius: 10, alignItems: "center", justifyContent: "center" },
});

// A component of its own, not an arrow in the list's props: a new arrow each
// render is a new component, and the list rebuilt every gap on every render
// (seen switching group tabs, 2026-10-07).
function RowSeparator() {
  const t = useTheme();
  return <View style={[styles.sep, { backgroundColor: t.border }]} />;
}
