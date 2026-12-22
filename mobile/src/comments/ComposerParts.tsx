import { Image } from "expo-image";
import { useEffect, useRef } from "react";
import { AccessibilityInfo, Platform, Pressable, ScrollView, StyleSheet, View } from "react-native";

import { domainOf } from "../../../next-app/lib/linkDetect";
import { describable } from "../../../next-app/lib/altText";
import { Avatar, mediaUrl } from "../ui/Avatar";
import type { Draft } from "../dm/attachments";
import type { Theme } from "../ui/theme";
import { useLinkPreview } from "../post/hooks";
import { describe } from "../post/LinkPreviewCard";
import type { Attachment, Block, Inline, UserSummary } from "../post/types";
import { Text } from "../ui/Text";
import { Emoji } from "../post/Emoji";
import { useGroupEmojis, useMentionCandidates, type MentionSource } from "./hooks";
import { mentionAllRank, pickMention, trimMention, type Mention } from "./mentions";
import { mentionStep, type MentionOpen } from "./mentionSession";
import { useLocale, useT } from "../i18n";
import messages from "../i18n/messages/comments";
import { Ionicons } from "../ui/icons";
import { useFailedUrl } from "../ui/useFailedUrl";

/**
 * The pieces the post screen's comment box (CommentBox.tsx) and the post
 * composer (src/compose/PostComposer.tsx) both draw: the @-mention
 * suggestions, the link-preview card with its ✕ (the link is looked up once
 * typing settles: group/ui.tsx `useDebounced`), the group's own emoji written
 * in the text as their pictures, and what an existing body's mentions and
 * attachments turn back into when it is edited.
 */

type Named = UserSummary & { name: string };

/**
 * The people matching the `@que` at the caret (group members), five at most;
 * a pick puts `@Name ` in its place. `allowAll` offers `@alle` too, ranked as
 * the web ranks it (`mentionAllRank`) — the comment box never does.
 *
 * THE QUERY GOES ON PAST A SPACE while somebody matches (OSO-2363, "@chem
 * niels"), so it is carried from change to change (`mentionStep`): in refs,
 * worked out as the box renders, since it follows the text and the caret the
 * box already re-renders for. A pick ends it.
 */
export function MentionSuggestions({ groupId, text, caret, mentions, allowAll = false, t, onPick }: { groupId: MentionSource; text: string; caret: number; mentions: Mention[]; allowAll?: boolean; t: Theme; onPick: (next: { text: string; caret: number; mentions: Mention[] }) => void }) {
  const open = useRef<MentionOpen | null>(null);
  const shown = useRef<{ query: string; any: boolean } | null>(null);
  const query = mentionStep(open.current, text, caret, shown.current);
  open.current = query;
  return (
    <MentionList
      groupId={groupId}
      query={query?.query ?? null}
      allowAll={allowAll}
      t={t}
      onShown={(drawn) => {
        shown.current = drawn;
      }}
      onChoose={(m) => {
        open.current = null;
        onPick(pickMention(text, query!, caret, mentions, m));
      }}
    />
  );
}

/**
 * The suggestion rows for a `query` (null: none). The rich-text box
 * (src/compose/RichField.tsx) has its own query from the editor, and puts the
 * chosen person in itself.
 */
