import type { components } from "@theta/api-client";
import { Image } from "expo-image";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ActivityIndicator, Pressable, StyleSheet, View, useWindowDimensions, type TextInput as RNTextInput } from "react-native";

import { COVER_ASPECT } from "../../../next-app/lib/coverAspect";
import { START_ICON } from "../../../next-app/lib/createGroupIcons";
import {
  CREATE_DEFAULTS,
  CREATE_TABS,
  MAX_SUB_GROUPS,
  PRIVACY_OPTIONS,
  TAB_TEXT,
  approvalNeeded,
  withSubGroups,
  type CreateFields,
  type DocumentsPolicy,
  type HiddenTab,
  KIND_TEXT,
  type KindChoice,
  type PrivacyLevel,
} from "../../../next-app/lib/groupKinds";
import pinWeb from "../../../next-app/lib/i18n/messages/cPin";
import m from "../../../next-app/lib/i18n/messages/groupCreate";
import { foldingRows } from "../../../next-app/lib/useFoldingRows";
import { MAX_QUESTIONS, MAX_RULES } from "../admin/settings/logic";
import { mediaUrl } from "../ui/Avatar";
import { useApi } from "../dm/hooks";
import { usePlacePicker, type GroupPlace } from "../geo/PinPickerScreen";
import { usePlaceText } from "../geo/PlaceRow";
import { useTheme } from "../ui/theme";
import type { LocalFile } from "../dm/transport";
import { useT } from "../i18n";
import adminSettings from "../i18n/messages/adminSettings";
import { CropModal, pickForCrop, type CropSource } from "../ui/CropModal";
import { Ionicons, PathIcon } from "../ui/icons";
import { KeepColours } from "../ui/KeepColours";
import { Switch } from "../ui/Switch";
import { Text } from "../ui/Text";
import { LiveText } from "../ui/LiveText";
import { TextField } from "../ui/TextField";
import { useToast } from "../ui/Toast";
import { AddLink, ChoiceCard, Fold, Help, Label, LinkedText, RadioLine, RemoveX, RowBox, TickLine, TickRow, formStyles } from "./formLook";
import { useShell } from "../shell/Shell";

const useFoldingRows = foldingRows({ useEffect, useRef, useState });

/**
 * What Opret gruppe's two ways share (OSO-1174): the one set of answers, and
 * the controls both the form (CreateGroupForm) and the wizard
 * (CreateGroupWizard) draw, each as the web's on a phone — the web's
 * `/grupper/opret` does the same, beside its page. The rules for what a kind
 * sets live in next-app/lib/groupKinds.ts.
 */

type CreateGroupInput = components["schemas"]["CreateGroupBodyInput"];
export type Texts = (typeof m)["da"];

