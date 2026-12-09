import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Stack } from "expo-router";
import { Ionicons } from "../ui/icons";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Pressable, StyleSheet, View } from "react-native";

import { Button } from "../ui/Button";

import { useApi } from "../dm/hooks";
import { ApiError } from "../dm/transport";
import { useIntlTag, useT } from "../i18n";
import settings from "../i18n/messages/settings";
import m from "../i18n/messages/settings2";
import { profileKey, useProfile } from "../profile/hooks";
import { useShell } from "../shell/Shell";
import { SettingsTabs } from "./SettingsTabs";
import { useConfirm } from "../ui/confirm";
import { MitidTroubleText } from "./MitidTrouble";
import { MitidStartButton } from "../screens/FeedPrompts";
import { Text } from "../ui/Text";
import { useTheme } from "../ui/theme";
import { EDGE } from "../ui/layout";
import { ButtonRow, FieldRow, ListScreen, Section, SwitchRow, ValueRow } from "../ui/List";
import v from "../i18n/messages/verification";
import dm from "../i18n/messages/dm";
import explained from "../../../next-app/lib/i18n/messages/verificationExplained";
import { ruleDate } from "../verification/gate";
import { serverMessage } from "../comments/hooks";
import { useVerificationGate } from "../verification/useVerificationGate";
import { verificationKey } from "../verification/gate";
import { Loader } from "../ui/Loading";
import { useToast } from "../ui/Toast";

/**
 * Verificering (next-app/app/indstillinger/verificering/page.tsx). Verifying
 * runs MitID in the system's auth session (./mitid.ts, OSO-846), which
 * refreshes the profile when it succeeds; removing it is one call.
 * The status is on the profile document (`mitIdVerifiedAt`), not on /me.
 *
 * VERIFICATION IS REQUIRED TO TAKE PART (OSO-1577). Once the server names a
 * date, the page also says the rule, and for somebody who cannot use MitID it
 * holds the request for a video meeting with Theta: a reason, the consent to
 * Theta seeing the CPR number there, and afterwards that it was sent. What the
 * server keeps until the person is verified (joins, a group made on the
 * launch page) is listed. All of it from `GET /me/verification`; a server
 * from before the rule has no such document, and the page is as it was.
 */