export function MentionList({ groupId, query, allowAll = false, t, onChoose, onShown }: { groupId: MentionSource; query: string | null; allowAll?: boolean; t: Theme; onChoose: (m: Mention) => void; onShown?: (drawn: { query: string; any: boolean }) => void }) {
  const tm = useT(messages);
  const people = useMentionCandidates(groupId, query).data.filter((u): u is Named => !!u.name).slice(0, 5);
  // Whether anybody was listed for this query: a space typed after one nobody matched closes it.
  useEffect(() => {
    if (query !== null) onShown?.({ query, any: people.length > 0 });
  });
  if (query === null) return null;
  const rank = mentionAllRank(query, allowAll, people.length);
  // "alle" is the server's @-everyone token, not a word to translate. i18n-ignore
  const rows: (Named | "alle")[] = rank === "first" ? ["alle", ...people] : rank === "last" ? [...people, "alle"] : people;
  if (!rows.length) return null;
  return (
    // On the web a press would take the focus from the box first, and the rich-text box ends its mention on blur.
    <View style={[styles.mentions, { borderColor: t.border, backgroundColor: t.bg }]} accessibilityLabel={tm.mentionSuggestions} {...(Platform.OS === "web" ? ({ onMouseDown: (e: { preventDefault: () => void }) => e.preventDefault() } as object) : null)}>
      {rows.map((u) =>
        u === "alle" ? (
          <Pressable key="alle" onPress={() => onChoose({ id: "alle", name: "alle" })} style={({ pressed }) => [styles.mention, pressed && { backgroundColor: t.surface }]} accessibilityRole="button" accessibilityLabel={tm.mentionEveryone} accessibilityHint={tm.notifyEveryone}>
            <View style={[styles.everyone, { backgroundColor: t.primaryMuted }]}>
              <Ionicons name="people" size={16} color={t.primary} />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={{ color: t.text, fontSize: 15 }}>alle</Text>
              <Text style={{ color: t.muted, fontSize: 12 }}>{tm.notifyEveryone}</Text>
            </View>
          </Pressable>
        ) : (
          <Pressable key={u.id} onPress={() => onChoose({ id: u.id, name: u.name })} style={({ pressed }) => [styles.mention, pressed && { backgroundColor: t.surface }]} accessibilityRole="button" accessibilityLabel={tm.mention(u.name)}>
            <Avatar user={u} size={28} />
            <Text style={{ color: t.text, fontSize: 15 }} numberOfLines={1}>
              {u.name}
            </Text>
          </Pressable>
        ),
      )}
    </View>
  );
}

/** The composer's card for the first link, compact, with the web's ✕ ("Fjern forhåndsvisning"). */
export function ComposerLinkPreview({ url, t, onDismiss }: { url: string; t: Theme; onDismiss: () => void }) {
  const tm = useT(messages);
  const locale = useLocale();
  const { data } = useLinkPreview(url);
  // A picture that does not load leaves no grey square behind (OSO-1178, as `LinkPreviewCard`).
  const [live, fail] = useFailedUrl();
  const d = data ? describe(data, locale) : undefined;
  if (!d) return null;
  const image = live(mediaUrl(d.image));
  return (
    <View style={[styles.preview, { borderColor: t.border }]}>
      {image && (
        <View style={[styles.previewImage, { backgroundColor: t.surface }]}>
          <Image accessibilityIgnoresInvertColors source={{ uri: image }} style={StyleSheet.absoluteFill} contentFit="cover" onError={() => fail(image)} />
        </View>
      )}
      {d.user && <Avatar user={d.user} size={44} />}
      <View style={{ flex: 1 }}>
        <Text style={{ color: t.text, fontWeight: "600" }} numberOfLines={1}>
          {d.title}
        </Text>
        <Text style={{ color: t.muted, fontSize: 12 }} numberOfLines={1}>
          {d.eyebrow || domainOf(url)}
        </Text>
      </View>
      <Pressable onPress={onDismiss} hitSlop={10} style={styles.icon} accessibilityRole="button" accessibilityLabel={tm.removePreview}>
        <Ionicons name="close" size={20} color={t.muted} />
      </Pressable>
    </View>
  );
}

/** A `:shortcode:` as the server reads one (backend/src/lib/markdown.ts, next-app/lib/emoji/shortcode.ts). */
const SHORTCODE = /:([a-z0-9_-]{2,50}):/g;

/**
 * THE GROUP'S OWN EMOJI IN THE TEXT, AS PICTURES (OSO-1586). The comment field
 * is a plain TextInput, which cannot draw a picture among its letters: there a
 * custom emoji stays the `:shortcode:` that is sent. So each one the group
 * really has, picked or typed, is shown over the field as the picture it
 * becomes, beside its shortcode. One the group does not have is not shown, as
 * the server leaves it text.
 */