/** Everything typed and picked, kept while the form and the wizard swap places. */
export function useAnswers() {
  const api = useApi();
  const toast = useToast();
  const ts = useT(adminSettings);
  const [fields, setFields] = useState<CreateFields>(CREATE_DEFAULTS);
  const [kind, setKind] = useState<KindChoice | null>(null);
  const [name, setName] = useState("");
  const [about, setAbout] = useState("");
  // "Placering": an area or a pin (OSO-1329).
  const [place, setPlace] = useState<GroupPlace>({ baseLocation: null, point: null });
  // The server's refusal of the pin (422), said under the Placering row.
  const [pinRefused, setPinRefused] = useState<string | undefined>(undefined);
  const [cover, setCover] = useState<{ id: NonNullable<CreateGroupInput["coverImageUploadId"]>; url: string } | null>(null);
  // The cropped file while it uploads: shown at once, as GroupSettingsScreen's.
  const [coverUploading, setCoverUploading] = useState<string | null>(null);
  const [rules, setRules] = useState<{ title: string; body: string }[]>([]);
  const [questions, setQuestions] = useState<string[]>([]);
  // Undergrupper shows in the form once the wizard made one, and stays, so it
  // does not vanish under the finger when the last one goes.
  const [subGroupSeen, setSubGroupSeen] = useState(false);
  if (fields.subGroups.length > 0 && !subGroupSeen) setSubGroupSeen(true);
  // A name missing at Opret: said under its field, which the screen
  // focuses; typing clears it. Here, so both ways show the same field.
  const [nameError, setNameError] = useState(false);
  const nameRef = useRef<RNTextInput>(null);

  // Uploaded before the group exists, so scoped as the web's is (`avatar`; see its TODO).
  const uploadCover = async (file: LocalFile, squareAt?: number) => {
    setCoverUploading(file.uri);
    try {
      const up = await api.uploadCover(file, { type: "avatar" }, squareAt);
      // The server's address is its own path: on its host, as every picture (a bare path loads nothing).
      setCover({ id: up.id, url: mediaUrl(up.url) ?? file.uri });
    } catch {
      toast(ts.coverFailed);
    } finally {
      setCoverUploading(null);
    }
  };

  return {
    fields, setFields, kind, setKind, name, setName, about, setAbout, place, setPlace, baseLocation: place.baseLocation, point: place.point, pinRefused, setPinRefused,
    cover, coverUploading, uploadCover, rules, setRules, questions, setQuestions, subGroupSeen,
    nameError, setNameError, nameRef,
  };
}
export type Answers = ReturnType<typeof useAnswers>;

/** Gruppenavn *, with the kind's example as its placeholder; `help`: the wizard's line under its name. */
export function NameBlock({ d, help }: { d: Answers; help?: string }) {
  const t = useTheme();
  const tm = useT(m);
  return (
    <View style={formStyles.field}>
      <Label text={tm.groupName} required />
      {help ? <Help>{help}</Help> : null}
      <TextField
        ref={d.nameRef}
        value={d.name}
        onChangeText={(v) => {
          d.setName(v);
          d.setNameError(false);
        }}
        accessibilityLabel={tm.groupName}
        accessibilityHint={help}
        placeholder={tm[KIND_TEXT[d.kind ?? "andet"].name]}
        maxLength={255}
      />
      {d.nameError && !d.name.trim() ? (
        <Text accessibilityLiveRegion="polite" style={[styles.error, { color: t.danger }]}>
          {tm.groupNameMissing}
        </Text>
      ) : null}
    </View>
  );
}

/** Om gruppen; `note` and `help` in the wizard. */
export function AboutBlock({ d, note, help }: { d: Answers; note?: string; help?: string }) {
  const tm = useT(m);
  return (
    <View style={formStyles.field}>
      <Label text={tm.aboutGroup} note={note} />
      {help ? <Help>{help}</Help> : null}
      <TextField value={d.about} onChangeText={d.setAbout} accessibilityLabel={tm.aboutGroup} accessibilityHint={help} placeholder={tm[KIND_TEXT[d.kind ?? "andet"].about]} multiline />
    </View>
  );
}

/** Coverbillede: its name over the picker, full width in both ways. */
export function CoverBlock({ d, note, help }: { d: Answers; note?: string; help?: string }) {
  const tm = useT(m);
  return (
    <View style={formStyles.field}>
      <Label text={tm.coverImage} note={note} />
      {help ? <Help>{help}</Help> : null}
      <CoverPicker d={d} />
    </View>
  );
}

