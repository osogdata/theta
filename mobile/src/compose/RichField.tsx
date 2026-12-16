import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Platform, Pressable, StyleSheet, UIManager, View, type StyleProp, type TextStyle, type ViewStyle } from "react-native";
import type { EnrichedInputStyle, EnrichedTextInputInstance, OnChangeStateEvent } from "react-native-enriched-html";

import { MentionList, MentionSuggestions, useMentionTyping } from "../comments/ComposerParts";
import type { MentionSource } from "../comments/hooks";
import { fromMarkdown, keptMentions, toMarkdown, type Mention } from "../comments/mentions";
import { useTheme, type Theme } from "../ui/theme";
import { TextField } from "../ui/TextField";
import { Button } from "../ui/Button";
import { useT } from "../i18n";
import common from "../i18n/messages/common";
import compose from "../i18n/messages/compose";
import { Ionicons } from "../ui/icons";
import { interFace, Text, TextInput } from "../ui/Text";
import { LiveText, sayOnIos } from "../ui/LiveText";
import { showKeyboardFor } from "../dm/keyboard";
import { applyMarkdown, continueList, FORMAT_TOOLS, type MarkdownTool } from "./markdownTools";
import { markdownSpans } from "./MarkdownSpans";
import { htmlToMarkdown, insertText, linkHref, markdownToHtml, mentionAttributes, plainText, rechipAll, unchip, type Rich } from "./richMarkdown";

/**
 * THE RICH-TEXT BOX IS IN THE BINARY (OSO-1297): react-native-enriched-html's
 * Fabric view, from the store build that added it. An older binary (1.0.6
 * and before, reached by an EAS Update) or Expo Go has no such view, and
 * mounting it would crash: there the field stays the markdown TextInput with
 * its formatting row (`markdownSpans`). The web preview has the library's
 * Tiptap editor. Required, not imported, so an old binary never loads it.
 */
export const RICH_EDITOR = Platform.OS === "web" || UIManager.hasViewManagerConfig("EnrichedTextInputView");
const Enriched = RICH_EDITOR ? (require("react-native-enriched-html") as typeof import("react-native-enriched-html")) : null;

/**
 * The box's line height, but not on Android: there it is given to the typed
 * text and not to the placeholder, so the first letter typed moved the text
 * down from where the placeholder stood. Android keeps the font's own line
 * spacing, as the shared TextField does.
 */
function lineHeightOf(lineHeight: number): { lineHeight?: number } {
  return Platform.OS === "android" ? {} : { lineHeight };
}

/**
 * A stored body (its markdown, the names behind its tokens) as the field's
 * value: the stored markdown itself for the rich-text box, so every token
 * keeps its id; `@Name`s and the people for the markdown field.
 */
export function fieldOf(md: string, labels: Map<string, string>): Rich {
  if (!RICH_EDITOR) return fromMarkdown(md, labels);
  return { text: md, mentions: [], labels: [...labels].map(([id, name]) => ({ id: id === "alle" ? "alle" : Number(id), name })) };
}

/** The value as stored markdown and the names behind its tokens, whichever field made it. */
function storedOf(v: Rich): { md: string; labels: Map<string, string> } {
  const labels = new Map<string, string>();
  for (const m of v.labels ?? v.mentions) labels.set(String(m.id), m.full ?? m.name);
  return { md: v.labels ? v.text : toMarkdown(v.text, v.mentions), labels };
}

/**
 * Markdown the editor writes back differently without a change by anybody:
 * the iPhone editor joins two bold (or italic) runs the web kept apart with a
 * zero-width space, and the Android one drops trailing newlines.
 */
const settled = (md: string) => md.replace(/\*\*\u200b\*\*/g, "").replace(/(^|[^*])\*\u200b\*(?=[^*]|$)/g, "$1").replace(/\n+$/, "");

type Options = {
  value: Rich;
  onChange: (next: Rich) => void;
  /** The field's accessible name. */
  label: string;
  placeholder: string;
  /** Whose members a mention looks among (a groupless event's people, OSO-1643): none, no mentions. */
  groupId?: MentionSource;
  /** `@alle` among the suggestions (a moderator's new post). */
  allowAll?: boolean;
  /** An anonymous post: @alle is not sent as a mention, so it is not drawn as one either. */
  noAll?: boolean;
  size: number;
  lineHeight: number;
  minHeight: number;
  autoFocus?: boolean;
  /** The field's own padding and the like. */
  style?: StyleProp<TextStyle>;
  /** The formatting row's look where it sits. */
  rowStyle?: StyleProp<ViewStyle>;
  toolHeight?: number;
};

