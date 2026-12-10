import type { ReactNode } from "react";
import { StyleSheet, View, type ViewStyle } from "react-native";
import { Text } from "../../ui/Text";
import { useTheme } from "../../ui/theme";
import { EDGE } from "../../ui/layout";
import { useT } from "../../i18n";
import webSettings from "../../../../next-app/lib/i18n/messages/groupsAdmin";

/**
 * WHAT A GROUP CHAT IS, BEFORE IT IS TURNED ON (group chat opt-in): the web's
 * `GroupChatExplainer` and its words. Three small wireframes with captions:
 * the tab after Opslag, the preview every member reads, joining to write. The
 * drawings are hidden from the screen reader; the captions carry the meaning.
 */
export function GroupChatExplainer() {
  const t = useTheme();
  const tw = useT(webSettings);
  const bar = (style: ViewStyle) => <View style={[styles.bar, { backgroundColor: t.switchOff }, style]} />;
  const steps: { title: string; body: string; frame: ReactNode }[] = [
    {
      title: tw.groupChatHowTabTitle,
      body: tw.groupChatHowTab,
      frame: (
        <>
          <View style={[styles.cover, { backgroundColor: t.switchOff }]} />
          <View style={[styles.tabs, { borderBottomColor: t.cardBorder }]}>
            <Text style={[styles.tab, { color: t.muted }]}>{tw.groupChatHowPosts}</Text>
            <Text style={[styles.tab, styles.tabOn, { color: t.text, borderBottomColor: t.primary }]}>{tw.groupChatHowChat}</Text>
            <Text style={[styles.tab, { color: t.muted }]}>{tw.groupChatHowAbout}</Text>
          </View>
          {bar({ width: "75%", marginTop: 8 })}
          {bar({ width: "50%", marginTop: 6 })}
        </>
      ),
    },
    {
      title: tw.groupChatHowReadTitle,
      body: tw.groupChatHowRead,
      frame: (
        <>
          {bar({ width: "75%" })}
          {bar({ width: "50%", marginTop: 6 })}
          {bar({ width: "66%", marginTop: 6 })}
          <View style={[styles.foot, { borderTopColor: t.cardBorder }]}>
            <View style={[styles.line, styles.half, { backgroundColor: t.switchOff }]} />
            <Text style={[styles.join, { backgroundColor: t.primarySolid, color: t.onPrimarySolid }]}>{tw.groupChatHowJoinButton}</Text>
          </View>
        </>
      ),
    },
    {
      title: tw.groupChatHowJoinTitle,
      body: tw.groupChatHowJoin,
      frame: (
        <>
          {bar({ width: "66%" })}
          <View style={[styles.bar, styles.mine, { backgroundColor: t.mineBubble }]} />
          {bar({ width: "50%", marginTop: 6 })}
          <View style={[styles.composer, { borderColor: t.cardBorder, backgroundColor: t.card }]}>
            <View style={[styles.line, { backgroundColor: t.switchOff }]} />
            <View style={[styles.send, { backgroundColor: t.mineBubble }]} />
          </View>
        </>
      ),
    },
  ];
  return (
    <View style={styles.wrap}>
      <Text accessibilityRole="header" style={[styles.heading, { color: t.muted }]}>
        {tw.groupChatHow}
      </Text>
      {steps.map((step) => (
        <View key={step.title} style={styles.step}>
          <View
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            style={[styles.frame, { backgroundColor: t.fill, borderColor: t.cardBorder }]}
          >
            {step.frame}
          </View>
          <Text style={[styles.title, { color: t.text }]}>{step.title}</Text>
          <Text style={[styles.body, { color: t.muted }]}>{step.body}</Text>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { marginHorizontal: EDGE, marginBottom: 24 },
  heading: { fontSize: 13, fontWeight: "500", textTransform: "uppercase", letterSpacing: 0.4, marginLeft: 16, marginBottom: 6 },
  step: { marginBottom: 16 },
  frame: { height: 112, borderRadius: 12, borderWidth: StyleSheet.hairlineWidth, padding: 12 },
  cover: { height: 20, borderRadius: 4, opacity: 0.5 },
  tabs: { flexDirection: "row", gap: 12, marginTop: 8, borderBottomWidth: StyleSheet.hairlineWidth },
  tab: { fontSize: 11, lineHeight: 16, paddingBottom: 4 },
  tabOn: { fontWeight: "600", borderBottomWidth: 2, marginBottom: -1 },
  bar: { height: 12, borderRadius: 6, opacity: 0.5 },
  mine: { width: "50%", alignSelf: "flex-end", marginTop: 6, opacity: 1 },
  foot: { marginTop: "auto", flexDirection: "row", alignItems: "center", justifyContent: "space-between", borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 8 },
  line: { height: 8, borderRadius: 4, flex: 1, opacity: 0.5 },
  half: { maxWidth: "50%" },
  join: { fontSize: 11, lineHeight: 16, fontWeight: "600", paddingHorizontal: 8, borderRadius: 8, overflow: "hidden" },
  composer: { marginTop: "auto", flexDirection: "row", alignItems: "center", gap: 8, borderWidth: StyleSheet.hairlineWidth, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 4 },
  send: { width: 10, height: 10, borderRadius: 5 },
  title: { fontSize: 16, fontWeight: "500", marginTop: 8, marginHorizontal: 16 },
  body: { fontSize: 13, lineHeight: 18, marginTop: 2, marginHorizontal: 16 },
});