/** The web's drop zone, to tap: the crop's shape, then the picture itself. */
function CoverPicker({ d }: { d: Answers }) {
  const t = useTheme();
  const tm = useT(m);
  const ts = useT(adminSettings);
  const toast = useToast();
  const [crop, setCrop] = useState<CropSource | null>(null);
  const shown = d.coverUploading ?? d.cover?.url ?? null;
  const busy = !!d.coverUploading;
  const label = busy ? tm.uploading : shown ? tm.changeImage : tm.chooseImage;
  const labelRow = (
    <View style={[styles.coverLabel, shown ? { backgroundColor: "rgba(0,0,0,0.6)" } : null]}>
      {busy ? (
        <ActivityIndicator color={shown ? "#ffffff" : t.muted} />
      ) : (
        <Ionicons name="image-outline" size={18} color={shown ? "#ffffff" : t.muted} />
      )}
      <Text style={{ color: shown ? "#ffffff" : t.muted, fontSize: 15 }}>{label}</Text>
    </View>
  );
  return (
    <>
      <Pressable
        onPress={() => void pickForCrop().then(setCrop, () => toast(ts.imageOpenFailed))}
        disabled={busy}
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ busy }}
        style={({ pressed }) => [styles.cover, { borderColor: t.inputBorder }, pressed && { backgroundColor: t.surface2, opacity: 0.7 }]}
      >
        {/* A picture and the label on it keep their colours together; the empty drop zone's label follows the theme. */}
        {shown ? (
          <KeepColours style={[StyleSheet.absoluteFill, styles.coverKept]}>
            <Image source={{ uri: shown }} style={StyleSheet.absoluteFill} contentFit="cover" />
            {labelRow}
          </KeepColours>
        ) : (
          labelRow
        )}
      </Pressable>
      <CropModal
        source={crop}
        aspect={COVER_ASPECT}
        square={{ name: d.name }}
        onCancel={() => setCrop(null)}
        onCrop={(file, squareAt) => {
          setCrop(null);
          void d.uploadCover(file, squareAt);
        }}
      />
    </>
  );
}

/**
 * Synlighed, as the web's: the three levels as cards, and under them
 * Offentlig's approval switch or the line saying the others always approve,
 * in one place so nothing below moves when the level changes. `help`: the
 * wizard's line under its name; `proposed`: the kind's level, tagged.
 */
export function PrivacyCards({ d, help, proposed }: { d: Answers; help?: string; proposed?: PrivacyLevel | null }) {
  const tm = useT(m);
  const { privacyLevel, requiresApproval } = d.fields;
  const open = privacyLevel === "public_group";
  return (
    <View style={formStyles.field}>
      <Label text={tm.privacy} />
      {help ? <Help>{help}</Help> : null}
      <View accessibilityRole="radiogroup" accessibilityLabel={tm.privacy} style={styles.cards8}>
        {PRIVACY_OPTIONS.map((o) => (
          <ChoiceCard
            key={o.value}
            label={tm[o.label]}
            text={tm[o.description]}
            tag={proposed === o.value ? tm.proposalBadge : undefined}
            selected={privacyLevel === o.value}
            onPress={() => d.setFields((f) => ({ ...f, privacyLevel: o.value }))}
          />
        ))}
      </View>
      <View style={styles.approval}>
        <View
          style={[styles.approvalRow, !open && { opacity: 0 }]}
          pointerEvents={open ? "auto" : "none"}
          accessibilityElementsHidden={!open}
          importantForAccessibility={open ? "auto" : "no-hide-descendants"}
        >
          <View style={{ flex: 1 }}>
            <Label text={tm.requiresApproval} />
            <Help>{tm.approvalHelp}</Help>
          </View>
          <Switch
            value={requiresApproval}
            onValueChange={(v) => d.setFields((f) => ({ ...f, requiresApproval: v }))}
            accessibilityLabel={tm.requiresApproval}
            accessibilityHint={tm.approvalHelp}
          />
        </View>
        {!open && (
          <View style={styles.approvalAlways}>
            <Help>{tm.approvalAlways}</Help>
          </View>
        )}
      </View>
    </View>
  );
}

/**
 * Placering (OSO-1329): an area or a pin, chosen in the web's field
 * (`/kort/naal?mode=group`, PinPickerScreen) behind the arrow.
 * `help` (the wizard's, with its links) above it, a refused pin under it.
 */
