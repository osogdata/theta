import type { components } from "@theta/api-client";

import { samePoint } from "../../../next-app/lib/point";
import { composeEnd, endBeforeStart, repeatUntilProblem, splitEnd, toLocalDatetime, type EndFields } from "../../../next-app/lib/eventDates";
import { fromMarkdown, mentionLabels, toMarkdown } from "../comments/mentions";
import type { Rich } from "../compose/richMarkdown";
import type { EventDoc } from "./api";

/**
 * THE EVENT FORM'S RULES (OSO-1268), as the web's EventComposer
 * (next-app/components/EventComposer.tsx) has them, without a renderer: what
 * the form opens as, what "Offentlig begivenhed" shows and stores, what a
 * create sends and what an edit PATCHes. The comments there carry the why;
 * these say only where the app differs. Pure (no React Native), so
 * scripts/check-event-form.cjs pins it under plain node.
 */

type S = components["schemas"];
export type CreateEventInput = S["CreateEventBodyInput"];
export type UpdateEventInput = S["UpdateEventBodyInput"];
type GroupId = S["Group"]["id"];
/** The fields of a group the rules read: the reader's own groups (`GET /groups?member=me`). */
export type MyGroup = Pick<S["Group"], "id" | "name" | "point" | "privacyLevel" | "allowPublicPosts" | "requiresApproval" | "viewerMembership" | "coverSquareUrl2x" | "coverImageUrl">;

/** A text box with @-mentions (src/compose/richMarkdown.ts `Rich`). */
export type { Rich };
/** The markdown a box means: `@[42]` for a mention. */
export const richRaw = (r: Rich) => toMarkdown(r.text, r.mentions);
/** A stored body back into a box, its mentions named from the stored HTML (OSO-702). */
export const richOf = (md: string | null | undefined, html?: string | null): Rich => fromMarkdown(md ?? "", mentionLabels(html));

/** One FAQ entry as the form holds it (the web's `FaqDraft`): `key` keeps a row's box on its row when moved. */
export interface FaqDraft {
  key: string;
  question: string;
  answer: Rich;
}
/** Mirrors `MAX_EVENT_FAQ_ITEMS` (backend/src/schemas/events.ts), as the web's editor does. */
export const MAX_FAQ_ITEMS = 20;
/** Mirrors `REQUEST_QUESTION_MAX` (backend/src/schemas/events.ts): the organisers' question (OSO-1340). */
export const REQUEST_QUESTION_MAX = 300;
/** The question as saved: trimmed, blank is none. */
const questionOf = (form: FormValues) => form.requestQuestion.trim() || null;
export const newFaqKey = () => Math.random().toString(36).slice(2);

/** Everything a save sends, as the web's `FormValues`; the cover is held apart (a local file). */
export interface FormValues extends EndFields {
  title: string;
  description: Rich;
  faq: FaqDraft[];
  location: string;
  locationUrl: string;
  /** The pin (OSO-1345) and the address the picker last found for it. */
  point: { lat: number; lng: number } | null;
  address: string | null;
  /** `datetime-local`'s shape, local time: "2026-10-10T18:00" (next-app/lib/eventDates.ts). */
  startsAt: string;
  capacity: string;
  groupIds: GroupId[];
  /** The author's answer to "Offentlig begivenhed"; `null` shows `defaultPublic`. */
  isPublic: boolean | null;
  openSignup: boolean;
  signupGroupId: GroupId | null;
  /** "Arrangør" (OSO-1228): the organizing group, or `null` for the creator. */
  hostGroupId: GroupId | null;
  /**
   * "Ingen gruppe" (OSO-1643): an event in no group, opened by anybody with
   * its link. `groupIds` is empty then, and the group-only options (Offentlig,
   * Åben tilmelding and its group, Vises som, Gentag) are neither shown nor sent.
   */
  groupless: boolean;
  /** OSO-1643 "Vis på Theta": a groupless event listed where public events are; off is "Kun dem med linket". */
  listed: boolean;
  inviteOnly: boolean;
  /** OSO-1340: the question to requesters, shown while `inviteOnly` is on. */
  requestQuestion: string;
  /** A new invite-only list, as typed; sent once the event is saved. */
  inviteEmails: string;
  /** OSO-1283 "Gentag", a new event only: "" for none. */
  repeat: "" | SeriesRepeat;
  /** The series' last date, "YYYY-MM-DD"; required with `repeat`. */
  repeatUntil: string;
}

