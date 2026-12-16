import { useQuery, useQueryClient } from "@tanstack/react-query";
import { BlurTargetView, BlurView } from "expo-blur";
import { useRef, useState, type ReactNode } from "react";
import { Image } from "expo-image";
import { Pressable, ScrollView, StyleSheet, useColorScheme, View } from "react-native";

import { memberCountLabel } from "../../../next-app/lib/counts";
import { useApi } from "../dm/hooks";
import { useTheme, type Theme } from "../ui/theme";
import { Button } from "../ui/Button";
import { ApiError } from "../dm/transport";
import { useGroup } from "../group/hooks";
import { useLocale, useT } from "../i18n";
import events from "../i18n/messages/events";
import common from "../i18n/messages/common";
import groupMessages from "../i18n/messages/group";
import type { GroupSummary } from "../post/types";
import { useShell } from "../shell/Shell";
import { Text } from "../ui/Text";
import { LoadingScreen } from "../ui/Loading";
import { AppModal } from "../ui/AppModal";
import { Ionicons } from "../ui/icons";
import { heldJoin } from "../verification/gate";
import { useHeldJoins } from "../verification/VerificationSheet";
import verificationMessages from "../i18n/messages/verification";

/**
 * AN EVENT THIS READER MAY NOT SEE — the web's `EventNotVisible` +
 * `EventMembersOnly`. A 404 is still the event's answer (deleted, never there
 * and not yours to see are one), and none of its details reach this screen.
 * When it has a group the reader may be told about (`GET /events/{id}/
 * host-groups`), they see the event page's shape, blurred, under a card that
 * says whose members it is for, with a join button per group. Otherwise:
 * "findes ikke". The app is always signed in, so the web's login card has no
 * twin here.
 */
export function EventNotVisible({ eventId, notFound, onMember }: { eventId: number; notFound: string; onMember: () => void }) {
  const t = useTheme();
  const api = useApi();
  const hosts = useQuery({
    queryKey: ["event", eventId, "host-groups"],
    queryFn: async () => (await api.eventHostGroups(eventId)).data,
    retry: (n, e) => !(e instanceof ApiError && e.status < 500) && n < 2,
  });
  if (hosts.isLoading) return <LoadingScreen />;
  const groups = hosts.data ?? [];
  if (groups.length === 0) {
    return (
      <View style={[styles.center, { backgroundColor: t.ground }]}>
        <Text style={[styles.muted, { color: t.muted }]}>{notFound}</Text>
      </View>
    );
  }
  return <MembersOnly groups={groups} t={t} onMember={onMember} />;
}

function MembersOnly({ groups, t, onMember }: { groups: GroupSummary[]; t: Theme; onMember: () => void }) {
  const tm = useT(events);
  const { openPath, dockSpace } = useShell();
  const dark = useColorScheme() === "dark";
  const target = useRef<View>(null);
  const [only] = groups;
  const openGroup = (g: GroupSummary) => openPath(`/grupper/${encodeURIComponent(g.slug)}`);
  return (
    <View style={{ flex: 1, backgroundColor: t.ground }}>
      {/* The page's shape, blurred: Android blurs what is wrapped in the target. */}
      <BlurTargetView ref={target} style={StyleSheet.absoluteFill} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
        <StandIn t={t} dark={dark} />
      </BlurTargetView>
      <BlurView blurTarget={target} blurMethod="dimezisBlurViewSdk31Plus" intensity={dark ? 35 : 45} tint={dark ? "dark" : "light"} style={StyleSheet.absoluteFill} />
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={[styles.page, { paddingBottom: dockSpace + 24 }]}>
        {/* The lock says "for members" without colour. */}
        <Card t={t} icon="lock-closed-outline" title={groups.length === 1 && only ? tm.membersOnlyOne(only.name) : tm.membersOnlyMany}>
          {groups.length === 1 && only ? (
            <>
              <Text style={[styles.body, { color: t.muted }]}>
                {tm.membersOnlyBodyOneBefore}
                <Text onPress={() => openGroup(only)} accessibilityRole="link" style={{ color: t.text, fontWeight: "700", textDecorationLine: "underline" }}>
                  {only.name}
                </Text>
                {tm.membersOnlyBodyOneAfter}
              </Text>
              <JoinAction group={only} t={t} onMember={onMember} />
            </>
          ) : (
            <>
              <Text style={[styles.body, { color: t.muted }]}>{tm.membersOnlyBodyMany}</Text>
              {groups.map((g) => (
                <GroupRow key={g.id} group={g} t={t} onOpen={() => openGroup(g)} onMember={onMember} />
              ))}
            </>
          )}
        </Card>
      </ScrollView>
    </View>
  );
}

