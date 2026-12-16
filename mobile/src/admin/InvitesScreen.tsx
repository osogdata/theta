import { useQueryClient } from "@tanstack/react-query";
import * as Clipboard from "expo-clipboard";
import { useRef } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import ReanimatedSwipeable, { type SwipeableMethods } from "react-native-gesture-handler/ReanimatedSwipeable";

import { SwipeAction } from "../dm/ConversationListScreen";
import { useApi } from "../dm/hooks";
import { useTheme } from "../ui/theme";
import { ApiError } from "../dm/transport";
import { useShell } from "../shell/Shell";
import { useConfirm } from "../ui/confirm";
import { ButtonRow, ChoiceRow, ListScreen, Section } from "../ui/List";
import { Text } from "../ui/Text";
import { SYSTEM_SAYS_COPIED, useToast } from "../ui/Toast";
import { useIntlTag, useT } from "../i18n";
import m from "../i18n/messages/admin";
import common from "../i18n/messages/common";
import { InvitePersonSection, OpenLinkSection } from "../group/invite";
import type { Invite } from "./api";
import { adminKey, useAdminGroup, usePaged } from "./hooks";
import { Waiting } from "./settings/parts";
import { RowAction } from "../ui/RowAction";
import webAdmin from "../../../next-app/lib/i18n/messages/groupsAdmin2";
import { useUpdateGroup } from "./settings/hooks";

type InvitePolicy = "members" | "moderators" | "admins";

const status = (e: unknown) => (e instanceof ApiError ? e.status : 0);

/**
 * INVITATIONER (next-app/app/grupper/[slug]/admin/invitationer/page.tsx):
 * the group's open link, invite one person (both shared with the group page's
 * Inviter sheet, ../group/invite.tsx), the invitations still waiting, and —
 * in a private or hidden group — who may invite (2026-12-03).
 */
export function InvitesScreen({ slug: route }: { slug: string }) {
  const t = useTheme();
  const api = useApi();
  const qc = useQueryClient();
  const toast = useToast();
  const tm = useT(m);
  const tc = useT(common);
  const tw = useT(webAdmin);
  const { dockSpace } = useShell();
  const { group, ref: slug, wait } = useAdminGroup(route, (g) => g.can.administer, tm.adminPage("invitationer"));
  const invitesKey = [...adminKey(slug), "invites"];
  const invites = usePaged(invitesKey, (cursor) => api.invites(slug, { cursor }), !!group);

  const updateGroup = useUpdateGroup(slug);
  const choose = (whoCanInvite: InvitePolicy) => {
    if (group?.whoCanInvite === whoCanInvite) return;
    void updateGroup({ whoCanInvite }).catch(() => toast(tw.couldNotSaveInvitePolicy));
  };

  if (!group) return <Waiting title={tm.adminPage("invitationer")} {...wait} />;
  return (
    <ListScreen dockSpace={dockSpace}>
      <OpenLinkSection group={group} manage />
      <InvitePersonSection slug={slug} onSent={() => void qc.invalidateQueries({ queryKey: invitesKey })} />

      {invites.rows.length > 0 && (
        <Section title={tm.pendingInvitations} footer={tm.pendingInvitationsHelp}>
          {invites.rows.map((i) => (
            <PendingInvite key={i.id} invite={i} onGone={() => qc.invalidateQueries({ queryKey: invitesKey })} />
          ))}
        </Section>
      )}
      {invites.more && (
        <Section>
          <ButtonRow label={tc.showMoreItems} onPress={invites.more} busy={invites.query.isFetchingNextPage} />
        </Section>
      )}

      {/* "Hvem kan invitere": a public group lets every member invite, so there is nothing to choose. */}
      {group.privacyLevel !== "public_group" && group.audience !== "members_only" && (
        <Section title={tw.whoCanInvite} footer={tw.whoCanInviteHelp}>
          {(
            [
              ["members", tw.inviteByMembers, tw.inviteByMembersHelp],
              ["moderators", tw.inviteByModerators, tw.inviteByModeratorsHelp],
              ["admins", tw.inviteByAdmins, tw.inviteByAdminsHelp],
            ] as const
          ).map(([policy, label, hint]) => (
            <ChoiceRow
              key={policy}
              label={label}
              hint={hint}
              tag={policy === "members" ? tw.recommended : undefined}
              selected={group.whoCanInvite === policy}
              onPress={() => choose(policy)}
            />
          ))}
        </Section>
      )}
    </ListScreen>
  );
}

