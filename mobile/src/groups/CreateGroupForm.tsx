import { useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";

import { hasMoreSettings } from "../../../next-app/lib/groupKinds";
import m from "../../../next-app/lib/i18n/messages/groupCreate";
import { useTheme } from "../ui/theme";
import { useT } from "../i18n";
import { Ionicons } from "../ui/icons";
import { Text } from "../ui/Text";
import {
  AboutBlock,
  CoverBlock,
  NameBlock,
  PlaceBlock,
  PrivacyCards,
  QuestionsSection,
  RulesSection,
  SubGroupRows,
  TabsBlock,
  type Answers,
} from "./createGroupParts";
import { Button } from "../ui/Button";
import { Fold, FormCard, Help, Label, TickRow, WarnNotice, formStyles } from "./formLook";

/**
 * HURTIG OPRETTELSE (OSO-1174), as the web's on a phone: one card,
 * the name, description, visibility and cover, and the rest under "Flere
 * indstillinger"; Opret at its foot. Native's own are the place's arrow to its
 * picker and the ticks. Opret can always be pressed: without a name it says so
 * in a box above it (`nameWarning`), and makes nothing. The answers are the
 * wizard's too, so a kind picked there shows in the name's placeholder.
 */
export function CreateGroupForm({ d, nameWarning, saving, onSubmit }: {
  d: Answers;
  /** Opret pressed without a name, and none yet. */
  nameWarning: boolean;
  saving: boolean;
  onSubmit: () => void;
}) {
  const t = useTheme();
  const tm = useT(m);
  const { fields } = d;
  // The rest is optional: "Hurtig" keeps its promise, and what was set in the wizard opens it.
  const [moreAsked, setMore] = useState(() => hasMoreSettings(d));
  // A pin the server refused, stopped at Opret: its row must be in sight.
  const more = moreAsked || !!d.pinRefused;

  return (
    <FormCard>
      <NameBlock d={d} />
      <AboutBlock d={d} />
      <PrivacyCards d={d} />
      <CoverBlock d={d} />

      <View>
        <Pressable
          onPress={() => setMore(!more)}
          accessibilityRole="button"
          accessibilityState={{ expanded: more }}
          hitSlop={8}
          // No pressed look: the fold opening answers the tap.
          style={styles.more}
        >
          <Ionicons name={more ? "chevron-up" : "chevron-down"} size={18} color={t.primary} />
          <Text style={[styles.moreText, { color: t.primary }]}>{tm.moreSettings}</Text>
        </Pressable>
        <Fold open={more}>
          <View style={[formStyles.stack, styles.moreInside]}>
            <PlaceBlock d={d} />
            {/* A tick, not a switch (OSO-1034 #8): what is made with the group. Deleting the chat is on Gruppechat (OSO-1693). */}
            <TickRow label={tm.groupChat} help={tm.groupChatHelp} checked={fields.chat} onPress={() => d.setFields((f) => ({ ...f, chat: !f.chat }))} />
            {d.subGroupSeen && (
              <View style={formStyles.field}>
                <Label text={tm.stepSubGroup} heading />
                <Help>{tm.subGroupHelp}</Help>
                <SubGroupRows d={d} />
              </View>
            )}
            <TabsBlock d={d} />
            <RulesSection d={d} help={`${tm.rulesHelp}\n${tm.rulesHelpModeration}\n${tm.rulesChangeLater}`} />
            <QuestionsSection d={d} help={tm.questionsHelp} locked={tm.questionsLocked} />
          </View>
        </Fold>
      </View>

      <View>
        <Fold open={nameWarning}>
          <View style={styles.warning}>
            <WarnNotice title={tm.nameMissingTitle} text={tm.nameMissingText} />
          </View>
        </Fold>
        <Button
          label={saving ? tm.creating : tm.createGroup}
          onPress={onSubmit}
          waiting={nameWarning}
          // And while a cover is on its way, which would be left out.
          busy={saving || !!d.coverUploading}
          style={styles.submit}
        />
      </View>
    </FormCard>
  );
}

const styles = StyleSheet.create({
  submit: { alignSelf: "flex-end" },
  more: { flexDirection: "row", alignItems: "center", gap: 6, alignSelf: "flex-start", minHeight: 44 },
  moreText: { fontSize: 14, fontWeight: "500" },
  moreInside: { paddingTop: 8 },
  warning: { paddingBottom: 16 },
});
