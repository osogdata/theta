import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, View, type ViewProps } from "react-native";

import eventMessages from "../../../next-app/lib/i18n/messages/cEvents";
import faqMessages from "../../../next-app/lib/i18n/messages/eventFaq";
import groupPickerMessages from "../../../next-app/lib/i18n/messages/cGroupPicker";
import organizerMessages from "../../../next-app/lib/i18n/messages/eventOrganizers";
import nativeEvents from "../i18n/messages/events";
import grouplessMessages from "../i18n/messages/groupless";
import { useMentionCandidates, serverMessage, type MentionSource } from "../comments/hooks";
import { Avatar } from "../ui/Avatar";
import { useApi } from "../dm/hooks";
import { GroupTile } from "../groups/GroupTile";
import { useTheme, type Theme } from "../ui/theme";
import { useLocale, useT } from "../i18n";
import { Ionicons } from "../ui/icons";
import { EDGE } from "../ui/layout";
import { ButtonRow, ChoiceRow, NavRow, Section, ValueRow } from "../ui/List";
import { SearchField } from "../ui/SearchField";
import { Sheet } from "../ui/Sheet";
import { SheetTitle } from "../ui/SheetRow";
import { Text, TextInput } from "../ui/Text";
import { LiveText } from "../ui/LiveText";
import type { EventDoc } from "./api";
import { administers, MAX_FAQ_ITEMS, newFaqKey, type FaqDraft, type FormValues, type MyGroup } from "./formRules";
import { MarkdownField } from "./MarkdownField";

/**
 * SPØRGSMÅL OG SVAR (FAQ) (OSO-1227), the web's EventFaqEditor: add, remove
 * and move, saved with the rest of the form. Each answer is a description
 * box. `onChange` takes an updater, as the web's does. `folded` (the whole
 * form, OSO-1494): with no entries, only a link under the description, which
 * adds the first and puts the caret in its question.
 */
export function FaqEditor({ items, onChange, groupId, folded = false }: { items: FaqDraft[]; onChange: (update: (items: FaqDraft[]) => FaqDraft[]) => void; groupId?: MentionSource; folded?: boolean }) {
  const t = useTheme();
  const tm = useT(faqMessages);
  /** The entry just added, whose question takes the caret. */
  const [focusKey, setFocusKey] = useState<string | null>(null);
  const heading = tm.editorHeading ?? tm.heading;
  const add = () => {
    const key = newFaqKey();
    setFocusKey(key);
    onChange((list) => [...list, { key, question: "", answer: { text: "", mentions: [] } }]);
  };
  const update = (key: string, patch: Partial<FaqDraft>) => onChange((list) => list.map((d) => (d.key === key ? { ...d, ...patch } : d)));
  const move = (from: number, to: number) =>
    onChange((list) => {
      const next = [...list];
      next.splice(to, 0, ...next.splice(from, 1));
      return next;
    });
  if (folded && items.length === 0) return <FormLink label={`+ ${heading}`} onPress={add} />;
  return (
    <>
      {items.map((d, i) => (
        <Section key={d.key} title={i === 0 ? heading : undefined}>
          <View style={styles.question}>
            <TextInput
              value={d.question}
              onChangeText={(question) => update(d.key, { question })}
              maxLength={300}
              placeholder={tm.questionPlaceholder}
              accessibilityLabel={tm.questionOf(i + 1)}
              autoFocus={d.key === focusKey}
              style={[styles.questionInput, { color: t.text }]}
            />
            <Small t={t} icon="chevron-up" label={tm.moveUp(i + 1)} disabled={i === 0} onPress={() => move(i, i - 1)} />
            <Small t={t} icon="chevron-down" label={tm.moveDown(i + 1)} disabled={i === items.length - 1} onPress={() => move(i, i + 1)} />
            <Small t={t} icon="close" label={tm.remove(i + 1)} onPress={() => onChange((list) => list.filter((x) => x.key !== d.key))} />
          </View>
          <MarkdownField value={d.answer} onChange={(answer) => update(d.key, { answer })} label={tm.answerOf(i + 1)} placeholder={tm.answerPlaceholder} groupId={groupId} lines={2} />
        </Section>
      ))}
      <Section title={items.length === 0 ? heading : undefined} footer={tm.intro}>
        <ButtonRow label={tm.add} disabled={items.length >= MAX_FAQ_ITEMS} onPress={add} />
      </Section>
    </>
  );
}