export type SeriesRepeat = NonNullable<EventDoc["series"]>["repeat"];

/** A proposal to seed a new event with: the bot's link (`titel`, `beskrivelse`, `sted`, `start`, `slut`). */
export interface EventDraft {
  title?: string;
  description?: string;
  location?: string;
  startsAt?: string;
  endsAt?: string;
}

/** `?gruppe=<id>`: untrusted input, so only a positive integer is an id (the web's `groupIdParam`). */
export function groupIdParam(raw: string | null | undefined): GroupId | undefined {
  const n = raw ? Number(raw) : NaN;
  return Number.isInteger(n) && n > 0 ? (n as GroupId) : undefined;
}

/** The bot's draft from a link's query, or nothing when it names no field (the web's page reads it so). */
export function draftOf(get: (key: string) => string | null | undefined): EventDraft | undefined {
  const value = (k: string) => get(k)?.trim() || undefined;
  const d = { title: value("titel"), description: value("beskrivelse"), location: value("sted"), startsAt: value("start"), endsAt: value("slut") };
  return Object.values(d).some(Boolean) ? d : undefined;
}

/** What the form opens as: the event being edited wins over a draft, as on the web. */
/**
 * `rich`: a stored body as the box's value; the app passes the rich-text
 * box's (src/compose/RichField.tsx `fieldOf`) where it has one.
 */
export function initialForm({ editEvent, draft, defaultGroupId, rich = richOf }: { editEvent?: EventDoc; draft?: EventDraft; defaultGroupId?: number; rich?: typeof richOf }): FormValues {
  const start = toLocalDatetime(editEvent?.startsAt ?? draft?.startsAt);
  return {
    title: editEvent?.title ?? draft?.title ?? "",
    description: rich(editEvent?.description ?? draft?.description, editEvent?.descriptionHtml),
    faq: (editEvent?.faq ?? []).map((f) => ({ key: newFaqKey(), question: f.question, answer: rich(f.answer, f.answerHtml) })),
    location: editEvent?.location ?? draft?.location ?? "",
    locationUrl: editEvent?.locationUrl ?? "",
    point: editEvent?.point ?? null,
    address: editEvent?.address ?? null,
    startsAt: start,
    ...splitEnd(start, toLocalDatetime(editEvent?.endsAt ?? draft?.endsAt)),
    capacity: editEvent?.capacity?.toString() ?? "",
    // The first is the Arrangør (OSO-1488): on an edit the organizing group, if there is one.
    groupIds: editEvent
      ? editEvent.groups.map((g) => g.id).sort((a, b) => Number(b === editEvent.hostGroup?.id) - Number(a === editEvent.hostGroup?.id))
      : defaultGroupId
        ? [defaultGroupId as GroupId]
        : [],
    isPublic: null,
    openSignup: editEvent?.openSignup ?? false,
    signupGroupId: editEvent?.signupGroup?.id ?? null,
    hostGroupId: editEvent?.hostGroup?.id ?? null,
    // A new event starts "Personlig" unless it was opened from a group (OSO-1714).
    groupless: editEvent ? (editEvent.groupless ?? false) : !defaultGroupId,
    listed: editEvent?.listed ?? false,
    inviteOnly: editEvent?.inviteOnly ?? false,
    requestQuestion: editEvent?.requestQuestion ?? "",
    inviteEmails: "",
    repeat: "",
    repeatUntil: "",
  };
}

/** What a save sends of the FAQ: an entry left wholly blank is dropped rather than refused. */
export function faqBody(drafts: FaqDraft[]): NonNullable<UpdateEventInput["faq"]> {
  return drafts
    .map((d) => ({ question: d.question.trim(), answer: richRaw(d.answer).trim() }))
    .filter((d) => d.question !== "" || d.answer !== "");
}

/** Whether two lists say different things, entry by entry, in order. */
export function faqDiffers(a: { question: string; answer: string }[], b: { question: string; answer: string }[]): boolean {
  return a.length !== b.length || a.some((x, i) => x.question !== b[i]!.question || x.answer !== b[i]!.answer);
}
const faqText = (list: FaqDraft[]) => list.map((d) => ({ question: d.question, answer: richRaw(d.answer) }));