export function VerificationScreen() {
  const api = useApi();
  const qc = useQueryClient();
  const toast = useToast();
  const { dockSpace, me, mitid } = useShell();
  const tm = useT(m);
  const ts = useT(settings);
  const intlTag = useIntlTag();
  const { confirm } = useConfirm();
  const t = useTheme();
  const [removing, setRemoving] = useState(false);
  const [open, setOpen] = useState<Folded | null>(null);
  const profile = useProfile(me?.id ?? 0);
  const tv = useT(v);
  const tdm = useT(dm);
  const te = useT(explained);
  const gate = useVerificationGate();
  // Read only when there is something of the rule to show, as the web: a date is set, or the account holds
  // Theta's verification (its status shows with no date too). Otherwise the page is the MitID page it was.
  const ruled = !!gate.verification?.requiredFrom || gate.verification?.method === "theta" || !!profile.data?.thetaVerifiedAt;
  const mine = useQuery({ queryKey: verificationKey(me?.id), queryFn: async () => (await api.myVerification()).data, enabled: !!me && ruled, retry: false });
  const [reason, setReason] = useState("");
  const [consent, setConsent] = useState(false);
  const [sending, setSending] = useState(false);
  const sendingNow = useRef(false);
  const [undoing, setUndoing] = useState<string | null>(null);
  const undoingNow = useRef(false);
  // Verified with something still kept: its first run was interrupted. Once per visit.
  const retried = useRef(false);
  // The group conversations whose invite link was followed (OSO-1713); a server from before it names none.
  const heldChats = mine.data?.heldConversationJoins ?? [];
  const stillHeld = !!mine.data?.isVerified && mine.data.heldJoins.length + mine.data.heldGroupCreations.length + heldChats.length > 0;
  useEffect(() => {
    if (!stillHeld || retried.current) return;
    retried.current = true;
    void api.completeHeld().then(() => qc.invalidateQueries(), () => {});
  }, [stillHeld, api, qc]);
  if (!me) return null;
  const verifiedAt = profile.data?.mitIdVerifiedAt ?? null;
  const thetaAt = profile.data?.thetaVerifiedAt ?? mine.data?.thetaVerifiedAt ?? null;
  const day = (iso: string) => new Intl.DateTimeFormat(intlTag, { day: "numeric", month: "long", year: "numeric" }).format(new Date(iso));
  const rule = gate.verification?.requiredFrom && !gate.verification.isVerified ? gate.verification : null;

  const sendRequest = async () => {
    // `disabled` lands a render late: two taps in one frame would both send.
    if (sendingNow.current) return;
    sendingNow.current = true;
    setSending(true);
    try {
      // 409: one is already open (sent a moment ago, or from the web). That is "sent", and the re-read shows it.
      // Anything else is said in the server's words: a CPR number in the reason
      // is refused with what to do about it, and "Prøv igen" would never work.
      const refusal = await api.requestVerificationMeeting(reason.trim()).then(
        () => null,
        (e: unknown) => (e instanceof ApiError && e.status === 409 ? null : serverMessage(e, tv.sendFailed)),
      );
      await qc.invalidateQueries({ queryKey: verificationKey(me.id) });
      toast(refusal ?? tv.sentTitle);
    } finally {
      sendingNow.current = false;
      setSending(false);
    }
  };
  // "Fortryd" on something kept: dropped on the server, then the list is read again. One at a time.
  const undo = async (key: string, drop: () => Promise<unknown>) => {
    if (undoingNow.current) return;
    undoingNow.current = true;
    setUndoing(key);
    try {
      await drop();
      // The group's header and the lists stop saying "Venter på verificering".
      void qc.invalidateQueries({ queryKey: ["groups"] });
    } catch {
      toast(tv.undoFailed);
    } finally {
      await qc.invalidateQueries({ queryKey: verificationKey(me.id) });
      undoingNow.current = false;
      setUndoing(null);
    }
  };
  // A server from before the rule has no such document (404): the page is as it was. Any other failure is said.
  const statusFailed = mine.isError && !(mine.error instanceof ApiError && mine.error.status === 404);

  const remove = () =>
    confirm(
      tm.removeConfirmTitle,
      tm.removeConfirmBody,
      tm.remove,
      async () => {
        setRemoving(true);
        try {
          await api.removeIdentityVerification();
          await qc.invalidateQueries({ queryKey: profileKey(me.id) });
        } catch {
          toast(tm.removeFailed);
        } finally {
          setRemoving(false);
        }
      },
    );

  // The sheet's own sentences (VerificationSheet.tsx, OSO-1821), so the page and the sheet say the same thing.
  const why = rule && !rule.enforced ? tv.sheetBodyAnnounced(ruleDate(rule.requiredFrom!, intlTag)) : tv.sheetBody;
  const toggle = (fold: Folded) => setOpen((now) => (now === fold ? null : fold));
  const held = mine.data && !mine.data.isVerified && mine.data.heldJoins.length + mine.data.heldGroupCreations.length + heldChats.length > 0;

  return (
    <ListScreen dockSpace={dockSpace}>
      <Stack.Screen options={{ title: ts.title }} />
      <SettingsTabs active="verificering" />
      {!profile.data ? (
        profile.isError ? <Section footer={ts.loadFailed} /> : <Loader label={ts.loading} />
      ) : (
        <View style={styles.page}>
          <Text accessibilityRole="header" style={[styles.eyebrow, { color: t.muted }]}>{tm.mitidHeading}</Text>
          {verifiedAt || thetaAt ? (
            <>
              <View style={styles.status}>
                <View style={[styles.mark, { backgroundColor: t.green, borderColor: t.green }]}>
                  <Ionicons name="checkmark" size={20} color={t.card} />
                </View>
                <View style={styles.grow}>
                  <Text style={[styles.statusLabel, { color: t.green }]}>{verifiedAt ? tm.verified : tv.thetaVerified}</Text>
                  <Text style={[styles.statusHint, { color: t.green }]}>
                    {verifiedAt ? tm.confirmedWithMitid(day(verifiedAt)) : tv.thetaVerifiedHint(day(thetaAt!))}
                  </Text>
                </View>
              </View>
              <Text style={[styles.body, { color: t.muted }]}>{verifiedAt ? tm.badgeExplained : tv.thetaExplained}</Text>
              <Text style={[styles.body, { color: t.muted }]}>{tm.canTakePart}</Text>
              {verifiedAt ? (
                <View style={[styles.removal, { borderTopColor: t.border }]}>
                  <Text style={[styles.body, { color: t.muted }]}>{tm.removeExplained}</Text>
                  <View style={styles.start}>
                    <Button label={removing ? tm.removing : tm.remove} variant="outline" busy={removing} onPress={remove} />
                  </View>
                </View>
              ) : (
                // Verified by Theta: MitID may still be added, and then the badge says MitID.
                <MitidStartButton />
              )}
            </>
          ) : (
            <>
              <View style={styles.status}>
                <View style={[styles.mark, { backgroundColor: t.warnBg, borderColor: t.warn }]}>
                  <Ionicons name="shield-outline" size={18} color={t.warn} />
                </View>
                <Text style={[styles.statusLabel, styles.grow, { color: t.warn }]}>{tm.notVerified}</Text>
              </View>
              <Text accessibilityRole="header" style={[styles.heading, { color: t.text }]}>{tv.sheetTitle}</Text>
              <Text style={[styles.body, { color: t.muted }]}>{why}</Text>
              <Text style={[styles.body, { color: t.muted }]}>{tv.sheetMitidHint}</Text>
              <Text style={[styles.body, { color: t.muted }]}>{tv.mitidPromise}</Text>
              <MitidStartButton />
            </>
          )}
        </View>
      )}
      {held ? (
        <Section title={tv.heldHeading} footer={tv.heldFooter}>
          {mine.data!.heldJoins.map((h) => (
            <HeldRow
              key={`g${h.group.id}`}
              icon="people-outline"
              label={tv.heldGroup(h.group.name)}
              undoLabel={tv.undoJoin(h.group.name)}
              busy={undoing === `g${h.group.id}`}
              disabled={undoing !== null}
              // A kept join is dropped as a membership is left.
              onUndo={() => void undo(`g${h.group.id}`, () => api.leaveGroup(h.group.slug))}
            />
          ))}
          {heldChats.map((h) => {
            const name = h.conversation.name ?? tdm.aGroupConversation;
            return (
              <HeldRow
                key={`s${h.conversation.id}`}
                icon="chatbubbles-outline"
                label={tv.heldConversation(name)}
                undoLabel={tv.undoConversationJoin(name)}
                busy={undoing === `s${h.conversation.id}`}
                disabled={undoing !== null}
                onUndo={() => void undo(`s${h.conversation.id}`, () =>
                  // Gone already (dropped on the web, or it just ran): that is undone.
                  api.dropHeldConversationJoin(h.conversation.id).catch((e: unknown) => {
                    if (!(e instanceof ApiError && e.status === 404)) throw e;
                  }),
                )}
              />
            );
          })}
          {mine.data!.heldGroupCreations.map((h) => (
            <HeldRow
              key={`c${h.id}`}
              icon="add-circle-outline"
              label={tv.heldGroupCreation(h.groupName)}
              undoLabel={tv.undoCreation(h.groupName)}
              busy={undoing === `c${h.id}`}
              disabled={undoing !== null}
              onUndo={() => void undo(`c${h.id}`, () => api.dropHeldGroupCreation(h.id))}
            />
          ))}
        </Section>
      ) : null}
      {/* Why we ask, and what we keep: the web's own sentences (verificationExplained.ts). */}
      <View style={[styles.page, styles.folds]}>
        {profile.data && !verifiedAt && !thetaAt ? (
          <FoldRow label={tm.noMitidOrTrouble} open={open === "trouble"} onToggle={() => toggle("trouble")}>
            <MitidTroubleText />
            {rule && !thetaAt && statusFailed ? <Text style={[styles.body, { color: t.muted }]}>{tv.statusFailed}</Text> : null}
            {rule && !thetaAt && mine.data && mine.data.request ? (
              <Text style={[styles.body, { color: t.muted }]}>
                {`${tv.requestSentRow} · ${tv.requestSentHint(day(mine.data.request.createdAt))}\n${me.email ? tv.sentBody(me.email) : tv.sentBodyNoEmail}`}
              </Text>
            ) : rule && !thetaAt && mine.data ? (
              <Text style={[styles.body, { color: t.muted }]}>
                <Text style={{ fontWeight: "600", color: t.text }}>{tv.requestTitle}</Text> {tv.requestBody}
              </Text>
            ) : null}
            {/* The meeting, for somebody who cannot use MitID: once the rule is announced. Its rows at the fold's text edge. */}
            {rule && !thetaAt && statusFailed ? (
              <View style={styles.inFold}>
                <Section>
                  <ButtonRow label={tv.retry} busy={mine.isFetching} onPress={() => void mine.refetch()} />
                </Section>
              </View>
            ) : rule && !thetaAt && mine.data && !mine.data.request ? (
              <View style={styles.inFold}>
                <Section>
                  <FieldRow label={tv.reasonLabel} value={reason} onChangeText={setReason} placeholder={tv.reasonPlaceholder} multiline maxLength={1000} editable={!sending} />
                  <SwitchRow label={tv.consentShort} hint={tv.consentLabel} accessibilityHint={tv.consentLabel} value={consent} onChange={setConsent} disabled={sending} />
                </Section>
                <Section>
                  <ButtonRow label={sending ? tv.sending : tv.send} busy={sending} disabled={!reason.trim() || !consent} onPress={() => void sendRequest()} />
                </Section>
              </View>
            ) : null}
          </FoldRow>
        ) : null}
        <FoldRow label={tv.whyLink} open={open === "why"} onToggle={() => toggle("why")}>
          <Text style={[styles.body, { color: t.muted }]}>
            {[
              te.whyIntro,
              `${te.why1Title}\n${te.why1Body}`,
              `${te.why2Title}\n${te.why2Body}`,
              `${te.why3Title}\n${te.why3Body}`,
              `${te.why4Title}\n${te.why4Body}`,
            ].join("\n\n")}
          </Text>
        </FoldRow>
        <FoldRow label={te.dataHeading} open={open === "data"} onToggle={() => toggle("data")}>
          <Text style={[styles.body, { color: t.muted }]}>
            {[
              `${te.data1Title}\n${te.data1Body}`,
              `${te.data2Title}\n${te.data2Body}`,
              `${te.data3Title}\n${te.data3Body}`,
              `${te.data4Title}\n${te.data4Body}`,
              `${te.data5Title}\n${te.data5Body}`,
              `${te.data6Title}\n${te.data6Body}`,
            ].join("\n\n")}
          </Text>
        </FoldRow>
      </View>
    </ListScreen>
  );
}

