import * as Clipboard from "expo-clipboard";
import { useState, type ReactNode, type Ref } from "react";
import { Pressable, StyleSheet, View, type Text as RNText } from "react-native";

import { KIND_ICON, TO_END_ICON } from "../../../next-app/lib/createGroupIcons";
import {
  KIND_CHOICES,
  KIND_TEXT,
  STEP_TEXT,
  WIZARD_STEPS,
  approvalNeeded,
  kindFields,
  namedSubGroups,
  postsText,
  privacyText,
  proposalText,
  stepOf,
  stepProposal,
  tabsText,
  type SubGroupNames,
  type TopicId,
} from "../../../next-app/lib/groupKinds";
import m from "../../../next-app/lib/i18n/messages/groupCreate";
import { THETA_URL } from "../config";
import { share } from "../group/GroupHeader";
import { Button } from "../ui/Button";
import { useTheme } from "../ui/theme";
import { useT } from "../i18n";
import { usePlaceText } from "../geo/PlaceRow";
import group from "../i18n/messages/group";
import common from "../i18n/messages/common";
import type { Group } from "../post/types";
import { Ionicons, PathIcon } from "../ui/icons";
import { Sheet } from "../ui/Sheet";
import { SheetTitle } from "../ui/SheetRow";
import { Text } from "../ui/Text";
import { sayOnIos } from "../ui/LiveText";
import { TextField } from "../ui/TextField";
import { useToast } from "../ui/Toast";
import {
  AboutBlock,
  CoverBlock,
  NameBlock,
  PlaceBlock,
  PrivacyCards,
  QuestionsSection,
  PostsBlock,
  RulesSection,
  SubGroupRows,
  TabsBlock,
  type Answers,
  type Texts,
} from "./createGroupParts";
import { ChoiceCard, Help, Label, LinkedText, TickRow, WarnNotice, formStyles } from "./formLook";

/**
 * TRIN FOR TRIN (OSO-1174), as the web's on a phone: one card —
 * "Trin X af 8" and a bar, the step, and Tilbage and Næste at its foot — that
 * is as tall as its step (the web's is as tall as its tallest). Each step asks
 * its question, says what each setting is for, and, when a kind was picked,
 * gives its tip and its proposal. Native's own are the place's arrow to its
 * picker and the ticks. The step lives in CreateGroupScreen, whose back
 * (header, Android, swipe) walks back through the steps.
 */
