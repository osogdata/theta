import { Image } from "expo-image";
import { useQueryClient } from "@tanstack/react-query";
import { Stack } from "expo-router";
import { useState } from "react";
import { AccessibilityInfo, Alert } from "react-native";

import { COVER_ASPECT } from "../../../../next-app/lib/coverAspect";
import { pinProblem } from "../../geo/pinProblem";
import { placePatch } from "../../../../next-app/lib/point";
import { PlaceRow } from "../../geo/PlaceRow";
import type { GroupPlace } from "../../geo/PinPickerScreen";
import { mediaUrl } from "../../ui/Avatar";
import { useApi } from "../../dm/hooks";
import { useShell } from "../../shell/Shell";
import { useConfirm } from "../../ui/confirm";
import { ButtonRow, ChoiceRow, FieldRow, ListScreen, NavRow, Section, SwitchRow } from "../../ui/List";
import { serverMessage } from "../../comments/hooks";
import { useToast } from "../../ui/Toast";
import { useGroupRules } from "../../post/hooks";
import { plainText } from "../../post/plainText";
import { useT } from "../../i18n";
import admin from "../../i18n/messages/admin";
import common from "../../i18n/messages/common";
import m from "../../i18n/messages/adminSettings";
import groupMessages from "../../i18n/messages/group";
import pinMessages from "../../i18n/messages/pin";
// The create page's own line under "Kræver godkendelse" (OSO-1108), one copy.
import createMessages from "../../../../next-app/lib/i18n/messages/groupCreate";
import webSettings from "../../../../next-app/lib/i18n/messages/groupsAdmin";
import rulesMessages from "../../../../next-app/lib/i18n/messages/cGroupRules";
import { useUpdateGroup } from "./hooks";
import { useGroupCover } from "./useGroupCover";
import { groupChatKey, groupKey, useGroupChat } from "../../group/hooks";
import { conversationsKey } from "../../dm/hooks";
import { useAdminGroup, useAdminPush } from "../hooks";
import { MAX_CARDS, MAX_QUESTIONS, MAX_RULES, PRIVACY_LEVELS, TOGGLEABLE_TABS, withTabVisible, type PrivacyLevel } from "./logic";
import { Waiting } from "./parts";
import { GroupChatExplainer } from "./GroupChatExplainer";
import { WhoSection, useWhoSwitch } from "./TreeScreens";
import { directParent, isSubGroup, mayHaveSubGroups } from "../../group/subgroups";
import { whoOf } from "../../../../next-app/lib/subGroupWho";
import tree from "../../i18n/messages/subgroups";

/**
 * Gruppeindstillinger (next-app/app/grupper/[slug]/admin/indstillinger/page.tsx)
 * as a drill-down (spec 2026-09-25 §2.7). The web's one form with one "Gem
 * indstillinger" becomes the iOS save model (§0.3): the text fields are pushed
 * screens with their own Gem, every switch and choice saves as it changes.
 * Grupperegler, on the web a block of this page, is its own screen here.
 */