export function PlaceBlock({ d, help }: { d: Answers; help?: ReactNode }) {
  const t = useTheme();
  const tm = useT(m);
  const tp = useT(pinWeb);
  const pick = usePlacePicker();
  const text = usePlaceText(d.place);
  return (
    <View style={formStyles.field}>
      <Label text={tm.location} />
      {help ? <Help>{help}</Help> : null}
      <RowBox>
        <Pressable
          onPress={() =>
            pick(d.place, (next) => {
              d.setPinRefused(undefined);
              d.setPlace(next);
            })
          }
          accessibilityRole="button"
          accessibilityLabel={text ? `${tm.location}, ${text}` : tm.location}
          style={({ pressed }) => [styles.place, pressed && { backgroundColor: t.surface2 }]}
        >
          <Text numberOfLines={1} style={[styles.placeText, { color: text ? t.text : t.placeholder }]}>
            {text ?? tp.placePlaceholder}
          </Text>
          <Ionicons name="chevron-forward" size={18} color={t.subtle} />
        </Pressable>
      </RowBox>
      {d.pinRefused ? (
        <LiveText style={[styles.error, { color: t.danger }]}>
          {d.pinRefused}
        </LiveText>
      ) : null}
    </View>
  );
}

/**
 * Undergrupper: a row per sub-group, as the rules, from "+ Tilføj
 * undergruppe"; ✕ takes one away. The first row shows the Undergrupper tab
 * and the last one gone hides it (`withSubGroups`). Empty rows are not sent.
 * The page stays where it is when one is added: no cursor is put in it.
 */
export function SubGroupRows({ d }: { d: Answers }) {
  const tm = useT(m);
  const rows = d.fields.subGroups;
  const folding = useFoldingRows(rows);
  const set = (next: string[]) => d.setFields((f) => withSubGroups(f, next));
  return (
    <View>
      {folding.keys.map((key, i) => (
        <Fold key={key} open={!folding.leaving(key)} appear={folding.added(key)} onShut={() => folding.shut(key)}>
          <View style={[styles.writeLine, styles.row]}>
            <TextField
              value={rows[i]}
              onChangeText={(v) => d.setFields((f) => withSubGroups(f, f.subGroups.map((x, j) => (j === i ? v : x))))}
              accessibilityLabel={tm.subGroupPlaceholder(i + 1)}
              placeholder={tm.subGroupPlaceholder(i + 1)}
              maxLength={255}
              style={{ flex: 1 }}
            />
            <RemoveX
              label={tm.removeSubGroup(i + 1)}
              // From the answers as they are once it has folded shut: something may have been typed meanwhile.
              onPress={() => folding.remove(i, (drop) => d.setFields((f) => withSubGroups(f, drop(f.subGroups))))}
            />
          </View>
        </Fold>
      ))}
      {rows.length < MAX_SUB_GROUPS && <AddLink label={tm.addSubGroup} onPress={() => set([...rows, ""])} />}
    </View>
  );
}

/**
 * Faner, as the web's: Opslag first, always on ("Vises altid" beside it in the
 * wizard), the hideable tabs and Emojis, with Native's ticks in a box; then,
 * in the wizard, who uploads documents and who adds emojis, each folding open
 * while its tab is ticked.
 * `heading`: false in the wizard, whose topic heading names it.
 */
