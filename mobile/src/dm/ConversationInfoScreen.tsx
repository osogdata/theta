import * as Haptics from "../ui/haptics";
import { useIsFocused, useRouter } from "expo-router";
import { useContext, useEffect, useRef, useState } from "react";
import { Pressable, ScrollView, StyleSheet, View } from "react-native";

import { Avatar, ConversationAvatar } from "../ui/Avatar";
import { conversationTitle, isMuted, muteEnd, otherUsers, startGroupWith } from "./format";
import { useMuteConversation } from "./mute";
import { useTheme, type Theme } from "../ui/theme";
import { TextField } from "../ui/TextField";
import { Button } from "../ui/Button";
import { SwitchRow } from "../ui/List";
import { useApi, useConversation, useLeaveGroupChat, usePatchConversation } from "./hooks";
import { useOpenReport } from "../report/openReport";
import { useShell } from "../shell/Shell";
import { StackTabContext } from "../shell/WebScreen";
import { useConfirm } from "../ui/confirm";
import { useToast } from "../ui/Toast";
import { ApiError } from "./transport";
import { Text } from "../ui/Text";
import { useLocale, useT } from "../i18n";
import m from "../i18n/messages/dm";
import { NameBadge } from "../profile/MitidBadge";
import common from "../i18n/messages/common";
import { Ionicons } from "../ui/icons";
import { usePageColor } from "../shell/sides";
import { useMinute } from "../ui/useMinute";
import { useAuthMaybe } from "../auth/AuthProvider";

/**
 * Who and what this conversation is — Messenger's and Signal's details page,
 * from the chat's header name and its "…": the people (tap for their
 * profile) and "Tilføj deltagere" (OSO-917; anyone in it since OSO-1630), the groups you
 * share, quick actions, and at the bottom report / leave. A group's name is
 * edited in place (Signal's "Redigér gruppe", without the extra screen). A
 * page, not a drawer: it is a place to go on from (OSO-1311).
 *
 * In a group conversation (never a group's own chat) "Tilføj deltagere" is
 * also where its invite link is (OSO-1713, `can.inviteLink`), and each of the
 * others has "Fjern fra samtalen" (`can.removeParticipants`): open to everyone
 * in it.
 */
export function ConversationInfoScreen({ id }: { id: number }) {
  const { data: c } = useConversation(id);
  return c ? <Info id={id} c={c} /> : null;
}