export function GroupSettingsScreen({ slug }: { slug: string }) {
  const { dockSpace } = useShell();
  const toast = useToast();
  const tm = useT(m);
  const tp = useT(pinMessages);
  const ta = useT(admin);
  const tc = useT(createMessages);
  const { confirm } = useConfirm();
  const push = useAdminPush(slug);
  const tt = useT(tree);
  // The web page's section names (OSO-1339), so the two say the same.
  const tw = useT(webSettings);
  const tr = useT(rulesMessages);
  const { group, ref, wait } = useAdminGroup(slug);
  const update = useUpdateGroup(ref);
  const who = useWhoSwitch(group, ref, push);
  const rules = useGroupRules(group?.id ?? 0, !!group).data;
  // The server's refusal of a pin (422), said under the Placering row.
  const [refused, setRefused] = useState<string | undefined>(undefined);
  // The address of a pin picked here: a group keeps only the point, so it is shown while that pin stands.
  const [picked, setPicked] = useState<GroupPlace | null>(null);
  // Before the wait below, as a hook; `group` is only read once there is one.
  const coverChange = useGroupCover({ id: group?.id ?? 0, name: group?.name ?? "" }, ref);
  if (!group) return <Waiting title={ta.adminPage("indstillinger")} {...wait} />;

  const coverPreview = coverChange.preview;
  const cover = coverPreview ?? mediaUrl(group.coverImageUrl);
  const saved = { baseLocation: group.baseLocation ?? null, point: group.point ?? null };
  // Within 1e-6: the server stores a pin at six decimals (roundPoint), a map drag may have more.
  const near = (a: GroupPlace["point"], b: GroupPlace["point"]) =>
    !!a && !!b && Math.abs(a.lat - b.lat) <= 1e-6 && Math.abs(a.lng - b.lng) <= 1e-6;
  const place: GroupPlace = { ...saved, address: near(picked?.point ?? null, saved.point) ? picked!.address : null };
  // A pick saves at once (§0.3), and only what changed (an unchanged pin is never re-sent).
  const savePlace = (next: GroupPlace) => {
    const change = placePatch(next, saved);
    if (Object.keys(change).length === 0) return;
    setRefused(undefined);
    setPicked(next);
    update(change).catch((e) => {
      const said = pinProblem(e).pin;
      setRefused(said);
      if (said) AccessibilityInfo.announceForAccessibility(said);
      else toast(tm.changeNotSaved);
    });
  };

  const privacy = group.privacyLevel as PrivacyLevel;
  const sub = isSubGroup(group);
  // "Kræver godkendelse" is a choice only at Offentlig: for a sub-group, while one of the two answers without "efter godkendelse" is saved (D17).
  const approvalForced = privacy !== "public_group";
  // A top-level group's level (a sub-group's is in its one question, which asks in its own words).
  const setPrivacy = (next: PrivacyLevel) => {
    if (next === privacy) return;
    // A privacy change reaches every member and every visitor: it asks first, in the web's words.
    confirm(tm.changePrivacy, tm.privacyWarning(next), tm.changePrivacy, () => update({ privacyLevel: next }).catch(() => toast(tm.privacyFailed)));
  };

  return (
    <ListScreen dockSpace={dockSpace}>
      <Stack.Screen options={{ title: ta.adminPage("indstillinger") }} />
      <Section title={tm.cover}>
        {cover ? (
          <Image accessibilityIgnoresInvertColors source={{ uri: cover }} style={{ width: "100%", aspectRatio: COVER_ASPECT }} contentFit="cover" accessibilityLabel={tm.coverA11y} />
        ) : null}
        <ButtonRow
          label={coverPreview ? tm.uploading : tm.changeCover}
          icon="image-outline"
          busy={!!coverPreview}
          onPress={coverChange.pick}
        />
      </Section>
      {coverChange.modal}
      <Section title={tw.sectionGroupInfo} footer={refused ?? tp.placeHelp}>
        <NavRow label={tm.name} value={group.name} onPress={() => push("indstillinger-navn")} />
        {/* What the description reads as, not its first line of markdown (OSO-1226). */}
        <NavRow label={tm.about} value={plainText(group.descriptionBlocks).split("\n")[0] ?? ""} valueLines={2} onPress={() => push("indstillinger-om")} />
        {/* OSO-594: the group's own cards under Om. */}
        <NavRow label={tm.cards} value={`${group.sidebarCards?.length ?? 0}/${MAX_CARDS}`} onPress={() => push("indstillinger-kort")} />
        <PlaceRow place={place} onPick={savePlace} />
      </Section>

      {/* D17 (OSO-1452): a sub-group answers "Hvem kan finde og blive medlem?", which sets who it is for AND its level; a top-level group keeps Synlighed. */}
      {sub ? (
        <WhoSection
          parent={directParent(group)?.name ?? null}
          value={whoOf(group.audience, privacy)}
          disabled={who.checking}
          onChange={who.set}
        />
      ) : (
        <Section title={tm.visibility}>
          {PRIVACY_LEVELS.map((l) => (
            <ChoiceRow key={l.value} label={tm.privacy(l.value)} selected={l.value === privacy} onPress={() => setPrivacy(l.value)} />
          ))}
        </Section>
      )}

      {/* A sub-group's answers say it themselves ("efter godkendelse", "Kun inviterede"). */}
      <Section
        title={tm.membership}
        footer={approvalForced && !sub ? tm.approvalRequired(privacy !== "private_group") : undefined}
      >
        {!approvalForced && (
          <SwitchRow label={tm.requiresApproval} hint={tc.requiresApprovalHelp} value={group.requiresApproval} onChange={(v) => update({ requiresApproval: v })} />
        )}
        {(approvalForced || group.requiresApproval) && (
          <NavRow
            label={tm.applicationQuestions}
            value={`${group.applicationQuestions.length}/${MAX_QUESTIONS}`}
            accessibilityHint={tm.applicationQuestionsHint}
            onPress={() => push("indstillinger-spoergsmaal")}
          />
        )}
      </Section>

      {/* One title over the three switches that follow, each with its own footer. */}
      <Section title={tw.sectionPostsAndFiles} footer={tm.allowAnonymousHelp}>
        <SwitchRow label={tm.allowAnonymous} value={group.allowAnonymousPosts} onChange={(v) => update({ allowAnonymousPosts: v })} />
      </Section>

      {/* OSO-931, as the web: only where it means something — a public group's posts are everyone's already. */}
      {group.privacyLevel !== "public_group" && (
        <Section footer={tm.allowPublicPostsHelp}>
          <SwitchRow label={tm.allowPublicPosts} value={group.allowPublicPosts} onChange={(v) => update({ allowPublicPosts: v })} />
        </Section>
      )}

      <Section footer={tm.membersMayUploadHelp}>
        <SwitchRow
          label={tm.membersMayUpload}
          value={group.documentsWhoCanUpload === "members"}
          onChange={(v) => update({ documentsWhoCanUpload: v ? "members" : "moderators_only" })}
        />
      </Section>

      <Section title={tr.rules} footer={tm.rulesHelp}>
        <NavRow label={ta.navRow("regler")} value={rules ? `${rules.length}/${MAX_RULES}` : undefined} onPress={() => push("regler")} />
      </Section>

      {/* D13 (OSO-1361): detach a sub-group, or move the group under another. */}
      {group.can.move && (
        <Section title={tt.moveTitle}>
          {isSubGroup(group) && <NavRow label={tt.detach} onPress={() => push("indstillinger-selvstaendig")} />}
          <NavRow label={tt.attach} onPress={() => push("indstillinger-flyt")} />
        </Section>
      )}

      <Section title={tm.dangerZone} footer={tm.deleteGroupHelp}>
        <ButtonRow label={tm.deleteGroup} destructive onPress={() => push("indstillinger-slet")} />
      </Section>
    </ListScreen>
  );
}