export function CreateGroupWizard({
  d,
  step,
  go,
  change,
  backToSummary,
  names,
  created,
  saving,
  headingRef,
  onNext,
  onToName,
  onGroup,
  onInvites,
  onAdmin,
}: {
  d: Answers;
  step: number;
  /** 1-based, as `stepOf`. */
  go: (step: number) => void;
  /** A summary row's Ændr: to its step, with the way back to the summary. */
  change: (step: number) => void;
  backToSummary: boolean;
  names: SubGroupNames;
  created: Group | null;
  saving: boolean;
  headingRef: Ref<RNText>;
  /** Næste or Opret gruppe: the screen checks the name and creates. `toSummary`: Næste, then the summary. */
  onNext: (toSummary?: boolean) => void;
  /** The summary's "Giv gruppen et navn": to the name, its field focused. */
  onToName: () => void;
  onGroup: () => void;
  onInvites: () => void;
  /** The group's administration, where the shut steps' settings are changed. */
  onAdmin: () => void;
}) {
  const t = useTheme();
  const tm = useT(m);
  const tg = useT(group);
  const toast = useToast();
  const tc = useT(common);
  // locationHelp's links: a sheet over the wizard, not Udforsk grupper pushed on it with the
  // dock back, where one tap threw the half-filled wizard away (OSO-1561).
  const [exploreHelp, setExploreHelp] = useState(false);
  const { fields, kind } = d;
  const { id, topics } = WIZARD_STEPS[step - 1];
  const text = STEP_TEXT[id];
  const setFields = d.setFields;

  /** The kind's tip on a topic, with its proposal. */
  const tipFor = (topic: TopicId) => {
    const tip = kind ? KIND_TEXT[kind].tips[topic] : undefined;
    if (!tip || !kind || (topic === "invite" && !created)) return null;
    const proposal = stepProposal(topic, kind, fields, names);
    return (
      <TipBox
        tm={tm}
        head={tm[KIND_TEXT[kind].head]}
        tip={tm[tip]}
        proposal={proposal ? { label: proposalText(tm, topic, { ...fields, ...proposal.patch }), held: proposal.held } : null}
        onUse={() => setFields((f) => ({ ...f, ...proposal!.patch }))}
      />
    );
  };
  /** Funktioner's topics: each under its name and what it is for, set as the other steps' field names. */
  const topicHead = (topic: TopicId, help: string) => (
    <View style={styles.topicHead}>
      <Text accessibilityRole="header" style={[styles.topicHeading, { color: t.text }]}>
        {tm[STEP_TEXT[topic].name]}
      </Text>
      <Help>{help}</Help>
    </View>
  );

  const pickKind = (k: (typeof KIND_CHOICES)[number]) => {
    // The one picked, tapped again, is un-chosen; what it set up stays, as anything changed since.
    if (k === kind) return d.setKind(null);
    // Picking applies the kind's whole set; the text fields are the person's own.
    d.setKind(k);
    setFields(kindFields(k, names));
  };
  const proposedLevel = kind && kind !== "andet" ? kindFields(kind, names).privacyLevel : null;

  const placeText = usePlaceText(d.place);
  const summary: { label: string; value: string; step: TopicId }[] = [
    { label: tm.stepType, value: kind ? tm[KIND_TEXT[kind].label] : tm.kindNotChosen, step: "type" },
    { label: tm.summaryName, value: d.name.trim() || tm.nameMissingValue, step: "name" },
    { label: tm.coverImage, value: d.cover || d.coverUploading ? tm.coverChosen : tm.coverNone, step: "name" },
    { label: tm.privacy, value: privacyText(tm, fields), step: "privacy" },
    { label: tm.location, value: placeText ?? tm.locationNone, step: "location" },
    { label: tm.groupChat, value: fields.chat ? tm.yes : tm.no, step: "chat" },
    { label: tm.stepSubGroup, value: namedSubGroups(fields).join(", ") || tm.subGroupNone, step: "subGroup" },
    { label: tm.stepTabs, value: tabsText(tm, fields), step: "tabs" },
    { label: tm.tabPosts, value: postsText(tm, fields), step: "rules" },
    {
      label: tm.stepRules,
      value: tm.rulesSummary(
        d.rules.filter((r) => r.title.trim()).length,
        approvalNeeded(fields) ? d.questions.filter((q) => q.trim()).length : null,
      ),
      step: "rules",
    },
  ];

  const nameMissing = !d.name.trim();
  // Opret waits for the name (with the reason above it) and for a cover still uploading.
  const waiting = id === "review" && nameMissing;
  const blocked = saving || (id === "review" && !!d.coverUploading);
  const link = created ? `${THETA_URL}/grupper/${encodeURIComponent(created.slug)}` : "";

  return (
    <View style={[styles.card, { backgroundColor: t.card, borderColor: t.cardBorder }]}>
      <Text style={[styles.count, { color: t.muted, borderBottomColor: t.border }]}>{tm.wizardStepOf(step, WIZARD_STEPS.length)}</Text>
      <View
        accessibilityRole="progressbar"
        accessibilityLabel={tm.wizardProgress}
        accessibilityValue={{ min: 1, max: WIZARD_STEPS.length, now: step, text: tm.wizardStepOf(step, WIZARD_STEPS.length) }}
        style={[styles.bar, { backgroundColor: t.border }]}
      >
        <View style={[styles.barFill, { backgroundColor: t.primary, width: `${(step / WIZARD_STEPS.length) * 100}%` }]} />
      </View>

      <View style={styles.body}>
        <Text ref={id === "invite" && created ? undefined : headingRef} accessibilityRole="header" style={[styles.heading, { color: t.text }]}>
          {tm[text.question]}
        </Text>
        {/* One tip box a step, right under its question; Funktioner's are under each of its topics (the web's). */}
        {topics.length === 1 ? tipFor(topics[0]) : null}
        {id === "invite" && created ? (
          <>
            {/* The result, in a box under the question; focus lands on it when the group is made. */}
            <View style={[styles.created, { backgroundColor: t.surface2, borderColor: t.border }]}>
              <Ionicons name="checkmark-circle" size={18} color={t.green} />
              <Text ref={headingRef} accessibilityLiveRegion="polite" style={[styles.done, { color: t.green }]}>
                {tm.inviteCreated(created.name)}
              </Text>
            </View>
            <Text style={[styles.what, { color: t.muted }]}>{tm.inviteIntro}</Text>
            <LinkedText text={tm.createdChangeLater} links={[onAdmin]} style={[styles.what, { color: t.muted }]} />
          </>
        ) : text.what && id !== "review" ? (
          <Text style={[styles.what, { color: t.muted }]}>{tm[text.what]}</Text>
        ) : null}

        {id === "type" && (
          <View accessibilityRole="radiogroup" accessibilityLabel={tm[text.question]} style={styles.cards}>
            {KIND_CHOICES.map((k) => (
              <ChoiceCard
                key={k}
                label={tm[KIND_TEXT[k].label]}
                text={tm[KIND_TEXT[k].examples]}
                selected={kind === k}
                onPress={() => pickKind(k)}
                icon={
                  <View style={[styles.kindIcon, { backgroundColor: t.primaryMuted }]}>
                    <PathIcon paths={KIND_ICON[k]} size={20} color={t.primary} />
                  </View>
                }
              />
            ))}
          </View>
        )}

        {id === "name" && (
          <>
            <NameBlock d={d} help={tm.nameHelp} />
            <AboutBlock d={d} note={tm.optional} help={tm.aboutHelp} />
            <CoverBlock d={d} note={tm.optional} help={tm.coverHelp} />
          </>
        )}

        {id === "privacy" && <PrivacyCards d={d} help={tm.privacyHelp} proposed={proposedLevel} />}

        {id === "location" && (
          <PlaceBlock
            d={d}
            help={<LinkedText text={tm.locationHelp} links={[() => setExploreHelp(true), () => setExploreHelp(true)]} />}
          />
        )}
        <Sheet open={exploreHelp} onClose={() => setExploreHelp(false)}>
          <SheetTitle>{tm.startExploreLink}</SheetTitle>
          <View style={styles.helpSheet}>
            <Text style={[styles.what, { color: t.text }]}>{tm.exploreHelp}</Text>
            <Button variant="secondary" label={tc.close} onPress={() => setExploreHelp(false)} />
          </View>
        </Sheet>

        {id === "features" && (
          <>
            {/* Gruppechat's tick carries its name, so it has no heading over it; its tip comes under it. */}
            <View style={styles.topic}>
              <TickRow label={tm.groupChat} help={tm.groupChatHelp} checked={fields.chat} onPress={() => setFields((f) => ({ ...f, chat: !f.chat }))} />
              {tipFor("chat")}
            </View>
            <View style={styles.topic}>
              {topicHead("subGroup", tm.subGroupsHelp)}
              {tipFor("subGroup")}
              <SubGroupRows d={d} />
            </View>
            <View style={styles.topic}>
              {topicHead("tabs", tm.tabsQuestion)}
              {tipFor("tabs")}
              <TabsBlock d={d} wizard />
            </View>
          </>
        )}

        {id === "rules" && (
          <>
            <PostsBlock d={d} />
            <RulesSection d={d} help={`${tm.rulesHelp}\n${tm.rulesHelpModeration}\n${tm.rulesChangeLater}`} />
            <QuestionsSection d={d} help={tm.questionsHelp} locked={tm.questionsLockedOpen} />
          </>
        )}

        {id === "review" && (
          <View style={[styles.summary, { borderColor: t.border }]}>
            {summary.map((row, i) => (
              <View key={row.label} style={[styles.sumRow, i > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: t.border }]}>
                <Text style={[styles.sumLabel, { color: t.muted }]}>{row.label}</Text>
                <Text style={[styles.sumValue, { color: t.text }]}>{row.value}</Text>
                <Pressable
                  onPress={() => change(stepOf(row.step))}
                  disabled={saving}
                  hitSlop={8}
                  accessibilityRole="button"
                  accessibilityLabel={tm.wizardChangeLabel(row.label)}
                  accessibilityState={{ disabled: saving }}
                  style={[styles.change, saving && { opacity: 0.5 }]}
                >
                  <Text style={[styles.changeText, { color: t.primary }]}>{tm.wizardChange}</Text>
                </Pressable>
              </View>
            ))}
          </View>
        )}

        {id === "invite" && created && (
          <View style={styles.invite}>
            <InviteItem n={1} title={tm.inviteShareTitle} text={approvalNeeded(fields) ? tm.inviteShareApproval : tm.inviteShareOpen}>
              <TextField value={link} editable={false} selectTextOnFocus accessibilityLabel={tm.inviteLinkLabel} style={styles.linkBox} />
              {/* Under the link as links, not a button beside it: "Kopieret" would not fit a phone's button. */}
              <CopyLink
                copy={tm.inviteCopy}
                copied={tm.inviteCopied}
                onCopy={() => Clipboard.setStringAsync(link).then(() => true, () => (toast(tm.inviteCopyFailed), false))}
              />
              {/* The phone's own share sheet, besides the web's copy. */}
              <Pressable onPress={() => void share(link, tg.inviteTo(created.name))} accessibilityRole="button" hitSlop={8} style={styles.shareLink}>
                <Ionicons name="share-outline" size={16} color={t.primary} />
                <Text style={[styles.shareText, { color: t.primary }]}>{tg.shareLink}</Text>
              </Pressable>
            </InviteItem>
            <InviteItem n={2} title={tm.inviteMembersTitle}>
              <LinkedText text={tm.inviteMembersText} links={[onInvites]} style={[styles.itemText, { color: t.muted }]} />
            </InviteItem>
            <InviteItem n={3} title={tm.inviteFirstPostTitle}>
              <LinkedText text={tm.inviteFirstPostText} links={[onGroup]} style={[styles.itemText, { color: t.muted }]} />
            </InviteItem>
          </View>
        )}
      </View>

      <View style={[styles.foot, !(id === "review" && nameMissing) && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: t.border }]}>
        {id === "review" && nameMissing && (
          <WarnNotice title={tm.nameMissingTitle} text={tm.nameMissingText}>
            <Pressable onPress={onToName} accessibilityRole="button" hitSlop={8} style={styles.noticeAction}>
              <Ionicons name="chevron-back" size={16} color={t.primary} />
              <Text style={[styles.noticeActionText, { color: t.primary }]}>{tm.nameMissingGo}</Text>
            </Pressable>
          </WarnNotice>
        )}
        <View style={styles.footRow}>
          {step > 1 && !created ? (
            // Shut while it creates, as the web's: an edit made now would not be in the group.
            <Pressable
              onPress={() => go(step - 1)}
              disabled={saving}
              accessibilityRole="button"
              accessibilityState={{ disabled: saving }}
              hitSlop={8}
              style={({ pressed }) => [styles.back, pressed && { opacity: 0.6 }, saving && { opacity: 0.45 }]}
            >
              <Ionicons name="chevron-back" size={16} color={t.muted} />
              <Text style={[styles.backText, { color: t.muted }]}>{tm.wizardBack}</Text>
            </Pressable>
          ) : null}
          <View style={styles.footEnd}>
            <Button
              label={id === "review" ? (saving ? tm.creating : tm.createGroup) : id === "invite" ? tm.goToGroup : tm.wizardNext}
              onPress={id === "invite" ? onGroup : waiting ? () => {} : () => onNext()}
              disabled={blocked && !saving}
              busy={saving}
              waiting={waiting}
              accessibilityHint={waiting ? tm.nameMissingText : undefined}
              iconEnd={<Ionicons name="chevron-forward" size={16} color={t.onPrimarySolid} />}
            />
          </View>
        </View>
        {/* After Ændr, no Næste-ing through every step to get back (there is no step list). On its own line, so Tilbage and Næste stay put. */}
        {backToSummary && !created && id !== "review" && (
          <Button
            label={tm.wizardBackToSummary}
            variant="secondary"
            onPress={() => onNext(true)}
            style={styles.toSummary}
            iconEnd={<PathIcon paths={TO_END_ICON} size={16} color={t.text} />}
          />
        )}
      </View>
    </View>
  );
}