export function TabsBlock({ d, wizard }: { d: Answers; wizard?: boolean }) {
  const t = useTheme();
  const tm = useT(m);
  const { hiddenTabs, documentsWhoCanUpload } = d.fields;
  const toggle = (tab: HiddenTab) =>
    d.setFields((f) => ({
      ...f,
      hiddenTabs: f.hiddenTabs.includes(tab) ? f.hiddenTabs.filter((x) => x !== tab) : CREATE_TABS.filter((x) => x === tab || f.hiddenTabs.includes(x)),
    }));
  const documents = (value: DocumentsPolicy) => d.setFields((f) => ({ ...f, documentsWhoCanUpload: value }));
  const ticks = [
    <TickLine key="opslag" label={tm.tabPosts} note={wizard ? tm.tabAlwaysShown : undefined} checked disabled onPress={() => {}} />,
    ...CREATE_TABS.map((tab) => <TickLine key={tab} label={tm[TAB_TEXT[tab]]} checked={!hiddenTabs.includes(tab)} onPress={() => toggle(tab)} />),
    // Last, as in the group's tab row: its own setting (the group's emoji), not a hidden tab.
    <TickLine key="emojis" label={tm.tabEmojis} checked={d.fields.emojis} onPress={() => d.setFields((f) => ({ ...f, emojis: !f.emojis }))} />,
  ];
  return (
    <View>
      <View style={formStyles.field}>
        {!wizard && <Label text={tm.tabs} />}
        <RowBox>
          {ticks.map((row, i) => (
            <View key={row.key} style={i > 0 && [styles.tickLine, { borderTopColor: t.border }]}>
              {row}
            </View>
          ))}
        </RowBox>
      </View>
      {/* The wizard only (Hurtig asks neither): who uploads, sliding open under the tabs while Dokumenter is ticked. */}
      {wizard && (
        <>
        <Fold open={!hiddenTabs.includes("dokumenter")}>
          <View style={[formStyles.field, styles.docs]}>
            <Label text={tm.documentsQuestion} />
            <Help>{tm.documentsHelp}</Help>
            <View accessibilityRole="radiogroup" accessibilityLabel={tm.documentsQuestion} style={styles.radios}>
              <RadioLine label={tm.documentsAll} selected={documentsWhoCanUpload === "members"} onPress={() => documents("members")} />
              <RadioLine
                label={tm.documentsModerators}
                selected={documentsWhoCanUpload === "moderators_only"}
                onPress={() => documents("moderators_only")}
              />
            </View>
          </View>
        </Fold>
        {/* And under it, while Emojis is ticked: who adds the group's own. */}
        <Fold open={d.fields.emojis}>
          <View style={[formStyles.field, styles.docs]}>
            <Label text={tm.emojisQuestion} />
            <View accessibilityRole="radiogroup" accessibilityLabel={tm.emojisQuestion} style={styles.radios}>
              {(
                [
                  ["members", tm.documentsAll],
                  ["admins_only", tm.emojisAdmin],
                ] as const
              ).map(([value, label]) => (
                <RadioLine
                  key={value}
                  label={label}
                  selected={d.fields.emojisWhoCanAdd === value}
                  onPress={() => d.setFields((f) => ({ ...f, emojisWhoCanAdd: value }))}
                />
              ))}
            </View>
          </View>
        </Fold>
        </>
      )}
    </View>
  );
}

/** Anonyme and offentlige opslag, as the web's: the second folds away under Offentlig, where it means nothing. */
export function PostsBlock({ d }: { d: Answers }) {
  const tm = useT(m);
  const f = d.fields;
  return (
    <View>
      <TickRow
        label={tm.allowAnonymous}
        help={tm.allowAnonymousHelp}
        checked={f.anonymousPosts}
        onPress={() => d.setFields((g) => ({ ...g, anonymousPosts: !g.anonymousPosts }))}
      />
      <Fold open={f.privacyLevel !== "public_group"}>
        <View style={styles.docs}>
          <TickRow
            label={tm.allowPublicPosts}
            help={tm.allowPublicPostsHelp}
            checked={f.publicPosts}
            onPress={() => d.setFields((g) => ({ ...g, publicPosts: !g.publicPosts }))}
          />
        </View>
      </Fold>
    </View>
  );
}

