"use client";

import { CREATE_PAGE_TITLE, PageHeader } from "@/components/ui/PageHeader";
import { useState, useRef, useCallback, useEffect, useId, useMemo, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { ThetaError, type EntityId, type Group } from "@theta/api-client";
import { samePoint } from "@/lib/point";
import { errorText, pinProblem } from "@/lib/errors";
import { PinPicker } from "@/components/PinPicker";
import {
  useCreateEvent,
  useUpdateEvent,
  type CreateEventInput,
  type ThetaEvent,
  type SeriesScope,
  type UpdateEventInput,
} from "@/lib/hooks/useEvents";
import { useUpload } from "@/lib/hooks/useUpload";
import { useMyGroups } from "@/lib/hooks/useMyGroups";
import { useCurrentUser } from "@/lib/hooks/useCurrentUser";
import { EventEditorsField, OrganizerField, administers } from "./EventOrganizerFields";
import { GroupPicker } from "./GroupPicker";
import {
  AdvancedSection,
  EventInviteListManager,
  InviteListInput,
  InviteOnlySwitch,
  RequestQuestionField,
  inviteListProblem,
} from "./EventInviteListField";
import { MAX_INVITEES, parseInviteEmails } from "@/lib/inviteEmails";
import { useSaveEventInvitees } from "@/lib/hooks/useEventInvitees";
import attendanceMessages from "@/lib/i18n/messages/eventAttendanceAdmin";
import { useDraft } from "@/lib/hooks/useDraft";
import { croppedFile } from "./ImageCropper";
import { CoverFlow } from "./krea/CoverFlow";
import { RichTextInput, type RichTextInputHandle } from "./RichTextInput";
import { EventFaqEditor, faqBody, faqDiffers, faqDrafts, type FaqDraft } from "./EventFaqEditor";
import { SubmitTooltip } from "./SubmitShortcut";
import { Card } from "@/components/ui/Card";
import { LoadGate, Loader } from "@/components/ui/Loading";
import { ConfirmDialog } from "./ui/ConfirmDialog";
import { Switch } from "./ui/Switch";
import { Button } from "./ui/Button";
import { Checkbox } from "./ui/Checkbox";
import { Input } from "./ui/Input";
import { Select } from "./ui/Select";
import { SeriesScopeDialog } from "./EventSeries";
import { useLocale, useT } from "@/lib/i18n/client";
import { formatCount } from "@/lib/counts";
import common from "@/lib/i18n/messages/common";
import m from "@/lib/i18n/messages/cEvents";
import shareMessages from "@/lib/i18n/messages/cShare";
import grouplessMessages from "@/lib/i18n/messages/grouplessEvents";
import { Segmented } from "./ui/Segmented";
import { useCopyToClipboard } from "@/lib/hooks/useCopyToClipboard";
import { eventSignupPagePath } from "@/lib/standalonePages";
import {
  composeEnd,
  endBeforeStart,
  splitEnd,
  MAX_SERIES_DATES,
  repeatUntilProblem,
  seriesDateCount,
  startsInPast,
  toLocalDatetime,
  yearAfter,
  type EndFields,
} from "@/lib/eventDates";
import { BUTTON_EDGE } from "@/components/ui/forcedColors";
import { CoverButton } from "./CoverButton";

/**
 * Create is a POST, edit is a PATCH (§1.7), not one function taking a full body
 * either way. On edit only what changed is sent: an absent key is untouched and
 * an explicit `null` clears, so re-saving no longer rewrites every field with
 * whatever the form happened to hold.
 *
 * `Idempotency-Key` is required on create (D13 names `event`) and the client's
 * middleware generates it, so a double-tap is one event rather than two.
 */

// What the group list and the switch's caption say instead of themselves
// (`groupsLoading`, `groupsUnreadable`). The second names the CONSEQUENCE as
// well as the cause: the save stays live in both states that show it, and a
// locked switch creates a non-public event.

/**
 * Everything the form holds that a save sends — see `initial` and `seedForm`.
 * The end is `EndFields` (OSO-996): a time on the start's day, or a full end.
 */
type SeriesRepeat = NonNullable<ThetaEvent["series"]>["repeat"];

interface FormValues extends EndFields {
  title: string;
  description: string;
  /** OSO-1227, edited with the description. */
  faq: FaqDraft[];
  location: string;
  locationUrl: string;
  /** The pin (OSO-1345) and the address its picker last found. */
  point: { lat: number; lng: number } | null;
  address: string | null;
  startsAt: string;
  capacity: string;
  groupIds: Group["id"][];
  /**
   * The author's answer to "Offentlig begivenhed", or `null` while they have
   * not given one — the switch then shows `defaultPublic` (OSO-785).
   */
  isPublic: boolean | null;
  /** "Åben tilmelding" (OSO-785). */
  openSignup: boolean;
  /** The hosting group sign-ups also join, if any. */
  signupGroupId: Group["id"] | null;
  /** "Arrangør" (OSO-1228): the organizing group, or `null` for the creator. */
  hostGroupId: Group["id"] | null;
  /**
   * OSO-1643 "Ingen gruppe": an event in no group, open to anybody with its
   * link. Chosen for a new event only, and never undone. It has no groups,
   * no organizing or sign-up group, is never members-only and never repeats.
   */
  groupless: boolean;
  /** "Vis på Theta": a groupless event listed where public events are. */
  listed: boolean;
  coverUrl: string;
  /** "Kun efter invitation" (invite-only events), under "Avanceret". */
  inviteOnly: boolean;
  /** OSO-1340: the question to requesters, shown while `inviteOnly` is on. */
  requestQuestion: string;
  /**
   * The invited e-mails as typed, for an event that is not invite-only on the
   * server yet (a new one, or one being switched on): sent with a second call
   * once the event is saved. An event that already is invite-only edits its
   * list in `EventInviteListManager`, saved on its own.
   */
  inviteEmails: string;
  /** OSO-1283 "Gentag", a new event only: "" for none. */
  repeat: "" | SeriesRepeat;
  /** The series' last date (YYYY-MM-DD), required with `repeat`. */
  repeatUntil: string;
}

/**
 * A proposal to fill the form with — from the bot's `propose_event` tool, which
 * hands a member a link rather than creating anything (see
 * `backend/src/modules/llm-bot/tools/propose-event.ts` for why). It is a SEED,
 * not a value: the person editing owns every field from the moment it opens,
 * and `isDirty` measures against what they were shown, so a draft they change
 * their mind about warns on close exactly like anything else they typed.
 */

type EventComposerSection = "info" | "details" | "cover";
export interface EventDraft {
  title?: string;
  description?: string;
  location?: string;
  startsAt?: string;
  endsAt?: string;
}

/**
 * `?gruppe=<id>` on /begivenheder/opret. A query string is untrusted input:
 * only a positive integer is an id.
 */
export function groupIdParam(raw: string | null): Group["id"] | undefined {
  const n = raw ? Number(raw) : NaN;
  return Number.isInteger(n) && n > 0 ? (n as Group["id"]) : undefined;
}

/**
 * OPRET BEGIVENHED BEFORE IT ARRIVES: the page's card with its title band —
 * the frame, there at once — and under it nothing for a second, then the
 * loader, where the form will come (2026-10-23, Thea: "make it simple"). The
 * tap on a link to it draws this at once (`NavigationPending`), and so does
 * the page while the reader loads.
 */
export function EventComposerPagePlaceholder() {
  const t = useT(m);
  return (
    <div className="max-w-2xl mx-auto">
      <ComposerTitle title={t.createEvent} />
      <Card className="flex flex-col overflow-hidden">
        <Loader />
      </Card>
    </div>
  );
}

/** The page's title above its card (`CREATE_PAGE_TITLE`); in the app the native header names it (mobile WebScreen). */
function ComposerTitle({ title }: { title: string }) {
  return <PageHeader title={title} className="native:mb-0" titleClassName={CREATE_PAGE_TITLE} />;
}

export function EventComposer({
  open,
  onClose,
  defaultGroupId,
  defaultGroupless = false,
  editEvent,
  draft,
  section,
}: {
  open: boolean;
  onClose: () => void;
  defaultGroupId?: Group["id"];
  /** A new event starts "Personlig" (OSO-1714): the page's choice, when not opened from a group. */
  defaultGroupless?: boolean;
  editEvent?: ThetaEvent;
  draft?: EventDraft;
  /**
   * Without it, the whole form in a card: the page /begivenheder/opret
   * (Opret begivenhed is a page, as Opret gruppe is — there is no dialog
   * version).
   *
   * ONE PART OF AN EVENT, EDITED WHERE IT STANDS (Thea, 2026-10-07: no
   * "Redigér" dialog — the event page edits in place, as the profile does):
   * `info` the card's lines (title, time, place, its link, seats, public)
   * and, for its organisers, its groups, `details` the description, `cover` a "Skift cover"
   * button that saves the cropped picture at once. The same form and the same
   * save — a PATCH of only what changed — as the whole composer.
   */
  section?: EventComposerSection;
}) {
  const t = useT(m);
  const tc = useT(common);
  const ta = useT(attendanceMessages);
  const locale = useLocale();
  const upload = useUpload();
  const saveInvitees = useSaveEventInvitees();
  const {
    data: myGroups = [],
    isPending: myGroupsPending,
    // `isError && !hasData`. NOT `isError`, which a refetch failure raises with
    // the whole cached list still rendered and clickable — see `groupsMessage`.
    isLoadingError: myGroupsUnread,
    // `isPending && isFetching`, so NOT the offline pause — see `canSave`.
    isLoading: myGroupsLoading,
  } = useMyGroups();
  const { data: currentUser } = useCurrentUser();

  /**
   * What the form opens as. Derived from a live `editEvent` — the page it comes
   * from polls — so it drifts under a form nobody is touching. `isDirty`
   * measures against `baseline` below, the snapshot the form was seeded with.
   */
  // `editEvent` wins over `draft`: editing a real event is never seeded from a
  // proposal, and nothing should be able to overwrite a live row's own values
  // with a link's query string.
  const initialStart = toLocalDatetime(editEvent?.startsAt ?? draft?.startsAt);
  const initial: FormValues = {
    title: editEvent?.title ?? draft?.title ?? "",
    description: editEvent?.description ?? draft?.description ?? "",
    faq: faqDrafts(editEvent?.faq),
    location: editEvent?.location ?? draft?.location ?? "",
    locationUrl: editEvent?.locationUrl ?? "",
    point: editEvent?.point ?? null,
    address: editEvent?.address ?? null,
    startsAt: initialStart,
    ...splitEnd(initialStart, toLocalDatetime(editEvent?.endsAt ?? draft?.endsAt)),
    capacity: editEvent?.capacity?.toString() ?? "",
    // The first is the Arrangør (OSO-1488): on an edit the organizing group, if one is.
    groupIds: editEvent
      ? editEvent.groups.map((g) => g.id).sort((a, b) => Number(b === editEvent.hostGroup?.id) - Number(a === editEvent.hostGroup?.id))
      : defaultGroupId
        ? [defaultGroupId]
        : [],
    isPublic: null,
    openSignup: editEvent?.openSignup ?? false,
    signupGroupId: editEvent?.signupGroup?.id ?? null,
    hostGroupId: editEvent?.hostGroup?.id ?? null,
    groupless: editEvent?.groupless ?? defaultGroupless,
    listed: editEvent?.listed ?? false,
    coverUrl: editEvent?.coverUrl ?? "",
    inviteOnly: editEvent?.inviteOnly ?? false,
    requestQuestion: editEvent?.requestQuestion ?? "",
    inviteEmails: "",
    repeat: "",
    repeatUntil: "",
  };

  /**
   * One object, not ten `useState`s: the fields are seeded, compared and reset
   * together, and each of those was a hand-written list of the same ten names —
   * which is how both of this file's dirty-state bugs got in. `FormValues` is
   * the only place they are enumerated.
   */
  const [form, setForm] = useState<FormValues>(initial);
  const set = useCallback((patch: Partial<FormValues>) => setForm((f) => ({ ...f, ...patch })), []);

  const [coverUploadId, setCoverUploadId] = useState<EntityId<"upload"> | undefined>(undefined);
  /**
   * The cropped cover, held until save — see `coverScopeGroupId` below. The
   * preview is an object URL over this same blob, revoked on unmount.
   */
  const [coverFile, setCoverFile] = useState<File | null>(null);
  /** Where the held cover's square sits (OSO-1429); a ref, because "Skift cover" saves in the same tick. */
  const coverSquareAt = useRef<number | undefined>(undefined);
  /** Which group's `cover` scope the held upload was minted against, or a groupless event's `event_cover`. */
  const [coverScopeGroupId, setCoverScopeGroupId] = useState<Group["id"] | "event_cover" | undefined>(undefined);
  const previewUrl = useRef<string | null>(null);
  /** Forgets the krearum karton the held cover was made from (`CoverFlow`); run once the event is saved. */
  const forgetKarton = useRef<(() => void) | null>(null);
  /** The cover is being changed: the pick step of `CoverFlow` is showing. */
  const [pickingCover, setPickingCover] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** A pin refusal from the server: shown under the picker only, until the pin moves or the form reopens. */
  const [pinError, setPinError] = useState<string | undefined>(undefined);
  /** A restored draft owns the pin, even an empty one: the group prefill leaves it alone. */
  const [draftUsed, setDraftUsed] = useState(false);
  /** A save was tried with a required field empty: each one says so under itself. */
  const [showMissing, setShowMissing] = useState(false);
  const router = useRouter();
  /** The "you are about to lose this" gate — see `requestClose` below. */
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  /**
   * Dato and Fra while only one of them is filled in (OSO-1488): `startsAt`
   * is a whole `datetime-local` or empty, so a half is held here, not in it.
   */
  const [startHalf, setStartHalf] = useState<{ date: string; time: string } | null>(null);
  /** "+ Tilføj link" was pressed: the link field shows, and takes the focus. */
  const [linkOpened, setLinkOpened] = useState(false);
  /** Start or Slut is being typed in — see `startInPast` and `endError`. */
  const [startFocused, setStartFocused] = useState(false);
  const [endFocused, setEndFocused] = useState(false);
  /** A save stopped on the end — shows its error even with Slut focused. */
  const [endRefused, setEndRefused] = useState(false);
  /** The past start the save last stopped on — see `save`. */
  const [warnedStart, setWarnedStart] = useState<string | null>(null);
  const startDateRef = useRef<HTMLInputElement>(null);
  const startTimeRef = useRef<HTMLInputElement>(null);
  const endInputRef = useRef<HTMLInputElement>(null);
  /**
   * "Avanceret" open or closed by the author, or `null` for the default — see
   * `advancedOpen`. A save refused on a field inside it opens it.
   */
  const [advancedChoice, setAdvancedChoice] = useState<boolean | null>(null);
  /** Turning invite-only off with requests waiting asks first — see `save`. */
  const [confirmInviteOff, setConfirmInviteOff] = useState(false);
  /** OSO-1283: an edit of a date in a series asks "Kun denne / Alle kommende" first; the answer rides on the save. */
  const [askScope, setAskScope] = useState(false);
  const seriesScope = useRef<SeriesScope | null>(null);
  /**
   * The event that was saved while its invitation list was not — the list's
   * call failed after `POST`/`PATCH /events` succeeded. The next press of the
   * save button sends only the list again, so a retry is never a second event.
   */
  const [listPendingFor, setListPendingFor] = useState<number | null>(null);
  /** Whether this opening has written a new event's only group into the form — see below. */
  const [soleGroup, setSoleGroup] = useState<"undecided" | "written" | "none">("undecided");
  const descriptionRef = useRef<RichTextInputHandle>(null);

  /**
   * What the form was seeded with — a snapshot, deliberately not `initial`.
   *
   * The composer is never unmounted (every caller renders it with `open` as a
   * prop), so its state survives a close, and without a baseline there is no
   * telling "opened and closed again" from "half an hour of typing, dismissed by
   * a stray click" — the loss OSO-404 reports.
   *
   * Not `initial`, because `initial` follows the server: a non-public cover comes
   * back re-signed every time the `?exp=&sig=` window rolls
   * (`MEDIA_SIGNED_WINDOW_SECONDS`, an hour), so diffing live values against form
   * state would raise "Kassér dine ændringer?" on a form nobody typed in. What
   * the user changed is measured against what they were shown.
   */
  const [baseline, setBaseline] = useState(initial);

  useEffect(
    () => () => {
      if (previewUrl.current) URL.revokeObjectURL(previewUrl.current);
    },
    [],
  );

  /**
   * Seed the form and the baseline together — the composer outlives its own
   * close, so every opening starts here.
   *
   * The held cover is dropped and its object URL revoked: after a save it is a
   * `blob:` preview of a picture the server now has its own (differently
   * addressed) copy of, and keeping it would both show the stale blob and make
   * `coverFile !== null` say "dirty" for the rest of the session.
   */
  const seedForm = useCallback((from: FormValues) => {
    setForm(from);
    setBaseline(from);
    setCoverFile(null);
    setCoverUploadId(undefined);
    setCoverScopeGroupId(undefined);
    if (previewUrl.current) {
      URL.revokeObjectURL(previewUrl.current);
      previewUrl.current = null;
    }
    setPickingCover(false);
    setError(null);
    setPinError(undefined);
    setStartHalf(null);
    setLinkOpened(false);
    setStartFocused(false);
    setEndFocused(false);
    setEndRefused(false);
    setWarnedStart(null);
    setSoleGroup("undecided");
    setAdvancedChoice(null);
    setConfirmInviteOff(false);
    setListPendingFor(null);
    // Setters are stable, so listing them changes nothing at runtime; the React
    // Compiler infers these two as dependencies and skips the component without them.
  }, [setPickingCover, setConfirmInviteOff]);

  /** The freshest `initial`, for the callbacks that outlive their render. */
  const initialRef = useRef(initial);
  useEffect(() => {
    initialRef.current = initial;
  });

  /**
   * Every opening starts from what the server now says — on the transition into
   * `open` only, never while open: re-seeding a form someone is typing in would
   * take their words away on the next poll. Between openings there is nothing to
   * protect, and re-seeding is what keeps "Redigér begivenhed" from re-opening
   * on the previous session's edits.
   */
  const wasOpen = useRef(open);
  useEffect(() => {
    if (open && !wasOpen.current) seedForm(initialRef.current);
    wasOpen.current = open;
  }, [open, seedForm]);

  const isEdit = !!editEvent;
  const createMutation = useCreateEvent();
  const updateMutation = useUpdateEvent(editEvent?.id ?? 0);
  const saveMutation = isEdit ? updateMutation : createMutation;

  /**
   * THE INVITED E-MAILS GO WITH THIS SAVE when the event is to be invite-only
   * and is not yet on the server — the list's endpoints answer only for an
   * invite-only event, so they are called once `POST`/`PATCH` has made it one.
   * An event that already is invite-only edits its list on its own.
   */
  const listEditedApart = !!editEvent?.inviteOnly;
  const listInForm = form.inviteOnly && !listEditedApart;
  const parsedInvites = useMemo(() => parseInviteEmails(form.inviteEmails), [form.inviteEmails]);
  /**
   * "AVANCERET" STARTS CLOSED, unless that would hide what is set: an event
   * opened for editing that is invite-only, flagged public, open for sign-up,
   * capped, or (the whole form) in more than one group. A new event is closed.
   */
  const advancedOpen =
    advancedChoice ??
    (baseline.inviteOnly ||
      (!!editEvent &&
        // A groupless event is always public with open sign-up (OSO-1643):
        // only what its own form sets there opens it.
        (editEvent.groupless
          ? editEvent.listed || editEvent.capacity != null
          : editEvent.isPublic ||
            !!editEvent.openSignup ||
            editEvent.capacity != null ||
            (!section && editEvent.groups.length > 1))));

  /**
   * A NEW EVENT BY A MEMBER OF EXACTLY ONE GROUP IS THAT GROUP'S (OSO-995:
   * choosing the host is not a step). Written into the form — a real
   * selection, so the Arrangør field agrees with what is saved —
   * once per opening, from the first list there is while the form is open, so
   * a refetch that brings a second group cannot take it away. The baseline
   * takes it too: the author chose nothing, so nothing is to discard. Set
   * while rendering, React's pattern for state that follows other data,
   * rather than in an effect; `seedForm` resets the decision.
   */
  if (open && soleGroup === "undecided" && !isEdit && myGroups.length > 0) {
    const sole = myGroups.length === 1 && form.groupIds.length === 0 && !form.groupless ? myGroups[0]!.id : null;
    setSoleGroup(sole === null ? "none" : "written");
    if (sole !== null) {
      setForm((f) => ({ ...f, groupIds: [sole] }));
      setBaseline((b) => ({ ...b, groupIds: [sole] }));
    }
    // A new event in a pinned group starts on the group's pin, with no address
    // (OSO-1345). Part of the baseline: the author chose nothing.
    const pinned = myGroups.find((g) => g.id === (sole ?? (form.groupIds.length === 1 ? form.groupIds[0] : undefined)))?.point;
    if (pinned && form.point === null && !draftUsed) {
      setForm((f) => ({ ...f, point: pinned }));
      setBaseline((b) => ({ ...b, point: pinned }));
    }
  }
  // In no group at all, "Personlig" is the only choice (OSO-1643, OSO-1714): made, as above.
  if (open && soleGroup === "undecided" && !isEdit && !myGroupsPending && !myGroupsUnread && myGroups.length === 0) {
    setSoleGroup("written");
    if (form.groupIds.length === 0 && !form.groupless) {
      setForm((f) => ({ ...f, groupless: true }));
      setBaseline((b) => ({ ...b, groupless: true }));
    }
  }

  /**
   * The group whose `cover` scope the upload declares. `myGroups` is the
   * viewer's own list, so a group found in it is one they hold a membership
   * in — the write side of the same ACL.
   */
  const scopeGroupId =
    form.groupIds.find((id) => myGroups.some((g) => g.id === id)) ?? form.groupIds[0];

  /**
   * WHAT "OFFENTLIG BEGIVENHED" DOES (OSO-785). It makes the event openable by
   * anyone with the link — never listed — even when its groups are private, as
   * long as one of them allows public posts and events (`allowPublicPosts`,
   * the group's kill switch). Off, it is for the groups' members. So the
   * switch is always a real choice now, and the OSO-767 lock that disabled it
   * over private groups is gone; what stays from that round is HONEST COPY:
   * the caption says what the choice will actually do with the groups chosen.
   *
   * `myGroups` carries `privacyLevel` and `allowPublicPosts`, so this reads off
   * data already on the page. A hosting group the viewer is not in (an edit)
   * is unknowable here, and the caption then says so rather than guessing.
   */
  function publicityOf(groupIds: Group["id"][]) {
    const hosting = groupIds.map((id) => myGroups.find((g) => g.id === id));
    const everyKnown = hosting.length > 0 && hosting.every(Boolean);
    const somePublicGroup = hosting.some((g) => g?.privacyLevel === "public_group");
    const someAllows = hosting.some((g) => g?.allowPublicPosts);
    return {
      somePublicGroup,
      everyKnown,
      /** Every group known, none public and none allowing public events. */
      notAllowed: everyKnown && !somePublicGroup && !someAllows,
      /**
       * Open sign-up needs `eventPublic` on the server, which only a group
       * allowing public posts gives — a public group with them off included.
       */
      signupBlocked: everyKnown && !someAllows,
    };
  }
  const current = publicityOf(form.groupIds);
  /**
   * Set while there is NO usable list, and says which kind of nothing it is.
   *
   * No usable list, not "something went wrong": TanStack keeps `data` through a
   * refetch failure, and `staleTime` plus `refetchOnWindowFocus` plus
   * `invalidateGroup` make one routine. A cached list is still evidence of what
   * those groups are. With no list at all the switch is LOCKED off: what it
   * would promise cannot be told.
   */
  const groupsMessage = myGroupsLoading
    ? t.groupsLoading
    : myGroupsUnread || myGroupsPending
      ? t.groupsUnreadable
      : null;
  const publicSwitchIsLocked = groupsMessage !== null;

  /**
   * WHAT THE SWITCH SHOWS UNTIL THE AUTHOR ANSWERS — derived per render off the
   * current selection, never written back (a written-back default is a ratchet
   * no later click undoes; OSO-767). A new event is public when one of its
   * groups is; an existing one is as it stands — flagged public, or not private
   * in a public group — and follows the selection the same way.
   */
  const defaultPublic = editEvent
    ? !editEvent.isPrivate && (editEvent.isPublic || current.somePublicGroup)
    : current.somePublicGroup;
  const publicOn = !publicSwitchIsLocked && (form.isPublic ?? defaultPublic);
  /**
   * WHAT IS STORED IS NOT WHAT IS SHOWN. The switch shows ON for a public
   * group's event, but `isPublic` is written only where it WIDENS who may open
   * the event: no hosting group is public, or open sign-up rides on it (which
   * needs the flag). An event public only through a public group is
   * `isPublic: false`, as before OSO-785 — so if the group later goes Privat
   * or Skjult its events go with it, as its public posts do (OSO-931 never
   * flags a post in a public group). A flag stored here could never be told
   * apart from a deliberate choice afterwards.
   */
  const storesPublic = (on: boolean, signupOn: boolean): boolean =>
    on && (!current.somePublicGroup || signupOn);
  /** The same question asked of the event as it was opened — for the PATCH. */
  const wasPublic =
    !!editEvent &&
    !editEvent.isPrivate &&
    (editEvent.isPublic || publicityOf(editEvent.groups.map((g) => g.id)).somePublicGroup);

  /**
   * THE CAPTION SAYS WHAT "ON" DOES, WHICHEVER WAY THE SWITCH STANDS (OSO-1083):
   * the switch shows its state, and a caption that flipped with it read, beside
   * a switch that was off, as the description of the setting.
   */
  const publicHelperText =
    groupsMessage ??
    (current.somePublicGroup
      ? t.visibleToEveryone
      : current.notAllowed
        ? form.groupIds.length > 1
          ? t.groupsDisallowPublic
          : t.groupDisallowsPublic
        : current.everyKnown
          ? t.visibleByLink
          : t.visibleByLinkIfAllowed);

  /** Open sign-up is offered where it can work: a public event its groups allow. */
  const signupOffered = publicOn && !current.signupBlocked;

  /**
   * A mutation that can fail with no way to say so is how the cover bug stayed
   * invisible: with no `isError` and no `onError` anywhere in this file, the
   * button flashed "Gemmer...", the modal stayed open, and nothing was created.
   * The server names its refusals; this prints the one it sent.
   */
  function reportSaveError(err: unknown) {
    // An edit's groups are not in Avanceret but in their own search.
    if (err instanceof ThetaError && err.fields.some((f) => ADVANCED_FIELDS.has(f.path) && !(isEdit && f.path === "groupIds"))) {
      setAdvancedChoice(true);
    }
    const pin = pinProblem(err).pin;
    setPinError(pin);
    if (pin === undefined) setError(errorText(err, t.saveFailed));
  }

  /**
   * The cover is scoped to a group the event is in, and uploaded at save.
   *
   * This used to upload the cropped cover with `scope: {type:"avatar"}` the
   * moment the cropper closed, on the note that "`UploadScope` has no variant
   * for an event cover". It has: the frozen vocabulary spells the `cover` arm
   * "a group's or an event's cover image, in this group"
   * (modules/uploads/scope.ts). `POST`/`PATCH /events` put every `coverUploadId`
   * through `resolveCover` -> `scopeAdmits`, which refuses any row whose
   * `scopeType` is not `cover` naming one of the event's groups — so an `avatar`
   * row was `422 attachmentNotOwned` on every event with a cover, create and
   * edit alike, accusing the author of using somebody else's file.
   *
   * The upload moved to save because the scope names a group, and which group
   * only becomes true at submit: a cover may be cropped before any group is
   * ticked, and the ticks may change afterwards. The blob is held and uploaded
   * here, against the selection actually being saved.
   *
   * Which group: the first selected one the viewer is a member of.
   * `canWriteToScope("cover", id)` demands an active membership, and on an edit
   * the event's groups may include one the editor does not belong to;
   * `resolveCover` admits any of the event's groups, so naming one we can
   * legally write to is both sufficient and the only option that works.
   */
  /**
   * The end as one value, and whether it comes before the start — refused
   * only where the dates are on screen (the whole composer and the `info`
   * card): an old event may hold an end before its start, and the
   * description, groups and cover cards must not be stuck behind it.
   */
  const endLocal = composeEnd(form.startsAt, form);
  /** The three a save needs — see `showMissing`. */
  const missing = {
    title: !form.title.trim(),
    start: !form.startsAt,
    group: form.groupIds.length === 0 && !form.groupless,
    repeatUntil: !isEdit && form.repeat !== "" && !form.groupless ? repeatUntilProblem(form.startsAt, form.repeat, form.repeatUntil) : null,
  };
  const missingNote = (id: string, text: string) => (
    <p id={id} className="mt-1 text-xs text-destructive">
      {text}
    </p>
  );
  const endIsBeforeStart =
    (!section || section === "info") && endBeforeStart(form.startsAt, endLocal);

  async function save(cover: File | null = coverFile, { inviteOffConfirmed = false } = {}) {
    setError(null);

    // The event is saved and only its list is not: send the list alone.
    if (listPendingFor !== null) {
      sendListThenFinish(listPendingFor);
      return;
    }

    /* A greyed-out button said nothing about why (Afsender above all, which
       did not look required). The button is pressable; what is missing is
       named under each field, and the first one gets the focus. */
    if (missing.title || missing.start || missing.group || missing.repeatUntil) {
      setShowMissing(true);
      (missing.title
        ? document.getElementById("event-title")
        : missing.start
          ? (startHalf?.date ? startTimeRef.current : startDateRef.current)
          : missing.group
            ? // In no group, only "+ Ny gruppe" is there to fix it.
              (document.getElementById("event-host-group") ?? document.getElementById("event-new-group"))
            : document.getElementById("event-repeat-until"))?.focus();
      return;
    }

    /**
     * A `datetime-local` value is not proof of a date `Date` can read — the
     * HTML grammar alone allows a five-digit year that `new Date` rejects — and
     * iOS Safari 18.5 handed a member on prod one it couldn't (OSO-795, Sentry
     * THETA-APP-P; the exact value is unknown). `toISOString()` then threw out
     * of the click handler, so the button looked dead with nothing said.
     * Checked before the cover upload so a bad date never costs an upload.
     */
    const startsAt = new Date(form.startsAt);
    const endsAt = endLocal ? new Date(endLocal) : null;
    if (Number.isNaN(startsAt.getTime()) || (endsAt && Number.isNaN(endsAt.getTime()))) {
      setError(t.dateUnreadable);
      return;
    }
    // A half-typed time ("21:--") reads as no end at all; say so instead.
    if (endInputRef.current?.validity.badInput) {
      setError(t.dateUnreadable);
      endInputRef.current.focus();
      return;
    }
    if (endIsBeforeStart) {
      setEndRefused(true);
      endInputRef.current?.focus();
      return;
    }

    /**
     * A SOFT GATE (OSO-996): the warning stays hidden while Start is being
     * typed in, so "2016" followed straight by a click on Opret used to save
     * unwarned — Niels's mistake exactly. A save of a new event with a past
     * start it has not stopped on yet stops, shows the warning and goes back
     * to the field; a second save of the SAME start goes through. Per value,
     * so a different past start — a fresh typo — stops again.
     */
    if (!isEdit && startsInPast(form.startsAt) && form.startsAt !== warnedStart) {
      setWarnedStart(form.startsAt);
      startDateRef.current?.focus();
      return;
    }

    // Checked before anything is sent: a list the server would refuse with a
    // 422 must not arrive after the event it belongs to has been created.
    const listProblem = listInForm ? inviteListProblem(parsedInvites) : null;
    if (listProblem) {
      setAdvancedChoice(true);
      setError(listProblem === "invalid" ? ta.fixInvalid : ta.tooMany(formatCount(MAX_INVITEES, locale)));
      return;
    }
    const sendsList = listInForm && parsedInvites.valid.length > 0;

    let coverId = coverUploadId;
    if (cover) {
      // A groupless event's cover names no group (OSO-1643).
      const coverScope = form.groupless ? "event_cover" : scopeGroupId;
      if (coverScope === undefined) {
        setError(t.chooseGroupBeforeCover);
        return;
      }
      /**
       * The blob is KEPT after a successful upload, so a save that fails for
       * some other reason and is retried against a DIFFERENT group set can
       * mint a scope the new set admits. An upload already scoped to a group
       * that is still selected is reused — `resolveCover` accepts any of the
       * event's groups — so a retry is not a second file.
       */
      const scopeStillAdmitted =
        coverId !== undefined &&
        (coverScope === "event_cover"
          ? coverScopeGroupId === "event_cover"
          : coverScopeGroupId !== undefined && coverScopeGroupId !== "event_cover" && form.groupIds.includes(coverScopeGroupId));
      if (!scopeStillAdmitted) {
        try {
          const uploaded = await upload.mutateAsync({
            file: cover,
            scope: coverScope === "event_cover" ? { type: "event_cover" } : { type: "cover", id: coverScope },
            squareAt: coverSquareAt.current,
          });
          coverId = uploaded.id;
          setCoverUploadId(uploaded.id);
          setCoverScopeGroupId(coverScope);
        } catch (err) {
          // `uploadFile` already re-throws the SERVER's message when it sent one
          // (`fileTooLarge`, `unsupportedFileType`), as a plain Error.
          setError(
            err instanceof Error && err.message
              ? err.message
              : t.coverUploadFailed,
          );
          return;
        }
      }
    }

    /**
     * THE EDITOR'S MARKDOWN, NOT `form.description`. The form holds what the
     * box DISPLAYS (`@Bo Bendtsen`); `getRaw()` is what it MEANS — `@[292]` for
     * a mention, `**` / `*` / `<ins>` for bold, italic and underline. The
     * server renders that, so sending the display text is what used to lose
     * all four. Same rule as `PostComposer.buildRaw`.
     */
    const descriptionRaw = descriptionRef.current?.getRaw() ?? form.description;
    /**
     * Open sign-up rides on the public answer: a switch the author turned on
     * goes off with the event's publicity rather than being sent to a 422, and
     * its group only while it is still one of the event's.
     */
    const signupOn = form.openSignup && publicOn;
    const signupGroupId =
      signupOn && form.signupGroupId != null && form.groupIds.includes(form.signupGroupId)
        ? form.signupGroupId
        : null;

    const question = form.requestQuestion.trim() || null;
    const fields = {
      title: form.title,
      description: descriptionRaw || null,
      faq: faqBody(form.faq),
      location: form.location || null,
      locationUrl: form.locationUrl || null,
      ...(form.point ? { point: form.point, address: form.address } : {}),
      startsAt: startsAt.toISOString(),
      endsAt: endsAt ? endsAt.toISOString() : null,
      capacity: form.capacity ? Number.parseInt(form.capacity, 10) : null,
      ...(coverId !== undefined ? { coverUploadId: coverId } : {}),
      inviteOnly: form.inviteOnly,
      /**
       * Only when it is asked: an invite-only event with a question. Absent
       * otherwise, so a hidden question is not saved on an open event, and a
       * create still reaches a backend from before the field (the body is
       * strict, OSO-1340).
       */
      ...(form.inviteOnly && question ? { requestQuestion: question } : {}),
      ...(form.groupless
        ? /* OSO-1643: what a groupless event cannot have is not sent at all
             (the server answers 422 to it); it is public with open sign-up. */
          { groupless: true, listed: form.listed }
        : {
            isPublic: storesPublic(publicOn, signupOn),
            isPrivate: !publicOn,
            openSignup: signupOn,
            signupGroupId: signupGroupId,
            // Only a group the event is in: one unticked since is no choice.
            hostGroupId: form.hostGroupId != null && form.groupIds.includes(form.hostGroupId) ? form.hostGroupId : null,
            groupIds: form.groupIds,
            // OSO-1283: one event per date, made by the server.
            ...(form.repeat ? { repeat: { every: form.repeat, until: form.repeatUntil } } : {}),
          }),
    } satisfies CreateEventInput;

    /**
     * BOTH PATHS RESET ON THE WAY OUT — one callback, so neither can forget.
     * The composer is never unmounted, so without this the next opening holds
     * the event that was just saved: `isDirty` stops the author on their way
     * out of a form they never touched, over a preview still showing the
     * `blob:` the server has since replaced with its own URL. The edit path
     * used to skip it, and that is exactly what it looked like.
     *
     * `initialRef`, not `initial`: this closure was made before the save, and
     * the values worth seeding from are the ones the re-fetch has landed by
     * the time it runs.
     */
    const onSaved = () => finishSave();

    if (!isEdit) {
      createMutation.mutate(fields, {
        onSuccess: (event) => (sendsList ? sendListThenFinish(event.id) : finishSave(event.id)),
        onError: reportSaveError,
      });
      return;
    }

    /**
     * §1.7: NAME ONLY WHAT CHANGED. `PATCH` leaves an absent key alone, so a
     * re-save no longer rewrites every field — which matters because only a
     * title, location or time change wakes the attendees, and the old PUT sent
     * all three every time.
     *
     * `groupIds` is deliberately included only when the SET differs: sending
     * it re-checks membership on every named group (E4).
     */
    const patch: UpdateEventInput = {};
    if (fields.title !== editEvent.title) patch.title = fields.title;
    if (fields.description !== editEvent.description) patch.description = fields.description;
    if (faqDiffers(fields.faq, editEvent.faq)) patch.faq = fields.faq;
    if (fields.location !== editEvent.location) patch.location = fields.location;
    if (fields.locationUrl !== editEvent.locationUrl) patch.locationUrl = fields.locationUrl;
    if (!samePoint(form.point, editEvent.point ?? null)) patch.point = form.point;
    if (form.address !== (editEvent.address ?? null)) patch.address = form.address;
    if (fields.startsAt !== editEvent.startsAt) patch.startsAt = fields.startsAt;
    if (fields.endsAt !== editEvent.endsAt) patch.endsAt = fields.endsAt;
    if (fields.capacity !== editEvent.capacity) patch.capacity = fields.capacity;
    if (coverId !== undefined) patch.coverUploadId = coverId;
    // OSO-1643: a groupless event's only say over where it shows is "Vis på
    // Theta"; its groups, organizing group, publicity and sign-up are fixed,
    // and the server answers 422 to any of them, so none is named.
    // A group picked for it in "Redigér begivenhed" moves it in, for good:
    // `listed` goes with the move (true alongside one is a 422).
    const moving = editEvent.groupless && form.groupIds.length > 0;
    if (editEvent.groupless && !moving && form.listed !== editEvent.listed) patch.listed = form.listed;
    // The groups against what the form OPENED with, not the live event: the
    // page refetches under an open "Redigér begivenhed", and a title saved
    // there must not put back groups somebody else has changed since.
    const placed = !editEvent.groupless;
    if (placed && form.hostGroupId !== baseline.hostGroupId) patch.hostGroupId = form.hostGroupId;
    const before = baseline.groupIds;
    if (
      placed &&
      (before.length !== form.groupIds.length || before.some((id) => !form.groupIds.includes(id)))
    ) {
      patch.groupIds = form.groupIds;
    }
    // Moving it in names only the groups and, if chosen, the organizing group:
    // the server keeps it public with open sign-up where the group allows it.
    if (moving) {
      patch.groupIds = form.groupIds;
      if (form.hostGroupId != null) patch.hostGroupId = form.hostGroupId;
    }

    /**
     * §1.7 names only what CHANGED, and a value derived for DISPLAY is not a
     * change the author made: an untouched form used to PATCH `isPrivate: true`
     * onto a row nobody had edited. So the pair is sent only when the author
     * answered the switch or moved the event — and then only when what the
     * switch shows differs from what the event was, or shows ON over a row
     * that is public only through a public group the selection no longer has
     * (the flag is what keeps that promise, OSO-785). Never while the groups
     * are unknown: the switch is locked then, and its OFF is no answer.
     */
    if (
      placed &&
      !publicSwitchIsLocked &&
      (form.isPublic !== null || patch.groupIds !== undefined) &&
      (publicOn !== wasPublic || (publicOn && !editEvent.isPublic && !current.somePublicGroup))
    ) {
      patch.isPublic = storesPublic(publicOn, signupOn);
      patch.isPrivate = !publicOn;
    }
    if (placed && !publicSwitchIsLocked) {
      /**
       * Open sign-up needs the FLAG, not just a public-looking event: a public
       * group's event is visible to all with `isPublic` false, and the server
       * answers its sign-up 422. So turning it on states the publicity too.
       */
      if (signupOn && !editEvent.isPublic) {
        patch.isPublic = true;
        patch.isPrivate = false;
      }
      if (signupOn !== (editEvent.openSignup ?? false)) patch.openSignup = signupOn;
      if (signupGroupId !== (editEvent.signupGroup?.id ?? null)) patch.signupGroupId = signupGroupId;
    }

    if (form.inviteOnly !== (editEvent.inviteOnly ?? false)) patch.inviteOnly = form.inviteOnly;
    // An edit names it whenever it changed — kept while invite-only is off, as the server keeps it.
    if (question !== (editEvent.requestQuestion ?? null)) patch.requestQuestion = question;

    const body = section ? onlySection(patch, section) : patch;
    /**
     * TURNING INVITE-ONLY OFF DECIDES THE WAITING REQUESTS — the server
     * approves them while seats last and makes the rest "interesseret" — so
     * it asks first when there are any.
     */
    if (body.inviteOnly === false && (editEvent.pendingRequestCount ?? 0) > 0 && !inviteOffConfirmed) {
      setConfirmInviteOff(true);
      return;
    }
    if (editEvent.series && seriesScope.current === null) {
      setAskScope(true);
      return;
    }
    const eventId = editEvent.id;
    updateMutation.mutate(seriesScope.current ? { ...body, scope: seriesScope.current } : body, {
      onSuccess: () => (sendsList ? sendListThenFinish(eventId) : onSaved()),
      onError: (err) => {
        seriesScope.current = null;
        reportSaveError(err);
      },
    });
  }

  /**
   * BOTH PATHS RESET ON THE WAY OUT — see `save`. A function of the
   * component, not of one `save` call, because a list retried on its own
   * (`listPendingFor`) finishes the same way.
   */
  function finishSave(eventId?: number) {
    // The cover is saved with the event: a karton it was made from has done its job.
    forgetKarton.current?.();
    forgetKarton.current = null;
    seriesScope.current = null;
    formDraft.forget();
    seedForm(initialRef.current);
    setShowMissing(false);
    // A new event is opened, not left behind on the page the composer was on.
    // It REPLACES that page and does not close the composer as well: on
    // /begivenheder/opret closing is `router.back()`, which lands after the
    // push and took the person back to where they came from.
    if (!isEdit && eventId !== undefined) router.replace(`/begivenheder/${eventId}`);
    else onClose();
  }

  /** The typed list, after its event was saved; a failure leaves the event saved and the list to retry. */
  function sendListThenFinish(eventId: number) {
    saveInvitees.mutate(
      // A new series' list goes to every date; an edit's to the dates it was asked for (OSO-1283).
      { eventId, emails: parsedInvites.valid, ...listScope() },
      {
        onSuccess: () => {
          setListPendingFor(null);
          finishSave(eventId);
        },
        onError: () => {
          setListPendingFor(eventId);
          setError(ta.listAfterCreateFailed);
        },
      },
    );
  }

  /**
   * The crop is kept, not sent. The scope the file has to declare names the
   * group the event will belong to, which is not settled until `save()`.
   */
  const handleCroppedCover = useCallback((blob: Blob, squareAt?: number) => {
    setError(null);
    const file = croppedFile(blob, "event-cover");
    coverSquareAt.current = squareAt;
    if (previewUrl.current) URL.revokeObjectURL(previewUrl.current);
    const preview = URL.createObjectURL(blob);
    previewUrl.current = preview;
    setCoverFile(file);
    setCoverUploadId(undefined);
    setCoverScopeGroupId(undefined);
    setForm((f) => ({ ...f, coverUrl: preview }));
    return file;
  }, []);

  /**
   * A DISMISSAL THAT WOULD LOSE WORK ASKS FIRST (OSO-404)
   *
   * "if i create an event, but accidentally click outside the modal instead of
   * on the submit button, all my work is lost". Annullér — on the page and on
   * every card — goes through `requestClose`, which is silent for an untouched
   * form and stops for a touched one; `ConfirmDialog` is the app's one way to ask, because
   * `window.confirm` is ratcheted out (see ratchets.json).
   *
   * A mis-click is not the only loss: see `formDraft` below for the page
   * being killed outright.
   */
  const isDirty =
    coverFile !== null ||
    // The end by the value it saves, not by its fields: switching between a
    // time and a full end is not an edit.
    endLocal !== composeEnd(baseline.startsAt, baseline) ||
    (Object.keys(form) as (keyof FormValues)[]).some((key) =>
      // `groupIds` by SET, not by identity: unticking a group and ticking it
      // straight back on re-appends it in a different order, and that is not
      // an edit. `faq` by what its entries say, in order. Every other field
      // is a scalar.
      key === "groupIds"
        ? form.groupIds.length !== baseline.groupIds.length ||
          form.groupIds.some((id) => !baseline.groupIds.includes(id))
        : key === "faq"
          ? faqDiffers(form.faq, baseline.faq)
        : key === "point"
          ? !samePoint(form.point, baseline.point)
        : END_FIELDS.has(key)
          ? false
          : form[key] !== baseline[key],
    );

  /**
   * A NEW EVENT KEEPS A DRAFT (OSO-1210). In the app this page is a WebView,
   * and iOS kills a backgrounded app — a member out in Photos looking for a
   * cover came back to a cold start and an empty form. So a touched create
   * form is saved as JSON through `useDraft` (one string is all it needs) and
   * put back on the next opening, per group as the post composer's is.
   *
   * Create only: an edit restored over a newer server row would put old values
   * back, and a proposal link (`draft`) is a seed of its own. The cover is
   * left out — its `coverUrl` is a `blob:` that dies with the page. Restored
   * text is the display text, so a mention chip or bold comes back plain, as
   * a post's draft does. A save and a confirmed discard both drop it; Annullér
   * on a restored form asks first, since the form is dirty.
   *
   * Known and left: the restored JSON is spread unfiltered (a renamed
   * `FormValues` field would come back under its old name, harmlessly); the
   * draft is per group, so the other way in ("+" on the tab vs a group's
   * `?gruppe=`) opens empty, as the post composer does; and drafts are not per
   * user nor cleared on logout, as no composer's draft is.
   */
  const draftScope =
    editEvent || draft ? null : `event:new${defaultGroupId ? `:${defaultGroupId}` : ""}`;
  const formDraft = useDraft(draftScope);
  const [draftRestored, setDraftRestored] = useState(false);
  // Set while rendering, as `soleGroup` above: the saved draft arrives after
  // mount (useDraft hydrates in an effect) and is written into the form once.
  if (draftScope && formDraft.hydrated && !draftRestored) {
    setDraftRestored(true);
    try {
      const saved = formDraft.value ? (JSON.parse(formDraft.value) as Partial<FormValues>) : null;
      if (saved) {
        setForm((f) => ({ ...f, ...saved }));
        setDraftUsed(true);
      }
      // What a closed "Avanceret" would hide comes back open.
      if (
        saved &&
        (saved.inviteOnly || saved.openSignup || saved.capacity || saved.isPublic != null || (saved.groupIds?.length ?? 0) > 1)
      ) {
        setAdvancedChoice(true);
      }
    } catch {
      // Not JSON (never written by this form): start empty.
    }
  }
  // Nor the invited e-mails: other people's addresses do not belong in this
  // browser's storage, and the list is pasted again from where it lives.
  const draftJson = isDirty ? JSON.stringify({ ...form, coverUrl: "", inviteEmails: "" }) : "";
  if (draftScope && draftRestored && formDraft.value !== draftJson) formDraft.setValue(draftJson);

  function requestClose() {
    if (isDirty) {
      setConfirmDiscard(true);
      return;
    }
    onClose();
  }

  function discardAndClose() {
    setConfirmDiscard(false);
    formDraft.forget();
    seedForm(initial);
    onClose();
  }

  function setGroups(groupIds: Group["id"][], patch: Partial<FormValues> = {}) {
    // The public flag is deliberately NOT touched here — see `defaultPublic`.
    // A pin the author has not touched follows the group choice: the single
    // selected group's pin, none for zero or several. A chosen pin stays.
    if (!isEdit && !draftUsed && samePoint(form.point, baseline.point) && form.address === null) {
      const pin = (groupIds.length === 1 ? myGroups.find((g) => g.id === groupIds[0])?.point : null) ?? null;
      setForm((f) => ({ ...f, ...patch, groupIds, point: pin }));
      setBaseline((b) => ({ ...b, point: pin }));
      return;
    }
    setForm((f) => ({ ...f, ...patch, groupIds }));
  }

  /**
   * A NEW ARRANGØR TAKES THE OLD ONE'S PLACE; the co-organizing groups stay.
   * "Vises som" the group follows it while the reader administers the new one.
   */
  function setArranger(id: Group["id"]) {
    setGroups([id, ...form.groupIds.slice(1).filter((g) => g !== id)], {
      hostGroupId: form.hostGroupId != null && administers(myGroups, id) ? id : null,
      groupless: false,
    });
  }

  /**
   * "REDIGÉR BEGIVENHED"'S ONE GROUP SEARCH: all the event's groups, the first
   * the Arrangør. "Vises som" the group follows a new first group as
   * `setArranger`'s does. A personal event stays one until a group is picked.
   */
  function setEditGroups(ids: Group["id"][]) {
    const first = ids[0];
    setGroups(ids, {
      hostGroupId:
        first === form.groupIds[0]
          ? form.hostGroupId
          : form.hostGroupId != null && first !== undefined && administers(myGroups, first)
            ? first
            : null,
      groupless: !!editEvent?.groupless && ids.length === 0,
    });
  }

  /** "Personlig" (OSO-1643, OSO-1714): a new event in no group, the author its organiser. */
  function chooseNoGroup() {
    setGroups([], { groupless: true, hostGroupId: null });
  }

  /** "Gruppebegivenhed" (OSO-1714): the Arrangør to choose, or a member's only group, as on opening. */
  function chooseGroupEvent() {
    setGroups(myGroups.length === 1 ? [myGroups[0]!.id] : [], { groupless: false });
  }

  // `defaultGroupId` has already filled `groupIds`, so without this the form is
  // submittable before that group's privacy is known. `isLoading`, not
  // `isPending`, which react-query leaves set forever on an offline PAUSE: a
  // filled-in form that cannot be submitted and says nothing is worse than a
  // save that goes and lets `reportSaveError` speak.
  const canSave = !myGroupsLoading;

  if (!open) return null;

  /**
   * A typo in the year files a new event under "Tidligere" with nothing said
   * (OSO-996). A warning, not a refusal: an event added after the fact is
   * legitimate. Not on an edit — an event that has started is not a mistake —
   * and not while the field is being typed in, where "0002" is on the way to
   * "2026", not a date.
   */
  const startInPast =
    !isEdit &&
    (!startFocused || warnedStart === form.startsAt) &&
    startsInPast(form.startsAt);
  /** Shown once Slut is left or a save stopped on it — not per keystroke. */
  const endError = endIsBeforeStart && (!endFocused || endRefused);

  /**
   * A COMPACT ROW UNTIL THERE IS A PICTURE (OSO-1488): a small dashed tile,
   * "Tilføj coverbillede" and what it is for. Once one is chosen, the 2:1
   * preview the event page draws it in, a button that picks another.
   */
  const coverField = (
    <div>
      <p className="block text-xs font-medium text-muted-foreground mb-1">{t.coverImage}</p>
      {form.coverUrl ? (
        <button
          type="button"
          aria-label={t.changeCover}
          onClick={() => setPickingCover(true)}
          className="relative block w-full aspect-[2/1] rounded-lg overflow-hidden border border-border focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
        >
          <img src={form.coverUrl} alt="" className="w-full h-full object-cover" />
          {upload.isPending && (
            <span className="absolute inset-0 bg-black/55 flex items-center justify-center text-white text-sm font-medium">
              {t.uploading}
            </span>
          )}
        </button>
      ) : (
        <button
          type="button"
          onClick={() => setPickingCover(true)}
          aria-labelledby="event-cover-add"
          aria-describedby="event-cover-help"
          className="group flex w-full items-center gap-3 rounded-lg text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
        >
          {/* 2:1, the shape the picture will take. */}
          <span className="flex h-16 w-32 shrink-0 items-center justify-center rounded-control border border-dashed border-border-strong bg-surface-2 text-subtle-foreground group-hover:border-primary">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
              <circle cx="8.5" cy="8.5" r="1.5" />
              <polyline points="21 15 16 10 5 21" />
            </svg>
          </span>
          <span className="min-w-0">
            <span id="event-cover-add" className="block text-sm font-medium text-primary">
              {t.addCoverImage}
            </span>
            <span id="event-cover-help" className="block text-xs text-subtle-foreground">
              {t.coverHelp}
            </span>
          </span>
        </button>
      )}
    </div>
  );
  const titleField = (
    <div>
      <label htmlFor="event-title" className="block text-xs font-medium text-muted-foreground mb-1">
        {t.nameLabel}
      </label>
      <Input
        id="event-title"
        type="text"
        value={form.title}
        onChange={(e) => set({ title: e.target.value })}
        placeholder={t.titlePlaceholder}
        aria-invalid={(showMissing && missing.title) || undefined}
        aria-describedby={showMissing && missing.title ? "event-title-missing" : undefined}
      />
      {showMissing && missing.title && missingNote("event-title-missing", t.nameMissing)}
    </div>
  );
  const startDate = startHalf?.date ?? form.startsAt.slice(0, 10);
  const startTime = startHalf?.time ?? form.startsAt.slice(11, 16);
  /** Dato and Fra make `startsAt` once both are there; until then the half waits in `startHalf`. */
  function setStart(date: string, time: string) {
    setStartHalf(date && time ? null : { date, time });
    set({ startsAt: date && time ? `${date}T${time}` : "" });
  }
  const startDescribedBy =
    showMissing && missing.start ? "event-start-missing" : startInPast ? "event-start-past" : undefined;
  const startFocus = { onFocus: () => setStartFocused(true), onBlur: () => setStartFocused(false) };
  /**
   * DATO / FRA / TIL ON ONE ROW (OSO-1488), writing the same `startsAt` and
   * end as the two fields before them. On a phone the date takes a line of its
   * own: inputs are 16px there (globals.css) and iOS will not shrink a date
   * input below its value, so side by side they ran out of the card
   * (OSO-1005). An end on another day is a full `datetime-local`, on a line of
   * its own too. `min-w-0` keeps each one inside its column regardless.
   */
  const datesField = (
    <div>
      <div className="grid grid-cols-2 sm:grid-cols-[3fr_2fr_2fr] gap-3">
        <div className="col-span-2 sm:col-span-1 min-w-0">
          <label htmlFor="event-start" className="block text-xs font-medium text-muted-foreground mb-1">
            {t.dateLabel}
          </label>
          <Input
            id="event-start"
            ref={startDateRef}
            type="date"
            value={startDate}
            aria-describedby={startDescribedBy}
            aria-invalid={(showMissing && missing.start && !startDate) || undefined}
            {...startFocus}
            onChange={(e) => setStart(e.target.value, startTime)}
            className="min-w-0"
          />
        </div>
        <div className="min-w-0">
          <label htmlFor="event-start-time" className="block text-xs font-medium text-muted-foreground mb-1">
            {t.fromLabel}
          </label>
          <Input
            id="event-start-time"
            ref={startTimeRef}
            type="time"
            value={startTime}
            aria-describedby={startDescribedBy}
            aria-invalid={(showMissing && missing.start && !startTime) || undefined}
            {...startFocus}
            onChange={(e) => setStart(startDate, e.target.value)}
            className="min-w-0"
          />
        </div>
        <div className={form.endOtherDay ? "col-span-2 sm:col-span-3 min-w-0" : "min-w-0"}>
          <label htmlFor="event-end" className="block text-xs font-medium text-muted-foreground mb-1">
            {t.toLabel}
          </label>
          {/* A time on the start's day unless the author says otherwise, so the
              date is never typed twice and follows the start's on its own. */}
          <Input
            ref={endInputRef}
            id="event-end"
            type={form.endOtherDay ? "datetime-local" : "time"}
            value={form.endOtherDay ? form.endsAt : form.endTime}
            onFocus={() => setEndFocused(true)}
            onChange={(e) => {
              setEndRefused(false);
              // A new time is a new end: the remembered other-day end goes.
              set(form.endOtherDay ? { endsAt: e.target.value } : { endTime: e.target.value, endsAt: "" });
            }}
            onBlur={() => setEndFocused(false)}
            aria-describedby={endError ? "event-end-error" : undefined}
            aria-invalid={endError || undefined}
            className="min-w-0"
          />
        </div>
      </div>
      {showMissing && missing.start && missingNote("event-start-missing", t.startMissing)}
      {startInPast && (
        <p id="event-start-past" className="mt-1 text-xs text-warning-muted-foreground">
          {t.startInPast}
        </p>
      )}
      {endError && (
        <p id="event-end-error" className="mt-1 text-xs text-destructive">
          {t.endBeforeStart}
          {!form.endOtherDay && ` ${t.overMidnightHint}`}
        </p>
      )}
      <button
        type="button"
        // `endsAt` is kept in same-day mode, so a round trip gives the
        // other-day end back; with no start, the time survives too.
        onClick={() =>
          set(
            form.endOtherDay
              ? { endOtherDay: false, endTime: form.endsAt ? form.endsAt.slice(11, 16) : form.endTime }
              : { endOtherDay: true, endsAt: form.endsAt || endLocal },
          )
        }
        className="mt-1 text-xs font-medium text-primary hover:underline"
      >
        {form.endOtherDay ? t.endSameDay : t.endOtherDay}
      </button>
    </div>
  );
  /** OSO-1283 "Gentag … Indtil": a new event only. Its "indtil" is at most a year after the start. */
  const startDay = form.startsAt.slice(0, 10);
  // A groupless event never repeats (OSO-1643).
  const repeatField = isEdit || form.groupless ? null : (
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
      <div className="min-w-0">
        <label htmlFor="event-repeat" className="block text-xs font-medium text-muted-foreground mb-1">
          {t.repeatLabel}
        </label>
        <Select id="event-repeat" value={form.repeat} onChange={(e) => set({ repeat: e.target.value as FormValues["repeat"] })}>
          <option value="">{t.repeatNone}</option>
          <option value="weekly">{t.repeatWeekly}</option>
          <option value="biweekly">{t.repeatBiweekly}</option>
          <option value="triweekly">{t.repeatTriweekly}</option>
          <option value="monthly">{t.repeatMonthly}</option>
        </Select>
      </div>
      {form.repeat && (
        <div className="min-w-0">
          <label htmlFor="event-repeat-until" className="block text-xs font-medium text-muted-foreground mb-1">
            {t.repeatUntil}
          </label>
          <Input
            id="event-repeat-until"
            type="date"
            value={form.repeatUntil}
            min={startDay || undefined}
            max={startDay ? yearAfter(startDay) : undefined}
            onChange={(e) => set({ repeatUntil: e.target.value })}
            aria-invalid={(showMissing && !!missing.repeatUntil) || undefined}
            aria-describedby={showMissing && missing.repeatUntil ? "event-repeat-until-missing" : undefined}
            className="min-w-0"
          />
          {showMissing &&
            missing.repeatUntil &&
            missingNote(
              "event-repeat-until-missing",
              missing.repeatUntil === "oneDate" ? t.repeatUntilOneDate : t.repeatUntilMissing,
            )}
          {/* The server makes 52 at most: said, not silently dropped (review round 1). */}
          {!missing.repeatUntil && seriesDateCount(startDay, form.repeat, form.repeatUntil) > MAX_SERIES_DATES && (
            <p className="mt-1 text-xs text-muted-foreground">{t.repeatCapped(MAX_SERIES_DATES)}</p>
          )}
        </div>
      )}
    </div>
  );
  /**
   * STED (OSO-1488): one frame for the place, its name as people say it
   * ("Hos Lise") over the address search that sets the pin, and the map once
   * there is a pin (`PinPicker`'s `compact` draws the frame). The place's link
   * (a ticket page, a video call) sits behind a button under it, open
   * whenever it holds one.
   */
  const linkShown = linkOpened || form.locationUrl !== "";
  const placeField = (
    <div className="space-y-2">
      <PinPicker
        value={form.point}
        // A drag hands back no address: the one the pin already has stays.
        onChange={(point, address) => {
          setPinError(undefined);
          set({ point, address: point ? (address ?? form.address) : null });
        }}
        address={form.address}
        error={pinError}
        active={open}
        compact
        header={
          <>
            <label htmlFor="event-location" className="block px-3 pt-2 text-[0.6875rem] font-medium text-muted-foreground">
              {t.placeNameLabel}
            </label>
            {/* Borderless: the frame draws the border and the focus ring. */}
            <Input
              id="event-location"
              type="text"
              value={form.location}
              onChange={(e) => set({ location: e.target.value })}
              placeholder={t.placeNamePlaceholder}
              className="h-8 border-0 bg-transparent focus-visible:ring-0"
            />
          </>
        }
      />
      {linkShown ? (
        <div>
          <label htmlFor="event-location-url" className="block text-xs font-medium text-muted-foreground mb-1">
            {t.locationUrlLabel}
          </label>
          <Input
            id="event-location-url"
            type="url"
            value={form.locationUrl}
            // Only when the button asked for it, not on an edit that opens with a link.
            autoFocus={linkOpened}
            onChange={(e) => set({ locationUrl: e.target.value })}
          />
        </div>
      ) : (
        <button
          type="button"
          onClick={() => setLinkOpened(true)}
          className="inline-flex min-h-11 items-center text-sm font-medium text-primary hover:underline"
        >
          {t.addLink}
        </button>
      )}
    </div>
  );
  const descriptionField = (
    <div>
      {/* In its own card (`section`) the card's heading names it. */}
      <label className={section ? "sr-only" : "block text-xs font-medium text-muted-foreground mb-1"}>
        {t.descriptionLabel}
      </label>
      <RichTextInput
        ref={descriptionRef}
        value={form.description}
        // An edit opens with real chips, not `@[id]` tokens (OSO-702).
        mentionSourceHtml={editEvent?.descriptionHtml}
        ariaLabel={t.descriptionAria}
        onChange={(v) => set({ description: v })}
        multiline
        placeholder={t.descriptionPlaceholder}
        kind="description"
        /* The same group the cover is scoped to: `GET /users?inGroup=`
           answers for a group the viewer can read the members of, and on
           an EDIT the event's first group may not be one of theirs. */
        groupId={scopeGroupId}
        /* An event DESCRIPTION is not a group post: no producer would
           ever fan an @alle out from it, so the row's promise would be
           false here (OSO-681). The discussion's comment composer
           (EventDiscussion) keeps it — those are real group posts. */
        hideMentionAll
        // At least three lines, at any text size: 3lh + py-2 + the border.
        minHeight="calc(3lh + 1rem + 2px)"
        onSubmit={() => {
          if (canSave && !saveMutation.isPending && !upload.isPending) void save();
        }}
        /* `text-sm` ON PURPOSE, not `text-content` (OSO-629): the rule is
           that a composer matches what its destination RENDERS, and the
           event page draws the description at `text-sm`
           (EventDetailClient.tsx, "Detaljer") — converting only this
           field would recreate the very mismatch OSO-629 removed.
           Exempted, with this reason, in contentTextSize.test.tsx. */
        className="w-full rounded-lg border border-border bg-surface text-foreground px-3 py-2 text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 focus-visible:border-transparent resize-vertical"
      />
    </div>
  );
  const faqField = (
    <EventFaqEditor
      items={form.faq}
      onChange={(update) => setForm((f) => ({ ...f, faq: update(f.faq) }))}
      groupId={scopeGroupId}
      onSubmit={() => {
        if (canSave && !saveMutation.isPending && !upload.isPending) void save();
      }}
      folded={!section}
    />
  );
  /**
   * The whole form's Avanceret rows (OSO-1488): a switch's name in the
   * foreground, as a row's title; the event page's card keeps the small label.
   */
  const rowTitle = section ? "block text-xs font-medium text-muted-foreground" : "block text-sm font-medium text-foreground";
  const capacityField = (
    <div>
      <label htmlFor="event-capacity" className="block text-xs font-medium text-muted-foreground mb-1">
        {t.capacityLabel}
      </label>
      <Input
        id="event-capacity"
        type="number"
        min="1"
        value={form.capacity}
        onChange={(e) => set({ capacity: e.target.value })}
        placeholder={t.noLimit}
        className={section ? undefined : "w-44"}
      />
    </div>
  );
  const publicField = (
    <div className="flex items-center justify-between gap-3">
      <div>
        <label className={rowTitle}>{t.publicEvent}</label>
        <p id="event-public-help" className="text-xs text-subtle-foreground">
          {publicHelperText}
        </p>
      </div>
      {/* The `<label>` names nothing (no `htmlFor`, and a `<button>` is
          not labelable) and the caption is a bare `<p>`, so without these
          two a screen reader met an unnamed switch and never its reason.
          The NATIVE `disabled` because only it stops the handler. */}
      <Switch
        aria-label={t.publicEvent}
        aria-describedby="event-public-help"
        checked={publicOn}
        disabled={publicSwitchIsLocked}
        onChange={() => set({ isPublic: !publicOn })}
      />
    </div>
  );
  /**
   * The groups a sign-up could also join: the event's own. Named from the
   * viewer's list, or from the event for a group they are not in; whether
   * joining is a REQUEST is the join button's rule (not public, or approving).
   */
  const signupCandidates = form.groupIds.map((id) => {
    const mine = myGroups.find((g) => g.id === id);
    return {
      id,
      name: mine?.name ?? editEvent?.groups.find((g) => g.id === id)?.name ?? "",
      joinsAsRequest: mine
        ? mine.privacyLevel !== "public_group" || mine.requiresApproval
        : (editEvent?.signupGroup?.id === id ? editEvent.signupGroup.joinsAsRequest : true),
    };
  });
  const chosenSignupGroup = signupCandidates.find((g) => g.id === form.signupGroupId);
  const soleCandidate = signupCandidates.length === 1 ? signupCandidates[0] : undefined;
  // Under "Offentlig begivenhed", which it rides on: indented on a rule in the whole form.
  const openSignupField = signupOffered && (
    <div className={section ? "space-y-2" : "space-y-2 border-l-2 border-border pl-3.5"}>
      <div className="flex items-center justify-between gap-3">
        <div>
          <label className={rowTitle}>{t.openSignup}</label>
          <p id="event-open-signup-help" className="text-xs text-subtle-foreground">
            {t.openSignupHelp}
          </p>
        </div>
        <Switch
          aria-label={t.openSignup}
          aria-describedby="event-open-signup-help"
          checked={form.openSignup}
          onChange={() => set({ openSignup: !form.openSignup })}
        />
      </div>
      {/* The sign-up page's link (OSO-1082), once the event has one: saved, with open sign-up. */}
      {editEvent && form.openSignup && (
        editEvent.openSignup ? (
          <SignupPageLink eventId={editEvent.id} />
        ) : (
          <p className="text-xs text-subtle-foreground">{t.signupPageLinkAfterSave}</p>
        )
      )}
      {form.openSignup && (
        <div>
          {soleCandidate ? (
            <Checkbox
              checked={form.signupGroupId === soleCandidate.id}
              onChange={() =>
                set({ signupGroupId: form.signupGroupId === soleCandidate.id ? null : soleCandidate.id })
              }
              label={t.signupJoinsGroup(soleCandidate.name)}
            />
          ) : (
            <>
              <label htmlFor="event-signup-group" className="block text-xs font-medium text-muted-foreground mb-1">
                {t.signupJoinsGroupLabel}
              </label>
              <select
                id="event-signup-group"
                value={form.signupGroupId ?? ""}
                onChange={(e) =>
                  set({ signupGroupId: e.target.value === "" ? null : (Number(e.target.value) as Group["id"]) })
                }
                className="w-full rounded-lg border border-border bg-surface text-foreground px-3 py-2 text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 focus-visible:border-transparent"
              >
                <option value="">{t.signupJoinsNoGroup}</option>
                {signupCandidates.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name}
                  </option>
                ))}
              </select>
            </>
          )}
          {chosenSignupGroup?.joinsAsRequest && (
            <p className="mt-1 text-xs text-subtle-foreground">{t.signupJoinIsRequest}</p>
          )}
        </div>
      )}
    </div>
  );
  /**
   * MEDARRANGØR-GRUPPER (OSO-1488): the event's groups after the Arrangør,
   * picked from the groups the reader is an ACTIVE ADMIN of — a rule of this
   * form, not of the server. On an edit, a group already there that they
   * cannot pick keeps its chip, and only one of their own groups can be
   * removed (as the old list only ticked `myGroups`): nothing is dropped
   * unseen.
   */
  const coGroupsField = (
    <div className="space-y-2">
      <p id="event-cogroups-help" className="text-xs text-subtle-foreground">
        {t.coGroupsHelp}
      </p>
      <GroupPicker
        label={t.coGroupsSearch}
        options={myGroups.filter((g) => g.id !== form.groupIds[0] && administers(myGroups, g.id))}
        value={form.groupIds.slice(1)}
        // With no Arrangør yet, the first group picked here is it.
        onChange={(ids) => setGroups([...form.groupIds.slice(0, 1), ...ids])}
        named={[...myGroups, ...(editEvent?.groups ?? [])]}
        fixed={(id) => !myGroups.some((g) => g.id === id)}
        describedBy="event-cogroups-help event-cogroups-hint"
      />
      <p id="event-cogroups-hint" className="text-xs text-subtle-foreground">
        {t.coGroupsOnlyAdmin}
      </p>
    </div>
  );
  const subHeading = (text: string) => <h3 className="text-sm font-semibold text-foreground">{text}</h3>;
  /**
   * "AVANCERET": what most events leave alone, folded away (see
   * `advancedOpen`). Åbent link — who can open and sign up; the co-organizing
   * groups (the whole form only: an edit has them in its one group search,
   * `OrganizerField`); and the invitation. On an event that already is invite-only the
   * list is the server's, diffed and saved on its own button; otherwise it is
   * typed into the form and sent once the event is saved.
   */
  /** OSO-1643: who can find an event with no group, its one say over that. */
  const listedField = form.groupless && (
    <GrouplessVisibility listed={form.listed} onChange={(listed) => set({ listed })} />
  );
  const advancedField = (
    <AdvancedSection open={advancedOpen} onToggle={() => setAdvancedChoice(!advancedOpen)} heading={!section}>
      {/* An edit's by the event as saved: one being moved into a group is not public by these switches. */}
      {(editEvent ? editEvent.groupless : form.groupless) ? (
        // Public with open sign-up, always; in the whole form "Vis på Theta" is under the Arrangør.
        <div className="space-y-3">
          {section && listedField}
          {capacityField}
        </div>
      ) : (
      <div className="space-y-3">
        {subHeading(t.openLinkHeading)}
        {publicField}
        {openSignupField}
        {capacityField}
      </div>
      )}
      {/* A new event's whole form, its parts spaced apart in a band of their own; an edit has them in `OrganizerField`. */}
      {!isEdit && !form.groupless && (
        <div className="space-y-2">
          {subHeading(t.coGroupsHeading)}
          {coGroupsField}
        </div>
      )}
      <div className={section ? "space-y-3 border-t border-border pt-3" : "space-y-3"}>
        {subHeading(t.invitationHeading)}
        <InviteOnlySwitch
          checked={form.inviteOnly}
          onChange={(next) => set({ inviteOnly: next })}
          titleClassName={rowTitle}
        />
        {form.inviteOnly && (
          <RequestQuestionField value={form.requestQuestion} onChange={(requestQuestion) => set({ requestQuestion })} />
        )}
        {form.inviteOnly &&
          (listEditedApart && editEvent ? (
            editEvent.can.manageAttendance && <EventInviteListManager event={editEvent} />
          ) : (
            <InviteListInput
              value={form.inviteEmails}
              onChange={(inviteEmails) => set({ inviteEmails })}
              parsed={parsedInvites}
            />
          ))}
      </div>
    </AdvancedSection>
  );
  function listScope(): { scope?: SeriesScope } {
    if (!isEdit) return form.repeat ? { scope: "following" } : {};
    return seriesScope.current ? { scope: seriesScope.current } : {};
  }
  const scopeDialog = (
    <SeriesScopeDialog
      open={askScope}
      title={t.seriesEditTitle}
      onChoose={(scope) => {
        setAskScope(false);
        seriesScope.current = scope;
        // Reached only past the invite-off question, so that is answered.
        void save(coverFile, { inviteOffConfirmed: true });
      }}
      onCancel={() => setAskScope(false)}
    />
  );
  const inviteOffDialog = (
    <ConfirmDialog
      open={confirmInviteOff}
      title={ta.inviteOffTitle}
      description={ta.inviteOffBody(editEvent?.pendingRequestCount ?? 0)}
      confirmLabel={ta.inviteOffConfirm}
      cancelLabel={tc.cancel}
      variant="primary"
      onConfirm={() => {
        setConfirmInviteOff(false);
        void save(coverFile, { inviteOffConfirmed: true });
      }}
      onCancel={() => setConfirmInviteOff(false)}
    />
  );
  /**
   * ARRANGØR (OSO-1488): the group the event belongs to, `groupIds[0]` — the
   * group page's own (`defaultGroupId`) or the member's only group already
   * chosen, as the Afsender before it — and who it is shown as. A new event
   * needs one (`POST /events` needs a group); more groups are Avanceret's.
   */
  const organizerField = (
    <OrganizerField
      groupId={form.groupIds[0]}
      onGroupChange={setArranger}
      groupIds={form.groupIds}
      onGroupsChange={setEditGroups}
      hostGroupId={form.hostGroupId}
      onHostChange={(hostGroupId) => set({ hostGroupId })}
      myGroups={myGroups}
      editEvent={editEvent}
      viewerId={currentUser?.id}
      // "You are in no groups" is not true while they load or could not be read.
      emptyText={groupsMessage ?? t.noGroupsYet}
      missingText={showMissing && missing.group ? t.organizerMissing : undefined}
      // "+ Ny gruppe" (OSO-1385), once the reader's groups are read. On an
      // edit the group made becomes the Arrangør (`setArranger`): a personal
      // event's organiser in no group yet can still move it into one.
      canCreateGroup={groupsMessage === null}
      // No ✕ while co-organizing groups are there: one would take the Arrangør's place, and the next pick its own.
      onClear={form.groupIds.length > 1 ? undefined : () => setGroups([], { hostGroupId: null })}
    />
  );
  /** BEGIVENHEDSTYPE (OSO-1714): a new event's, in place of "Ingen gruppe" among the Arrangør's groups. */
  const typeField = (
    <EventTypeField
      personal={form.groupless}
      onChange={(personal) => {
        if (personal === form.groupless) return;
        if (personal) chooseNoGroup();
        else chooseGroupEvent();
      }}
    />
  );
  const footer = (
  <div className={section ? "" : "px-4 sm:px-6 py-3.5 border-t border-border bg-surface-2 shrink-0"}>
    {error && (
      <p role="alert" className="mb-2 text-sm text-destructive">
        {error}
      </p>
    )}
    <div className="flex gap-2 justify-end">
      <button
        type="button"
        onClick={requestClose}
        className="px-4 py-2 text-sm font-medium text-foreground bg-surface rounded-lg border border-border hover:bg-surface-2 transition-colors"
      >
        {tc.cancel}
      </button>
      <SubmitTooltip label={isEdit ? t.saveChanges : t.createEvent} className="relative">
        <button
          type="button"
          onClick={() => void save()}
          disabled={!canSave || saveMutation.isPending || upload.isPending || saveInvitees.isPending}
          className={`px-4 py-2 text-sm font-medium text-primary-solid-foreground bg-primary-solid ${BUTTON_EDGE} rounded-lg hover:bg-primary-solid-hover disabled:opacity-50 transition-colors`}
        >
          {upload.isPending
            ? t.uploading
            : saveMutation.isPending || saveInvitees.isPending
              ? t.savingDots
              : isEdit
                ? t.saveChanges
                : t.createEvent}
        </button>
      </SubmitTooltip>
    </div>
  </div>
  );
  const cropper = (
    <>
    {/* Pick step, cropper and krearummet: each its own overlay. */}
    <CoverFlow
      open={pickingCover}
      onClose={() => setPickingCover(false)}
      // 2:1, the shape the event page and the sign-up page draw it in.
      aspect={2}
      square={{ name: form.title }}
      // One karton per member per event; an event not yet made shares one.
      draftKey={currentUser ? `u${currentUser.id}-e${editEvent?.id ?? "new"}` : null}
      cover={form.coverUrl || null}
      onCrop={(blob, squareAt, forget) => {
        const file = handleCroppedCover(blob, squareAt);
        // Kept, not yet saved: the karton stays until `finishSave`.
        forgetKarton.current = forget;
        // "Skift cover" saves the picture at once: there is no form around it.
        if (section === "cover") void save(file);
        return false;
      }}
    />
    </>
  );

  /**
   * The whole form in four parts (OSO-1488): Om, Tid, Sted, and a folded
   * Avanceret, each a band across the card with a hairline between them.
   */
  const panel = (
    <>
        {/* The form comes with the reader's groups, its Arrangør among
            them; until then nothing for a second, then the loader. */}
        <LoadGate ready={!myGroupsLoading} once className="flex flex-col min-h-0">
        <div className="overflow-y-auto min-h-0 divide-y divide-border">
          <FormSection>
            {titleField}
            {/* The FAQ is the description's: a link right under it. */}
            <div className="space-y-2">
              {descriptionField}
              {faqField}
            </div>
            {coverField}
            {!isEdit && typeField}
            {form.groupless ? listedField : organizerField}
          </FormSection>
          <FormSection title={t.timeHeading}>
            {datesField}
            {repeatField}
          </FormSection>
          <FormSection title={t.placeHeading}>{placeField}</FormSection>
          <div className={BAND}>{advancedField}</div>
        </div>

        {footer}
        </LoadGate>
        {cropper}
    </>
  );

  const discard = (
      <ConfirmDialog
        open={confirmDiscard}
        title={isEdit ? t.discardChangesTitle : t.discardEventTitle}
        description={
          isEdit
            ? t.discardChangesBody
            : t.discardEventBody
        }
        confirmLabel={t.discard}
        cancelLabel={t.keepEditing}
        onConfirm={discardAndClose}
        onCancel={() => setConfirmDiscard(false)}
      />
  );

  if (section === "cover") {
    return (
      <>
        <CoverButton
          label={upload.isPending || saveMutation.isPending ? t.uploading : t.changeCover}
          onClick={() => setPickingCover(true)}
          disabled={upload.isPending || saveMutation.isPending}
        />
        {error && (
          <p role="alert" className="absolute bottom-14 right-3 left-3 sm:left-auto px-3 py-1.5 text-xs font-medium text-destructive-foreground bg-destructive-solid rounded-lg">
            {error}
          </p>
        )}
        {cropper}
      </>
    );
  }

  if (section) {
    return (
      <div className="space-y-4">
        {section === "info" ? (
          <>
            {titleField}
            {datesField}
            {placeField}
            {/* Which groups hold it is its organisers' call: the server takes
                `groupIds` only with `can.manageEditors` (OSO-1228). */}
            {editEvent?.can.manageEditors && organizerField}
            {/* Added and removed at once, not with Gem (OSO-1228). */}
            {editEvent?.can.manageEditors && <EventEditorsField event={editEvent} myGroups={myGroups} />}
            {advancedField}
          </>
        ) : (
          <>
            {descriptionField}
            {faqField}
          </>
        )}
        {footer}
        {cropper}
        {discard}
        {inviteOffDialog}{scopeDialog}
      </div>
    );
  }

  return (
    <>
      <ComposerTitle title={isEdit ? t.editEvent : t.createEvent} />
      <Card className="flex flex-col overflow-hidden">{panel}</Card>
      {discard}
      {inviteOffDialog}{scopeDialog}
    </>
  );
}

