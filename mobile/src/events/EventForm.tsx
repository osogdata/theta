import { useQueryClient } from "@tanstack/react-query";
import * as Clipboard from "expo-clipboard";
import { Image } from "expo-image";
import { Stack, useRouter } from "expo-router";
import { useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ActivityIndicator, Alert, Pressable, StyleSheet, View, type ScrollView, type TextInput as RNTextInput } from "react-native";

import { formatCount } from "../../../next-app/lib/counts";
import { formatFullDate, formatTime } from "../../../next-app/lib/dates";
import { composeEnd, MAX_SERIES_DATES, seriesDateCount, startsInPast } from "../../../next-app/lib/eventDates";
import { pinProblem } from "../geo/pinProblem";
import { samePoint } from "../../../next-app/lib/point";
import attendanceAdmin from "../../../next-app/lib/i18n/messages/eventAttendanceAdmin";
import m from "../../../next-app/lib/i18n/messages/cEvents";
import cPin from "../../../next-app/lib/i18n/messages/cPin";
import { MAX_INVITEES, parseInviteEmails } from "../../../next-app/lib/inviteEmails";
import { eventSignupPagePath } from "../../../next-app/lib/standalonePages";
import { serverMessage } from "../comments/hooks";
import { getDraft, setDraft } from "../comments/drafts";
import { mentionLabels } from "../comments/mentions";
import { fieldOf } from "../compose/RichField";
import { THETA_URL } from "../config";
import { useApi } from "../dm/hooks";
import { KeyboardController } from "react-native-keyboard-controller";
import { FormScroll } from "../dm/keyboard";
import { useTheme } from "../ui/theme";
import { ApiError, newIdempotencyKey, type LocalFile } from "../dm/transport";
import { GroupPicker } from "../groups/GroupPicker";
import { useMyGroups } from "../groups/hooks";
import { useLocale, useT } from "../i18n";
import common from "../i18n/messages/common";
import events from "../i18n/messages/events";
import native from "../i18n/messages/eventForm";
import grouplessMessages from "../i18n/messages/groupless";
import type { MentionSource } from "../comments/hooks";
import pinMessages from "../i18n/messages/pin";
import { stackHref } from "../shell/routes";
import { useShell } from "../shell/Shell";
import { awaitCreatedGroup } from "../groups/createdGroupHandoff";
import { StackTabContext } from "../shell/WebScreen";
import { CropModal, pickForCrop, type CropSource } from "../ui/CropModal";
import { Ionicons } from "../ui/icons";
import { KeepColours } from "../ui/KeepColours";
import { PinMapStill } from "../geo/PinMapStill";
import { usePinPicker } from "../geo/PinPickerScreen";
import { ButtonRow, CheckRow, ChoiceRow, FieldRow, Section, SwitchRow, ValueRow } from "../ui/List";
import { LoadingScreen } from "../ui/Loading";
import { Text } from "../ui/Text";
import { SYSTEM_SAYS_COPIED, useToast } from "../ui/Toast";
import { useSaveHeader } from "../ui/useSaveHeader";
import type { EventDoc, SeriesScope } from "./api";
import { useActionSheet } from "../ui/ActionSheet";
import { DateTimeSheet } from "./DateTimeSheet";
import { EventInviteListManager, InviteListInput, inviteListProblem } from "./EventInviteList";
import { AdvancedToggle, ArrangerField, EditorsSection, FaqEditor, FormBand, FormLink } from "./EventFormParts";
import { eventsKey } from "./EventList";
import {
  ADVANCED_FIELDS,
  advancedStartsOpen,
  coGroupFixed,
  coGroupOptions,
  draftJson,
  withArranger,
  fieldsOf,
  formDiffers,
  initialForm,
  localToIso,
  NO_GROUP,
  patchOf,
  problems,
  publicity,
  signupCandidates,
  type EventDraft,
  type FormValues,
  type GroupsState,
  type Section as Part,
  REQUEST_QUESTION_MAX,
} from "./formRules";
import { MarkdownField } from "./MarkdownField";
import { sayOnIos } from "../ui/LiveText";

/**
 * THE EVENT FORM, NATIVE (OSO-1268): the web's EventComposer
 * (next-app/components/EventComposer.tsx), whose comments carry the
 * decisions; the rules themselves are formRules.ts. Without `section` it is
 * Opret begivenhed, the whole form; with one it edits that part of
 * `editEvent` as the web's event page does in place — "info" the card's
 * lines, "details" the description and FAQ, "groups" the groups — and saves
 * a PATCH of only that part's changes. **Opret** / **Gem** in the header;
 * leaving with changes asks first.
 *
 * The whole form is the web's four parts (OSO-1488, here OSO-1494): Om (the
 * name, the description with its FAQ, the cover and the Arrangør), Tid, Sted,
 * and Avanceret, folded away until it holds something. The event page's parts
 * are as the web's cards: "info" without the Arrangør, which is the groups'.
 *
 * Dates and times are picked in a sheet (DateTimeSheet), not typed. The
 * cover is cropped 2:1 and uploaded at save, in the `cover` scope of one of
 * the chosen groups the reader is in. A new event keeps a draft on the phone
 * (`event:new…`, src/comments/drafts.ts) until it is made or discarded.
 */