/** The card both screens draw (the web's EventMembersOnly modal): an icon in a ring, a title, then what to do. */
function Card({ t, icon, title, onClose, children }: { t: Theme; icon: keyof typeof Ionicons.glyphMap; title: string; onClose?: () => void; children: ReactNode }) {
  const tc = useT(common);
  return (
    <View style={[styles.card, { backgroundColor: t.card, borderColor: t.cardBorder }]}>
      <View style={styles.head}>
        <View style={[styles.lock, { backgroundColor: t.fill, borderColor: t.cardBorder }]}>
          <Ionicons name={icon} size={18} color={t.text} />
        </View>
        <Text accessibilityRole="header" style={[styles.title, { color: t.text }]}>
          {title}
        </Text>
        {onClose && (
          <Pressable onPress={onClose} hitSlop={10} accessibilityRole="button" accessibilityLabel={tc.close} style={styles.close}>
            <Ionicons name="close" size={22} color={t.muted} />
          </Pressable>
        )}
      </View>
      {children}
    </View>
  );
}

/**
 * "BLIV MEDLEM FOR AT TILMELDE DIG" on an event the reader can see but not
 * answer (a public event, none of its groups theirs): every group behind it,
 * each with its own join button — any one of them will do, and the reader
 * chooses which. Joined, the event is read again and the drawer closes.
 */
export function JoinGroupsModal({ open, onClose, groups, onMember }: { open: boolean; onClose: () => void; groups: GroupSummary[]; onMember: () => void }) {
  const t = useTheme();
  const tm = useT(events);
  const { openPath } = useShell();
  return (
    <AppModal visible={open} transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      {/* The card's ✕ is the screen reader's way out; a second "Luk" here only repeated it (WCAG 2.4.6). */}
      <Pressable style={[StyleSheet.absoluteFill, { backgroundColor: t.scrim }]} onPress={onClose} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" />
      <View style={styles.modal} pointerEvents="box-none">
        <ScrollView contentContainerStyle={styles.modalScroll} keyboardShouldPersistTaps="handled">
          <Card t={t} icon="person-add-outline" title={tm.joinToRsvp} onClose={onClose}>
            <Text style={[styles.body, { color: t.muted }]}>{groups.length === 1 ? tm.joinToRsvpBodyOne : tm.joinToRsvpBodyMany}</Text>
            {groups.map((g) => (
              <GroupRow
                key={g.id}
                group={g}
                t={t}
                onOpen={() => {
                  onClose();
                  openPath(`/grupper/${encodeURIComponent(g.slug)}`);
                }}
                onMember={() => {
                  onClose();
                  onMember();
                }}
                // Kept until verified (OSO-1577): this window goes, or on Android it covers the sheet that says so.
                onHeld={onClose}
              />
            ))}
          </Card>
        </ScrollView>
      </View>
    </AppModal>
  );
}

/**
 * One group: its picture, name and kind, and its own join button at the right
 * — under the name when the row is too narrow for both (the web's flex-wrap).
 */
function GroupRow({ group, t, onOpen, onMember, onHeld }: { group: GroupSummary; t: Theme; onOpen: () => void; onMember: () => void; onHeld?: () => void }) {
  const tg = useT(groupMessages);
  const locale = useLocale();
  const doc = useGroup(group.slug).data;
  // A long name ("Grønne Gårdlaug") gets the row's width and the
  // button goes under it; a short one keeps the button at its right, as on the web.
  const long = group.name.length > 18 || group.name.split(/\s+/).some((w) => w.length > 12);
  return (
    <View style={[styles.row, { borderColor: t.cardBorder, backgroundColor: t.fill }]}>
      <Pressable onPress={onOpen} accessibilityRole="link" style={[styles.rowName, long && { flexBasis: "100%" }]}>
        {doc?.coverImageUrl ? (
          <Image source={{ uri: doc.coverSquareUrl2x ?? doc.coverImageUrl }} style={styles.pic} contentFit="cover" accessibilityIgnoresInvertColors />
        ) : (
          <View style={[styles.pic, { backgroundColor: t.primaryMuted, alignItems: "center", justifyContent: "center" }]}>
            <Text style={{ color: t.primary, fontSize: 15, fontWeight: "700" }}>{group.name.slice(0, 1)}</Text>
          </View>
        )}
        <View style={{ flex: 1, minWidth: 0 }}>
          {/* Two lines, not "Grønne Nab…": the name is what is chosen here. */}
          <Text numberOfLines={2} style={{ color: t.text, fontSize: 15, fontWeight: "600" }}>
            {group.name}
          </Text>
          {/* The second line's room is there before the group's document is. */}
          <Text numberOfLines={1} style={{ color: t.subtle, fontSize: 13, minHeight: 18 }}>
            {doc ? `${tg.privacy(doc.privacyLevel)} · ${memberCountLabel(doc.memberCount, locale)}` : ""}
          </Text>
        </View>
      </Pressable>
      <JoinAction group={group} t={t} onMember={onMember} onHeld={onHeld} />
    </View>
  );
}

/**
 * The button, "Anmodning sendt", or a sentence for someone who may not join —
 * the group page's own rule (GroupHeader). A group that asks questions is
 * joined on its page, where the form is.
 */