/** The groups part of the publicity rules (the web's `publicityOf`). */
export function publicityOf(groupIds: GroupId[], myGroups: MyGroup[]) {
  const hosting = groupIds.map((id) => myGroups.find((g) => g.id === id));
  const everyKnown = hosting.length > 0 && hosting.every(Boolean);
  const somePublicGroup = hosting.some((g) => g?.privacyLevel === "public_group");
  const someAllows = hosting.some((g) => g?.allowPublicPosts);
  return {
    somePublicGroup,
    everyKnown,
    notAllowed: everyKnown && !somePublicGroup && !someAllows,
    signupBlocked: everyKnown && !someAllows,
  };
}

/** The reader's groups as the form can use them: still coming, unreadable (no list at all), or there. */
export type GroupsState = "loading" | "unreadable" | "ready";

export type PublicHelper =
  | "groupsLoading"
  | "groupsUnreadable"
  | "visibleToEveryone"
  | "groupsDisallowPublic"
  | "groupDisallowsPublic"
  | "visibleByLink"
  | "visibleByLinkIfAllowed";

/**
 * What the switches show, derived per render from the selection and never
 * written back (OSO-767): Offentlig begivenhed, its caption, and whether
 * Åben tilmelding is offered.
 */
export function publicity(form: FormValues, myGroups: MyGroup[], groups: GroupsState, editEvent?: EventDoc) {
  const current = publicityOf(form.groupIds, myGroups);
  // OSO-1643: a groupless event is always open by its link, with open sign-up: nothing to switch.
  if (form.groupless) return { current, locked: false, publicOn: true, helper: "visibleByLink" as PublicHelper, signupOffered: false };
  const locked = groups !== "ready";
  const defaultPublic = editEvent ? !editEvent.isPrivate && (editEvent.isPublic || current.somePublicGroup) : current.somePublicGroup;
  const publicOn = !locked && (form.isPublic ?? defaultPublic);
  const helper: PublicHelper =
    groups === "loading"
      ? "groupsLoading"
      : groups === "unreadable"
        ? "groupsUnreadable"
        : current.somePublicGroup
          ? "visibleToEveryone"
          : current.notAllowed
            ? form.groupIds.length > 1
              ? "groupsDisallowPublic"
              : "groupDisallowsPublic"
            : current.everyKnown
              ? "visibleByLink"
              : "visibleByLinkIfAllowed";
  return { current, locked, publicOn, helper, signupOffered: publicOn && !current.signupBlocked };
}

/** Which part of an event an edit screen holds (the web's `section`); none is the whole form (create). */
export type Section = "info" | "details" | "groups";
export const isSection = (s: unknown): s is Section => s === "info" || s === "details" || s === "groups";

/** What one section may save (the web's `SECTION_FIELDS`): the other parts' fields stay as the server has them. */
const SECTION_FIELDS: Record<Section, (keyof UpdateEventInput)[]> = {
  // `listed`: a groupless event's "Vis på Theta" (OSO-1643), with the event's own lines.
  info: ["title", "startsAt", "endsAt", "location", "locationUrl", "point", "address", "capacity", "isPrivate", "isPublic", "openSignup", "signupGroupId", "inviteOnly", "requestQuestion", "listed"],
  details: ["description", "faq"],
  // The Arrangør is one of the groups (OSO-1488): who it is shown as is saved with them.
  groups: ["groupIds", "hostGroupId", "isPrivate", "isPublic"],
};
export function onlySection(patch: UpdateEventInput, section: Section): UpdateEventInput {
  return Object.fromEntries(Object.entries(patch).filter(([key]) => SECTION_FIELDS[section].includes(key as keyof UpdateEventInput))) as UpdateEventInput;
}

/**
 * A place's link as the web's `type="url"` field would take it, kept to the
 * links a member means: http(s), no spaces. Empty is no link.
 */
export const isLocationUrl = (value: string) => !value.trim() || /^https?:\/\/[^\s/?#]+[^\s]*$/i.test(value.trim());

/**
 * The three a save needs; the end before the start, and the place's link,
 * only where they are on screen (an old event's must not stop another part).
 */
export function problems(form: FormValues, section?: Section) {
  const info = !section || section === "info";
  return {
    title: !form.title.trim(),
    start: !form.startsAt,
    // "Ingen gruppe" is an answer (OSO-1643).
    group: !form.groupless && form.groupIds.length === 0,
    endBeforeStart: info && endBeforeStart(form.startsAt, composeEnd(form.startsAt, form)),
    locationUrl: info && !isLocationUrl(form.locationUrl),
    // OSO-1283: after the start's day, at most a year after it, and two dates at least, as the server holds it.
    repeatUntil: form.repeat !== "" ? repeatUntilProblem(form.startsAt, form.repeat, form.repeatUntil) : null,
  };
}

/**
 * A `datetime-local` value as an instant, read field by field in the phone's
 * zone (as the web's `new Date(value)` does in the browser's); `null` for
 * empty or unreadable (OSO-795: the web refuses those with `dateUnreadable`).
 */
export function localToIso(value: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value);
  if (!m) return null;
  const d = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
  return Number.isNaN(d.getTime()) || d.getDate() !== +m[3] ? null : d.toISOString();
}