/**
 * WHAT ONE SECTION MAY SAVE. Each card on the event page (`section`) is its
 * own composer, seeded once when the page loads; the other cards' fields are
 * still in its form, at their values from then. Sending only what differs
 * from the event sent those stale values too — a cover change put back a
 * title just edited in "info" (and woke the attendees about it). A section
 * names only its own fields.
 */
const SECTION_FIELDS: Record<NonNullable<EventComposerSection>, (keyof UpdateEventInput)[]> = {
  info: ["title", "startsAt", "endsAt", "location", "locationUrl", "point", "address", "capacity", "isPrivate", "isPublic", "openSignup", "signupGroupId", "inviteOnly", "requestQuestion", "listed", "groupIds", "hostGroupId"],
  details: ["description", "faq"],
  cover: ["coverUploadId"],
};

/** A save refused on one of these opens "Avanceret", where they are. */
const ADVANCED_FIELDS = new Set(["capacity", "isPublic", "isPrivate", "openSignup", "signupGroupId", "groupIds", "inviteOnly", "requestQuestion", "listed"]);

/**
 * OSO-1643: who can find an event with no group. By its link alone unless
 * the organiser shows it on Theta, where public events are listed.
 */
function GrouplessVisibility({ listed, onChange }: { listed: boolean; onChange: (listed: boolean) => void }) {
  const t = useT(grouplessMessages);
  const noteId = useId();
  return (
    <div>
      <p className="block text-xs font-medium text-muted-foreground mb-1">{t.visibility}</p>
      <Segmented
        radio
        wrap
        // A narrow screen at a large text size: the words break, not off the edge.
        optionClassName="whitespace-normal"
        label={t.visibility}
        value={listed ? "listed" : "link"}
        onChange={(value) => onChange(value === "listed")}
        options={[
          { value: "link", label: t.linkOnly, describedBy: noteId },
          { value: "listed", label: t.showOnTheta, describedBy: noteId },
        ]}
      />
      <p id={noteId} className="mt-1 text-xs text-subtle-foreground">
        {t.visibilityNote}
      </p>
    </div>
  );
}