function JoinAction({ group, t, onMember, onHeld }: { group: GroupSummary; t: Theme; onMember: () => void; /** The join was kept until the person is verified (OSO-1577). */ onHeld?: () => void }) {
  const tv = useT(verificationMessages);
  const held = useHeldJoins().has(group.id);
  const tg = useT(groupMessages);
  const tm = useT(events);
  const api = useApi();
  const qc = useQueryClient();
  const { openPath } = useShell();
  const doc = useGroup(group.slug);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const g = doc.data;
  const status = g?.viewerMembership?.status;

  // Already a member (the event will show once it is read again): nothing to offer.
  if (g && status === "active") return null;
  if (g && status === "pending") {
    return <Text style={[styles.badge, { color: t.warn, backgroundColor: t.warnBg }]}>{tg.requestSent}</Text>;
  }
  // Kept until the person is verified: the status in the button's place, as the group's own header.
  if (held) {
    return (
      <Text accessibilityLiveRegion="polite" style={[styles.badge, { color: t.warn, backgroundColor: t.warnBg }]}>
        {tv.heldButton}
      </Text>
    );
  }
  if (g && !g.can.join) return <Text style={[styles.body, { color: t.muted }]}>{tm.cantJoinGroup}</Text>;

  const isPrivate = g ? g.privacyLevel !== "public_group" : false;
  // OSO-1353: an invited person joins straight in, no questions asked.
  const invited = status === "invited";
  const label = isPrivate && !invited ? tg.requestToJoin : tg.join;
  const join = async () => {
    if (!g) return;
    if (!invited && g.requiresApproval && g.applicationQuestions.length > 0) {
      openPath(`/grupper/${encodeURIComponent(g.slug)}`);
      return;
    }
    setBusy(true);
    setFailed(false);
    try {
      await api.joinGroup(g.slug);
      await doc.refetch();
      void qc.invalidateQueries({ queryKey: ["groups"] });
      // A member now (an open group, or an invitation accepted): the event shows.
      onMember();
    } catch (e) {
      // Kept until the person is verified (OSO-1577): the sheet says so, and nothing failed.
      if (heldJoin(e, g.name)) onHeld?.();
      else setFailed(true);
    }
    setBusy(false);
  };

  return (
    <View style={{ gap: 6 }}>
      {/* Drawn dimmed until the group's document says which button it is, so nothing jumps. */}
      <Button label={label} onPress={() => void join()} disabled={!g} busy={busy} />
      {failed && (
        <Text accessibilityRole="alert" style={{ color: t.danger, fontSize: 13 }}>
          {tg.joinFailed}
        </Text>
      )}
    </View>
  );
}

/** The event page's shape in grey — cover, title, lines, the RSVP row — never its details. */
function StandIn({ t, dark }: { t: Theme; dark: boolean }) {
  // Darker greys in light mode: blurred, a pale grey all but vanishes on white.
  const bar = dark ? t.fill : "#9ca3af";
  const cover = dark ? t.fill : "#d1d5db";
  const line = (width: `${number}%`, height = 12) => <View style={{ width, height, borderRadius: 4, backgroundColor: bar }} />;
  return (
    <View style={styles.page}>
      <View style={[styles.card, { backgroundColor: t.card, borderColor: t.cardBorder, padding: 0, overflow: "hidden" }]}>
        <View style={{ height: 220, backgroundColor: cover }} />
        <View style={{ padding: 16, gap: 12 }}>
          {line("35%")}
          {line("70%", 22)}
          {line("50%")}
          {line("40%")}
          <View style={{ flexDirection: "row", gap: 12, marginTop: 8 }}>
            <View style={{ width: 168, height: 46, borderRadius: 10, backgroundColor: bar }} />
            <View style={{ width: 80, height: 46, borderRadius: 10, backgroundColor: bar }} />
          </View>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: "center", justifyContent: "center", padding: 24 },
  muted: { fontSize: 14, textAlign: "center" },
  page: { padding: 12, paddingTop: 40, gap: 12 },
  card: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 16, padding: 20, gap: 14 },
  head: { flexDirection: "row", alignItems: "center", gap: 12 },
  lock: { width: 40, height: 40, borderRadius: 20, borderWidth: StyleSheet.hairlineWidth, alignItems: "center", justifyContent: "center" },
  title: { flex: 1, fontSize: 18, fontWeight: "600", lineHeight: 24 },
  body: { fontSize: 15, lineHeight: 21 },
  row: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 12, padding: 12, borderRadius: 12, borderWidth: StyleSheet.hairlineWidth },
  // At least room for the name; below that the button wraps under it.
  rowName: { flexGrow: 1, flexBasis: 140, flexDirection: "row", alignItems: "center", gap: 12, minWidth: 0 },
  pic: { width: 36, height: 36, borderRadius: 8, overflow: "hidden" },
  close: { marginLeft: "auto", minWidth: 32, minHeight: 32, alignItems: "center", justifyContent: "center" },
  modal: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0, justifyContent: "center" },
  modalScroll: { flexGrow: 1, justifyContent: "center", padding: 16 },
  badge: { alignSelf: "flex-start", fontSize: 13, fontWeight: "600", paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999, overflow: "hidden" },
});
