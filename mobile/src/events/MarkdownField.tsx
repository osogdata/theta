import { StyleSheet, View } from "react-native";

import type { MentionSource } from "../comments/hooks";
import { useRichField } from "../compose/RichField";
import { useTheme } from "../ui/theme";
import { Text, type TextInput } from "../ui/Text";
import type { Rich } from "./formRules";

/**
 * A DESCRIPTION BOX (OSO-1268): the event's description or an FAQ answer,
 * with the post composer's formatting row and @-mentions of `groupId`'s
 * members, as the web's RichTextInput there (`hideMentionAll`: an event
 * description is not a group post, so no @alle). A rich-text box where the
 * app has one, the markdown field before (src/compose/RichField.tsx, OSO-1297).
 * It starts `lines` high and grows with the text; the formatting row sits
 * under it, so the field reads as a field.
 */
export function MarkdownField({ value, onChange, label, heading, placeholder, groupId, lines = 3 }: {
  value: Rich;
  onChange: (next: Rich) => void;
  /** Its accessible name. */
  label: string;
  /** A visible label over the text, as a FieldRow's (Opret gruppe's "Om gruppen"). */
  heading?: string;
  placeholder: string;
  /** Whose members a mention looks among: none until a group is chosen; a groupless event's people (OSO-1643). */
  groupId?: MentionSource;
  lines?: number;
}) {
  const t = useTheme();
  const field = useRichField({
    value,
    onChange,
    label,
    placeholder,
    groupId,
    size: 16,
    lineHeight: LINE,
    minHeight: lines * LINE + (heading ? PAD_TOP_HEADED : PAD) + PAD,
    style: [styles.input, heading ? styles.headed : null],
    rowStyle: [styles.tools, { borderTopColor: t.border }],
  });
  return (
    <View>
      {/* The field's own label says it to a screen reader. */}
      {heading ? <Text aria-hidden style={[styles.heading, { color: t.muted }]}>{heading}</Text> : null}
      {field.input}
      {field.suggestions}
      {field.tools}
    </View>
  );
}

/**
 * Put a field's selection somewhere: React Native's `setSelection`, or on the
 * web preview the textarea's own `setSelectionRange` (react-native-web has no
 * `setSelection` and threw), as PasswordInput does.
 */
export function selectIn(el: TextInput | null, start: number, end: number) {
  if (!el) return;
  if (typeof el.setSelection === "function") el.setSelection(start, end);
  else (el as unknown as HTMLTextAreaElement).setSelectionRange?.(start, end);
}

const LINE = 22;
const PAD = 10;
const PAD_TOP_HEADED = 4;

const styles = StyleSheet.create({
  tools: { borderTopWidth: StyleSheet.hairlineWidth },
  // FieldRow's label and spacing (src/ui/List.tsx), so it sits in a card with them.
  heading: { fontSize: 13, fontWeight: "500", paddingHorizontal: 16, paddingTop: 10 },
  headed: { paddingTop: PAD_TOP_HEADED },
  input: { paddingHorizontal: 16, paddingVertical: PAD },
});