/**
 * The full body, as a create sends it and an edit diffs it (the web's
 * `fields`). `descriptionRaw` etc. are the boxes' markdown. Open sign-up rides
 * on the public answer, its group only while it is one of the event's, and the
 * organizer only while its group is.
 */
export function fieldsOf(form: FormValues, pub: ReturnType<typeof publicity>, times: { startsAt: string; endsAt: string | null }, coverUploadId?: number): CreateEventInput {
  const signupOn = form.openSignup && pub.publicOn;
  const signupGroupId = signupOn && form.signupGroupId != null && form.groupIds.includes(form.signupGroupId) ? form.signupGroupId : null;
  const own = {
    title: form.title,
    description: richRaw(form.description) || null,
    faq: faqBody(form.faq),
    location: form.location || null,
    locationUrl: form.locationUrl || null,
    // Only a pin that is set (the web's create): none is the server's default.
    ...(form.point ? { point: form.point, address: form.address } : {}),
    startsAt: times.startsAt,
    endsAt: times.endsAt,
    capacity: form.capacity ? Number.parseInt(form.capacity, 10) : null,
    ...(coverUploadId !== undefined ? { coverUploadId: coverUploadId as CreateEventInput["coverUploadId"] } : {}),
    inviteOnly: form.inviteOnly,
    // Only when asked (the web's): no hidden question on an open event, and no key a
    // backend from before OSO-1340 would refuse (the create body is strict).
    ...(form.inviteOnly && questionOf(form) ? { requestQuestion: questionOf(form) } : {}),
  };
  // OSO-1643: in no group. The server refuses every group-only field on it (a
  // 422, even for a harmless value), so none is sent: it is public, with open sign-up, by itself.
  if (form.groupless) return { ...own, groupless: true, listed: form.listed };
  return {
    ...own,
    // Written only where it widens who may open the event (the web's `storesPublic`).
    isPublic: pub.publicOn && (!pub.current.somePublicGroup || signupOn),
    isPrivate: !pub.publicOn,
    openSignup: signupOn,
    signupGroupId,
    hostGroupId: form.hostGroupId != null && form.groupIds.includes(form.hostGroupId) ? form.hostGroupId : null,
    groupIds: form.groupIds,
    // OSO-1283: one event per date, made by the server.
    ...(form.repeat ? { repeat: { every: form.repeat, until: form.repeatUntil } } : {}),
  };
}

/**
 * §1.7: an edit names only what changed (the web's PATCH, field for field),
 * then only its section's fields. The public pair goes only when the author
 * answered the switch or moved the event, and never while the groups are
 * unknown; turning open sign-up on states the publicity too.
 */
