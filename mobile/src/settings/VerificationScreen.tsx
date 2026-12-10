import { useQueryClient } from "@tanstack/react-query";
import { Stack } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";

import { Button } from "../ui/Button";

import { useApi } from "../dm/hooks";
import { ApiError } from "../dm/transport";
import { useIntlTag, useT } from "../i18n";
import settings from "../i18n/messages/settings";
import { useProfile } from "../profile/hooks";
import { useShell } from "../shell/Shell";
import { SettingsTabs } from "./SettingsTabs";
import { MitidTroubleSection } from "./MitidTrouble";
import { ConfirmedNameSection } from "./ConfirmedName";
import { useNameOffer } from "./mitid";
import {
  ButtonRow,
  FieldRow,
  ListScreen,
  Section,
  SwitchRow,
  ValueRow,
} from "../ui/List";
import v from "../i18n/messages/verification";
import dm from "../i18n/messages/dm";
import explained from "../../../next-app/lib/i18n/messages/verificationExplained";
import webSettings from "../../../next-app/lib/i18n/messages/settingsVerification";
import {
  CardRule,
  CardText,
  StatusLine,
  VerificationCard,
} from "./VerificationCard";
import { Text } from "../ui/Text";
import { useTheme } from "../ui/theme";
import { ruleDate } from "../verification/gate";
import { serverMessage } from "../comments/hooks";
import { useVerificationGate } from "../verification/useVerificationGate";
import { verificationKey } from "../verification/gate";
import { useMyVerification } from "../verification/useMyVerification";
import { LIST_PLACE, VerifyChoice } from "../verification/VerifyChoice";
import { Loader } from "../ui/Loading";
import { useToast } from "../ui/Toast";
import { EDGE } from "../ui/layout";