/**
 * BEGIVENHEDSTYPE (OSO-1714): Personlig, the author's own event in no group
 * (OSO-1643), or Gruppebegivenhed, one of their groups'. "Hvad er
 * forskellen?" unfolds what each means under it: a toggle, not a hover
 * tooltip (WCAG 1.4.13).
 */
function EventTypeField({ personal, onChange }: { personal: boolean; onChange: (personal: boolean) => void }) {
  const t = useT(grouplessMessages);
  const [explained, setExplained] = useState(false);
  const explainedId = useId();
  return (
    <div>
      <div className="mb-1 flex items-center gap-1.5">
        <p className="text-xs font-medium text-muted-foreground">{t.eventType}</p>
        <button
          type="button"
          aria-label={t.eventTypeInfo}
          aria-expanded={explained}
          aria-controls={explainedId}
          onClick={() => setExplained(!explained)}
          // 20px to see, 44px to tap.
          className="relative flex size-5 items-center justify-center rounded-full text-muted-foreground after:absolute after:-inset-3 hover:text-foreground focus-visible:outline-2 focus-visible:outline-primary"
        >
          <svg aria-hidden="true" viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="12" cy="12" r="9" />
            <path d="M12 16v-4" />
            <path d="M12 8h.01" />
          </svg>
        </button>
      </div>
      <Segmented
        radio
        wrap
        // A narrow screen at a large text size: the words break, not off the edge.
        optionClassName="whitespace-normal"
        label={t.eventType}
        value={personal ? "personal" : "group"}
        onChange={(value) => onChange(value === "personal")}
        options={[
          { value: "personal", label: t.personal },
          { value: "group", label: t.groupEvent },
        ]}
      />
      <div id={explainedId} hidden={!explained} className="mt-1 space-y-1 text-xs text-subtle-foreground">
        <p>{t.personalExplained}</p>
        <p>{t.groupEventExplained}</p>
      </div>
    </div>
  );
}