type Folded = "trouble" | "why" | "data";

/**
 * A ROW THAT FOLDS OUT (OSO-1821, as the web's FoldCard): the question is the
 * button, and its answer is drawn under it, in the same grey box, while open.
 */
function FoldRow({ label, open, onToggle, children }: { label: string; open: boolean; onToggle: () => void; children: ReactNode }) {
  const t = useTheme();
  return (
    <View style={[styles.fold, { backgroundColor: t.surface }]}>
      <Pressable
        onPress={onToggle}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        style={({ pressed }) => [styles.foldHead, pressed && { opacity: 0.6 }]}
      >
        <Text style={[styles.foldLabel, { color: t.muted }]}>{label}</Text>
        <Ionicons name={open ? "chevron-up" : "chevron-down"} size={22} color={t.text} />
      </Pressable>
      {open ? <View style={styles.foldBody}>{children}</View> : null}
    </View>
  );
}

/**
 * Something kept until the person is verified, with "Fortryd" at its end: a sibling of the row,
 * not inside it, and named for what it drops ("Fortryd dit ønske om at blive medlem af Fælleshaven").
 */
function HeldRow({ icon, label, undoLabel, busy, disabled, onUndo }: { icon: "people-outline" | "add-circle-outline" | "chatbubbles-outline"; label: string; undoLabel: string; busy: boolean; disabled: boolean; onUndo: () => void }) {
  const tv = useT(v);
  return (
    <View style={styles.held}>
      <View style={styles.heldLabel}>
        <ValueRow icon={icon} label={label} />
      </View>
      <Button label={tv.undo} size="small" variant="secondary" busy={busy} disabled={disabled && !busy} onPress={onUndo} accessibilityLabel={undoLabel} />
    </View>
  );
}

