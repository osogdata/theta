import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Image } from "expo-image";
import { useFocusEffect, useNavigation } from "expo-router";
import type { NativeStackNavigationOptions } from "expo-router/native-stack";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { AccessibilityInfo, Alert, Pressable, StyleSheet, View } from "react-native";
import type { components } from "@theta/api-client";

import { serverMessage } from "../comments/hooks";
import { AvatarImage, mediaUrl } from "../ui/Avatar";
import { useApi } from "../dm/hooks";
import { useTheme } from "../ui/theme";
import { Button } from "../ui/Button";
import { groupKey, useGroup } from "../group/hooks";
import { GroupCoverFallback } from "../groups/GroupTile";
import { myGroupsKey } from "../groups/hooks";
import { useIntlTag, useT } from "../i18n";
import common from "../i18n/messages/common";
import groupMessages from "../i18n/messages/group";
import m from "../i18n/messages/welcome";
import { useShell } from "../shell/Shell";
import { MitidTroubleSection } from "../settings/MitidTrouble";
import { ButtonRow, ListScreen, NavRow, Section } from "../ui/List";
import { Text } from "../ui/Text";
import { Loader } from "../ui/Loading";
import { heldJoin, isAnnounced, ruleDate } from "../verification/gate";
import { useHeldJoins } from "../verification/VerificationSheet";
import verification from "../i18n/messages/verification";
import twoStepMessages from "../i18n/messages/twoStep";
import { useAuthMaybe } from "../auth/AuthProvider";
import { OfferPage, SETUP_PATH } from "../settings/TwoStepSetup";

type RecommendedGroup = components["schemas"]["RecommendedGroup"];

/**
 * THE WELCOME SCREEN — OSO-974, the web's `/velkommen`
 * (next-app/app/velkommen/page.tsx), native at the same route.
 *
 * The shell opens it once after sign-in when the server says so (`me.welcome`:
 * a new account, never welcomed, in no group — Shell.tsx), and it stamps
 * itself as shown the moment it is, so the web does not show it again. One
 * screen, top to bottom: who invited you, the groups their link recommends
 * with Bliv medlem / Ansøg, search and the directory, and on to the feed.
 *
 * Its content is read once and kept: joining a group here changes that row in
 * place, and the screen stays — `me.welcome` turning false after the join is
 * not a reason to go anywhere.
 */
export function WelcomeScreen() {
  const t = useTheme();
  const tm = useT(m);
  const api = useApi();
  const { me, openPath, dockSpace, mitid } = useShell();
  const tv = useT(verification);
  const tt = useT(twoStepMessages);
  const auth = useAuthMaybe();
  const intlTag = useIntlTag();
  // Verification is required from a date (OSO-1577): the first thing a new account is offered, and free to skip.
  const rule = isAnnounced(me?.verification) ? me!.verification! : null;
  const navigation = useNavigation<{ setOptions: (o: Partial<NativeStackNavigationOptions>) => void }>();
  const welcome = useQuery({
    queryKey: ["me", "welcome"],
    queryFn: async () => (await api.welcome()).data,
    staleTime: Infinity,
  });

  useLayoutEffect(() => {
    navigation.setOptions({ title: tm.title });
  }, [navigation, tm]);

  // THE LAST STEP (OSO-2226, decision 7, as the web's /velkommen): on the way to the feed, after the
  // MitID card, "Beskyt din konto" when the server offers two-step. "Spring over" answers it as "Ikke
  // nu" does; "Slå … til" opens the setup, and the feed follows when the setup is left.
  const [lastStep, setLastStep] = useState(false);
  const toFeedAfterSetup = useRef(false);
  const leave = () => (me?.twoStepOffer ? setLastStep(true) : openPath("/feed"));
  useFocusEffect(
    useCallback(() => {
      if (!toFeedAfterSetup.current) return;
      toFeedAfterSetup.current = false;
      openPath("/feed");
    }, [openPath]),
  );

  // Shown: stamp it, once. Failing is harmless — the next sign-in shows it again.
  const stamped = useRef(false);
  useEffect(() => {
    if (stamped.current || !me?.welcome) return;
    stamped.current = true;
    api.welcomeSeen().catch(() => {});
  }, [api, me?.welcome]);

  const inviter = welcome.data?.inviter ?? null;
  const groups = welcome.data?.groups ?? [];

  if (lastStep) {
    return (
      <OfferPage
        inScreen
        intro={tt.welcomeOfferIntro}
        noLabel={tt.skip}
        onYes={() => {
          toFeedAfterSetup.current = true;
          openPath(SETUP_PATH);
        }}
        onNo={() => {
          void api.dismissTwoStepOffer().then(
            () => auth?.refreshMe(),
            () => {},
          );
          openPath("/feed");
        }}
      />
    );
  }

  return (
    <ListScreen dockSpace={dockSpace}>
      <View style={styles.hero}>
        {inviter && (
          <View style={styles.inviter}>
            <AvatarImage url={inviter.avatar.medium} size={48} />
            <Text style={{ color: t.muted, fontSize: 15, flexShrink: 1 }}>{tm.invitedBy(inviter.name)}</Text>
          </View>
        )}
        {/* The title is the header's: said once. */}
        <Text style={{ color: t.muted, fontSize: 15, lineHeight: 21 }}>{tm.intro}</Text>
      </View>

      {rule && (
        <Section title={tv.sheetTitle} footer={rule.enforced ? tv.sheetBody : tv.sheetBodyAnnounced(ruleDate(rule.requiredFrom!, intlTag))}>
          <ButtonRow label={tv.verifyWithMitid} icon="finger-print-outline" busy={mitid.busy} onPress={() => void mitid.start()} />
          <NavRow icon="videocam-outline" label={tv.noMitid} onPress={() => openPath("/indstillinger/verificering")} />
          <NavRow icon="help-circle-outline" label={tv.whyLink} onPress={() => openPath("/indstillinger/verificering")} />
        </Section>
      )}
      {rule && <MitidTroubleSection />}

      {welcome.isPending && <Loader />}
      {inviter && groups.length > 0 && (
        <Section title={tm.recommends(inviter.name)}>
          {groups.map((g) => (
            <GroupRow key={g.id} group={g} />
          ))}
        </Section>
      )}

      <Section title={tm.findMore}>
        <NavRow icon="search-outline" label={tm.search} onPress={() => openPath("/soeg")} />
        <NavRow icon="compass-outline" label={tm.explore} onPress={() => openPath("/grupper")} />
      </Section>

      <Section>
        <ButtonRow label={rule ? tv.lookAround : tm.continue} onPress={leave} />
      </Section>
    </ListScreen>
  );
}