/**
 * The kind's word on this step: its head ("Til en forening"), its tip, and
 * where it proposes something, either that the step holds it or a button to
 * put it back. The proposal and its button stay in place, unseen, under the
 * held line, so the box keeps its height when one becomes the other.
 */
function TipBox({ tm, head, tip, proposal, onUse }: {
  tm: Texts;
  head: string;
  tip: string;
  proposal: { label: string; held: boolean } | null;
  onUse: () => void;
}) {
  const t = useTheme();
  return (
    <View style={[styles.tip, { backgroundColor: t.surface2, borderColor: t.border }]}>
      <View style={styles.tipHead}>
        <Ionicons name="bulb-outline" size={16} color={t.text} />
        <Text style={[styles.tipHeadText, { color: t.text }]}>{head}</Text>
      </View>
      <Text style={[styles.tipBody, { color: t.text }]}>{tip}</Text>
      {proposal ? (
        // Said when it changes: "Brug forslaget" leaves no other trace for a screen reader.
        <View accessibilityLiveRegion="polite" style={styles.tipProposal}>
          <View
            style={[styles.tipProposalBody, proposal.held && { opacity: 0 }]}
            pointerEvents={proposal.held ? "none" : "auto"}
            accessibilityElementsHidden={proposal.held}
            importantForAccessibility={proposal.held ? "no-hide-descendants" : "auto"}
          >
            <Text style={[styles.tipBody, { color: t.text }]}>
              {tm.tipProposal} <Text style={{ fontWeight: "600" }}>{proposal.label}</Text>
            </Text>
            <Button
              label={tm.useProposal}
              variant="secondary"
              size="small"
              onPress={() => {
                onUse();
                // Said at the press: the live region above is Android's alone.
                sayOnIos(`${tm.tipHeld} ${proposal.label}`);
              }}
              disabled={proposal.held}
              style={styles.use}
            />
          </View>
          {proposal.held && (
            <View style={styles.heldOver}>
              <Ionicons name="checkmark" size={14} color={t.green} style={styles.heldTick} />
              <Text style={[styles.tipBody, { color: t.text, flexShrink: 1 }]}>
                {tm.tipHeld} {proposal.label}
              </Text>
            </View>
          )}
        </View>
      ) : null}
    </View>
  );
}