const styles = StyleSheet.create({
  // The design's section: the list's inset, then 16 inside it, with 16 between its parts.
  page: { marginHorizontal: EDGE, paddingHorizontal: 16, marginBottom: 24, gap: 16 },
  eyebrow: { fontSize: 12, lineHeight: 16, fontWeight: "600", textTransform: "uppercase", letterSpacing: 0.4 },
  status: { flexDirection: "row", alignItems: "center", gap: 10 },
  mark: { width: 36, height: 36, borderRadius: 18, borderWidth: 1, alignItems: "center", justifyContent: "center" },
  grow: { flex: 1, minWidth: 0 },
  statusLabel: { fontSize: 15, lineHeight: 20, fontWeight: "600" },
  statusHint: { fontSize: 13, lineHeight: 18 },
  heading: { fontSize: 20, lineHeight: 26, fontWeight: "600" },
  body: { fontSize: 15, lineHeight: 21 },
  removal: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 16, gap: 12 },
  start: { alignSelf: "flex-start" },
  // The fold-outs stand closer together than the page's parts (Figma: 8).
  folds: { gap: 8 },
  inFold: { marginHorizontal: -EDGE, marginBottom: -24 },
  fold: { borderRadius: 16, overflow: "hidden" },
  foldHead: { flexDirection: "row", alignItems: "center", gap: 16, padding: 16, minHeight: 56 },
  foldLabel: { flex: 1, fontSize: 15, lineHeight: 20, fontWeight: "500" },
  foldBody: { paddingHorizontal: 16, paddingBottom: 16, gap: 12 },
  held: { flexDirection: "row", alignItems: "center", paddingRight: 12 },
  heldLabel: { flex: 1, minWidth: 0 },
});