export function EventForm({ editEvent, section, draft, defaultGroupId }: { editEvent?: EventDoc; section?: Part; draft?: EventDraft; defaultGroupId?: number }) {
  const t = useTheme();
  const tm = useT(m);
  const te = useT(events);
  const tn = useT(native);
  const tg = useT(grouplessMessages);
  const ta = useT(attendanceAdmin);
  const tc = useT(common);
  const tp = useT(cPin);
  const tpin = useT(pinMessages);
  const locale = useLocale();
  const api = useApi();
  const qc = useQueryClient();
  const router = useRouter();
  const tab = useContext(StackTabContext);
  const { dockSpace, me, openPath } = useShell();
  const toast = useToast();
  const myGroupsQuery = useMyGroups();
  const myGroups = useMemo(() => myGroupsQuery.data ?? [], [myGroupsQuery.data]);
  const groups: GroupsState = myGroupsQuery.isLoading ? "loading" : myGroupsQuery.isLoadingError || myGroupsQuery.isPending ? "unreadable" : "ready";
  const isEdit = !!editEvent;

  // A new event's draft, per group as the post composer's (create only; a
  // proposal link is a seed of its own). Put back over the form, not the
  // baseline, so leaving a restored form asks first.
  const draftKey = editEvent || draft ? null : `event:new${defaultGroupId ? `:${defaultGroupId}` : ""}`;
  const [baseline, setBaseline] = useState(() => initialForm({ editEvent, draft, defaultGroupId, rich: (md, html) => fieldOf(md ?? "", mentionLabels(html)) }));
  const [restored] = useState<Partial<FormValues> | null>(() => {
    const saved = draftKey ? getDraft(draftKey)?.text : undefined;
    try {
      return saved ? (JSON.parse(saved) as Partial<FormValues>) : null;
    } catch {
      return null;
    }
  });
  const [form, setForm] = useState<FormValues>(() => (restored ? { ...baseline, ...restored } : baseline));
  // A restored draft owns the pin, even an empty one: the group's pin leaves it alone.
  const draftUsed = restored !== null;
  /** A refused pin (422), said at its row until the pin moves. */
  const [pinError, setPinError] = useState<string | undefined>(undefined);
  const set = useCallback((patch: Partial<FormValues>) => setForm((f) => ({ ...f, ...patch })), []);

  const [cover, setCover] = useState<LocalFile | null>(null);
  /** Where the held cover's square sits (OSO-1429), sent with it. */
  const [coverSquareAt, setCoverSquareAt] = useState<number | undefined>(undefined);
  /**
   * The held cover's upload, and which group's scope it was minted in (`null`:
   * a groupless event's own, OSO-1643): reused while that still holds.
   */
  const [coverUpload, setCoverUpload] = useState<{ id: number; scope: number | null } | null>(null);
  const [crop, setCrop] = useState<CropSource | null>(null);
  const [uploading, setUploading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [showMissing, setShowMissing] = useState(false);
  const [warnedStart, setWarnedStart] = useState<string | null>(null);
  /** "Avanceret" opened or closed by the author, or `null` for the default (`advancedStartsOpen`). */
  const [advancedChoice, setAdvancedChoice] = useState<boolean | null>(null);
  const [listPendingFor, setListPendingFor] = useState<number | null>(null);
  const pendingScope = useRef<SeriesScope | undefined>(undefined);
  const [soleGroup, setSoleGroup] = useState<"undecided" | "written" | "none">("undecided");
  const [picking, setPicking] = useState<"date" | "from" | "end" | "until" | null>(null);
  /** Dato and Fra while only one of them is picked (the web's `startHalf`): `startsAt` is whole or empty. */
  const [startHalf, setStartHalf] = useState<{ date: string; time: string } | null>(null);
  /** "+ Tilføj link" was pressed: the link field shows, with the caret in it. */
  const [linkOpened, setLinkOpened] = useState(false);
  const sheet = useActionSheet();
  const pickPin = usePinPicker();

  const scroll = useRef<ScrollView>(null);
  const titleRef = useRef<RNTextInput>(null);
  const urlRef = useRef<RNTextInput>(null);
  // Where a save that stopped scrolls to: a field's place in its band, and the band's on the page (0 outside the whole form).
  const at = useRef({ dates: 0, groups: 0, aboutBand: 0, timeBand: 0 });

  // A member of exactly one group: that group's, written into the form and the baseline once (the web's OSO-995).
  if (soleGroup === "undecided" && !isEdit && myGroups.length > 0) {
    // Not over a restored Personlig (OSO-1643): that is an answer too.
    const sole = myGroups.length === 1 && form.groupIds.length === 0 && !form.groupless ? myGroups[0]!.id : null;
    setSoleGroup(sole === null ? "none" : "written");
    if (sole !== null) {
      setForm((f) => ({ ...f, groupIds: [sole] }));
      setBaseline((b) => ({ ...b, groupIds: [sole] }));
    }
    // A new event in a pinned group starts on the group's pin, with no address (as the web's, OSO-1345):
    // part of the baseline, the author chose nothing.
    const pinned = myGroups.find((g) => g.id === (sole ?? (form.groupIds.length === 1 ? form.groupIds[0] : undefined)))?.point;
    if (pinned && form.point === null && !draftUsed) {
      setForm((f) => ({ ...f, point: pinned }));
      setBaseline((b) => ({ ...b, point: pinned }));
    }
  }
  // In no group at all, Personlig (OSO-1643, OSO-1714), as the web's: made once, so a refetch never flips it.
  if (soleGroup === "undecided" && !isEdit && groups === "ready" && myGroups.length === 0) {
    setSoleGroup("written");
    if (form.groupIds.length === 0 && !form.groupless) {
      setForm((f) => ({ ...f, ...NO_GROUP }));
      setBaseline((b) => ({ ...b, ...NO_GROUP }));
    }
  }

  const listEditedApart = !!editEvent?.inviteOnly;
  const listInForm = form.inviteOnly && !listEditedApart;
  const parsedInvites = useMemo(() => parseInviteEmails(form.inviteEmails), [form.inviteEmails]);
  const advancedOpen = advancedChoice ?? advancedStartsOpen(baseline, editEvent, restored);
  const scopeGroupId = form.groupIds.find((id) => myGroups.some((g) => g.id === id)) ?? form.groupIds[0];
  // Whom the description's @ names: a groupless event's own people once it exists (OSO-1643), else the group's members.
  const mentionSource: MentionSource | undefined = editEvent?.groupless ? { eventId: editEvent.id } : scopeGroupId;
  const pub = publicity(form, myGroups, groups, editEvent);
  const missing = problems(form, section);
  const untilProblemText = missing.repeatUntil === "oneDate" ? tm.repeatUntilOneDate : tm.repeatUntilMissing;
  const dirty = cover !== null || formDiffers(form, baseline);

  // The draft follows the form; an untouched one is none. Made, the form
  // keeps none: a list that failed after it must not bring it back as a second event.
  const created = useRef(false);
  useEffect(() => {
    if (draftKey && !created.current) setDraft(draftKey, dirty ? draftJson(form) : "", []);
  }, [draftKey, dirty, form]);

  const scrollTo = (y: number) => scroll.current?.scrollTo({ y: Math.max(0, y - 24), animated: true });

  /** The event (and its list) saved: drop the draft, refresh the lists, and leave — a new one to its own page. */
  const finish = (saved: EventDoc) => {
    qc.setQueryData(["event", saved.id], saved);
    leave(saved.id);
  };
  const leave = (eventId: number) => {
    if (draftKey) setDraft(draftKey, "", []);
    void qc.invalidateQueries({ queryKey: ["event", eventId] });
    void qc.invalidateQueries({ queryKey: eventsKey });
    setSaving(false);
    // Back to the event; opened cold (a link to the web edit), the event in its place.
    if (isEdit) close(() => (router.canGoBack() ? router.back() : router.replace(stackHref(tab, `/begivenheder/${eventId}`) as never)));
    else close(() => router.replace(stackHref(tab, `/begivenheder/${eventId}`) as never));
  };
  /**
   * The typed list, after its event was saved, then the event read again
   * (the list moves its counts). On an edit a failure leaves the list to send
   * again on the next press. A NEW event is made by then, so its form has
   * nothing left to promise ("not created yet" would be false, and Kassér
   * would leave the event without its list): it goes to the event's page and
   * says the list can be added under Redigér begivenhed.
   */
  const sendList = async (eventId: number, afterCreate = false, scope?: SeriesScope) => {
    try {
      await api.saveEventInvitees(eventId, parsedInvites.valid, scope);
      const saved = (await api.event(eventId)).data as EventDoc;
      setListPendingFor(null);
      finish(saved);
    } catch {
      if (afterCreate) {
        leave(eventId);
        Alert.alert(tn.listNotSaved);
        return;
      }
      // The retry sends it to the same dates (OSO-1283, review round 1).
      pendingScope.current = scope;
      setListPendingFor(eventId);
      Alert.alert(ta.listAfterCreateFailed);
    }
  };

  // Bound to the payload (D13): the same form pressed again after a lost answer is replayed, a changed one is new.
  const sentWith = useRef<{ key: string; payload: string } | null>(null);
  const inFlight = useRef(false);
  const save = async (options: { inviteOffConfirmed?: boolean; scope?: SeriesScope } = {}) => {
    if (inFlight.current) return;
    try {
      await saveOnce(options);
    } finally {
      // Whatever happened, the form is usable again (and leaving it is not held for a save).
      inFlight.current = false;
      setSaving(false);
      setUploading(false);
    }
  };
  const saveOnce = async ({ inviteOffConfirmed = false, scope }: { inviteOffConfirmed?: boolean; scope?: SeriesScope }) => {
    if (listPendingFor !== null) {
      inFlight.current = true;
      setSaving(true);
      return sendList(listPendingFor, false, pendingScope.current);
    }
    const inForm = { title: !section || section === "info", start: !section || section === "info", group: !section || section === "groups" };
    if ((inForm.title && missing.title) || (inForm.start && missing.start) || (inForm.group && missing.group)) {
      setShowMissing(true);
      if (inForm.title && missing.title) {
        titleRef.current?.focus();
        sayOnIos(tm.nameMissing);
      } else if (inForm.start && missing.start) {
        scrollTo(at.current.timeBand + at.current.dates);
        sayOnIos(tm.startMissing);
      } else {
        scrollTo(at.current.aboutBand + at.current.groups);
        sayOnIos(tm.organizerMissing);
      }
      return;
    }
    // OSO-1283: a series ends after its first date and at most a year ahead.
    if (missing.repeatUntil) {
      setShowMissing(true);
      scrollTo(at.current.timeBand + at.current.dates);
      return sayOnIos(untilProblemText);
    }
    // A place's link is a link, as the web's `type="url"` field holds it.
    if (missing.locationUrl) {
      setShowMissing(true);
      urlRef.current?.focus();
      return sayOnIos(tn.locationUrlInvalid);
    }
    const startsAt = localToIso(form.startsAt);
    const endLocal = composeEnd(form.startsAt, form);
    const endsAt = endLocal ? localToIso(endLocal) : null;
    if (!startsAt || (endLocal && !endsAt)) return Alert.alert(tm.dateUnreadable);
    if (missing.endBeforeStart) {
      scrollTo(at.current.timeBand + at.current.dates);
      return sayOnIos(tm.endBeforeStart);
    }
    // A soft gate (OSO-996): a past start stops a new event once, per value.
    if (!isEdit && startsInPast(form.startsAt) && form.startsAt !== warnedStart) {
      setWarnedStart(form.startsAt);
      scrollTo(at.current.timeBand + at.current.dates);
      return sayOnIos(tm.startInPast);
    }
    const listProblem = listInForm ? inviteListProblem(parsedInvites) : null;
    if (listProblem) {
      // The list is in Avanceret: open, so what the alert names is there to fix.
      setAdvancedChoice(true);
      return Alert.alert(listProblem === "invalid" ? ta.fixInvalid : ta.tooMany(formatCount(MAX_INVITEES, locale)));
    }
    const sendsList = listInForm && parsedInvites.valid.length > 0;

    inFlight.current = true;
    setSaving(true);
    try {
      let coverId = coverUpload?.id;
      if (cover) {
        // A groupless event's cover is its own scope, naming no group (OSO-1643).
        const scope = form.groupless ? null : scopeGroupId;
        if (scope === undefined) return Alert.alert(tm.chooseGroupBeforeCover);
        if (!coverUpload || (coverUpload.scope === null ? !form.groupless : form.groupless || !form.groupIds.includes(coverUpload.scope as never))) {
          setUploading(true);
          try {
            const up = await api.uploadCover(cover, scope === null ? { type: "event_cover" } : { type: "cover", id: scope }, coverSquareAt);
            coverId = up.id as number;
            setCoverUpload({ id: coverId, scope });
          } catch (e) {
            return Alert.alert(serverMessage(e, tm.coverUploadFailed));
          } finally {
            setUploading(false);
          }
        }
      }
      const fields = fieldsOf(form, pub, { startsAt, endsAt }, coverId);
      if (!editEvent) {
        const payload = JSON.stringify(fields);
        if (sentWith.current?.payload !== payload) sentWith.current = { key: newIdempotencyKey(), payload };
        const made = (await api.createEvent(fields, sentWith.current.key)).data;
        created.current = true;
        if (draftKey) setDraft(draftKey, "", []);
        // A new series' list goes to every date (OSO-1283).
        return sendsList ? sendList(made.id, true, form.repeat ? "following" : undefined) : finish(made);
      }
      // The cover is not a part here: the event page changes it on its own (EventScreen).
      const body = patchOf(fields, form, pub, editEvent, myGroups, section ?? "info");
      // Turning invite-only off decides the waiting requests, so it asks first.
      if (body.inviteOnly === false && (editEvent.pendingRequestCount ?? 0) > 0 && !inviteOffConfirmed) {
        Alert.alert(ta.inviteOffTitle, ta.inviteOffBody(editEvent.pendingRequestCount ?? 0), [
          { text: tc.cancel, style: "cancel" },
          { text: ta.inviteOffConfirm, onPress: () => void save({ inviteOffConfirmed: true }) },
        ]);
        return;
      }
      // OSO-1283: a date of a series asks whether the later dates change too.
      if (editEvent.series && !scope) {
        sheet(tm.seriesEditTitle, [
          { text: tm.seriesOnlyThis, icon: "calendar-outline", onPress: () => void save({ inviteOffConfirmed: true, scope: "one" }) },
          { text: tm.seriesFollowing, icon: "repeat-outline", onPress: () => void save({ inviteOffConfirmed: true, scope: "following" }) },
        ]);
        return;
      }
      const updated = (await api.updateEvent(editEvent.id, body, scope)).data;
      return sendsList ? sendList(updated.id, false, scope) : finish(updated);
    } catch (e) {
      // A refusal of a field in Avanceret opens it (the web's `reportSaveError`).
      const refused = e instanceof ApiError ? ((e.body as { error?: { fields?: { path?: string }[] } } | null)?.error?.fields ?? []) : [];
      if (refused.some((f) => f.path !== undefined && ADVANCED_FIELDS.has(f.path))) setAdvancedChoice(true);
      // A refused pin is said at its row.
      const pin = pinProblem(e).pin;
      setPinError(pin);
      // Also an alert: the row is below the fold on a long form.
      if (pin !== undefined) Alert.alert(pin);
      if (pin === undefined) Alert.alert(serverMessage(e, tm.saveFailed));
    }
  };
  // The header holds on to one function; it calls whichever `save` is current.
  const latest = useRef(save);
  latest.current = save;
  const onSave = useCallback(() => void latest.current(), []);

  const { close } = useSaveHeader({
    dirty,
    // Not before the groups are known: the switch would promise what cannot be told (the web's `canSave`).
    valid: groups !== "loading" && !uploading,
    saving,
    onSave,
    label: isEdit ? undefined : te.create,
    pressableClean: !isEdit,
    // Kassér drops the new event's draft too, as the post composer's does.
    onDiscard: () => {
      if (draftKey) setDraft(draftKey, "", []);
    },
    discardText: isEdit
      ? { title: tm.discardChangesTitle, body: tm.discardChangesBody, discard: tm.discard, keep: tm.keepEditing }
      : { title: tm.discardEventTitle, body: tm.discardEventBody, discard: tm.discard, keep: tm.keepEditing },
  });

  if (groups === "loading" && !isEdit) return <LoadingScreen label={tm.groupsLoading} />;

  const title = !section ? tm.createEvent : section === "info" ? te.editEvent : section === "details" ? te.editDetails : te.editGroups;
  const missingNote = (show: boolean, text: string) =>
    show ? (
      <Text accessibilityLiveRegion="polite" style={[styles.note, { color: t.danger }]}>
        {text}
      </Text>
    ) : null;

  // --- the fields, as the web draws them ---------------------------------------------
  // Empty, a short row with a 2:1 tile and what it is for; with a picture, the 2:1 it was cropped to (OSO-1488).
  const coverField = (
    <Section title={tm.coverImage}>
      {cover ? (
        <Pressable
          onPress={() => void pickForCrop().then(setCrop, () => toast(te.imageUnreadable))}
          disabled={saving}
          accessibilityRole="button"
          accessibilityLabel={tm.changeCover}
          accessibilityState={{ busy: uploading }}
          style={({ pressed }) => [styles.cover, pressed && { opacity: 0.7 }]}
        >
          <KeepColours>
            <Image source={{ uri: cover.uri }} style={StyleSheet.absoluteFill} contentFit="cover" />
            {uploading && (
              <View style={styles.coverBusy}>
                <ActivityIndicator color="#fff" />
                <Text style={{ color: "#fff", fontSize: 14, fontWeight: "500" }}>{tm.uploading}</Text>
              </View>
            )}
          </KeepColours>
        </Pressable>
      ) : (
        <Pressable
          onPress={() => void pickForCrop().then(setCrop, () => toast(te.imageUnreadable))}
          disabled={saving}
          accessibilityRole="button"
          accessibilityLabel={tm.addCoverImage}
          accessibilityHint={tm.coverHelp}
          style={({ pressed }) => [styles.coverRow, pressed && { backgroundColor: t.surface2 }]}
        >
          <View style={[styles.coverTile, { borderColor: t.subtle, backgroundColor: t.fill }]}>
            <Ionicons name="image-outline" size={20} color={t.muted} />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={{ color: t.primary, fontSize: 16, fontWeight: "500" }}>{tm.addCoverImage}</Text>
            <Text style={[styles.noteText, { color: t.muted }]}>{tm.coverHelp}</Text>
          </View>
        </Pressable>
      )}
    </Section>
  );

  const titleRow = (
    <FieldRow
      ref={titleRef}
      label={tm.nameLabel}
      accessibilityLabel={te.requiredField(tm.nameLabel)}
      value={form.title}
      onChangeText={(title) => set({ title })}
      placeholder={tm.titlePlaceholder}
      error={showMissing && missing.title ? tm.nameMissing : null}
      errorQuietOnIos
    />
  );

  const startInPast = !isEdit && startsInPast(form.startsAt);
  const repeatLabel = (repeat: FormValues["repeat"]) =>
    ({ "": tm.repeatNone, weekly: tm.repeatWeekly, biweekly: tm.repeatBiweekly, triweekly: tm.repeatTriweekly, monthly: tm.repeatMonthly })[repeat];
  const endShown = form.endOtherDay ? form.endsAt : form.endTime;
  const startDate = startHalf?.date ?? form.startsAt.slice(0, 10);
  const startTime = startHalf?.time ?? form.startsAt.slice(11, 16);
  /** Dato and Fra make `startsAt` once both are there; until then the half waits in `startHalf`. */
  const setStart = (date: string, time: string) => {
    setStartHalf(date && time ? null : { date, time });
    set({ startsAt: date && time ? `${date}T${time}` : "" });
  };
  const fromRow = <PickerRow icon="time-outline" label={tm.fromLabel} spokenLabel={te.requiredField(tm.fromLabel)} value={startTime ? clockLabel(startTime) : null} placeholder={tn.choose} onPress={() => setPicking("from")} />;
  const toRow = (
    <PickerRow
      icon={form.endOtherDay ? "calendar-outline" : "time-outline"}
      label={tm.toLabel}
      value={endShown ? (form.endOtherDay ? whenLabel(form.endsAt) : clockLabel(form.endTime)) : null}
      placeholder={tn.choose}
      onPress={() => setPicking("end")}
    />
  );
  // Dato on a line of its own, Fra and Til beside each other under it; an end on another day is a whole line too (the web's at phone width).
  const datesField = (
    <View onLayout={(e) => (at.current.dates = e.nativeEvent.layout.y)}>
      <Section
        footer={
          <>
            {missingNote(showMissing && missing.start, tm.startMissing)}
            {startInPast && (
              <View style={styles.warning} accessible accessibilityLiveRegion="polite">
                <Ionicons name="warning-outline" size={15} color={t.muted} />
                <Text style={[styles.noteText, { color: t.muted }]}>{tm.startInPast}</Text>
              </View>
            )}
            {missingNote(missing.endBeforeStart, form.endOtherDay ? tm.endBeforeStart : `${tm.endBeforeStart} ${tm.overMidnightHint}`)}
            {missingNote(showMissing && !!missing.repeatUntil, untilProblemText)}
            {/* The server makes 52 at most: said, not silently dropped (review round 1). */}
            {!isEdit && form.repeat !== "" && !missing.repeatUntil && seriesDateCount(form.startsAt.slice(0, 10), form.repeat, form.repeatUntil) > MAX_SERIES_DATES && (
              <Text style={[styles.footer, { color: t.muted }]}>{tm.repeatCapped(MAX_SERIES_DATES)}</Text>
            )}
          </>
        }
      >
        <PickerRow
          icon="calendar-outline"
          label={tm.dateLabel}
          spokenLabel={te.requiredField(tm.dateLabel)}
          value={startDate ? formatFullDate(`${startDate}T12:00:00`, locale) : null}
          placeholder={tn.choose}
          onPress={() => setPicking("date")}
        />
        {form.endOtherDay ? (
          fromRow
        ) : (
          <View style={styles.pair}>
            <View style={{ flex: 1 }}>{fromRow}</View>
            <View style={[styles.pairLine, { backgroundColor: t.border }]} />
            <View style={{ flex: 1 }}>{toRow}</View>
          </View>
        )}
        {form.endOtherDay ? toRow : null}
        <ButtonRow
          label={form.endOtherDay ? tm.endSameDay : tm.endOtherDay}
          onPress={() => {
            // Not a field: the description lets its focus go, or the form scrolls back to it (OSO-1549).
            void KeyboardController.dismiss();
            // `endsAt` is kept in same-day mode, so a round trip gives the other-day end back.
            set(
              form.endOtherDay
                ? { endOtherDay: false, endTime: form.endsAt ? form.endsAt.slice(11, 16) : form.endTime }
                : { endOtherDay: true, endsAt: form.endsAt || composeEnd(form.startsAt, form) },
            );
          }}
        />
        {/* A groupless event does not repeat (OSO-1643). */}
        {!isEdit && !form.groupless && (
          <PickerRow
            icon="repeat-outline"
            label={tm.repeatLabel}
            value={repeatLabel(form.repeat)}
            placeholder=""
            onPress={() =>
              sheet(
                tm.repeatLabel,
                (["", "weekly", "biweekly", "triweekly", "monthly"] as const).map((repeat) => ({
                  text: repeatLabel(repeat),
                  icon: repeat === form.repeat ? "checkmark" : "repeat-outline",
                  onPress: () => set({ repeat }),
                })),
                { dropsCaret: true },
              )
            }
          />
        )}
        {!isEdit && form.repeat !== "" && (
          <PickerRow
            icon="calendar-outline"
            label={tm.repeatUntil}
            value={form.repeatUntil ? formatFullDate(`${form.repeatUntil}T12:00:00`, locale) : null}
            placeholder={tn.choose}
            onPress={() => setPicking("until")}
          />
        )}
      </Section>
    </View>
  );

  /**
   * STED (OSO-1488, variant A): one card for the place, its name as people
   * say it over the address that sets the pin, and the map once there is a
   * pin; both open the pin picker. The place's link (a ticket page, a video
   * call) is behind a link under it, open whenever it holds one.
   */
  const linkShown = linkOpened || form.locationUrl !== "";
  const onPin = (point: FormValues["point"], address: string | null) => {
    setPinError(undefined);
    // A drag hands back no address: the one the pin already has stays.
    set({ point, address: point ? (address ?? form.address) : null });
  };
  const addressText = form.address ?? (form.point ? tpin.pinSet : tp.searchPlaceholder);
  const placeField = (
    <>
      <Section footer={pinError}>
        <FieldRow label={tm.placeNameLabel} value={form.location} onChangeText={(location) => set({ location })} placeholder={tm.placeNamePlaceholder} />
        <Pressable
          onPress={() => pickPin(form.point, onPin)}
          accessibilityRole="button"
          accessibilityLabel={`${tp.searchLabel}, ${addressText}`}
          style={({ pressed }) => [styles.address, pressed && { backgroundColor: t.surface2 }]}
        >
          <Ionicons name="location-outline" size={20} color={t.primary} />
          <Text style={{ flex: 1, color: form.point ? t.text : t.placeholder, fontSize: 16 }}>{addressText}</Text>
          <Ionicons name="chevron-forward" size={18} color={t.subtle} />
        </Pressable>
        {form.point ? <PinMapStill point={form.point} onPress={() => pickPin(form.point, onPin)} style={styles.map} /> : null}
      </Section>
      {linkShown ? (
        <Section>
          <FieldRow
            ref={urlRef}
            label={tm.locationUrlLabel}
            value={form.locationUrl}
            onChangeText={(locationUrl) => set({ locationUrl })}
            placeholder="https://"
            keyboardType="url"
            autoCapitalize="none"
            autoCorrect={false}
            // Only when the link asked for it, not on an edit that opens with one.
            autoFocus={linkOpened}
            error={showMissing && missing.locationUrl ? tn.locationUrlInvalid : null}
            errorQuietOnIos
          />
        </Section>
      ) : (
        <FormLink label={tm.addLink} onPress={() => setLinkOpened(true)} />
      )}
    </>
  );

  const descriptionRow = (
    <MarkdownField
      value={form.description}
      onChange={(description) => set({ description })}
      label={tm.descriptionAria}
      heading={tm.descriptionLabel}
      placeholder={tm.descriptionPlaceholder}
      groupId={mentionSource}
    />
  );
  const faqField = (
    <FaqEditor items={form.faq} onChange={(update) => setForm((f) => ({ ...f, faq: update(f.faq) }))} groupId={mentionSource} folded={!section} />
  );

  const candidates = signupCandidates(form, myGroups, editEvent);
  const chosenSignup = candidates.find((g) => g.id === form.signupGroupId);
  const sole = candidates.length === 1 ? candidates[0] : undefined;
  const signupUrl = editEvent ? `${THETA_URL}${eventSignupPagePath(editEvent.id)}` : "";
  // A groupless event takes sign-ups by its link by itself (OSO-1643): no switch, and no group to join.
  const signupOn = form.groupless || (pub.signupOffered && form.openSignup);
  const groupSignup = signupOn && !form.groupless;
  /** Under "Offentlig begivenhed", which it rides on: indented on a rule. */
  const indent = (row: ReactNode) => <View style={[styles.indent, { borderLeftColor: t.border }]}>{row}</View>;
  // Åbent link: who can open it and sign up, and how many.
  const openLinkFields = (
    <>
      <Section title={tm.openLinkHeading} footer={signupOn && sole && chosenSignup?.joinsAsRequest ? tm.signupJoinIsRequest : undefined}>
        {!form.groupless && <SwitchRow label={tm.publicEvent} hint={tm[pub.helper]} value={pub.publicOn} disabled={pub.locked} onChange={(next) => set({ isPublic: next })} />}
        {pub.signupOffered && indent(<SwitchRow label={tm.openSignup} hint={tm.openSignupHelp} value={form.openSignup} onChange={(openSignup) => set({ openSignup })} />)}
        {signupOn &&
          sole &&
          indent(
            <CheckRow
              label={tm.signupJoinsGroup(sole.name)}
              checked={form.signupGroupId === sole.id}
              onPress={() => set({ signupGroupId: form.signupGroupId === sole.id ? null : sole.id })}
            />,
          )}
        <FieldRow
          label={tm.capacityLabel}
          value={form.capacity}
          // Digits only, as the web's number input (min 1) holds them.
          onChangeText={(v) => set({ capacity: v.replace(/\D/g, "") })}
          placeholder={tm.noLimit}
          keyboardType="number-pad"
        />
      </Section>
      {groupSignup && !sole && (
        <Section title={tm.signupJoinsGroupLabel} footer={chosenSignup?.joinsAsRequest ? tm.signupJoinIsRequest : undefined}>
          <ChoiceRow label={tm.signupJoinsNoGroup} selected={!chosenSignup} onPress={() => set({ signupGroupId: null })} />
          {candidates.map((g) => (
            <ChoiceRow key={g.id} label={g.name} selected={form.signupGroupId === g.id} onPress={() => set({ signupGroupId: g.id })} />
          ))}
        </Section>
      )}
      {signupOn &&
        editEvent &&
        (editEvent.openSignup ? (
          <Section title={tm.signupPageLink}>
            <ValueRow label={signupUrl} />
            <ButtonRow
              icon="link-outline"
              label={te.copyLink}
              onPress={() => void Clipboard.setStringAsync(signupUrl).then(() => SYSTEM_SAYS_COPIED || toast(te.linkCopied), () => toast(te.couldNotCopy))}
            />
          </Section>
        ) : (
          <Section footer={tm.signupPageLinkAfterSave} />
        ))}
    </>
  );

  // A pin the author has not touched follows the group choice: the single chosen group's pin, none for zero or several. A chosen pin stays.
  const setGroups = (groupIds: FormValues["groupIds"], patch: Partial<FormValues> = {}) => {
    if (!isEdit && !draftUsed && samePoint(form.point, baseline.point) && form.address === null) {
      const pin = (groupIds.length === 1 ? myGroups.find((g) => g.id === groupIds[0])?.point : null) ?? null;
      setForm((f) => ({ ...f, ...patch, groupIds, point: pin }));
      setBaseline((b) => ({ ...b, point: pin }));
      return;
    }
    setForm((f) => ({ ...f, ...patch, groupIds }));
  };
  const groupsMessage = groups === "loading" ? tm.groupsLoading : groups === "unreadable" ? tm.groupsUnreadable : null;
  const arrangerField = (
    <View onLayout={(e) => (at.current.groups = e.nativeEvent.layout.y)}>
      <ArrangerField
        form={form}
        myGroups={myGroups}
        editEvent={editEvent}
        viewerId={me?.id}
        // "You are in no groups" is not true while they load or could not be read.
        emptyText={groupsMessage ?? tm.noGroupsYet}
        missingText={showMissing && missing.group ? tm.organizerMissing : undefined}
        onGroupChange={(id) => {
          const next = withArranger(form, id, myGroups);
          setGroups(next.groupIds, { hostGroupId: next.hostGroupId, groupless: next.groupless });
        }}
        // Begivenhedstype (OSO-1714): a new event only. Personlig is OSO-1643's groupless event;
        // Gruppebegivenhed starts with no Arrangør, but a member of one group gets theirs back.
        onType={
          isEdit
            ? undefined
            : (personal) => (personal ? setGroups([], NO_GROUP) : setGroups(myGroups.length === 1 ? [myGroups[0]!.id] : [], { groupless: false }))
        }
        onHostChange={(hostGroupId) => set({ hostGroupId })}
        // "Ny gruppe" (OSO-1385): Opret gruppe, and back here with the group,
        // which the field chooses through `onGroupChange` once the list has it.
        onNewGroup={
          groupsMessage
            ? undefined
            : (made) => {
                awaitCreatedGroup(made);
                openPath("/grupper/opret");
              }
        }
      />
    </View>
  );
  /**
   * MEDARRANGØR-GRUPPER (OSO-1488): the groups after the Arrangør, picked from
   * those the reader is an active admin of. With no Arrangør yet, the first
   * one picked here is it.
   */
  const coGroupsField = (
    <GroupPicker
      title={tm.coGroupsHeading}
      footer={`${tm.coGroupsHelp} ${tm.coGroupsOnlyAdmin}`}
      label={tm.coGroupsSearch}
      options={coGroupOptions(form, myGroups)}
      value={form.groupIds.slice(1)}
      onChange={(ids) => setGroups([...form.groupIds.slice(0, 1), ...ids])}
      named={[...myGroups, ...(editEvent?.groups ?? [])]}
      fixed={(id) => coGroupFixed(myGroups, id)}
    />
  );

  const editorsField = editEvent?.can.manageEditors ? <EditorsSection event={editEvent} myGroups={myGroups} /> : null;

  /**
   * WHO CAN FIND A GROUPLESS EVENT (OSO-1643): anybody with its link always;
   * "Vis på Theta" lists it where public events are listed. Under Personlig
   * in the whole form, with the event's own lines on an edit.
   */
  const visibilityField = form.groupless ? (
    <Section title={tg.visibility} footer={form.listed ? tg.listedNote : tg.linkOnlyNote}>
      <ChoiceRow label={tg.linkOnly} selected={!form.listed} onPress={() => set({ listed: false })} />
      <ChoiceRow label={tg.listed} selected={form.listed} onPress={() => set({ listed: true })} />
    </Section>
  ) : null;

  /**
   * "AVANCERET": what most events leave alone, folded away (see
   * `advancedStartsOpen`). Åbent link; the co-organizing groups (the whole
   * form only: on the event page they are the groups part's); the invitation.
   */
  const advancedField = (
    <>
      <AdvancedToggle title={ta.advanced} intro={ta.advancedIntro} open={advancedOpen} onToggle={() => setAdvancedChoice(!advancedOpen)} band={!section} />
      {advancedOpen && (
        <>
          {openLinkFields}
          {!section && !form.groupless && coGroupsField}
          <Section title={tm.invitationHeading}>
            <SwitchRow label={ta.inviteOnly} hint={ta.inviteOnlyHelp} value={form.inviteOnly} onChange={(inviteOnly) => set({ inviteOnly })} />
            {/* OSO-1340: asked of whoever requests to attend, so only while requests are taken. */}
            {form.inviteOnly && (
              <FieldRow
                label={ta.requestQuestionLabel}
                value={form.requestQuestion}
                onChangeText={(requestQuestion) => set({ requestQuestion })}
                maxLength={REQUEST_QUESTION_MAX}
                hint={ta.requestQuestionHelp}
                accessibilityHint={ta.requestQuestionHelp}
                // One line that grows with a long question, not the description's tall box.
                multiline
                style={{ minHeight: 28 }}
              />
            )}
          </Section>
          {form.inviteOnly && (
            <Section>
              {listEditedApart && editEvent ? (
                editEvent.can.manageAttendance ? <EventInviteListManager event={editEvent} /> : null
              ) : (
                <InviteListInput value={form.inviteEmails} onChange={(inviteEmails) => set({ inviteEmails })} parsed={parsedInvites} />
              )}
            </Section>
          )}
        </>
      )}
    </>
  );

  const parts: ReactNode =
    section === "info" ? (
      <>
        <Section>{titleRow}</Section>
        {datesField}
        {placeField}
        {visibilityField}
        {editorsField}
        {advancedField}
      </>
    ) : section === "details" ? (
      <>
        <Section>{descriptionRow}</Section>
        {faqField}
      </>
    ) : section === "groups" ? (
      // The groups part holds who organizes it too (OSO-1488): the Arrangør is one of the groups.
      <>
        {arrangerField}
        {coGroupsField}
      </>
    ) : (
      <>
        <FormBand first onLayout={(e) => (at.current.aboutBand = e.nativeEvent.layout.y)}>
          <Section>
            {titleRow}
            {descriptionRow}
          </Section>
          {/* The FAQ is the description's: a link right under it. */}
          {faqField}
          {coverField}
          {arrangerField}
          {visibilityField}
        </FormBand>
        <FormBand title={tm.timeHeading} onLayout={(e) => (at.current.timeBand = e.nativeEvent.layout.y)}>
          {datesField}
        </FormBand>
        <FormBand title={tm.placeHeading}>{placeField}</FormBand>
        {advancedField}
      </>
    );

  return (
    // A long form: the focused field scrolls above the keyboard on Android too
    // (edge to edge, where `automaticallyAdjustKeyboardInsets` does nothing), as
    // the post composer's. The settings list's ground and padding (ListScreen).
    <FormScroll
      ref={scroll}
      bottomOffset={24}
      // A keyboard going down (a date, Gentag, "Slutter en anden dag" take the focus) does not
      // scroll the page back to the field it left, by that field's old place (OSO-1549).
      disableScrollOnKeyboardHide
      contentInsetAdjustmentBehavior="automatic"
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="interactive"
      style={{ backgroundColor: t.ground }}
      contentContainerStyle={{ paddingVertical: 12, paddingBottom: 24 + dockSpace }}
    >
      <Stack.Screen options={{ title }} />
      {parts}
      <DateTimeSheet
        open={picking === "date"}
        mode="date"
        value={startDate}
        // The sheet names the field; the field's own "*" is the form's.
        title={tm.dateLabel.replace(/\s*\*$/, "")}
        onClose={() => setPicking(null)}
        onPick={(date) => setStart(date, startTime)}
      />
      <DateTimeSheet
        open={picking === "from"}
        mode="time"
        value={startTime}
        title={tm.fromLabel.replace(/\s*\*$/, "")}
        onClose={() => setPicking(null)}
        onPick={(time) => setStart(startDate, time)}
      />
      <DateTimeSheet
        open={picking === "end"}
        mode={form.endOtherDay ? "datetime" : "time"}
        value={endShown}
        title={tm.toLabel}
        clearable
        // An end opens near the start: its month, and the hour after it.
        near={form.startsAt ? { day: form.startsAt.slice(0, 10), hour: Math.min(23, Number(form.startsAt.slice(11, 13)) + 1) } : undefined}
        onClose={() => setPicking(null)}
        // A new time is a new end: the remembered other-day end goes.
        onPick={(v) => set(form.endOtherDay ? { endsAt: v } : { endTime: v, endsAt: "" })}
      />
      <DateTimeSheet
        open={picking === "until"}
        mode="date"
        value={form.repeatUntil}
        title={tm.repeatUntil}
        near={form.startsAt ? { day: form.startsAt.slice(0, 10) } : undefined}
        onClose={() => setPicking(null)}
        onPick={(repeatUntil) => set({ repeatUntil })}
      />
      <CropModal
        source={crop}
        // 2:1, the shape the event page and the sign-up page draw it in.
        aspect={2}
        square={{ name: form.title }}
        onCancel={() => setCrop(null)}
        onCrop={(file, squareAt) => {
          setCrop(null);
          setCover(file);
          setCoverSquareAt(squareAt);
          setCoverUpload(null);
        }}
      />
    </FormScroll>
  );

  function whenLabel(local: string) {
    const iso = localToIso(local);
    return iso ? te.dateAtTime(formatFullDate(iso, locale), formatTime(iso, locale)) : local;
  }
  function clockLabel(time: string) {
    const iso = localToIso(`2000-01-01T${time}`);
    return iso ? formatTime(iso, locale) : time;
  }
}

/** A date or time to pick: its label over the value, or the placeholder; opens the sheet. `spokenLabel`: the label as a screen reader says it ("Dato, skal udfyldes" for "Dato *"). */
function PickerRow({ label, spokenLabel, value, placeholder, icon, onPress }: { label: string; spokenLabel?: string; value: string | null; placeholder: string; icon: "calendar-outline" | "time-outline" | "repeat-outline"; onPress: () => void }) {
  const t = useTheme();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${spokenLabel ?? label}, ${value ?? placeholder}`}
      style={({ pressed }) => [styles.picker, pressed && { backgroundColor: t.surface2 }]}
    >
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={{ color: t.muted, fontSize: 13, fontWeight: "500" }}>{label}</Text>
        <Text style={{ color: value ? t.text : t.placeholder, fontSize: 16 }}>{value ?? placeholder}</Text>
      </View>
      <Ionicons name={icon} size={20} color={t.subtle} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  cover: { margin: 12, aspectRatio: 2, borderRadius: 10, overflow: "hidden" },
  coverRow: { flexDirection: "row", alignItems: "center", gap: 14, minHeight: 56, paddingHorizontal: 16, paddingVertical: 12 },
  // 2:1, the shape the picture will take.
  coverTile: { width: 72, height: 36, borderRadius: 6, borderWidth: 1, borderStyle: "dashed", alignItems: "center", justifyContent: "center" },
  coverBusy: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0, backgroundColor: "rgba(0,0,0,0.55)", alignItems: "center", justifyContent: "center", gap: 6 },
  picker: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 56, paddingHorizontal: 16, paddingVertical: 8 },
  pair: { flexDirection: "row", alignItems: "stretch" },
  pairLine: { width: StyleSheet.hairlineWidth },
  address: { flexDirection: "row", alignItems: "center", gap: 10, minHeight: 48, paddingHorizontal: 16, paddingVertical: 10 },
  map: { height: 132 },
  indent: { marginLeft: 16, borderLeftWidth: 2 },
  note: { fontSize: 13, fontWeight: "400", lineHeight: 18, marginHorizontal: 16, marginTop: 6 },
  noteText: { fontSize: 13, fontWeight: "400", lineHeight: 18, flexShrink: 1 },
  footer: { fontSize: 13, fontWeight: "400", lineHeight: 18, marginHorizontal: 16, marginTop: 6 },
  warning: { flexDirection: "row", alignItems: "center", gap: 6, marginHorizontal: 16, marginTop: 6 },
});