/** A part of the whole form (OSO-1488): a band across the card, as in the mockup. */
const BAND = "p-4 sm:p-6";

/** One of the whole form's parts (OSO-1488), named by a heading. */
function FormSection({ title, intro, children }: { title?: string; intro?: string; children: React.ReactNode }) {
  const id = useId();
  // The first part has no heading of its own: it is the event itself, under the dialog's title (Thea, 2026-11-27).
  if (!title) return <div className={`${BAND} space-y-4`}>{children}</div>;
  return (
    <section aria-labelledby={id} className={`${BAND} space-y-4`}>
      <div>
        <h2 id={id} className="text-base font-semibold text-foreground">
          {title}
        </h2>
        {intro && <p className="mt-0.5 text-xs text-subtle-foreground">{intro}</p>}
      </div>
      {children}
    </section>
  );
}

/** Compared as one composed end in `isDirty`. */
const END_FIELDS = new Set<keyof FormValues>(["endOtherDay", "endTime", "endsAt"]);

function onlySection(patch: UpdateEventInput, section: NonNullable<EventComposerSection>): UpdateEventInput {
  return Object.fromEntries(
    Object.entries(patch).filter(([key]) => SECTION_FIELDS[section].includes(key as keyof UpdateEventInput)),
  ) as UpdateEventInput;
}