/**
 * A BODY FIELD WITH ITS FORMATTING ROW: the post composer's and the event
 * form's description and FAQ answers (src/events/MarkdownField.tsx). The
 * pieces come back apart, so each screen puts them where it puts them (the
 * composer keeps the row and the suggestions over the keyboard). The value is
 * markdown either way, so drafts, edits and what is sent are as before.
 */
export function useRichField(o: Options): {
  input: ReactNode;
  suggestions: ReactNode;
  tools: ReactNode;
  /** Type `s` at the caret (an emoji). */
  insert: (s: string) => void;
  /** The "@" button: a mention starts at the caret. */
  startMention: () => void;
  focus: () => void;
  /** `Keyboard.dismiss()` does not reach the rich-text box (the library's known limitation). */
  blur: () => void;
} {
  // Fixed for the app's run, so the same hooks run every render.
  return RICH_EDITOR ? useEnriched(o) : useMarkdownBox(o);
}

/**
 * The formatting row, the post composer's (`FORMAT_TOOLS`): each tool pressed shows as selected.
 * The comment box (src/comments/CommentBox.tsx, OSO-1592) draws it over its own markdown field.
 */
export function FormatRow({ t, active = NONE, blocked = NONE, onPress, style, toolHeight = 44 }: { t: Theme; active?: Set<MarkdownTool>; blocked?: Set<MarkdownTool>; onPress: (tool: MarkdownTool) => void; style?: StyleProp<ViewStyle>; toolHeight?: number }) {
  const tc = useT(compose);
  return (
    <View style={[styles.row, style]} accessibilityRole="toolbar" accessibilityLabel={tc.formatting}>
      {FORMAT_TOOLS.map(([tool, glyph, name]) => {
        const on = active.has(tool);
        const off = blocked.has(tool);
        const color = on ? t.primary : t.muted;
        return (
          <Pressable
            key={tool}
            onPress={() => onPress(tool)}
            disabled={off}
            style={[styles.tool, { height: toolHeight }, off && { opacity: 0.4 }]}
            accessibilityRole="button"
            accessibilityLabel={tc[name]}
            accessibilityState={{ selected: on, disabled: off }}
            // The row's buttons must not take the focus from the text on the web either.
            {...(Platform.OS === "web" ? ({ onMouseDown: (e: { preventDefault: () => void }) => e.preventDefault() } as object) : null)}
          >
            <View style={[styles.toolInner, on && { backgroundColor: t.primaryMuted }]}>
              {glyph.startsWith("icon:") ? (
                <Ionicons name={glyph.slice(5) as keyof typeof Ionicons.glyphMap} size={20} color={color} />
              ) : (
                <Text style={[styles.glyph, { color }, tool === "italic" && { fontStyle: "italic" }]}>{glyph}</Text>
              )}
            </View>
          </Pressable>
        );
      })}
    </View>
  );
}

const NONE = new Set<MarkdownTool>();