function Small({ t, icon, label, disabled, onPress }: { t: Theme; icon: "chevron-up" | "chevron-down" | "close"; label: string; disabled?: boolean; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} disabled={disabled} accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled }} style={[styles.small, disabled && { opacity: 0.3 }]}>
      <Ionicons name={icon} size={18} color={t.muted} />
    </Pressable>
  );
}

/**
 * A LINK UNDER THE CARD ABOVE IT (OSO-1494): "+ Spørgsmål og svar (FAQ)"
 * under the description, "+ Tilføj link" under the place. In the brand
 * colour, 44 high to tap, tucked into the card's bottom margin.
 */
export function FormLink({ label, onPress }: { label: string; onPress: () => void }) {
  const t = useTheme();
  return (
    <Pressable onPress={onPress} accessibilityRole="button" style={({ pressed }) => [styles.link, pressed && { opacity: 0.6 }]}>
      <Text style={{ color: t.primary, fontSize: 15, fontWeight: "500" }}>{label}</Text>
    </Pressable>
  );
}

/**
 * ONE PART OF THE WHOLE FORM (OSO-1494, the web's `FormSection`): Om, Tid
 * and Sted, each a band with its heading (and a line under it), its cards
 * beneath, and a hairline across the screen between one band and the next.
 */
export function FormBand({ title, intro, first, onLayout, children }: { title?: string; intro?: string; first?: boolean; onLayout?: ViewProps["onLayout"]; children: ReactNode }) {
  const t = useTheme();
  return (
    <View onLayout={onLayout} style={[styles.band, first ? { paddingTop: 4 } : { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: t.border }]}>
      {/* The first part has no heading of its own: it is the event itself (Thea, 2026-11-27). */}
      {title ? <View style={styles.bandHead}>
        <Text accessibilityRole="header" style={[styles.bandTitle, { color: t.text }]}>
          {title}
        </Text>
        {intro ? <Text style={[styles.bandIntro, { color: t.muted }]}>{intro}</Text> : null}
      </View> : null}
      {children}
    </View>
  );
}

/**
 * "AVANCERET" (OSO-1494): its heading is the toggle, what is in it said
 * under the name, and a chevron; read as a button, expanded or collapsed.
 * `band`: in the whole form, a band like the others, with the hairline above.
 */
export function AdvancedToggle({ title, intro, open, onToggle, band }: { title: string; intro: string; open: boolean; onToggle: () => void; band?: boolean }) {
  const t = useTheme();
  return (
    <Pressable
      onPress={onToggle}
      accessibilityRole="button"
      accessibilityLabel={`${title}, ${intro}`}
      accessibilityState={{ expanded: open }}
      style={({ pressed }) => [styles.advanced, band && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: t.border }, pressed && { opacity: 0.6 }]}
    >
      <View style={{ flex: 1 }}>
        <Text style={[styles.bandTitle, { color: t.text }]}>{title}</Text>
        <Text style={[styles.bandIntro, { color: t.muted }]}>{intro}</Text>
      </View>
      <Ionicons name={open ? "chevron-up" : "chevron-down"} size={20} color={t.muted} />
    </Pressable>
  );
}

/**
 * ARRANGØR * (OSO-1494, the web's OrganizerField since OSO-1488): the group
 * the event belongs to, `groupIds[0]`, chosen in a sheet of the reader's
 * groups, as the web's select. Under it, for an active admin of that group,
 * "Vises som" the group or the creator (`hostGroupId`; `null` is the
 * creator: "Mig", or their name to anybody else). Locked where moving it
 * would be refused: an organizing group the reader does not administer, or
 * on an edit a group the reader is not in.
 *
 * BEGIVENHEDSTYPE (OSO-1714), a new event only (`onType`): above it,
 * Personlig (OSO-1643's groupless event, no Arrangør) or Gruppebegivenhed,
 * with an ⓘ that unfolds what the difference is. The sheet of groups has a
 * search field at its top.
 */