function Info({ id, c }: { id: number; c: NonNullable<ReturnType<typeof useConversation>["data"]> }) {
  const t = useTheme();
  // A white page: the side strips sideways are white too (src/shell/sides.tsx).
  usePageColor(t.bg);
  const openReport = useOpenReport();
  const locale = useLocale();
  const tm = useT(m);
  const tc = useT(common);
  const api = useApi();
  const router = useRouter();
  const { openPath, dockSpace } = useShell();
  const { confirm, sayFailed } = useConfirm();
  const patchConversation = usePatchConversation();
  const focused = useIsFocused();
  const stack = useContext(StackTabContext);
  // Reported and blocked, or declined: the conversation is gone for the reader — back to the inbox once here again.
  const [reportedAway, setReportedAway] = useState(false);
  useEffect(() => {
    if (!reportedAway || !focused) return;
    patchConversation(id, null);
    // From a group's Chat tab (its own stack): back to the group, not to a Beskeder this stack has not got.
    if (stack === "beskeder") router.dismissTo("/beskeder");
    else router.back();
  }, [reportedAway, focused, patchConversation, id, router, stack]);
  // The inbox row's picker (OSO-1640): muted, a tap turns it back on; otherwise the drawer asks for how long.
  const onToggleMute = useMuteConversation();
  const now = useMinute(focused);
  const muted = isMuted(c, now);
  // A group's own chat: the mute as a switch too, since members looked for one and found only the
  // post-card switch. Off = muted until turned back on (the picker's last choice); on = unmuted.
  // A failure puts it back and `SwitchRow` says so; the badge is /me's, so it is read again.
  // ONE WRITE AT A TIME, IN THE ORDER PRESSED: two quick flips sent at once could land the other way
  // round, leaving the server muted under a switch that shows on. Each write waits for the one before;
  // the last press is the last write. Only the last one's outcome counts: an earlier failure is
  // overtaken by it, and the last one failing puts back what the server last took.
  const refreshMe = useAuthMaybe()?.refreshMe;
  const muteWrites = useRef<Promise<void>>(Promise.resolve());
  const muteSaved = useRef<{ muted: boolean; mutedUntil: string | null } | null>(null);
  const onToggleChatNotifications = async (on: boolean) => {
    muteSaved.current ??= { muted: c.muted, mutedUntil: c.mutedUntil ?? null };
    patchConversation(id, { muted: !on, mutedUntil: null });
    const write = muteWrites.current.then(() => api.setMuted(id, !on, null));
    const settled = write.then(
      () => {},
      () => {},
    );
    muteWrites.current = settled;
    const last = () => muteWrites.current === settled;
    try {
      await write;
      muteSaved.current = { muted: !on, mutedUntil: null };
    } catch (e) {
      if (!last()) return;
      if (muteSaved.current) patchConversation(id, muteSaved.current);
      throw e;
    } finally {
      if (last()) {
        muteSaved.current = null;
        refreshMe?.();
      }
    }
  };
  // OSO-1610: the push for a new post's card in this group's chat; off, the card is still unread.
  // A write that fails puts it back, and the row says it was not saved (`SwitchRow`).
  const onTogglePostCardPush = (on: boolean) => {
    patchConversation(id, { postCardPush: on });
    return api.setPostCardPush(id, on).catch((e: unknown) => {
      patchConversation(id, { postCardPush: !on });
      throw e;
    });
  };
  const onRename = async (next: string | null) => {
    const res = await api.rename(id, next);
    patchConversation(id, res.data);
  };
  const onAddParticipants = () => router.push(`/beskeder/tilfoej?id=${id}`);
  const toast = useToast();
  // Where the link cannot be shown (a full conversation: no `can.inviteLink`), whoever may remove may
  // still stop it. Whether there is one cannot be read here, so "none" (404) is the same as done.
  const onDisableLink = () =>
    confirm(tm.disableLinkTitle, tm.disableLinkBody, tm.disableLink, async () => {
      const done = await api.revokeConversationInviteLink(id).then(
        () => true,
        (e: unknown) => e instanceof ApiError && e.status === 404,
      );
      if (!done) return sayFailed(tm.disableLinkFailed);
      toast(tm.linkDisabled);
    });
  const onRemove = (userId: number, who: string) =>
    confirm(tm.removeTitle(who), tm.removeBody, tm.removeFromConversation, async () => {
      // Only once the server agrees: the list is its answer.
      const res = await api.removeParticipant(id, userId).catch(() => null);
      if (!res) return sayFailed(tm.removeFailed);
      patchConversation(id, res.data);
    });
  const onOpenProfile = (userId: number) => openPath(`/profil/${userId}`);
  const onOpenGroup = (slug: string) => openPath(`/grupper/${slug}`);
  const onReport = () =>
    openReport({ kind: "user", conversationId: id }, (outcome) => {
      if (outcome?.blocked || outcome?.declined) setReportedAway(true);
    });
  const leaveGroupChat = useLeaveGroupChat();
  const [leavingChat, setLeavingChat] = useState(false);
  const onLeave = () => {
    if (c.group) {
      // A group's own chat is left in one press (group chat opt-in): joining it again is one
      // press too, from the preview. Back to the thread, now that preview, where it stands —
      // in Beskeder, or on the group's Chat tab this page was opened from.
      if (leavingChat) return;
      setLeavingChat(true);
      return void leaveGroupChat(id).then(
        () => router.back(),
        () => {
          setLeavingChat(false);
          sayFailed(tm.leaveFailed);
        },
      );
    }
    confirm(tm.leaveTitle, c.isGroup ? tm.leaveBody : tm.leaveBodyDirect, tm.leave, async () => {
      // Only once the server agrees: on a failure the reader is still a member, and stays here.
      if (!(await api.leave(id).then(() => true, () => false))) return sayFailed(tm.leaveFailed);
      patchConversation(id, null);
      router.dismissTo("/beskeder");
    });
  };
  const others = otherUsers(c);
  const shared = c.sharedGroups ?? [];
  // "Navn bekræftet" beside the heading when it is the other person's name, as on the web.
  const confirmed = !c.isGroup && !c.name && others.length === 1 && others[0].nameVerified;
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);
  const [renameError, setRenameError] = useState(false);

  const startRename = () => {
    setName(c.name ?? "");
    setRenameError(false);
    setEditing(true);
  };
  const saveName = async () => {
    const next = name.trim() || null;
    if (next === c.name) return setEditing(false);
    setSaving(true);
    setRenameError(false);
    try {
      await onRename(next);
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      setEditing(false);
    } catch {
      setRenameError(true);
    } finally {
      setSaving(false);
    }
  };
  return (
    <ScrollView keyboardShouldPersistTaps="handled" style={{ backgroundColor: t.bg }} contentContainerStyle={{ paddingTop: 12, paddingBottom: dockSpace + 32 }}>
        <View style={styles.head}>
          <ConversationAvatar c={c} size={76} />
          {editing ? (
            <View style={styles.renameWrap}>
              <TextField
                value={name}
                onChangeText={setName}
                autoFocus
                placeholder={tm.nameConversation}
                returnKeyType="done"
                onSubmitEditing={saveName}
                maxLength={80}
                selectTextOnFocus
                style={styles.renameInput} invalid={!!renameError}
                accessibilityLabel={tm.conversationName}
              />
              <Text style={{ color: renameError ? t.danger : t.muted, fontSize: 12, textAlign: "center" }}>
                {renameError ? tm.nameNotSaved : tm.nameHint}
              </Text>
              <View style={styles.renameButtons}>
                <Button label={tc.cancel} variant="secondary" onPress={() => setEditing(false)} style={styles.renameButton} />
                <Button label={tc.save} onPress={saveName} busy={saving} accessibilityLabel={tm.saveName} style={styles.renameButton} />
              </View>
            </View>
          ) : (
            // The page's heading, the name it shows (WCAG 1.3.1, 2.5.3). A tap on it still renames;
            // a screen reader hears only the heading, and renames with "Omdøb" below (one element,
            // one role: a heading that renamed would not be read as a button). Not a disabled
            // Pressable when it cannot: a "dimmed" heading.
            c.can.rename ? (
              <Pressable onPress={startRename} style={styles.titleRow} accessible={false}>
                <Text accessibilityRole="header" style={[styles.title, { color: t.text }]}>{conversationTitle(c, locale)}</Text>
                {confirmed && (
                  <View style={styles.titleBadge}>
                    <NameBadge size={18} />
                  </View>
                )}
                <Ionicons name="pencil" size={16} color={t.muted} style={{ marginTop: 10 }} />
              </Pressable>
            ) : (
              <View style={styles.titleRow}>
                <Text accessibilityRole="header" style={[styles.title, { color: t.text }]}>
                  {conversationTitle(c, locale)}
                </Text>
                {confirmed && (
                  <View style={styles.titleBadge}>
                    <NameBadge size={18} />
                  </View>
                )}
              </View>
            )
          )}
          {!editing && c.group ? (
            // A group's own chat (OSO-1016): whose it is, one tap from the group.
            <Pressable onPress={() => onOpenGroup(c.group!.slug)} accessibilityRole="link">
              <Text style={{ color: t.muted, textAlign: "center" }}>{tm.groupChatFor(c.group.name)}</Text>
            </Pressable>
          ) : (
            !editing && (
              <Text style={{ color: t.muted }}>
                {c.isGroup ? tm.groupConversation(c.participantCount) : c.isSelfConversation ? tm.notesToSelf : shared.length ? (shared.length === 1 ? tm.bothInGroup(shared[0].group.name) : tm.bothInGroups(shared.length)) : ""}
              </Text>
            )
          )}
        </View>

        <View style={styles.actions}>
          {!c.isGroup && others[0] && <Action t={t} icon="person-circle-outline" label={tc.profile} onPress={() => onOpenProfile(others[0].id)} />}
          {c.can.rename && <Action t={t} icon="pencil-outline" label={tm.rename} a11yLabel={tm.renameConversationNamed(conversationTitle(c, locale))} onPress={startRename} />}
          {c.can.mute && (
            <Action
              t={t}
              icon={muted ? "notifications-off" : "notifications-off-outline"}
              label={!muted ? tm.mute : c.mutedUntil ? tm.mutedOnUntil(muteEnd(c.mutedUntil, locale, new Date(now))) : tm.mutedOn}
              active={muted}
              onPress={() => onToggleMute(c)}
            />
          )}
        </View>

        {/* The chat's own notifications (a group's chat), then the post-card push: only where it applies,
            a group's chat that shares posts, for a member the group's bell does not already cover. */}
        {((c.group && c.can.mute) || c.postCardPush != null) && (
          <Section t={t} title="">
            {c.group && c.can.mute && (
              <SwitchRow
                label={tm.chatNotifications}
                hint={muted && c.mutedUntil ? tm.mutedOnUntil(muteEnd(c.mutedUntil, locale, new Date(now))) : undefined}
                value={!muted}
                onChange={onToggleChatNotifications}
              />
            )}
            {/* Muted, the chat sends no card pushes either: the hint says so. Still changeable, as on the web, so it can be set for when the mute ends. */}
            {c.postCardPush != null && (
              <SwitchRow
                label={tm.postCardPush}
                hint={muted ? tm.postCardPushNotInEffect : undefined}
                value={c.postCardPush}
                onChange={onTogglePostCardPush}
              />
            )}
          </Section>
        )}

        {/* A 1:1 never grows: its card starts a new group with the other person (`can.startGroup`). */}
        {startGroupWith(c) && (
          <Section t={t} title="">
            <AddRow t={t} onPress={onAddParticipants} startGroup />
          </Section>
        )}

        {c.isGroup && (
          <Section t={t} title={tm.peopleSection(c.participantCount)}>
            {/* One way in for both: the people search and the invite link are on the same page. */}
            {(c.can.addParticipants || c.can.inviteLink) && <AddRow t={t} onPress={onAddParticipants} />}
            {!c.can.inviteLink && c.can.removeParticipants && (
              <Row t={t} onPress={onDisableLink}>
                <View style={[styles.groupIcon, { backgroundColor: t.surface2 }]}>
                  <Ionicons name="unlink" size={18} color={t.danger} />
                </View>
                <Text style={[styles.rowText, { color: t.danger }]}>{tm.disableLink}</Text>
              </Row>
            )}
            {c.participants.map((p) => {
              const who = p.user.name ?? tc.unknown;
              const row = (
                <Row key={p.user.id} t={t} onPress={p.isSelf ? undefined : () => onOpenProfile(p.user.id)}>
                  <Avatar user={p.user} size={40} />
                  <Text style={[styles.rowText, { color: t.text }]}>{p.isSelf ? tm.you : who}</Text>
                  {p.user.nameVerified && <NameBadge size={16} />}
                  {!p.isSelf && !c.can.removeParticipants && <Ionicons name="chevron-forward" size={18} color={t.subtle} />}
                </Row>
              );
              if (p.isSelf || !c.can.removeParticipants) return row;
              // "Fjern fra samtalen" beside the row, not inside it: two buttons, each with its own name.
              return (
                <View key={p.user.id} style={styles.removable}>
                  <View style={styles.removableRow}>{row}</View>
                  <Pressable
                    onPress={() => onRemove(p.user.id, who)}
                    hitSlop={6}
                    accessibilityRole="button"
                    accessibilityLabel={tm.removeNamed(who)}
                    style={({ pressed }) => [styles.remove, pressed && { opacity: 0.6 }]}
                  >
                    <Ionicons name="person-remove-outline" size={20} color={t.danger} />
                  </Pressable>
                </View>
              );
            })}
            {/* A group's chat travels with its first seats only (OSO-1029):
                the rest are the group's own member list. */}
            {c.group && c.participantCount > c.participants.length && (
              <Row t={t} onPress={() => onOpenGroup(c.group!.slug)}>
                <Text style={[styles.rowText, { color: t.primary }]}>{tm.andMoreMembers(c.participantCount - c.participants.length)}</Text>
                <Ionicons name="chevron-forward" size={18} color={t.subtle} />
              </Row>
            )}
          </Section>
        )}

        {/* A group's chat shares its group with everyone: the line above says so. */}
        {shared.length > 0 && !c.group && (
          <Section t={t} title={tm.sharedGroups}>
            {shared.map((g) => (
              <Row key={g.group.id} t={t} onPress={() => onOpenGroup(g.group.slug)}>
                <View style={[styles.groupIcon, { backgroundColor: t.primaryMuted }]}>
                  <Ionicons name="people" size={18} color={t.primary} />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={[styles.rowText, { color: t.text }]}>{g.group.name}</Text>
                  {c.isGroup && <Text style={{ color: t.muted, fontSize: 13 }}>{g.members.map((x) => (x.user.name ?? "").split(" ")[0]).join(", ")}</Text>}
                </View>
                <Ionicons name="chevron-forward" size={18} color={t.subtle} />
              </Row>
            ))}
          </Section>
        )}

        <Section t={t} title="">
          {c.can.report && (
            <Row t={t} onPress={onReport}>
              <Ionicons name="flag-outline" size={22} color={t.danger} />
              <Text style={[styles.rowText, { color: t.danger }]}>{tc.report}</Text>
            </Row>
          )}
          {c.can.leave && (
            <Row t={t} onPress={onLeave}>
              <Ionicons name="exit-outline" size={22} color={t.danger} />
              <Text style={[styles.rowText, { color: t.danger }]}>{c.group ? tm.leaveGroupChat : tm.leaveTheConversation}</Text>
            </Row>
          )}
        </Section>
    </ScrollView>
  );
}