/** Regler, as the web's: its name and what it is for, a box per rule with ✕, its body folding open once it has a title; empty rows are not sent. */
export function RulesSection({ d, help }: { d: Answers; help?: string }) {
  const tm = useT(m);
  const { rules, setRules } = d;
  const folding = useFoldingRows(rules);
  return (
    <View style={formStyles.field}>
      <Label text={tm.rules} heading />
      {help ? <Help>{help}</Help> : null}
      <View>
        {folding.keys.map((key, i) => (
          <Fold key={key} open={!folding.leaving(key)} appear={folding.added(key)} onShut={() => folding.shut(key)}>
            <View style={styles.row}>
              {/* Visible names (WCAG 2.4.6): a placeholder goes once typing starts. */}
              <Label text={tm.ruleTitle(i + 1)} />
              <View style={styles.writeLine}>
                <TextField
                  value={rules[i].title}
                  onChangeText={(v) => setRules((rs) => rs.map((r, j) => (j === i ? { ...r, title: v } : r)))}
                  accessibilityLabel={tm.ruleTitle(i + 1)}
                  maxLength={120}
                  style={{ flex: 1 }}
                />
                <RemoveX label={tm.removeRule(i + 1)} onPress={() => folding.remove(i, (drop) => setRules(drop))} />
              </View>
              <Fold open={!!rules[i].title.trim()}>
                <View style={styles.ruleBody}>
                  <Label text={tm.ruleBody(i + 1)} />
                  <TextField
                    value={rules[i].body}
                    onChangeText={(v) => setRules((rs) => rs.map((r, j) => (j === i ? { ...r, body: v } : r)))}
                    accessibilityLabel={tm.ruleBody(i + 1)}
                    maxLength={8000}
                    multiline
                    style={styles.ruleBodyInput}
                  />
                </View>
              </Fold>
            </View>
          </Fold>
        ))}
        {rules.length < MAX_RULES && <AddLink label={tm.addRule} onPress={() => setRules((rs) => [...rs, { title: "", body: "" }])} />}
      </View>
    </View>
  );
}

/** Ansøgningsspørgsmål, as the web's: locked while nobody applies (`locked` says why); what was typed stays, and is sent once someone does. */
export function QuestionsSection({ d, help, locked }: { d: Answers; help?: string; locked: string }) {
  const t = useTheme();
  const tm = useT(m);
  const { questions, setQuestions } = d;
  const folding = useFoldingRows(questions);
  return (
    <View style={formStyles.field}>
      <Label text={tm.questions} heading />
      {help ? <Help>{help}</Help> : null}
      {!approvalNeeded(d.fields) ? (
        <Text style={[styles.locked, { color: t.subtle }]}>{locked}</Text>
      ) : (
        <View>
          {folding.keys.map((key, i) => (
            <Fold key={key} open={!folding.leaving(key)} appear={folding.added(key)} onShut={() => folding.shut(key)}>
              <View style={styles.row}>
              <Label text={tm.question(i + 1)} />
              <View style={styles.writeLine}>
                <TextField
                  value={questions[i]}
                  onChangeText={(v) => setQuestions((qs) => qs.map((x, j) => (j === i ? v : x)))}
                  accessibilityLabel={tm.question(i + 1)}
                  style={{ flex: 1 }}
                />
                <RemoveX
                  label={tm.removeQuestion(i + 1)}
                  onPress={() => folding.remove(i, (drop) => setQuestions(drop))}
                />
              </View>
              </View>
            </Fold>
          ))}
          {questions.length < MAX_QUESTIONS && <AddLink label={tm.addQuestion} onPress={() => setQuestions((qs) => [...qs, ""])} />}
        </View>
      )}
    </View>
  );
}

export type StartMode = "quick" | "guided";

/**
 * "Hvordan vil du starte?", in a box as the web's: two large
 * cards until one is picked; then the question folds away for good and the
 * cards fold to one line each, above the form or the wizard, to switch. The
 * chosen card carries an arrow instead of a tick: a tap on it opens the large
 * cards again and shuts them; picking the other card shuts them. Each card holds
 * both its insides, one folding shut as the other opens, as the web's. A
 * radio group throughout.
 */
