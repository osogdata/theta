import type { ReactNode } from "react";
import { Linking, StyleSheet, View } from "react-native";

import { useShell } from "../shell/Shell";
import { Text } from "../ui/Text";
import { useTheme } from "../ui/theme";

/**
 * AN ANSWER'S LITTLE MARKDOWN, as the web's (next-app/app/om/FaqText.tsx): a
 * paragraph per blank line, `**bold**` and `[text](href)` inside a line, and
 * `->` drawn as an arrow (Profil → Indstillinger). Theta's own pages open
 * through `openPath` (a native screen where there is one); https links in the
 * browser.
 */
export function FaqText({ text }: { text: string }) {
  const t = useTheme();
  return (
    <View style={styles.answer}>
      {text.split(/\n\s*\n/).map((para, k) => (
        <Text key={k} selectable style={[styles.text, { color: t.muted }]}>
          <Inline text={para.trim()} />
        </Text>
      ))}
    </View>
  );
}

/** `->` as an arrow, with one space either side. */
export const arrows = (text: string) => text.replace(/\s*->\s*/g, " → ");

function Inline({ text }: { text: string }) {
  const t = useTheme();
  const { openPath } = useShell();
  const out: ReactNode[] = [];
  let last = 0;
  for (const match of text.matchAll(/\*\*(.+?)\*\*|\[(.+?)\]\((.+?)\)/g)) {
    const at = match.index ?? 0;
    if (at > last) out.push(arrows(text.slice(last, at)));
    if (match[1] !== undefined) {
      out.push(
        <Text key={at} style={[styles.bold, { color: t.text }]}>
          {arrows(match[1])}
        </Text>,
      );
    } else {
      const href = match[3];
      const internal = href.startsWith("/");
      const open = internal ? () => openPath(href) : href.startsWith("https://") ? () => void Linking.openURL(href).catch(() => {}) : undefined;
      out.push(
        <Text key={at} accessibilityRole={open ? "link" : undefined} onPress={open} style={open ? [styles.link, { color: t.primary }] : undefined}>
          {match[2]}
        </Text>,
      );
    }
    last = at + match[0].length;
  }
  if (last < text.length) out.push(arrows(text.slice(last)));
  return <>{out}</>;
}

const styles = StyleSheet.create({
  answer: { gap: 10, paddingBottom: 16 },
  text: { fontSize: 14, lineHeight: 21 },
  bold: { fontWeight: "600" },
  link: { fontWeight: "500", textDecorationLine: "underline" },
});