/** A round quick action. `active` = a setting that is on (muted): tinted, so the tap visibly did something. */
function Action({ t, icon, label, a11yLabel, active, onPress }: { t: Theme; icon: keyof typeof Ionicons.glyphMap; label: string; a11yLabel?: string; active?: boolean; onPress: () => void }) {
  return (
    <Pressable
      onPress={() => {
        Haptics.selectionAsync().catch(() => {});
        onPress();
      }}
      style={({ pressed }) => [styles.action, pressed && { opacity: 0.6 }]}
      accessibilityLabel={a11yLabel ?? label}
      accessibilityRole="button"
      accessibilityState={active === undefined ? undefined : { selected: active }}
    >
      <View style={[styles.actionIcon, { backgroundColor: active ? t.primaryMuted : t.surface }]}>
        <Ionicons name={icon} size={22} color={active ? t.primary : t.text} />
      </View>
      <Text style={{ color: active ? t.primary : t.text, fontSize: 12, fontWeight: active ? "600" : "400" }}>{label}</Text>
    </Pressable>
  );
}

/** "Tilføj deltagere": first in the people list (Messenger's place), or, as "Start en gruppe", a card of its own in a 1:1. */
function AddRow({ t, onPress, startGroup = false }: { t: Theme; onPress: () => void; startGroup?: boolean }) {
  const tm = useT(m);
  return (
    <Row t={t} onPress={onPress}>
      <View style={[styles.groupIcon, { backgroundColor: t.primaryMuted }]}>
        <Ionicons name="person-add" size={18} color={t.primary} />
      </View>
      <Text style={[styles.rowText, { color: t.primary }]}>{startGroup ? tm.startGroup : tm.addParticipants}</Text>
    </Row>
  );
}