export function StartCards({ mode, onPick, disabled }: { mode: StartMode | null; onPick: (mode: StartMode) => void; disabled?: boolean }) {
  const t = useTheme();
  const tm = useT(m);
  // On a phone the one-line cards have no icon, so the name fits beside the tick (the web's `sm`).
  const wide = useWindowDimensions().width >= 640;
  const [open, setOpen] = useState(false);
  const { openPath } = useShell();
  const cards = [
    { id: "quick" as const, title: tm.startQuick, time: tm.startQuickTime, text: tm.startQuickDescription, icon: START_ICON.quick },
    { id: "guided" as const, title: tm.startGuided, time: tm.startGuidedTime, text: tm.startGuidedDescription, icon: START_ICON.guided },
  ];
  // A mode set from elsewhere: the one-line row again.
  const [shown, setShown] = useState(mode);
  if (shown !== mode) {
    setShown(mode);
    setOpen(false);
  }
  const compact = mode !== null && !open;
  const pick = (next: StartMode) => {
    if (next === mode) return setOpen((o) => !o);
    setOpen(false);
    onPick(next);
  };
  return (
    <View style={[styles.start, { backgroundColor: t.card, borderColor: t.cardBorder }]}>
      <Fold open={mode === null}>
        <View style={styles.question}>
          <Text accessibilityRole="header" style={[styles.startTitle, { color: t.text }]}>
            {tm.startQuestion}
          </Text>
          <Text style={[styles.startHelp, { color: t.muted }]}>{tm.startHelp}</Text>
        </View>
      </Fold>
      <View accessibilityRole="radiogroup" accessibilityLabel={tm.startQuestion} style={styles.cards}>
        {cards.map((c) => {
          const selected = mode === c.id;
          return (
            <Pressable
              key={c.id}
              onPress={() => pick(c.id)}
              // Not while a group is being made: the form would show for one that already exists.
              disabled={disabled}
              accessibilityRole="radio"
              accessibilityState={{ checked: selected, disabled }}
              accessibilityLabel={compact ? c.title : `${c.title}, ${c.time}. ${c.text}`}
              accessibilityHint={selected ? (compact ? tm.startShowChoices : tm.startHideChoices) : undefined}
              // No pressed look: the cards' fold and colour already answer a tap.
              style={[
                styles.card,
                { backgroundColor: selected ? t.primaryMuted : t.card, borderColor: selected ? t.primary : t.cardBorder },
                disabled && { opacity: 0.5 },
              ]}
            >
              {/* The chosen card keeps its 1px border; the thicker ring is drawn inside it, so nothing shifts. */}
              {selected && <View pointerEvents="none" style={[styles.ring, { borderColor: t.primary }]} />}
              <Fold open={!compact}>
                <View style={styles.tileInside}>
                  <View style={[styles.icon, { backgroundColor: t.primaryMuted }]}>
                    <PathIcon paths={c.icon} size={28} color={t.primary} />
                  </View>
                  <Text style={[styles.tileTitle, { color: t.text }]}>{c.title}</Text>
                  <View style={styles.time}>
                    <PathIcon paths={START_ICON.clock} size={14} color={t.muted} />
                    <Text numberOfLines={1} style={[styles.timeText, { color: t.muted }]}>
                      {c.time}
                    </Text>
                  </View>
                  <Text style={[styles.tileText, { color: t.muted }]}>{c.text}</Text>
                </View>
              </Fold>
              <Fold open={compact}>
                <View style={styles.miniInside}>
                  {wide && (
                    <View style={[styles.iconSmall, { backgroundColor: t.primaryMuted }]}>
                      <PathIcon paths={c.icon} size={16} color={t.primary} />
                    </View>
                  )}
                  <Text style={[styles.miniTitle, { color: t.text }]}>{c.title}</Text>
                </View>
              </Fold>
              {selected && (
                <View style={styles.chevron}>
                  <Ionicons name={compact ? "chevron-down" : "chevron-up"} size={20} color={t.primary} />
                </View>
              )}
            </Pressable>
          );
        })}
      </View>
      {/* OSO-1410: "+" can look like the way to find groups (the web's StartChoice). Gone with the question. */}
      <Fold open={mode === null}>
        <LinkedText
          text={`${tm.startExplore} [${tm.startExploreLink}]`}
          links={[() => openPath("/grupper")]}
          style={[styles.startExplore, { color: t.muted }]}
        />
      </Fold>
    </View>
  );
}