/**
 * Faner (next-app/app/grupper/[slug]/admin/faner/page.tsx): five switches, ON
 * = the tab shows. Each sends the whole `hiddenTabs` array, built in the save
 * queue from the group as the server last had it (hooks.ts), so two quick
 * flips do not undo each other and a failed one is not sent again.
 */
export function TabsScreen({ slug }: { slug: string }) {
  const { dockSpace } = useShell();
  const toast = useToast();
  const tm = useT(m);
  const tg = useT(groupMessages);
  const ta = useT(admin);
  const { group, ref, wait } = useAdminGroup(slug);
  const update = useUpdateGroup(ref);
  if (!group) return <Waiting title={ta.adminPage("faner")} {...wait} />;
  const hidden = group.hiddenTabs ?? [];
  // A group at the deepest level (3, D2) has no sub-groups, so no switch for their tab.
  const tabs = mayHaveSubGroups(group) ? TOGGLEABLE_TABS : TOGGLEABLE_TABS.filter((tab) => tab.key !== "undergrupper");
  return (
    <ListScreen dockSpace={dockSpace}>
      <Stack.Screen options={{ title: ta.adminPage("faner") }} />
      {/* Lane B's footer (OSO-837: hidden is hidden for everyone), with the app's own name for the tab that cannot hide — the web calls it Diskussion. */}
      <Section footer={tm.tabsFootnote}>
        {tabs.map((tab) => (
          <SwitchRow
            key={tab.key}
            label={tm.tab(tab.key)}
            hint={tm.tabDescription(tab.key)}
            value={!hidden.includes(tab.key)}
            onChange={(visible) => update((g) => ({ hiddenTabs: withTabVisible(g.hiddenTabs, tab.key, visible) }))}
          />
        ))}
        {/* Not one of the hidden tabs: the group's own emoji, on or off (the tab follows). */}
        <SwitchRow
          label={tm.emojisTab}
          hint={tm.emojisTabDescription}
          value={group.customEmojisEnabled}
          onChange={(on) => update({ customEmojisEnabled: on })}
        />
      </Section>
      {/* Who may add them, beside their switch rather than on the Emojis tab (OSO-1420, the web's Faner). */}
      {group.customEmojisEnabled && (
        <Section title={tg.whoCanAddEmojis}>
          {(["admins_only", "members"] as const).map((value) => (
            <ChoiceRow
              key={value}
              label={value === "admins_only" ? tg.adminsOnly : tg.allMembers}
              selected={group.customEmojisWhoCanAdd === value}
              onPress={() => {
                if (value !== group.customEmojisWhoCanAdd) update({ customEmojisWhoCanAdd: value }).catch(() => toast(tm.changeNotSaved));
              }}
            />
          ))}
        </Section>
      )}
    </ListScreen>
  );
}