/** The rich-text box: the editor holds HTML, the value follows it as markdown. */
function useEnriched(o: Options) {
  const t = useTheme();
  const tc = useT(compose);
  const tcommon = useT(common);
  const ref = useRef<EnrichedTextInputInstance>(null);
  const wrap = useRef<View>(null);
  const [initial] = useState(() => {
    const { md, labels } = storedOf(o.value);
    const html = markdownToHtml(md, labels);
    return (o.noAll && unchip(html, "alle")) || html;
  });
  // `sent`: the markdown last handed up (not the value, which a render may not have caught up with).
  const latest = useRef({ sent: storedOf(o.value).md, html: initial, text: plainText(initial), onChange: o.onChange, unchipped: false });
  latest.current.onChange = o.onChange;
  // At the end, as the editor puts its caret: the iPhone drops that first selection event (emoji, link row).
  const sel = useRef({ start: latest.current.text.length, end: latest.current.text.length, text: "" });
  const linkAt = useRef<{ start: number; end: number } | null>(null);
  const [state, setState] = useState<OnChangeStateEvent | null>(null);
  const [query, setQuery] = useState<string | null>(null);
  const [link, setLink] = useState<{ text: string; url: string; invalid: boolean; start: number; end: number } | null>(null);

  // The web build's editor takes no accessible name: its text box gets the field's.
  useLayoutEffect(() => {
    if (Platform.OS !== "web") return;
    const box = (wrap.current as unknown as HTMLElement | null)?.querySelector?.("[contenteditable]");
    box?.setAttribute("aria-label", o.label);
    box?.setAttribute("role", "textbox");
    box?.setAttribute("aria-multiline", "true");
  }, [o.label]);

  // The stored markdown straight from the chips' ids (never matched by name), with the names for a draft.
  const onHtml = (html: string) => {
    latest.current.html = html;
    const { markdown, labels } = htmlToMarkdown(html);
    // Only a change: an edit opened and left alone stays unchanged (not "Kassér ændringer?").
    if (settled(markdown) === settled(latest.current.sent)) return;
    latest.current.sent = markdown;
    latest.current.onChange({ text: markdown, mentions: [], labels });
  };

  // Turned anonymous: an @alle chip becomes the text it is sent as. Turned
  // back, every `@alle` is the chip again, as the markdown field drew it.
  useEffect(() => {
    const was = latest.current;
    const html = o.noAll ? unchip(was.html, "alle") : was.unchipped ? rechipAll(was.html) : null;
    if (o.noAll && html) was.unchipped = true;
    if (!o.noAll) was.unchipped = false;
    if (html) ref.current?.setValue(html);
  }, [o.noAll]);

  const is = (k: keyof OnChangeStateEvent) => !!state && (state[k] as { isActive?: boolean }).isActive === true;
  const blockedBy = (k: keyof OnChangeStateEvent) => !!state && (state[k] as { isBlocking?: boolean }).isBlocking === true;
  const active = new Set<MarkdownTool>();
  if (["h1", "h2", "h3", "h4", "h5", "h6"].some((h) => is(h as keyof OnChangeStateEvent))) active.add("heading");
  if (is("unorderedList")) active.add("bullet");
  if (is("orderedList")) active.add("numbered");
  if (is("bold")) active.add("bold");
  if (is("italic")) active.add("italic");
  if (is("link") || link) active.add("link");
  const blocked = new Set<MarkdownTool>();
  if (blockedBy("bold")) blocked.add("bold");
  if (blockedBy("italic")) blocked.add("italic");
  if (blockedBy("link")) blocked.add("link");

  const format = (tool: MarkdownTool) => {
    const e = ref.current;
    if (!e) return;
    // Pressed on another level's heading (a `# ` from the web) it takes that one off, as its pressed look says.
    if (tool === "heading") {
      const level = ([1, 3, 4, 5, 6] as const).find((n) => is(`h${n}`));
      if (level === 1) e.toggleH1();
      else if (level === 3) e.toggleH3();
      else if (level === 4) e.toggleH4();
      else if (level === 5) e.toggleH5();
      else if (level === 6) e.toggleH6();
      else e.toggleH2();
    } else if (tool === "bullet") e.toggleUnorderedList();
    else if (tool === "numbered") e.toggleOrderedList();
    else if (tool === "bold") e.toggleBold();
    else if (tool === "italic") e.toggleItalic();
    // A format is for what comes next: after Back the keyboard comes back for it.
    if (tool !== "link") return void e.focus();
    if (link) setLink(null);
    // Pressed on a link it takes the link off, keeping its text (the web's).
    else if (is("link") && linkAt.current) e.removeLink(linkAt.current.start, linkAt.current.end);
    else setLink({ text: sel.current.text, url: "", invalid: false, start: sel.current.start, end: sel.current.end });
  };

  const insertLink = () => {
    if (!link) return;
    const href = linkHref(link.url);
    if (!href) {
      setLink({ ...link, invalid: true });
      // Said at each press: a second Tilføj leaves the same text standing.
      return sayOnIos(tc.linkInvalid);
    }
    ref.current?.setLink(link.start, link.end, link.text.trim() || link.url.trim(), href);
    setLink(null);
    ref.current?.focus();
  };

  const input = Enriched ? (
    <View ref={wrap}>
      <Enriched.EnrichedTextInput
        ref={ref}
        defaultValue={initial}
        placeholder={o.placeholder}
        placeholderTextColor={t.placeholder}
        autoFocus={o.autoFocus}
        accessibilityLabel={o.label}
        mentionIndicators={["@"]}
        cursorColor={t.primary}
        selectionColor={t.primary}
        scrollEnabled={false}
        // One flat object: the web build reads the style as one, not an array.
        style={StyleSheet.flatten([{ fontSize: o.size, ...lineHeightOf(o.lineHeight), color: t.text, fontFamily: interFace().fontFamily, minHeight: o.minHeight }, o.style]) as EnrichedInputStyle}
        htmlStyle={{
          h1: { fontSize: Math.round(o.size * 1.4), bold: true },
          h2: { fontSize: Math.round(o.size * 1.2), bold: true },
          h3: { fontSize: Math.round(o.size * 1.1), bold: true },
          a: { color: t.primary, textDecorationLine: "underline" },
          mention: { color: t.primary, backgroundColor: "transparent", textDecorationLine: "none" },
          // `marginLeft` is not the marker's left edge (OSO-1360): the iPhone ends the bullet
          // there and centres the number on it, so a small one draws them past the box's left
          // edge, where they are cut off. Room for the bullet, and for half of a "10.".
          ul: { bulletColor: t.text, bulletSize: 6, marginLeft: 12, gapWidth: 12 },
          ol: { markerColor: t.text, marginLeft: 16, gapWidth: 12 },
        }}
        onChangeHtml={(e) => onHtml(e.nativeEvent.value)}
        onChangeText={(e) => {
          latest.current.text = e.nativeEvent.value;
        }}
        onChangeState={(e) => setState(e.nativeEvent)}
        onChangeSelection={(e) => {
          sel.current = e.nativeEvent;
        }}
        onLinkDetected={(e) => {
          linkAt.current = { start: e.start, end: e.end };
        }}
        onStartMention={() => setQuery("")}
        onChangeMention={(e) => setQuery(e.text)}
        onEndMention={() => setQuery(null)}
      />
    </View>
  ) : null;

  const suggestions =
    o.groupId !== undefined ? (
      <MentionList
        groupId={o.groupId}
        query={query}
        allowAll={o.allowAll}
        t={t}
        onChoose={(m) => {
          ref.current?.setMention("@", `@${m.name}`, mentionAttributes({ id: m.id }));
          setQuery(null);
        }}
      />
    ) : null;

  const tools = (
    <>
      {link && (
        <View style={[styles.link, { borderTopColor: t.border }]} accessibilityLabel={tc.insertLink}>
          <TextField value={link.text} onChangeText={(text) => setLink({ ...link, text })} placeholder={tc.linkTextLabel} accessibilityLabel={tc.linkTextLabel} autoFocus={!link.text} returnKeyType="next" />
          <TextField
            value={link.url}
            onChangeText={(url) => setLink({ ...link, url, invalid: false })}
            placeholder={tc.linkUrl}
            accessibilityLabel={tc.linkUrl}
            keyboardType="url"
            autoCapitalize="none"
            autoCorrect={false}
            autoFocus={!!link.text}
            onSubmitEditing={insertLink}
            returnKeyType="done"
            invalid={link.invalid}
          />
          {link.invalid && (
            <LiveText quietOnIos style={{ color: t.danger, fontSize: 13 }} accessibilityRole="alert">
              {tc.linkInvalid}
            </LiveText>
          )}
          <View style={styles.linkButtons}>
            <Pressable onPress={() => setLink(null)} style={styles.linkButton} accessibilityRole="button">
              <Text style={{ color: t.muted, fontWeight: "500" }}>{tcommon.cancel}</Text>
            </Pressable>
            <Button label={tc.insertLink} onPress={insertLink} />
          </View>
        </View>
      )}
      <FormatRow t={t} active={active} blocked={blocked} onPress={format} style={o.rowStyle} toolHeight={o.toolHeight} />
    </>
  );

  return {
    input,
    suggestions,
    tools,
    insert: (s: string) => {
      const e = ref.current;
      if (!e) return;
      const { html, text } = latest.current;
      // Where the editor's caret is in our reading of its HTML; if the two ever disagree, at the end rather than somewhere wrong.
      const known = plainText(html) === text;
      const at = known ? Math.min(sel.current.start, text.length) : plainText(html).length;
      e.setValue(insertText(html, at, s));
      e.setSelection(at + s.length, at + s.length);
    },
    startMention: () => {
      ref.current?.focus();
      ref.current?.startMention("@");
    },
    focus: () => ref.current?.focus(),
    blur: () => ref.current?.blur(),
  };
}

