import type { components } from "@theta/api-client";
import { AccessibilityInfo, Pressable, StyleSheet, View } from "react-native";

import { useT } from "../i18n";
import m from "../i18n/messages/thetaNews";
import { useShell } from "../shell/Shell";
import { Ionicons } from "../ui/icons";
import { CARD_INSET, GUTTER } from "../ui/layout";
import { Text } from "../ui/Text";
import { useTheme } from "../ui/theme";
import { thetaNewsPostPath, useMarkThetaNewsSeen } from "./hooks";

/** What the slim card reads of the top post (the rest is there for v1 bundles). */
type Slim = Pick<components["schemas"]["ThetaNewsTopPost"], "id" | "headline" | "publishAt">;

/**
 * THE SLIM VIOLET CARD AT THE TOP OF THE FEED (OSO-2326): "Nyt fra Theta:
 * <headline> ›" on one line, never the article itself. A tap opens the
 * article (a web page inside the app) and counts as read; × closes it. Either
 * tells the server (`POST /theta-news/seen`), which stops sending it until a
 * newer article. Violet from the theme: primary ink on its muted fill, 7:1 or
 * more in every scheme.
 */
export function ThetaNewsFeedCard({ post }: { post: Slim }) {
  const t = useTheme();
  const tm = useT(m);
  const { openPath } = useShell();
  const markSeen = useMarkThetaNewsSeen();
  return (
    <View style={[styles.card, { backgroundColor: t.primaryMuted, borderColor: t.primary }]}>
      <Pressable
        onPress={() => {
          markSeen(post.id);
          openPath(thetaNewsPostPath(post.id));
        }}
        style={({ pressed }) => [styles.open, pressed && { opacity: 0.7 }]}
        accessibilityRole="link"
        accessibilityLabel={`${tm.cardLead} ${post.headline}`}
      >
        <Text numberOfLines={1} style={[styles.text, { color: t.primary }]}>
          <Text style={styles.lead}>{tm.cardLead}</Text> {post.headline}
        </Text>
        <Ionicons name="chevron-forward" size={18} color={t.primary} />
      </Pressable>
      <Pressable
        onPress={() => {
          markSeen(post.id);
          // The card goes from under the finger: said, or a screen reader hears nothing.
          AccessibilityInfo.announceForAccessibility(tm.closed);
        }}
        style={styles.close}
        accessibilityRole="button"
        accessibilityLabel={tm.closeCard}
      >
        <Ionicons name="close" size={20} color={t.primary} />
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  // The post cards' inset, so it sits in line with them.
  card: { flexDirection: "row", alignItems: "center", marginHorizontal: CARD_INSET, marginTop: 8, borderRadius: 12, borderWidth: 1, minHeight: 48 },
  open: { flex: 1, minWidth: 0, minHeight: 48, flexDirection: "row", alignItems: "center", gap: 6, paddingLeft: GUTTER, paddingVertical: 10 },
  text: { flex: 1, minWidth: 0, fontSize: 15 },
  lead: { fontWeight: "600" },
  // 44pt to tap.
  close: { width: 44, minHeight: 48, alignItems: "center", justifyContent: "center" },
});