/**
 * Verificering (next-app/app/indstillinger/verificering/page.tsx). Verifying
 * runs MitID in the system's auth session (./mitid.ts, OSO-846), which
 * refreshes the profile when it succeeds. A MitID is never removed or moved
 * here (drizzle/0198): the page says to write to support.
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
  const ts = useT(settings);
  const intlTag = useIntlTag();
  const profile = useProfile(me?.id ?? 0);
  const tv = useT(v);
  const tdm = useT(dm);
  const te = useT(explained);
  const tw = useT(webSettings);
  const t = useTheme();
  // "Læs hvorfor, og hvad vi gør med dine oplysninger": to the two boxes at the foot.
  const scroller = useRef<ScrollView>(null);
  const whyY = useRef(0);
  const gate = useVerificationGate();
  // "Verificér med navn" brought MitID's name: the picker, even before the profile is read again as verified.
  const { offer } = useNameOffer();
  // Read only when there is something of the rule to show, as the web: a date is set, or the account holds
  // Theta's verification (its status shows with no date too). Otherwise the page is the MitID page it was.
  const ruled =
    !!gate.verification?.requiredFrom ||
    gate.verification?.method === "theta" ||
    !!profile.data?.thetaVerifiedAt;
  const mine = useMyVerification(ruled);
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
  const stillHeld =
    !!mine.data?.isVerified &&
    mine.data.heldJoins.length +
      mine.data.heldGroupCreations.length +
      heldChats.length >
      0;
  useEffect(() => {
    if (!stillHeld || retried.current) return;
    retried.current = true;
    void api.completeHeld().then(
      () => qc.invalidateQueries(),
      () => {},
    );
  }, [stillHeld, api, qc]);
  if (!me) return null;
  const verifiedAt = profile.data?.mitIdVerifiedAt ?? null;
  const thetaAt =
    profile.data?.thetaVerifiedAt ?? mine.data?.thetaVerifiedAt ?? null;
  const day = (iso: string) =>
    new Intl.DateTimeFormat(intlTag, {
      day: "numeric",
      month: "long",
      year: "numeric",
    }).format(new Date(iso));
  const rule =
    gate.verification?.requiredFrom && !gate.verification.isVerified
      ? gate.verification
      : null;
  // "Bekræftet navn" (tier 2), for the verified: from /me, the only place the legal name is.
  const confirmedName = (
    <ConfirmedNameSection
      me={me}
      verifiedName={me.verifiedName ?? null}
      viaMitid={!!verifiedAt}
      shown={{
        firstName: profile.data?.firstName ?? null,
        lastName: profile.data?.lastName ?? null,
      }}
      mitid={mitid}
    />
  );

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
        (e: unknown) =>
          e instanceof ApiError && e.status === 409
            ? null
            : serverMessage(e, tv.sendFailed),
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
  const statusFailed =
    mine.isError &&
    !(mine.error instanceof ApiError && mine.error.status === 404);

  return (
    <ListScreen ref={scroller} dockSpace={dockSpace}>
      <Stack.Screen options={{ title: ts.title }} />
      <SettingsTabs active="verificering" />
      {offer?.afterVerify && !verifiedAt && !thetaAt ? (
        confirmedName
      ) : !profile.data ? (
        profile.isError ? (
          <Section footer={ts.loadFailed} />
        ) : (
          <Loader label={ts.loading} />
        )
      ) : verifiedAt ? (
        <>
          <VerificationCard>
            <StatusLine
              icon="shield-checkmark-outline"
              label={tw.confirmedWithMitid}
              color={t.green}
            />
            <CardText>{tw.badgeExplained}</CardText>
            <CardRule />
            {/* A member does not remove their MitID (drizzle/0198): support moves it. */}
            <CardText>{tw.moveViaSupport}</CardText>
          </VerificationCard>
          {confirmedName}
        </>
      ) : (
        <>
          {thetaAt ? (
            <>
              <VerificationCard>
                <StatusLine
                  icon="shield-checkmark-outline"
                  label={tv.thetaVerified}
                  color={t.green}
                />
                <CardText>{tv.thetaVerifiedHint(day(thetaAt))}</CardText>
                <CardText>{tv.thetaExplained}</CardText>
              </VerificationCard>
              {confirmedName}
              {/* MitID as well: with or without the name from it (VerifyChoice.tsx). */}
              <VerifyChoice style={LIST_PLACE} />
            </>
          ) : (
            <View style={styles.ask}>
              <View style={styles.askHead}>
                <StatusLine
                  icon="shield-outline"
                  label={tw.notVerified}
                  color={t.warn}
                  size={14}
                />
                <Text
                  accessibilityRole="header"
                  style={[styles.askTitle, { color: t.text }]}
                >
                  {tw.notVerifiedTitle}
                </Text>
                {rule ? (
                  <CardText>
                    {rule.enforced
                      ? tv.ruleReadOnly
                      : tv.ruleAnnounced(ruleDate(rule.requiredFrom!, intlTag))}
                  </CardText>
                ) : null}
                <CardText>
                  {tw.intro}{" "}
                  <Text
                    accessibilityRole="link"
                    onPress={() =>
                      scroller.current?.scrollTo({
                        y: whyY.current,
                        animated: true,
                      })
                    }
                    style={{ color: t.link }}
                  >
                    {tw.introMore}
                  </Text>
                </CardText>
              </View>
              {/* With or without the name from MitID (VerifyChoice.tsx). */}
              <VerifyChoice />
            </View>
          )}
          <MitidTroubleSection />
          {/* The meeting, for somebody who cannot use MitID: only once the rule is announced, and not for the verified. */}
          {rule && !thetaAt && statusFailed ? (
            <Section footer={tv.statusFailed}>
              <ButtonRow
                label={tv.retry}
                busy={mine.isFetching}
                onPress={() => void mine.refetch()}
              />
            </Section>
          ) : null}
          {rule && !thetaAt && mine.data ? (
            mine.data.request ? (
              <Section
                title={tv.requestTitle}
                footer={me.email ? tv.sentBody(me.email) : tv.sentBodyNoEmail}
              >
                <ValueRow
                  icon="checkmark-circle-outline"
                  label={tv.requestSentRow}
                  hint={tv.requestSentHint(day(mine.data.request.createdAt))}
                />
              </Section>
            ) : (
              <>
                <Section title={tv.requestTitle} footer={tv.requestBody}>
                  <FieldRow
                    label={tv.reasonLabel}
                    value={reason}
                    onChangeText={setReason}
                    placeholder={tv.reasonPlaceholder}
                    multiline
                    maxLength={1000}
                    editable={!sending}
                  />
                  <SwitchRow
                    label={tv.consentShort}
                    hint={tv.consentLabel}
                    accessibilityHint={tv.consentLabel}
                    value={consent}
                    onChange={setConsent}
                    disabled={sending}
                  />
                </Section>
                <Section>
                  <ButtonRow
                    label={sending ? tv.sending : tv.send}
                    busy={sending}
                    disabled={!reason.trim() || !consent}
                    onPress={() => void sendRequest()}
                  />
                </Section>
              </>
            )
          ) : null}
        </>
      )}
      {mine.data &&
      !mine.data.isVerified &&
      mine.data.heldJoins.length +
        mine.data.heldGroupCreations.length +
        heldChats.length >
        0 ? (
        <Section title={tv.heldHeading} footer={tv.heldFooter}>
          {mine.data.heldJoins.map((h) => (
            <HeldRow
              key={`g${h.group.id}`}
              icon="people-outline"
              label={tv.heldGroup(h.group.name)}
              undoLabel={tv.undoJoin(h.group.name)}
              busy={undoing === `g${h.group.id}`}
              disabled={undoing !== null}
              // A kept join is dropped as a membership is left.
              onUndo={() =>
                void undo(`g${h.group.id}`, () => api.leaveGroup(h.group.slug))
              }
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
                onUndo={() =>
                  void undo(`s${h.conversation.id}`, () =>
                    // Gone already (dropped on the web, or it just ran): that is undone.
                    api
                      .dropHeldConversationJoin(h.conversation.id)
                      .catch((e: unknown) => {
                        if (!(e instanceof ApiError && e.status === 404))
                          throw e;
                      }),
                  )
                }
              />
            );
          })}
          {mine.data.heldGroupCreations.map((h) => (
            <HeldRow
              key={`c${h.id}`}
              icon="add-circle-outline"
              label={tv.heldGroupCreation(h.groupName)}
              undoLabel={tv.undoCreation(h.groupName)}
              busy={undoing === `c${h.id}`}
              disabled={undoing !== null}
              onUndo={() =>
                void undo(`c${h.id}`, () => api.dropHeldGroupCreation(h.id))
              }
            />
          ))}
        </Section>
      ) : null}
      {/* Why we ask, and what we keep: the web's own sentences (verificationExplained.ts). */}
      <View onLayout={(e) => (whyY.current = e.nativeEvent.layout.y)}>
        <Section
          title={te.whyHeading}
          footer={[
            te.whyIntro,
            `${te.why1Title}\n${te.why1Body}`,
            `${te.why2Title}\n${te.why2Body}`,
            `${te.why3Title}\n${te.why3Body}`,
            `${te.why4Title}\n${te.why4Body}`,
          ].join("\n\n")}
        />
      </View>
      <Section
        title={te.dataHeading}
        footer={[
          `${te.data1Title}\n${te.data1Body}`,
          `${te.data2Title}\n${te.data2Body}`,
          `${te.data3Title}\n${te.data3Body}`,
          `${te.data4Title}\n${te.data4Body}`,
          `${te.data5Title}\n${te.data5Body}`,
          `${te.data6Title}\n${te.data6Body}`,
        ].join("\n\n")}
      />
    </ListScreen>
  );
}