export function ArrangerField({ form, myGroups, editEvent, viewerId, emptyText, missingText, onGroupChange, onHostChange, onNewGroup, onType }: {
  form: FormValues;
  myGroups: MyGroup[];
  editEvent?: EventDoc;
  viewerId: number | undefined;
  /** In place of the choice while there are no groups to choose from: loading, unreadable or none. */
  emptyText: string;
  /** "Vælg en gruppe som arrangør." once a save stopped on it. */
  missingText?: string;
  onGroupChange: (id: MyGroup["id"]) => void;
  onHostChange: (id: MyGroup["id"] | null) => void;
  /** "Ny gruppe" (OSO-1385): make a group, handing it to `made`. Absent until the reader's groups are read. */
  onNewGroup?: (made: (group: { id: MyGroup["id"] }) => void) => void;
  /** Personlig (`true`) or Gruppebegivenhed chosen (OSO-1714); absent on an edit, where an event stays what it is. */
  onType?: (personal: boolean) => void;
}) {
  const t = useTheme();
  const tm = useT(organizerMessages);
  const te = useT(eventMessages);
  const tn = useT(nativeEvents);
  const tg = useT(grouplessMessages);
  const tp = useT(groupPickerMessages);
  const locale = useLocale();
  const [choosing, setChoosing] = useState(false);
  const [explained, setExplained] = useState(false);
  const [query, setQuery] = useState("");
  const term = query.trim().toLocaleLowerCase(locale);
  const found = myGroups.filter((g) => g.name.toLocaleLowerCase(locale).includes(term));
  const groupId = form.groupIds[0];
  /**
   * The group "Ny gruppe" made: chosen once `myGroups` has it, through the
   * `onGroupChange` of that render, which knows the form as it is then (the
   * web's OrganizerField). Not listed after Opret gruppe read the list again:
   * said under the field, and chosen when it comes. Once per group.
   */
  const [pending, setPending] = useState<MyGroup["id"] | null>(null);
  const pendingListed = pending !== null && pending !== groupId && myGroups.some((g) => g.id === pending);
  const applied = useRef<MyGroup["id"] | null>(null);
  useEffect(() => {
    if (pending === null || !pendingListed || applied.current === pending) return;
    applied.current = pending;
    onGroupChange(pending);
  }, [pending, pendingListed, onGroupChange]);
  const newGroup = onNewGroup && (() => onNewGroup((made) => setPending(made.id)));
  const unlisted = pending !== null && pending !== groupId && !pendingListed;
  const hostGroupId = form.hostGroupId;
  const locked = hostGroupId != null && !administers(myGroups, hostGroupId);
  const mine = myGroups.find((g) => g.id === groupId);
  // An edit's group the reader is not in: named from the event, and not theirs to move.
  const foreign = groupId !== undefined && !mine ? editEvent?.groups.find((g) => g.id === groupId) : undefined;
  const groupName = mine?.name ?? foreign?.name;
  // Not "Mig" while the viewer is unknown, nor for a creator who is gone.
  const creatorIsViewer = !editEvent || (viewerId !== undefined && editEvent.createdBy?.id === viewerId);
  const creatorName = creatorIsViewer ? tm.me : (editEvent?.createdBy?.name ?? tm.noGroup);
  const lockedName = editEvent?.hostGroup?.id === hostGroupId ? (editEvent?.hostGroup?.name ?? "") : "";
  const showsAs = !locked && groupId !== undefined && !!groupName && administers(myGroups, groupId);
  const name = tm.organizerRequired.replace(/\s*\*$/, "");
  const problem = missingText ?? (unlisted ? tm.newGroupUnlisted : undefined);
  const missing = problem ? (
    <Text accessibilityLiveRegion="polite" style={[styles.note, { color: t.danger }]}>
      {problem}
    </Text>
  ) : undefined;

  const typeField = onType && (
    <>
      <View style={styles.typeHead}>
        <Text accessibilityRole="header" style={[styles.typeTitle, { color: t.muted }]}>
          {tg.eventType}
        </Text>
        <Pressable
          onPress={() => setExplained(!explained)}
          accessibilityRole="button"
          accessibilityLabel={tg.eventTypeInfo}
          accessibilityState={{ expanded: explained }}
          // 20 to see, a real 44 box to tap: hitSlop stops at the row's edge.
          style={({ pressed }) => [styles.info, pressed && { opacity: 0.5 }]}
        >
          <Ionicons name="information-circle-outline" size={20} color={t.primary} />
        </Pressable>
      </View>
      <Section footer={explained ? `${tg.personalExplained}\n\n${tg.groupEventExplained}` : undefined}>
        <ChoiceRow label={tg.personal} selected={form.groupless} onPress={() => {
            if (form.groupless) return;
            // A "Ny gruppe" still waiting to be listed must not pull the event back to a group.
            setPending(null);
            onType(true);
          }}
        />
        <ChoiceRow label={tg.groupEvent} selected={!form.groupless} onPress={() => !form.groupless || onType(false)} />
      </Section>
    </>
  );
  // Personlig: no Arrangør; who can find it follows in the form.
  if (form.groupless) return typeField || null;

  return (
    <>
      {typeField}
      {/* Why there is no "Vises som": the reader is no admin of the group. */}
      <Section title={tm.organizerRequired} titleLabel={tn.requiredField(tm.organizerRequired)} footer={missing ?? (groupName && !locked && !showsAs ? tm.shownAsHelp : undefined)}>
        {myGroups.length === 0 && !foreign ? (
          <>
            <ValueRow label={emptyText} />
            {newGroup && <ButtonRow label={tm.newGroupTitle} icon="add-circle-outline" onPress={newGroup} />}
          </>
        ) : (
          <NavRow
            label={groupName ?? te.chooseGroup}
            leading={groupId !== undefined && groupName ? <GroupTile id={groupId} name={groupName} cover={mine?.coverSquareUrl2x ?? mine?.coverImageUrl} size={28} /> : undefined}
            accessibilityHint={name}
            disabled={locked || !!foreign}
            onPress={() => {
              setQuery("");
              setChoosing(true);
            }}
          />
        )}
      </Section>
      {locked ? (
        <Section title={tm.shownAs} footer={tm.organizerLocked}>
          <ValueRow label={lockedName} />
        </Section>
      ) : showsAs ? (
        <Section title={tm.shownAs} footer={tm.shownAsHelp}>
          <ChoiceRow label={groupName} selected={hostGroupId === groupId} onPress={() => onHostChange(groupId)} />
          <ChoiceRow label={creatorName} selected={hostGroupId !== groupId} onPress={() => onHostChange(null)} />
        </Section>
      ) : null}
      <Sheet open={choosing} onClose={() => setChoosing(false)} maxHeightRatio={0.8}>
        <SheetTitle>{name}</SheetTitle>
        {/* Type to narrow the groups (OSO-1714). */}
        <SearchField value={query} onChangeText={setQuery} placeholder={tg.groupSearch} />
        <ScrollView keyboardShouldPersistTaps="handled" style={{ flexShrink: 1 }}>
          {term !== "" && found.length === 0 && <ValueRow label={tp.noneFound} />}
          {found.map((g) => (
            <ChoiceRow
              key={g.id}
              label={g.name}
              selected={g.id === groupId}
              onPress={() => {
                setChoosing(false);
                // A pick of one's own beats a new group still waiting to be listed.
                setPending(null);
                if (g.id !== groupId) onGroupChange(g.id);
              }}
            />
          ))}
          {newGroup && (
            <ButtonRow
              label={tm.newGroupTitle}
              icon="add-circle-outline"
              onPress={() => {
                // Opret gruppe opens at once; the drawer slides down over it (src/ui/Sheet.tsx).
                setChoosing(false);
                newGroup();
              }}
            />
          )}
        </ScrollView>
      </Sheet>
    </>
  );
}