/**
 * One recommended group: the row opens the group, the button is its ordinary
 * door (`PUT /groups/{ref}/membership`, as the group header's). A group that
 * asks questions is applied to from its own page, where the header has the
 * form; everything else is one tap, and the row then says what happened.
 */
function GroupRow({ group: g }: { group: RecommendedGroup }) {
  const t = useTheme();
  const tm = useT(m);
  const tv = useT(verification);
  // Kept until the person is verified (OSO-1577): the row says so in place of its button.
  const held = useHeldJoins().has(g.id);
  const tg = useT(groupMessages);
  const tc = useT(common);
  const api = useApi();
  const qc = useQueryClient();
  const { openPath } = useShell();
  const doc = useGroup(g.slug).data;
  const [busy, setBusy] = useState(false);
  const cover = mediaUrl(g.coverImageUrl);
  const path = `/grupper/${encodeURIComponent(g.slug)}`;

  const status = doc?.viewerMembership?.status;
  const wantsApproval = !!doc && (doc.requiresApproval || doc.privacyLevel !== "public_group");
  const hasQuestions = wantsApproval && (doc?.applicationQuestions.length ?? 0) > 0;

  const join = async () => {
    if (hasQuestions) return openPath(path);
    setBusy(true);
    try {
      await api.joinGroup(g.slug);
      void qc.invalidateQueries({ queryKey: myGroupsKey });
      await qc.invalidateQueries({ queryKey: groupKey(g.slug) });
      // The pressed button is gone, replaced by plain text: say what happened.
      AccessibilityInfo.announceForAccessibility(wantsApproval ? tm.requestSentTo(g.name) : tm.joinedGroup(g.name));
    } catch (e) {
      // Kept until the person is verified (OSO-1577): the sheet says so, and nothing failed.
      if (heldJoin(e, g.name)) return;
      Alert.alert(tm.failed, serverMessage(e, tc.tryAgainDot));
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={styles.row}>
      <Pressable
        onPress={() => openPath(path)}
        accessibilityRole="link"
        accessibilityLabel={`${g.name}, ${tg.privacy(g.privacyLevel)}`}
        style={styles.rowMain}
      >
        {cover ? (
          <Image accessibilityIgnoresInvertColors source={{ uri: cover }} style={styles.cover} contentFit="cover" accessible={false} />
        ) : (
          <GroupCoverFallback id={g.id} name={g.name} letters={false} style={styles.cover} />
        )}
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text numberOfLines={1} style={{ color: t.text, fontSize: 16, fontWeight: "500" }}>
            {g.name}
          </Text>
          <Text style={{ color: t.muted, fontSize: 13 }}>{tg.privacy(g.privacyLevel)}</Text>
        </View>
      </Pressable>
      {status === "active" ? (
        <Text accessibilityLiveRegion="polite" style={[styles.state, { color: t.green }]}>{tm.member}</Text>
      ) : status === "pending" ? (
        <Text accessibilityLiveRegion="polite" style={[styles.state, { color: t.warn }]}>{tm.requestSent}</Text>
      ) : held ? (
        <Text accessibilityLiveRegion="polite" style={[styles.state, { color: t.warn }]}>{tv.heldButton}</Text>
      ) : doc?.can.join ? (
        <Button
          label={wantsApproval ? tm.apply : tm.join}
          variant={wantsApproval ? "outline" : "primary"}
          onPress={() => void join()}
          busy={busy}
          accessibilityLabel={wantsApproval ? tm.applyTo(g.name) : tm.joinGroup(g.name)}
          style={styles.button}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  hero: { paddingHorizontal: 20, paddingTop: 8, paddingBottom: 16, gap: 8 },
  inviter: { flexDirection: "row", alignItems: "center", gap: 12, marginBottom: 4 },
  row: { flexDirection: "row", alignItems: "center", paddingRight: 12, minHeight: 60 },
  rowMain: { flex: 1, flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 8, paddingLeft: 16, minHeight: 44 },
  cover: { width: 40, height: 40, borderRadius: 8, overflow: "hidden" },
  state: { fontSize: 14, fontWeight: "500", paddingHorizontal: 8 },
  button: { paddingHorizontal: 14 },
});