const styles = StyleSheet.create({
  error: { fontSize: 12, fontWeight: "400", marginTop: 2 },
  cover: {
    aspectRatio: COVER_ASPECT,
    borderWidth: 2,
    borderStyle: "dashed",
    borderRadius: 10,
    overflow: "hidden",
    alignItems: "center",
    justifyContent: "center",
  },
  coverKept: { alignItems: "center", justifyContent: "center" },
  coverLabel: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 12, paddingVertical: 4, borderRadius: 999 },
  cards8: { gap: 8 },
  approval: { marginTop: 4 },
  approvalRow: { flexDirection: "row", alignItems: "flex-start", gap: 12 },
  approvalAlways: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0, justifyContent: "center" },
  place: { flexDirection: "row", alignItems: "center", gap: 8, minHeight: 38, paddingHorizontal: 12, paddingVertical: 8 },
  placeText: { flex: 1, fontSize: 14, lineHeight: 20 },
  tickLine: { borderTopWidth: StyleSheet.hairlineWidth },
  docs: { paddingTop: 16 },
  radios: { gap: 2, marginTop: 4 },
  // A row's gap under it is inside its fold, so a row folding shut takes its gap along.
  row: { paddingBottom: 8 },
  writeLine: { flexDirection: "row", alignItems: "center", gap: 6 },
  ruleBody: { marginRight: 44, paddingTop: 6 },
  ruleBodyInput: { minHeight: 60 },
  locked: { fontSize: 12, fontWeight: "400", lineHeight: 16, marginTop: 4 },
  start: { marginHorizontal: 16, marginBottom: 20, padding: 16, borderRadius: 12, borderWidth: 1 },
  question: { paddingBottom: 12 },
  startTitle: { fontSize: 17, fontWeight: "600" },
  startHelp: { fontSize: 14, fontWeight: "400", lineHeight: 20, marginTop: 2 },
  startExplore: { fontSize: 14, fontWeight: "400", lineHeight: 20, marginTop: 12, textAlign: "center" },
  cards: { flexDirection: "row", gap: 8 },
  // In one row, so both are as tall as the taller; its content in the middle of it.
  card: { flex: 1, minWidth: 0, justifyContent: "center", paddingHorizontal: 10, paddingVertical: 10, borderRadius: 8, borderWidth: 1, overflow: "hidden" },
  // The chosen card's 2px ring: its border and this line inside it.
  ring: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0, borderRadius: 7, borderWidth: 1 },
  tileInside: { alignItems: "center", gap: 8, paddingTop: 10, paddingBottom: 6 },
  miniInside: { flexDirection: "row", alignItems: "center", gap: 8, minHeight: 20, paddingRight: 24 },
  icon: { width: 56, height: 56, alignItems: "center", justifyContent: "center", borderRadius: 999 },
  iconSmall: { width: 28, height: 28, alignItems: "center", justifyContent: "center", borderRadius: 999 },
  tileTitle: { fontSize: 16, fontWeight: "600", textAlign: "center" },
  tileText: { fontSize: 12, fontWeight: "400", lineHeight: 16, textAlign: "center" },
  time: { flexDirection: "row", alignItems: "center", gap: 4 },
  timeText: { fontSize: 12, fontWeight: "500" },
  // The whole name at one size on both cards, wrapping between its words where a phone is narrow.
  miniTitle: { flex: 1, minWidth: 0, fontSize: 15, fontWeight: "600" },
  chevron: { position: "absolute", top: 10, right: 6, width: 22, height: 22, alignItems: "center", justifyContent: "center" },
  // At the box's foot, under the cards.
});
