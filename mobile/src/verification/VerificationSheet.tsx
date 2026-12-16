import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef } from "react";
import { ScrollView, StyleSheet } from "react-native";

import { useAuthMaybe } from "../auth/AuthProvider";
import { useIntlTag, useT } from "../i18n";
import gate from "../../../next-app/lib/i18n/messages/verificationGate";
import webSettings from "../../../next-app/lib/i18n/messages/settingsVerification";
import m from "../i18n/messages/verification";
import { VerifyChoice } from "./VerifyChoice";
import { MitidTroubleText } from "../settings/MitidTrouble";
import { useShell } from "../shell/Shell";
import { Button } from "../ui/Button";
import { Sheet } from "../ui/Sheet";
import { SHEET_TEXT, SheetBody } from "../ui/SheetRow";
import { Text } from "../ui/Text";
import { useTheme } from "../ui/theme";
import { closeVerificationSheet, isReadOnly, ruleDate, setGateReadOnly, useGateAsk, type GateAsk } from "./gate";
import { useMyVerification } from "./useMyVerification";

/**
 * The groups whose join the server is keeping until this account is verified (`heldJoins`): a
 * group's header says so in place of "Bliv medlem". Asked only of a read-only account, and again
 * each time the sheet comes up (a join was just kept).
 */
export function useHeldJoins(): ReadonlySet<number> {
  const { me } = useShell();
  const readOnly = isReadOnly(me?.verification);
  const mine = useMyVerification(readOnly);
  return useMemo(() => new Set(readOnly ? (mine.data?.heldJoins ?? []).map((h) => h.group.id as number) : []), [readOnly, mine.data]);
}

/**
 * THE VERIFICATION SHEET (OSO-1577), one for the whole app, mounted by the
 * shell. It comes up when a read-only account presses something it cannot do
 * yet (`gateBlocks()`), when the server refuses a write for
 * that reason (`gateRefusal`), and when a join was kept for later (`heldJoin`).
 *
 * It says why, offers MitID, and for somebody without MitID leads to
 * Indstillinger → Verificering, where the request for a video meeting is
 * written. The form is there and not here: a page has room for the consent
 * text and the keyboard, and the request's state is shown there afterwards.
 *
 * BECOMING VERIFIED is seen on `/me` (`isVerified`), however it happened: MitID
 * here, MitID on the web, or Theta's grant after the meeting. Then the sheet
 * goes and everything read is read again, since memberships and what each row
 * allows have changed.
 */
export function VerificationSheet() {
  const ask = useGateAsk();
  const { me } = useShell();
  const auth = useAuthMaybe();
  const qc = useQueryClient();
  const verified = me?.verification?.isVerified;
  // For `gateBlocks()`, which has no context to read it from. In render: a press never meets an older answer.
  setGateReadOnly(isReadOnly(me?.verification));
  const was = useRef(verified);
  useEffect(() => {
    if (was.current === false && verified) {
      closeVerificationSheet();
      void qc.invalidateQueries();
    }
    was.current = verified;
  }, [verified, qc]);
  // While it is up, /me is asked at once rather than at the next poll: a grant given during the meeting shows.
  const refreshMe = auth?.refreshMe;
  // Once per opening: a kept join asks twice (the refusal, then the screen with the group's name).
  const up = !!ask;
  useEffect(() => {
    if (up) void refreshMe?.();
  }, [up, refreshMe]);
  // Signed out with it up: the next person does not meet it.
  useEffect(
    () => () => {
      closeVerificationSheet();
      setGateReadOnly(false);
    },
    [],
  );
  return (
    // Tall with the MitID panel: most of the screen, and it scrolls where that is not enough.
    <Sheet open={!!ask} onClose={closeVerificationSheet} maxHeightRatio={0.9}>
      {ask ? (
        <ScrollView keyboardShouldPersistTaps="handled">
          <Content ask={ask} />
        </ScrollView>
      ) : null}
    </Sheet>
  );
}

function Content({ ask }: { ask: GateAsk }) {
  const t = useTheme();
  const tm = useT(m);
  const tg = useT(gate);
  const tw = useT(webSettings);
  const intlTag = useIntlTag();
  const { me, openPath } = useShell();
  const v = me?.verification;
  // The open request, so "Har du ikke MitID?" is not asked of somebody who already answered.
  const mine = useMyVerification(true, { refetchOnMount: "always" });
  const held = ask.heldCreation ? tm.heldCreation : ask.heldConversation ? tm.heldConversationJoin(ask.heldConversation) : ask.heldGroup ? tm.heldJoin(ask.heldGroup) : ask.heldGroup === null ? tm.heldJoinNoName : null;
  // Before the rule holds: from when. Once it holds, the press that brought the drawer up says it.
  const announced = v?.requiredFrom && !isReadOnly(v) ? tg.sheetWhyAnnounced(ruleDate(v.requiredFrom, intlTag)) : null;
  // The request, and why we ask: both on Indstillinger › Verificering.
  const toSettings = () => {
    closeVerificationSheet();
    openPath("/indstillinger/verificering");
  };
  return (
    // As the web's dialog (next-app/components/VerificationSheet.tsx): the settings page's words and MitID choice.
    <SheetBody title={tm.sheetTitle}>
      {held ? <Text style={[styles.held, { color: t.text, backgroundColor: t.primaryMuted }]}>{held}</Text> : null}
      {announced ? <Text style={[styles.text, { color: t.muted }]}>{announced}</Text> : null}
      <Text style={[styles.text, { color: t.muted }]}>
        {tw.intro}{" "}
        <Text accessibilityRole="link" onPress={toSettings} style={{ color: t.link }}>
          {tw.introMore}
        </Text>
      </Text>
      <VerifyChoice compact onStart={closeVerificationSheet} />
      <MitidTroubleText />
      {/* One way on without MitID: the meeting's request, or that it was sent. */}
      {mine.data?.request ? (
        <Button label={tm.requestSentRow} variant="secondary" icon="checkmark-circle-outline" onPress={toSettings} accessibilityHint={tm.sentBodyNoEmail} />
      ) : (
        <Button label={tm.noMitid} variant="secondary" onPress={toSettings} />
      )}
      <Button label={tg.whyLink} variant="secondary" onPress={toSettings} />
    </SheetBody>
  );
}

const styles = StyleSheet.create({
  text: SHEET_TEXT,
  held: { ...SHEET_TEXT, fontWeight: "500", padding: 12, borderRadius: 10, overflow: "hidden" },
});