export function patchOf(fields: CreateEventInput, form: FormValues, pub: ReturnType<typeof publicity>, editEvent: EventDoc, myGroups: MyGroup[], section: Section): UpdateEventInput {
  const patch: UpdateEventInput = {};
  if (fields.title !== editEvent.title) patch.title = fields.title;
  if (fields.description !== editEvent.description) patch.description = fields.description;
  if (faqDiffers(fields.faq ?? [], editEvent.faq ?? [])) patch.faq = fields.faq;
  if (fields.location !== editEvent.location) patch.location = fields.location;
  if (fields.locationUrl !== editEvent.locationUrl) patch.locationUrl = fields.locationUrl;
  if (!samePoint(form.point, editEvent.point ?? null)) patch.point = form.point;
  if (form.address !== (editEvent.address ?? null)) patch.address = form.address;
  if (fields.startsAt !== editEvent.startsAt) patch.startsAt = fields.startsAt;
  if (fields.endsAt !== editEvent.endsAt) patch.endsAt = fields.endsAt;
  if (fields.capacity !== editEvent.capacity) patch.capacity = fields.capacity;
  if (form.inviteOnly !== (editEvent.inviteOnly ?? false)) patch.inviteOnly = form.inviteOnly;
  // Whenever it changed: kept while invite-only is off, as the server keeps it.
  if (questionOf(form) !== (editEvent.requestQuestion ?? null)) patch.requestQuestion = questionOf(form);
  // OSO-1643: a groupless event stays one. Of the group-only fields it has
  // "Vis på Theta" alone; any other would be refused (a 422), so none goes.
  if (editEvent.groupless) {
    if (form.listed !== editEvent.listed) patch.listed = form.listed;
    return onlySection(patch, section);
  }
  if (form.hostGroupId !== (editEvent.hostGroup?.id ?? null)) patch.hostGroupId = form.hostGroupId;
  const before = editEvent.groups.map((g) => g.id);
  if (before.length !== form.groupIds.length || before.some((id) => !form.groupIds.includes(id))) patch.groupIds = form.groupIds;

  const wasPublic = !editEvent.isPrivate && (editEvent.isPublic || publicityOf(before, myGroups).somePublicGroup);
  const signupOn = fields.openSignup ?? false;
  if (
    !pub.locked &&
    (form.isPublic !== null || patch.groupIds !== undefined) &&
    (pub.publicOn !== wasPublic || (pub.publicOn && !editEvent.isPublic && !pub.current.somePublicGroup))
  ) {
    patch.isPublic = fields.isPublic ?? false;
    patch.isPrivate = !pub.publicOn;
  }
  if (!pub.locked) {
    if (signupOn && !editEvent.isPublic) {
      patch.isPublic = true;
      patch.isPrivate = false;
    }
    if (signupOn !== (editEvent.openSignup ?? false)) patch.openSignup = signupOn;
    if (fields.signupGroupId !== (editEvent.signupGroup?.id ?? null)) patch.signupGroupId = fields.signupGroupId;
  }
  return onlySection(patch, section);
}

/** Compared as one composed end: switching between a time and a full end is not an edit. */
const END_FIELDS = new Set<keyof FormValues>(["endOtherDay", "endTime", "endsAt"]);

/** Whether the form says anything other than what it opened with (the web's `isDirty`); the held cover is the caller's. */
export function formDiffers(form: FormValues, baseline: FormValues): boolean {
  if (composeEnd(form.startsAt, form) !== composeEnd(baseline.startsAt, baseline)) return true;
  return (Object.keys(form) as (keyof FormValues)[]).some((key) =>
    key === "groupIds"
      ? form.groupIds.length !== baseline.groupIds.length || form.groupIds.some((id) => !baseline.groupIds.includes(id))
      : key === "faq"
        ? faqDiffers(faqText(form.faq), faqText(baseline.faq))
        : key === "description"
          ? richRaw(form.description) !== richRaw(baseline.description)
          : key === "point"
            ? !samePoint(form.point, baseline.point)
          : END_FIELDS.has(key)
            ? false
            : form[key] !== baseline[key],
  );
}

/**
 * The groups a sign-up could also join: the event's own, named from the
 * reader's list or from the event; whether joining is a request is the join
 * button's rule (not public, or approving).
 */
export function signupCandidates(form: FormValues, myGroups: MyGroup[], editEvent?: EventDoc) {
  return form.groupIds.map((id) => {
    const mine = myGroups.find((g) => g.id === id);
    return {
      id,
      name: mine?.name ?? editEvent?.groups.find((g) => g.id === id)?.name ?? "",
      joinsAsRequest: mine
        ? mine.privacyLevel !== "public_group" || mine.requiresApproval
        : editEvent?.signupGroup?.id === id
          ? editEvent.signupGroup.joinsAsRequest
          : true,
    };
  });
}

/** An ACTIVE admin of the group: who may stand a group as an event's organizer (the web's `administers`). */
export const administers = (myGroups: MyGroup[], id: GroupId | null | undefined) =>
  myGroups.some((g) => g.id === id && g.viewerMembership?.status === "active" && g.viewerMembership.role === "admin");

/**
 * A NEW ARRANGØR TAKES THE OLD ONE'S PLACE (the web's `setArranger`): the
 * co-organizing groups stay, and "Vises som" the group follows it while the
 * reader administers the new one.
 */