/**
 * Something kept until the person is verified, with "Fortryd" at its end: a sibling of the row,
 * not inside it, and named for what it drops ("Fortryd dit ønske om at blive medlem af Fælleshaven").
 */
function HeldRow({
  icon,
  label,
  undoLabel,
  busy,
  disabled,
  onUndo,
}: {
  icon: "people-outline" | "add-circle-outline" | "chatbubbles-outline";
  label: string;
  undoLabel: string;
  busy: boolean;
  disabled: boolean;
  onUndo: () => void;
}) {
  const tv = useT(v);
  return (
    <View style={styles.held}>
      <View style={styles.heldLabel}>
        <ValueRow icon={icon} label={label} />
      </View>
      <Button
        label={tv.undo}
        size="small"
        variant="secondary"
        busy={busy}
        disabled={disabled && !busy}
        onPress={onUndo}
        accessibilityLabel={undoLabel}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  // Not verified: on the page, the MitID panel as wide as the cards, as Figma's "App · ikke verificeret".
  ask: { marginHorizontal: EDGE, marginBottom: 24, gap: 16 },
  askHead: { paddingHorizontal: 4, gap: 16 },
  askTitle: { fontSize: 20, lineHeight: 28, fontWeight: "600" },
  held: { flexDirection: "row", alignItems: "center", paddingRight: 12 },
  heldLabel: { flex: 1, minWidth: 0 },
});