/**
 * GRUPPECHAT (OSO-1634), the web's page of that name: the group's own chat
 * (OSO-1016), which an admin may delete again (OSO-1693), and what goes in it by itself, new posts and new events, each
 * on its own switch and both off until an admin turns them on. Whatever they
 * say, anyone with a seat can share one post from its ⋯ menu, and the footer
 * says so.
 */
export function GroupChatScreen({ slug }: { slug: string }) {
  const { dockSpace } = useShell();
  const tm = useT(m);
  const ta = useT(admin);
  const { group, ref, wait } = useAdminGroup(slug);
  const update = useUpdateGroup(ref);
  const api = useApi();
  const qc = useQueryClient();
  const tw = useT(webSettings);
  const tco = useT(common);
  const { confirm, sayFailed } = useConfirm();
  const chat = useGroupChat(ref, !!group).data;
  const [turningOn, setTurningOn] = useState(false);
  // Deleting (OSO-1693): `asking` opens the name field under a chat with
  // messages, with their count (`null`: not known).
  const [asking, setAsking] = useState<{ messages: number | null } | null>(null);
  const [typed, setTyped] = useState("");
  const [deleting, setDeleting] = useState(false);
  const [checking, setChecking] = useState(false);
  if (!group) return <Waiting title={ta.adminPage("gruppechat")} {...wait} />;
  // Buttons behind the questions rather than a switch a cancel would leave
  // half-flipped; the switch only says whether it is on. Only an admin with
  // a seat may turn it on (`can.create`); seeing it at all is a seat.
  const turnOn = () =>
    confirm(tm.groupChatOnTitle, tm.groupChatOnBody, tm.groupChatOn, () => {
      setTurningOn(true);
      api
        .createGroupChat(ref)
        .then((res) => {
          qc.setQueryData(groupChatKey(ref), res.data);
          void qc.invalidateQueries({ queryKey: conversationsKey });
        })
        .catch(() => sayFailed(tm.groupChatTurnOn))
        .finally(() => setTurningOn(false));
    });
  const hasChat = chat?.conversationId != null;
  const deleteChat = () => {
    setDeleting(true);
    api
      .deleteGroupChat(ref)
      .then((res) => {
        qc.setQueryData(groupChatKey(ref), res.data);
        void qc.invalidateQueries({ queryKey: conversationsKey });
        // The share switches went off with the chat.
        void qc.invalidateQueries({ queryKey: groupKey(ref), exact: true });
        setAsking(null);
        setTyped("");
      })
      // The server's own sentence: a call still running in the chat is one.
      .catch((e) => Alert.alert(tw.groupChatDeleteFailed, serverMessage(e, tco.checkConnection)))
      .finally(() => setDeleting(false));
  };
  // An empty chat asks once. One with messages opens the field below, which
  // says how many go and holds the button until the group's name is typed.
  // The count is asked for at the press, and only then (`?count=true`).
  const askDelete = () => {
    if (asking) {
      setAsking(null);
      return;
    }
    setChecking(true);
    api
      .groupChat(ref, true)
      .then((res) => {
        const count = res.data.messageCount ?? null;
        // Another admin may have deleted it meanwhile.
        if (res.data.conversationId == null) return;
        if (count === 0) {
          confirm(tw.groupChatDeleteTitle, tw.groupChatDeleteEmpty, tw.groupChatDelete, deleteChat);
          return;
        }
        setTyped("");
        setAsking({ messages: count });
        if (count != null) AccessibilityInfo.announceForAccessibility(tw.groupChatDeleteFull(count));
      })
      .catch(() => sayFailed(tw.groupChatDeleteFailed))
      .finally(() => setChecking(false));
  };
  const named = typed.trim().toLocaleLowerCase() === group.name.trim().toLocaleLowerCase();
  return (
    <ListScreen dockSpace={dockSpace}>
      <Stack.Screen options={{ title: ta.adminPage("gruppechat") }} />
      {chat && (
        <Section footer={hasChat || chat.can.create ? tm.groupChatHelp : tm.groupChatMemberOnly}>
          {hasChat ? (
            <>
              <SwitchRow label={tm.groupChat} value disabled onChange={() => {}} />
              <ButtonRow
                label={tw.groupChatDelete}
                destructive
                onPress={askDelete}
                busy={checking || (deleting && !asking)}
                expanded={!!asking}
              />
            </>
          ) : chat.can.create ? (
            <ButtonRow label={tm.groupChatTurnOn} onPress={turnOn} busy={turningOn} />
          ) : null}
        </Section>
      )}
      {/* What it is, while there is a choice to make (off). */}
      {chat && !hasChat && <GroupChatExplainer />}
      {hasChat && asking && (
        <Section footer={asking.messages != null ? tw.groupChatDeleteFull(asking.messages) : tw.groupChatDeleteEmpty}>
          <FieldRow
            label={tw.groupChatDeleteTypeName(group.name)}
            value={typed}
            onChangeText={setTyped}
            autoCapitalize="none"
            autoCorrect={false}
          />
          <ButtonRow label={tw.groupChatDelete} destructive disabled={!named} busy={deleting} onPress={deleteChat} />
        </Section>
      )}
      {/* In a section of its own: these switches are not the chat's.
          Off stops new cards, old ones stay. `?? false`: a group document cached before the field. */}
      {hasChat && (
        <Section title={tm.shareHeading} footer={`${tm.shareIntro}\n\n${tm.shareByHandNote}`}>
          <SwitchRow
            label={tm.sharePostsInChat}
            hint={tm.sharePostsInChatDescription}
            value={group.sharePostsInChat ?? false}
            onChange={(on) => update({ sharePostsInChat: on })}
          />
          <SwitchRow
            label={tm.shareEventsInChat}
            hint={tm.shareEventsInChatDescription}
            value={group.shareEventsInChat ?? false}
            onChange={(on) => update({ shareEventsInChat: on })}
          />
        </Section>
      )}
    </ListScreen>
  );
}