/** One waiting invitation: tap copies its link (minted on the spot, A9); swipe for Gensend / Slet. */
function PendingInvite({ invite: i, onGone }: { invite: Invite; onGone: () => void }) {
  const t = useTheme();
  const api = useApi();
  const toast = useToast();
  const tm = useT(m);
  const tc = useT(common);
  const intl = useIntlTag();
  const { confirm } = useConfirm();
  const swipe = useRef<SwipeableMethods>(null);
  const label = i.user ? i.user.name?.trim() || tc.unknown : (i.email ?? tm.theInvitation);
  const sentOn = new Date(i.createdAt).toLocaleDateString(intl);

  const copy = async () => {
    try {
      await Clipboard.setStringAsync((await api.inviteUrl(i.id)).data.url);
      if (!SYSTEM_SAYS_COPIED) toast(tm.copiedBang);
    } catch {
      toast(tm.couldNotFetchLink);
    }
  };
  // One resend at a time: a tap is easier to repeat than a swipe, and each one mails the invitee.
  const resending = useRef(false);
  const resend = async () => {
    swipe.current?.close();
    if (resending.current) return;
    resending.current = true;
    try {
      await api.resendInvite(i.id);
      toast(tm.invitationResent);
    } catch (e) {
      toast(status(e) === 404 ? tm.invitationNoLongerValid : status(e) === 429 ? tm.waitBeforeResend : tm.somethingWentWrong);
    } finally {
      resending.current = false;
    }
  };
  const revoke = () => {
    swipe.current?.close();
    confirm(tm.deleteInvitationTitle, tm.deleteInvitationBody(label), tc.delete, async () => {
      try {
        await api.revokeInvite(i.id);
        onGone();
      } catch (e) {
        toast(status(e) === 404 ? tm.invitationNoLongerValid : tm.couldNotDeleteInvitation);
      }
    });
  };

  return (
    <ReanimatedSwipeable
      ref={swipe}
      friction={1.6}
      leftThreshold={60}
      rightThreshold={60}
      renderLeftActions={(p) => <SwipeAction t={t} progress={p} side="left" tone="primary" icon="refresh-outline" label={tm.resend} onPress={resend} />}
      renderRightActions={(p) => <SwipeAction t={t} progress={p} side="right" tone="danger" icon="trash-outline" label={tc.delete} onPress={revoke} />}
    >
      <View style={[styles.invite, { backgroundColor: t.bg, paddingVertical: 0, paddingHorizontal: 0, gap: 0 }]}>
      <Pressable
        onPress={copy}
        accessibilityRole="button"
        accessibilityLabel={tm.sentA11y(label, sentOn)}
        accessibilityHint={tm.copiesInviteLink}
        accessibilityActions={[
          { name: "resend", label: tm.resend },
          { name: "delete", label: tc.delete },
        ]}
        onAccessibilityAction={(e) => (e.nativeEvent.actionName === "resend" ? void resend() : e.nativeEvent.actionName === "delete" ? revoke() : undefined)}
        style={({ pressed }) => [styles.invite, { flex: 1, paddingRight: 0, backgroundColor: pressed ? t.surface2 : t.bg }]}
      >
        <View style={{ flex: 1 }}>
          <Text numberOfLines={1} style={{ color: t.text, fontSize: 16 }}>
            {label}
          </Text>
          <Text style={{ color: t.muted, fontSize: 13 }}>{tm.sentOn(sentOn)}</Text>
        </View>
        <Text style={{ color: t.primary, fontSize: 15, fontWeight: "500" }}>{tm.copyLink}</Text>
      </Pressable>
      {/* The swipes' two actions in one tap each (OSO-1339, WCAG 2.5.1). */}
      <RowAction icon="refresh-outline" label={`${tm.resend}: ${label}`} onPress={() => void resend()} />
      <RowAction icon="trash-outline" label={`${tc.delete}: ${label}`} onPress={revoke} />
      </View>
    </ReanimatedSwipeable>
  );
}

const styles = StyleSheet.create({
  invite: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 56, paddingHorizontal: 16, paddingVertical: 8 },
});