/**
 * REDAKTØRER (OSO-1228), the web's EventEditorsField: added and removed at
 * once, not with Gem, each its own PUT/DELETE; the event re-read shows the
 * list. The search is the @-mention one, in one of the event's groups at a
 * time, a group the manager is an active member of first. A groupless event
 * (OSO-1643) has no group, and its co-organizers must be going or interested
 * (a 422 otherwise): found among its people (`mention-candidates`), less
 * the organizers already there, which leaves exactly those attendees.
 */
export function EditorsSection({ event, myGroups }: { event: EventDoc; myGroups: MyGroup[] }) {
  const t = useTheme();
  const tm = useT(organizerMessages);
  const tg = useT(grouplessMessages);
  const searchLabel = event.groupless ? tg.searchAttendees : tm.searchMembers;
  const api = useApi();
  const qc = useQueryClient();
  const [term, setTerm] = useState("");
  const [picked, setPicked] = useState<number>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const groupId =
    picked ??
    event.groups.find((g) => myGroups.some((mine) => mine.id === g.id && mine.viewerMembership?.status === "active"))?.id ??
    event.discussionGroupId ??
    event.groups[0]?.id;
  const taken = new Set([event.createdBy?.id, ...event.editors.map((u) => u.id)]);
  const source: MentionSource | undefined = event.groupless ? { eventId: event.id } : groupId;
  // The @-mention search (OSO-2363): your contacts among the group's (or the event's) people first, and no contact outside them.
  const found = useMentionCandidates(source ?? 0, term.trim() && source ? term.trim() : null).data.filter((u) => !taken.has(u.id)).slice(0, 8);

  const setEditor = async (userId: number, editor: boolean) => {
    setBusy(true);
    setError(null);
    try {
      await api.setEventEditor(event.id, userId, editor);
      if (editor) setTerm("");
      await qc.invalidateQueries({ queryKey: ["event", event.id] });
    } catch (e) {
      setError(serverMessage(e, tm.editorFailed));
    }
    setBusy(false);
  };

  return (
    <>
      <Section title={tm.editors} footer={tm.editorsHelp}>
        {event.editors.length === 0 ? (
          <View style={styles.row}>
            <Text style={{ color: t.muted, fontSize: 15 }}>{tm.noEditors}</Text>
          </View>
        ) : null}
        {event.editors.map((u) => (
          <View key={u.id} style={styles.row}>
            <Avatar user={u} size={32} />
            <Text numberOfLines={1} style={{ color: t.text, fontSize: 16, flex: 1 }}>{u.name}</Text>
            <Pressable onPress={() => void setEditor(u.id, false)} disabled={busy} accessibilityRole="button" accessibilityLabel={tm.removeEditor(u.name ?? "")} style={styles.remove}>
              <Text style={{ color: t.danger, fontSize: 15, fontWeight: "500" }}>{tm.remove}</Text>
            </Pressable>
          </View>
        ))}
      </Section>
      {event.groups.length > 1 && (
        <Section title={tm.searchIn}>
          {event.groups.map((g) => (
            <ChoiceRow key={g.id} label={g.name} selected={groupId === g.id} onPress={() => setPicked(g.id)} />
          ))}
        </Section>
      )}
      <Section>
        <View style={styles.row}>
          <Ionicons name="search" size={18} color={t.muted} />
          <TextInput value={term} onChangeText={setTerm} placeholder={searchLabel} accessibilityLabel={searchLabel} autoCorrect={false} style={[styles.search, { color: t.text }]} />
          {busy && <ActivityIndicator color={t.primary} />}
        </View>
        {found.map((u) => (
          <Pressable
            key={u.id}
            onPress={() => void setEditor(u.id, true)}
            disabled={busy}
            accessibilityRole="button"
            accessibilityLabel={tm.addEditor(u.name ?? "")}
            style={({ pressed }) => [styles.row, pressed && { backgroundColor: t.surface2 }]}
          >
            <Avatar user={u} size={32} />
            <Text numberOfLines={1} style={{ color: t.text, fontSize: 16, flex: 1 }}>{u.name}</Text>
            <Ionicons name="add-circle-outline" size={22} color={t.primary} />
          </Pressable>
        ))}
      </Section>
      {error && (
        <LiveText accessibilityRole="alert" style={[styles.error, { color: t.danger }]}>
          {error}
        </LiveText>
      )}
    </>
  );
}