export function EmojiPreview({ groupId, text, t }: { groupId: number; text: string; t: Theme }) {
  const names = [...new Set(Array.from(text.matchAll(SHORTCODE), (m) => m[1]))];
  const { data } = useGroupEmojis(groupId, names.length > 0);
  const shown = (data ?? []).filter((e) => names.includes(e.shortcode)).sort((a, b) => names.indexOf(a.shortcode) - names.indexOf(b.shortcode));
  if (!shown.length) return null;
  return (
    // One row that scrolls, as the attachment tray: many emoji must not push the field down.
    <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0 }} contentContainerStyle={styles.emojis} keyboardShouldPersistTaps="handled">
      {shown.map((e) => (
        <View key={e.shortcode} style={styles.emoji} accessible accessibilityRole="image" accessibilityLabel={`:${e.shortcode}:`}>
          <Emoji emoji={e.shortcode} url={e.url} size={24} />
          <Text style={{ color: t.muted, fontSize: 13 }}>{`:${e.shortcode}:`}</Text>
        </View>
      ))}
    </ScrollView>
  );
}

/**
 * A box's typing, with mentions: Backspace into one drops its last word
 * (OSO-1127, `trimMention`) and says so to a screen reader. The new text, and
 * the new mentions when they changed.
 */
export function useMentionTyping() {
  const tm = useT(messages);
  return (prev: string, next: string, mentions: Mention[]): { text: string; mentions?: Mention[] } => {
    const cut = trimMention(prev, next, mentions);
    if (!cut) return { text: next };
    if (cut.name) AccessibilityInfo.announceForAccessibility(tm.mentionTrimmed(cut.name));
    return cut;
  };
}

/** The names behind a body's mention blocks (OSO-777), when it has them. */
export function blockMentions(blocks: Block[] | null | undefined): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (n: Block | Inline): void => {
    if (n.type === "mention") {
      // The longest per id: a trimmed mention (OSO-1127) must not stand in for the full name.
      const id = n.userId === null ? "alle" : String(n.userId);
      if (n.name.length > (out.get(id)?.length ?? 0)) out.set(id, n.name);
    }
    if ("content" in n) n.content.forEach(walk);
    if (n.type === "blockquote") n.blocks.forEach(walk);
    if (n.type === "list") n.items.forEach((item) => item.forEach(walk));
  };
  (blocks ?? []).forEach(walk);
  return out;
}

/** An existing attachment in the tray, already uploaded (editing keeps it unless removed). */
export function attachmentDraft(a: Attachment): Draft {
  return {
    key: `a${a.uploadId}`,
    uri: mediaUrl(a.renditions?.thumb ?? a.posterUrl ?? a.url) ?? "",
    name: a.filename,
    type: a.contentType ?? "application/octet-stream",
    isImage: a.kind === "image",
    // A video already on the server is not re-read for a thumbnail: its poster is the tile.
    isVideo: false,
    duration: null,
    progress: 1,
    uploadId: a.uploadId,
    failed: false,
    // Seeded so an edit shows, and can change, what was written (OSO-1339).
    kind: a.kind,
    ...(describable(a.kind) ? { altText: a.altText ?? "" } : {}),
  };
}

const styles = StyleSheet.create({
  mentions: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 12, marginBottom: 8, overflow: "hidden" },
  mention: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 12, minHeight: 44 },
  everyone: { width: 28, height: 28, borderRadius: 14, alignItems: "center", justifyContent: "center" },
  preview: { flexDirection: "row", alignItems: "center", gap: 10, borderWidth: StyleSheet.hairlineWidth, borderRadius: 12, padding: 6, marginBottom: 8 },
  previewImage: { width: 44, height: 44, borderRadius: 8, overflow: "hidden" },
  emojis: { gap: 12, paddingHorizontal: 6, paddingBottom: 8 },
  emoji: { flexDirection: "row", alignItems: "center", gap: 4 },
  icon: { width: 38, height: 38, alignItems: "center", justifyContent: "center" },
});