export function withArranger(form: FormValues, id: GroupId, myGroups: MyGroup[]): Pick<FormValues, "groupIds" | "hostGroupId" | "groupless"> {
  return {
    groupIds: [id, ...form.groupIds.slice(1).filter((g) => g !== id)],
    hostGroupId: form.hostGroupId != null && administers(myGroups, id) ? id : null,
    groupless: false,
  };
}

/**
 * "INGEN GRUPPE" CHOSEN (OSO-1643), a new event only: no groups, and what
 * only a group event has is let go, so a draft or a later pick of a group
 * starts from the defaults rather than from answers the form no longer shows.
 */
export const NO_GROUP: Pick<FormValues, "groupless" | "groupIds" | "hostGroupId" | "signupGroupId" | "isPublic" | "openSignup" | "repeat" | "repeatUntil"> = {
  groupless: true,
  groupIds: [],
  hostGroupId: null,
  signupGroupId: null,
  isPublic: null,
  openSignup: false,
  repeat: "",
  repeatUntil: "",
};

/**
 * MEDARRANGØR-GRUPPER (OSO-1488), the web's: offered are the groups the
 * reader is an active admin of, minus the Arrangør (a rule of the form, not
 * the server's). A chosen group that is not the reader's own (an edit) keeps
 * its chip without ✕: nothing is dropped unseen.
 */
export const coGroupOptions = <G extends MyGroup>(form: FormValues, myGroups: G[]) => myGroups.filter((g) => g.id !== form.groupIds[0] && administers(myGroups, g.id));
export const coGroupFixed = (myGroups: MyGroup[], id: GroupId) => !myGroups.some((g) => g.id === id);

/**
 * "AVANCERET" STARTS CLOSED (the web's `advancedOpen`), unless that would
 * hide what is set: an edited event that is invite-only, flagged public, open
 * for sign-up or capped, or a restored draft that set any of those or more
 * than one group.
 */
export function advancedStartsOpen(baseline: FormValues, editEvent?: EventDoc, restored?: Partial<FormValues> | null): boolean {
  if (restored && (restored.inviteOnly || restored.openSignup || restored.capacity || restored.isPublic != null || (restored.groupIds?.length ?? 0) > 1)) return true;
  // A groupless event is public with open sign-up by itself (OSO-1643): nothing set that hides there.
  return baseline.inviteOnly || (!!editEvent && ((!editEvent.groupless && (editEvent.isPublic || !!editEvent.openSignup)) || editEvent.capacity != null));
}

/** A save refused on one of these opens "Avanceret", where they are (the web's `ADVANCED_FIELDS`). */
export const ADVANCED_FIELDS = new Set(["capacity", "isPublic", "isPrivate", "openSignup", "signupGroupId", "groupIds", "inviteOnly", "requestQuestion"]);

/** A draft as kept on the phone (create only): no cover, and no invited addresses (other people's). */
export const draftJson = (form: FormValues) => JSON.stringify({ ...form, inviteEmails: "" });

/**
 * THE DATE PICKER'S MONTH (DateTimeSheet), Monday first as a Danish calendar
 * is: its weeks as seven days each, `null` for the days of the months either
 * side. `month` is 1-based; a day is "YYYY-MM-DD", the date part of the
 * form's values.
 */
export function monthGrid(year: number, month: number): (string | null)[][] {
  const pad = (n: number) => String(n).padStart(2, "0");
  const first = (new Date(year, month - 1, 1).getDay() + 6) % 7;
  const days = new Date(year, month, 0).getDate();
  const cells: (string | null)[] = Array<string | null>(first).fill(null);
  for (let d = 1; d <= days; d++) cells.push(`${String(year).padStart(4, "0")}-${pad(month)}-${pad(d)}`);
  while (cells.length % 7) cells.push(null);
  return Array.from({ length: cells.length / 7 }, (_, w) => cells.slice(w * 7, w * 7 + 7));
}

/** The month after (`+1`) or before (`-1`) one. */
export function shiftMonth(year: number, month: number, by: 1 | -1): { year: number; month: number } {
  const i = year * 12 + (month - 1) + by;
  return { year: Math.floor(i / 12), month: (i % 12) + 1 };
}

/**
 * The minutes the picker offers: every five, and the value's own when it is
 * between them (an event made on the web at 18.07 keeps its 07).
 */
export function minuteChoices(current: number | null): number[] {
  const steps = Array.from({ length: 12 }, (_, i) => i * 5);
  return current !== null && current % 5 !== 0 ? [...steps, current].sort((a, b) => a - b) : steps;
}