function Section({ t, title, children }: { t: Theme; title: string; children: React.ReactNode }) {
  return (
    <View style={styles.section}>
      {!!title && <Text accessibilityRole="header" style={[styles.sectionTitle, { color: t.muted }]}>{title}</Text>}
      <View style={[styles.card, { backgroundColor: t.surface }]}>{children}</View>
    </View>
  );
}

function Row({ t, onPress, children }: { t: Theme; onPress?: () => void; children: React.ReactNode }) {
  return (
    <Pressable disabled={!onPress} onPress={onPress} accessibilityRole={onPress ? "button" : undefined} style={({ pressed }) => [styles.row, pressed && { backgroundColor: t.surface2 }]}>
      {children}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  head: { alignItems: "center", gap: 4, paddingHorizontal: 24, paddingBottom: 8 },
  title: { fontSize: 20, fontWeight: "700", marginTop: 8, textAlign: "center", flexShrink: 1 },
  titleRow: { flexDirection: "row", alignItems: "flex-start", gap: 6, justifyContent: "center" },
  titleBadge: { marginTop: 13 },
  renameWrap: { alignSelf: "stretch", gap: 8, marginTop: 10 },
  renameInput: { fontSize: 17, textAlign: "center" },
  renameButtons: { flexDirection: "row", gap: 10, marginTop: 4 },
  renameButton: { flex: 1 },
  actions: { flexDirection: "row", justifyContent: "center", gap: 28, marginVertical: 14 },
  action: { alignItems: "center", gap: 6, minWidth: 64 },
  actionIcon: { width: 46, height: 46, borderRadius: 23, alignItems: "center", justifyContent: "center" },
  section: { paddingHorizontal: 16, marginTop: 10 },
  sectionTitle: { fontSize: 13, fontWeight: "600", marginBottom: 6, marginLeft: 4 },
  card: { borderRadius: 14, overflow: "hidden" },
  row: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 14, paddingVertical: 10, minHeight: 52 },
  rowText: { fontSize: 16, flexShrink: 1 },
  removable: { flexDirection: "row", alignItems: "center" },
  removableRow: { flex: 1, minWidth: 0 },
  remove: { width: 48, height: 48, alignItems: "center", justifyContent: "center", marginRight: 4 },
  groupIcon: { width: 40, height: 40, borderRadius: 20, alignItems: "center", justifyContent: "center" },
});