/** The markdown field, for a binary without the rich-text box: the text is the markdown, drawn as it will look. */
function useMarkdownBox(o: Options) {
  const t = useTheme();
  const tc = useT(compose);
  const box = useRef<TextInput>(null);
  const { text, mentions } = o.value;
  const [sel, setSel] = useState({ start: text.length, end: text.length });
  const typing = useMentionTyping();
  const change = (next: string, nextMentions = mentions) => o.onChange({ text: next, mentions: keptMentions(next, nextMentions) });
  const select = (start: number, end: number) => {
    setSel({ start, end });
    requestAnimationFrame(() => box.current?.setSelection(start, end));
  };
  const format = (tool: MarkdownTool) => {
    const at = { start: Math.min(sel.start, text.length), end: Math.min(sel.end, text.length) };
    const next = applyMarkdown(text, at, tool, tc.linkText);
    change(next.text);
    showKeyboardFor(box.current);
    select(next.sel.start, next.sel.end);
  };
  const insert = (s: string) => {
    const at = Math.min(sel.end, text.length);
    change(text.slice(0, at) + s + text.slice(at));
    setSel({ start: at + s.length, end: at + s.length });
  };

  const input = (
    <TextInput
      ref={box}
      multiline
      scrollEnabled={false}
      placeholder={o.placeholder}
      accessibilityLabel={o.label}
      autoFocus={o.autoFocus}
      onChangeText={(s) => {
        // Enter in a list item starts the next one (OSO-1291), the caret after its marker.
        const list = sel.start === sel.end ? continueList(text, s, sel.end) : null;
        const typed = typing(text, list?.text ?? s, mentions);
        change(typed.text, typed.mentions);
        if (list) select(list.caret, list.caret);
      }}
      onSelectionChange={(e) => setSel(e.nativeEvent.selection)}
      style={[{ fontSize: o.size, ...lineHeightOf(o.lineHeight), minHeight: o.minHeight, color: t.text, textAlignVertical: "top" }, o.style]}
    >
      {markdownSpans(text, o.noAll ? mentions.filter((m) => m.id !== "alle") : mentions, t, o.size)}
    </TextInput>
  );
  const suggestions =
    o.groupId !== undefined ? (
      <MentionSuggestions
        groupId={o.groupId}
        text={text}
        caret={sel.end}
        mentions={mentions}
        allowAll={o.allowAll}
        t={t}
        onPick={(next) => {
          setSel({ start: next.caret, end: next.caret });
          o.onChange({ text: next.text, mentions: next.mentions });
        }}
      />
    ) : null;

  return {
    input,
    suggestions,
    tools: <FormatRow t={t} active={NONE} blocked={NONE} onPress={format} style={o.rowStyle} toolHeight={o.toolHeight} />,
    insert,
    // "@" starts a mention, which only counts at the start of a word.
    startMention: () => {
      const before = text.slice(0, Math.min(sel.end, text.length));
      insert(before && !/[\s(]$/.test(before) ? " @" : "@");
      showKeyboardFor(box.current);
    },
    focus: () => showKeyboardFor(box.current),
    blur: () => box.current?.blur(),
  };
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", justifyContent: "space-around", alignItems: "center" },
  tool: { minWidth: 44, alignItems: "center", justifyContent: "center" },
  toolInner: { minWidth: 36, height: 32, borderRadius: 8, alignItems: "center", justifyContent: "center" },
  glyph: { fontSize: 17, fontWeight: "700" },
  link: { gap: 8, paddingHorizontal: 12, paddingVertical: 8, borderTopWidth: StyleSheet.hairlineWidth },
  linkButtons: { flexDirection: "row", justifyContent: "flex-end", gap: 8 },
  linkButton: { minHeight: 44, minWidth: 44, paddingHorizontal: 16, borderRadius: 10, alignItems: "center", justifyContent: "center" },
});