const noSubscription = () => () => {};

/**
 * THE SIGN-UP PAGE'S LINK, TO COPY (OSO-1082), where the organizer turns open
 * sign-up on, not only in the event page's box. The origin is the browser's:
 * the server render shows the path, the hydrated one the whole URL.
 */
function SignupPageLink({ eventId }: { eventId: number }) {
  const t = useT(m);
  const tc = useT(common);
  const tShare = useT(shareMessages);
  const { status, copy } = useCopyToClipboard();
  const origin = useSyncExternalStore(noSubscription, () => window.location.origin, () => "");
  const url = `${origin}${eventSignupPagePath(eventId)}`;
  return (
    <div>
      <div className="flex items-center gap-2">
        <a
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          className="min-w-0 flex-1 truncate font-mono text-xs text-primary hover:underline"
        >
          {/* Named by what it shows, with what it is in front for a screen reader. */}
          <span className="sr-only">{t.signupPageLink}: </span>
          {url}
        </a>
        <Button type="button" variant="outline" size="sm" onClick={() => void copy(url)}>
          <span aria-live="polite">{status === "copied" ? tc.copied : tc.copyLink}</span>
        </Button>
      </div>
      {status === "failed" && <p role="alert" className="mt-1 text-xs text-destructive">{tShare.copyFailed}</p>}
    </div>
  );
}