/** A way to bring people in, numbered as the web's: what it is, and its line with the link in it. */
function InviteItem({ n, title, text, children }: { n: number; title: string; text?: string; children?: ReactNode }) {
  const t = useTheme();
  return (
    <View style={styles.item}>
      <View style={[styles.itemNumber, { backgroundColor: t.primaryMuted }]}>
        <Text style={[styles.itemNumberText, { color: t.primary }]}>{n}</Text>
      </View>
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={[styles.itemTitle, { color: t.text }]}>{title}</Text>
        {text ? <Text style={[styles.itemText, { color: t.muted }]}>{text}</Text> : null}
        {children}
      </View>
    </View>
  );
}

/** Kopiér, then Kopieret: both words in one place, the other unseen, so the button keeps its width (the web's). */
function CopyLink({ copy, copied, onCopy }: { copy: string; copied: string; onCopy: () => Promise<boolean> }) {
  const t = useTheme();
  const [done, setDone] = useState(false);
  return (
    <Pressable
      onPress={() =>
        void onCopy().then((ok) => {
          if (!ok) return;
          setDone(true);
          // "Kopieret" is said at each copy; "Kopiér" is the button's own name, not news.
          sayOnIos(copied);
        })
      }
      accessibilityRole="button"
      hitSlop={8}
      style={({ pressed }) => [styles.shareLink, styles.copyLink, pressed && { opacity: 0.6 }]}
    >
      <Ionicons name="copy-outline" size={16} color={t.primary} />
      <Text accessibilityLiveRegion="polite" style={[styles.shareText, { color: t.primary }]}>
        {done ? copied : copy}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: { marginHorizontal: 16, marginBottom: 20, borderRadius: 12, borderWidth: 1, overflow: "hidden" },
  count: { fontSize: 13, paddingHorizontal: 16, paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth },
  bar: { height: 4 },
  barFill: { height: "100%" },
  body: { paddingHorizontal: 16, paddingTop: 18, paddingBottom: 16, gap: 16 },
  heading: { fontSize: 20, fontWeight: "700", lineHeight: 26 },
  what: { fontSize: 14, lineHeight: 20 },
  // The sheet's words under its SheetTitle, at its 32 inset, and Luk under them.
  helpSheet: { marginHorizontal: 32, marginBottom: 8, gap: 16 },
  done: { flexShrink: 1, fontSize: 14, fontWeight: "600" },
  created: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 12, paddingVertical: 10, borderRadius: 10, borderWidth: 1 },
  cards: { gap: 8 },
  kindIcon: { width: 40, height: 40, borderRadius: 8, alignItems: "center", justifyContent: "center" },
  topic: { gap: 10 },
  topicHead: { gap: 2 },
  // Set as Gruppenavn's and Placering's names (formLook's Label), as the web's.
  topicHeading: { fontSize: 14, fontWeight: "500", lineHeight: 20 },
  tip: { borderRadius: 8, borderWidth: 1, padding: 12, gap: 4 },
  tipHead: { flexDirection: "row", alignItems: "center", gap: 6 },
  tipHeadText: { fontSize: 14, fontWeight: "600" },
  tipBody: { fontSize: 14, lineHeight: 20 },
  tipProposal: { marginTop: 6 },
  tipProposalBody: { gap: 8 },
  heldOver: { position: "absolute", top: 0, left: 0, right: 0, flexDirection: "row", alignItems: "flex-start", gap: 6 },
  heldTick: { marginTop: 3 },
  use: { alignSelf: "flex-start" },
  summary: { borderWidth: 1, borderRadius: 12, paddingHorizontal: 14 },
  sumRow: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 40, paddingVertical: 6 },
  sumLabel: { width: 112, fontSize: 13 },
  sumValue: { flex: 1, fontSize: 14 },
  change: { minHeight: 32, justifyContent: "center" },
  changeText: { fontSize: 13, fontWeight: "500" },
  invite: { gap: 16 },
  item: { flexDirection: "row", gap: 12 },
  itemNumber: { width: 28, height: 28, borderRadius: 14, alignItems: "center", justifyContent: "center" },
  itemNumberText: { fontSize: 14, fontWeight: "600" },
  itemTitle: { fontSize: 14, fontWeight: "600" },
  itemText: { fontSize: 14, lineHeight: 20 },
  linkBox: { fontSize: 12, marginTop: 8 },
  copyLink: { marginTop: 4, marginBottom: -6 },
  shareLink: { flexDirection: "row", alignItems: "center", gap: 6, alignSelf: "flex-start", minHeight: 36 },
  shareText: { fontSize: 14, fontWeight: "500" },
  foot: { paddingHorizontal: 16, paddingTop: 16, paddingBottom: 16, gap: 16 },
  footRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  footEnd: { flex: 1, flexDirection: "row", justifyContent: "flex-end" },
  toSummary: { alignSelf: "flex-end", marginTop: -8 },
  back: { flexDirection: "row", alignItems: "center", gap: 4, minHeight: 40 },
  backText: { fontSize: 14, fontWeight: "500" },
  noticeAction: { flexDirection: "row", alignItems: "center", gap: 6, minHeight: 36 },
  noticeActionText: { fontSize: 14, fontWeight: "500" },
});