const styles = StyleSheet.create({
  // Up into the 24 under the card above (List's Section), so it reads as that card's.
  link: { minHeight: 44, justifyContent: "center", alignSelf: "flex-start", marginHorizontal: EDGE + 16, marginTop: -22, marginBottom: 12 },
  band: { paddingTop: 20 },
  bandHead: { marginHorizontal: EDGE + 4, marginBottom: 14 },
  bandTitle: { fontSize: 19, fontWeight: "600" },
  bandIntro: { fontSize: 13, fontWeight: "400", lineHeight: 18, marginTop: 2 },
  advanced: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 44, paddingHorizontal: EDGE + 4, paddingTop: 20, paddingBottom: 14 },
  // As a Section's title, with the ⓘ beside it; the words wrap at large text.
  // 44 high for the ⓘ's box, pulled up into the margin above; none below, where the card would take its taps.
  typeHead: { flexDirection: "row", alignItems: "center", minHeight: 44, marginHorizontal: EDGE + 16, marginTop: -12 },
  info: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  typeTitle: { flexShrink: 1, fontSize: 13, fontWeight: "500", textTransform: "uppercase", letterSpacing: 0.4 },
  note: { fontSize: 13, fontWeight: "400", lineHeight: 18, marginHorizontal: 16, marginTop: 6 },
  question: { flexDirection: "row", alignItems: "center", paddingLeft: 16, paddingRight: 4, minHeight: 48 },
  // `minWidth: 0`: a text field will not shrink below its own width otherwise, and pushed the × out of the card.
  questionInput: { flex: 1, minWidth: 0, fontSize: 16, fontWeight: "500", paddingVertical: 8 },
  small: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  row: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 48, paddingHorizontal: 16, paddingVertical: 6 },
  remove: { minHeight: 44, justifyContent: "center", paddingHorizontal: 8 },
  search: { flex: 1, fontSize: 16, paddingVertical: 8 },
  error: { fontSize: 13, marginHorizontal: 32, marginTop: -16, marginBottom: 16 },
});
