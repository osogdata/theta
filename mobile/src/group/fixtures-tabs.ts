import type { EntityId } from "@theta/api-client";

import type { ApiRequest, ApiResponse } from "../dm/transport";
import type { DocumentFolder, ThetaDocument } from "../documents/api";
import type { AttendanceRequest, EventDoc, Rsvp, RsvpStatus } from "../events/api";
import { GROUPLESS_EVENT_ID, handlePostRequest } from "../post/fixtures";
import type { Block, CardPost, Group, GroupSummary, UserSummary } from "../post/types";
import type { CustomEmoji, GroupAttachment, Membership } from "./api";
import { STORE_SHOTS } from "../config";

/**
 * The group tabs' and the events' side of fixture mode
 * (`EXPO_PUBLIC_DM_FIXTURES=1`): events with RSVPs, the gallery, documents in
 * folders, sub-groups, emojis and a searchable member list. First in the
 * chain in src/dm/fixtures.ts, so it answers what it knows and hands the rest
 * on (the group document and posts are src/post/fixtures.ts').
 *
 * The reader is "Jakob" (id 1), ADMIN of Fælleshaven, as there.
 */

const eid = <E extends string>(n: number) => n as EntityId<E>;
const av = (seed: string) => {
  const u = STORE_SHOTS ? "" : `https://i.pravatar.cc/128?u=${seed}`; // initials in the store screenshots
  return { small: u, medium: u, large: u };
};
const user = (id: number, name: string, isBot = false): UserSummary => ({ id: eid<"user">(id), name, avatar: av(name), isBot, nameVerified: false });
const ME = user(1, "Jakob Ørum");
const ANNA = user(2, "Anna Holm");
const JONAS = user(3, "Jonas Friis");
const MAJA = user(4, "Maja Lund");
const PETER = user(5, "Peter Vang");
const KAREN = user(6, "Karen Dahl");
const LARS = user(7, "Lars Brandt");
const SOFIE = user(8, "Sofie Kjær");
const BOT = user(90, "Havebotten", true);

const HAVE: GroupSummary = { id: eid<"group">(71), slug: "faelleshaven", name: "Fælleshaven" };
const CYKEL: GroupSummary = { id: eid<"group">(72), slug: "cykelvaerkstedet", name: "Cykelværkstedet" };
const NABO: GroupSummary = { id: eid<"group">(70), slug: "groenne-gaardlaug", name: "Grønne Gårdlaug" };
const LAST: GroupSummary = { id: eid<"group">(73), slug: "lastcykellauget", name: "Lastcykellauget" };
/** Events the fixture reader may not see, by id, and the groups each names. */
const HIDDEN_EVENTS: Record<number, GroupSummary[]> = { 590: [LAST], 591: [LAST, HAVE] };

const now = Date.now();
const ago = (min: number) => new Date(now - min * 60_000).toISOString();
const inDays = (days: number, hour: number) => {
  const d = new Date(now + days * 86_400_000);
  d.setHours(hour, 0, 0, 0);
  return d.toISOString();
};

const ok = (data: unknown, extra: object = {}): ApiResponse => ({ status: 200, body: { data, meta: {}, ...extra } });
const noContent: ApiResponse = { status: 204, body: null };
const notFound: ApiResponse = { status: 404, body: { title: "Ikke fundet" } };

/** The group document (post fixtures), with this file's emoji-policy changes over it. */
const policy = new Map<number, Partial<Group>>();
function groupDoc(ref: string): Group | null {
  const res = handlePostRequest({ method: "GET", path: `/groups/${ref}` });
  if (!res || res.status !== 200) return null;
  const g = (res.body as { data: Group }).data;
  return { ...g, ...policy.get(g.id) };
}

// --- events -----------------------------------------------------------------------
const text = (s: string): Block => ({ type: "paragraph", content: [{ type: "text", text: s }] });
const can = { edit: false, delete: false, manageEditors: false, rsvp: true, rsvpGoing: true, comment: true, commentWithAttachment: true, readDiscussion: true, requestAttendance: false, manageAttendance: false, removeAttendees: false };

function event(id: number, e: Partial<EventDoc> & Pick<EventDoc, "title" | "startsAt" | "groups">): EventDoc {
  return {
    id: eid<"event">(id),
    description: null,
    descriptionHtml: null,
    descriptionBlocks: null,
    faq: [],
    location: null,
    locationUrl: null,
    point: null,
    address: null,
    mapPoint: null,
    distanceKm: null,
    endsAt: null,
    isPrivate: false,
    isPubliclyVisible: false,
    isPublic: false,
    openSignup: false,
    inviteOnly: false,
    series: null,
    groupless: false,
    listed: false,
    viewerRemoved: false,
    requestQuestion: null,
    myAttendanceRequest: null,
    pendingRequestCount: null,
    signupGroup: null,
    capacity: null,
    coverUploadId: null,
    coverUrl: null,
    coverSquareUrl: null,
    coverSquareUrl2x: null,
    createdAt: ago(60 * 24 * 7),
    createdBy: ANNA,
    editors: [],
    hostGroup: null,
    muted: false,
    // A groupless event's (OSO-1643) is never told.
    discussionGroupId: e.groups[0]?.id ?? null,
    rsvpSummary: { goingCount: 0, interestedCount: 0, notGoingCount: 0 },
    myRsvp: null,
    goingAvatars: [],
    commentCount: 0,
    postCount: 0,
    can,
    ...e,
  };
}

/** Who has answered each event: the counts are derived from these, so an RSVP moves them. */
const answers = new Map<number, Map<number, { user: UserSummary; status: RsvpStatus }>>();
/** Who a groupless event's organizers removed (OSO-1643), by event, then person. */
const removals = new Map<number, Map<number, { user: UserSummary; removedAt: string }>>();
const PEOPLE = [ANNA, JONAS, MAJA, PETER, KAREN, LARS, SOFIE];
/** The requests to attend an invite-only event, for its editors (OSO-1269). */
const attendanceRequests = new Map<number, AttendanceRequest[]>();
/** Who is asking (OSO-1340): a stranger unless said otherwise. */
const asker = (over: Partial<AttendanceRequest> = {}) => ({
  mitIdVerifiedAt: null,
  thetaVerifiedAt: null,
  memberSince: ago(60 * 24 * 400),
  sharedGroups: null,
  can: { message: false },
  ...over,
});
let events: EventDoc[] | null = null;

/* OSO-2357: where the events are, for Begivenheder's Sted. */
/** The reader's groups (src/post/fixtures.ts' memberships): Mine is theirs. */
const MY_GROUPS: number[] = [HAVE.id, CYKEL.id];
/** Fælleshaven's pin, standing in for its events that have none of their own. */
const GROUP_PINS = new Map<number, { lat: number; lng: number }>([[HAVE.id, { lat: 55.69, lng: 12.55 }]]);
const PROFILE_ORIGIN = { point: { lat: 55.697, lng: 12.545 }, label: "2200 København N", approximate: true };
const PLACES = [
  { label: "Aarhus C", point: { lat: 56.1572, lng: 10.2107 } },
  { label: "Aarhus N", point: { lat: 56.19, lng: 10.19 } },
  { label: "København N", point: { lat: 55.697, lng: 12.545 } },
  { label: "Nørrebrogade, 2200 København N", point: { lat: 55.692, lng: 12.548 } },
  { label: "Odense C", point: { lat: 55.3959, lng: 10.3883 } },
];

/** The event's own pin, else its first host group's; and how far that is from `from`, one decimal. */
function withPlace(e: EventDoc, from: { lat: number; lng: number } | null): EventDoc {
  const own = e.point ? { lat: e.point.lat, lng: e.point.lng, source: "event" as const, groupId: null, groupName: null } : null;
  const host = e.groups.find((g) => GROUP_PINS.has(g.id));
  const mapPoint = own ?? (host ? { ...GROUP_PINS.get(host.id)!, source: "group" as const, groupId: host.id, groupName: host.name } : null);
  return { ...e, mapPoint, distanceKm: from && mapPoint ? Math.round(km(from, mapPoint) * 10) / 10 : null };
}

function km(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const rad = Math.PI / 180;
  const h = Math.sin(((b.lat - a.lat) * rad) / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(((b.lng - a.lng) * rad) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}

function allEvents(): EventDoc[] {
  if (events) return events;
  // 501 is the post fixtures' own event (its discussion lives there): read, then owned here.
  const base = (handlePostRequest({ method: "GET", path: "/events/501" })!.body as { data: EventDoc }).data;
  events = [
    { ...base },
    event(502, {
      title: "Fællesspisning i gården",
      groups: [HAVE],
      startsAt: inDays(10, 18),
      endsAt: inDays(10, 21),
      location: "Gården, Jagtvej 12",
      capacity: 6,
      coverUrl: "https://picsum.photos/seed/faellesspisning/1200/600",
      createdBy: ME,
      description: "Vi laver mad sammen og spiser i gården. Tag en ret med!",
      descriptionBlocks: [
        text("Vi laver mad sammen og spiser i gården."),
        { type: "paragraph", content: [{ type: "strong", content: [{ type: "text", text: "Tag en ret med" }] }, { type: "text", text: " – vi sørger for drikkevarer." }] },
      ],
      commentCount: 4,
      postCount: 2,
      can: { ...can, edit: true, delete: true, manageEditors: true },
      // OSO-1228: "Arrangeret af" the creator and a co-editor.
      editors: [PETER],
    }),
    event(503, {
      title: "Cykelreparation for begyndere",
      groups: [CYKEL],
      startsAt: inDays(5, 17),
      endsAt: inDays(5, 19),
      location: "Værkstedet, Rantzausgade 40",
      point: { lat: 55.6889, lng: 12.544 },
      createdBy: PETER,
      description: "Lær at lappe et dæk og skifte bremseklodser.",
    }),
    event(505, {
      title: "Klimamøde på Nørrebro",
      groups: [NABO],
      startsAt: inDays(14, 19),
      location: "Nørrebrohallen",
      locationUrl: "https://www.openstreetmap.org/search?query=N%C3%B8rrebrohallen",
      point: { lat: 55.6935, lng: 12.5425 },
      address: "Nørrebrohallen, Ryesgade 58, 2200 København N",
      isPubliclyVisible: true,
      createdBy: LARS,
      can: { ...can, rsvp: false, rsvpGoing: false, comment: false },
    }),
    event(504, { title: "Høstfest", groups: [HAVE], startsAt: inDays(-20, 14), endsAt: inDays(-20, 18), location: "Haven", commentCount: 7, postCount: 3 }),
    // Public, shared by two groups the reader is not in: "Bliv medlem for at tilmelde dig" lets them pick either.
    event(506, { title: "Cykeltur til Amager", groups: [LAST, NABO], startsAt: inDays(14, 10), location: "Dronning Louises Bro", isPubliclyVisible: true, can: { ...can, rsvp: false, rsvpGoing: false, comment: false, commentWithAttachment: false } }),
    // Invite-only, and the reader is not on the list (spec 2026-10-30): "Anmod om at deltage".
    event(507, { title: "Generalforsamling", groups: [HAVE], startsAt: inDays(21, 19), location: "Fælleshuset", inviteOnly: true, can: { ...can, rsvp: false, rsvpGoing: false, requestAttendance: true } }),
    // Invite-only and the reader's own (OSO-1269): three requests waiting, one
    // declined, and five seats, so approving all three is refused (409).
    event(508, {
      title: "Planteskolens høstmiddag",
      groups: [HAVE],
      startsAt: inDays(12, 18),
      location: "Drivhuset",
      inviteOnly: true,
      capacity: 5,
      createdBy: ME,
      can: { ...can, edit: true, delete: true, manageEditors: true, manageAttendance: true },
    }),
    // Invite-only and the reader's to edit (OSO-1268): the edit form manages its list.
    event(509, {
      title: "Bestyrelsesmøde",
      groups: [HAVE],
      startsAt: inDays(8, 19),
      endsAt: inDays(8, 21),
      location: "Fælleshuset",
      inviteOnly: true,
      isPrivate: true,
      pendingRequestCount: 2,
      createdBy: ME,
      can: { ...can, edit: true, delete: true, manageEditors: true, manageAttendance: true },
    }),
    // OSO-1643: the reader's own event in no group, shown on Theta, with its discussion
    // (src/post/fixtures.ts) and one person removed (Fjern fra begivenheden, Fortryd).
    event(GROUPLESS_EVENT_ID, {
      title: "Loppemarked i gården",
      groups: [],
      groupless: true,
      listed: true,
      isPublic: true,
      openSignup: true,
      isPubliclyVisible: true,
      startsAt: inDays(9, 10),
      endsAt: inDays(9, 15),
      location: "Gården, Jagtvej 12",
      createdBy: ME,
      description: "Ryd op i skabene og sælg det videre. Alle kan komme, du behøver ikke være med i en gruppe.",
      postCount: 2,
      can: { ...can, edit: true, delete: true, manageEditors: true, removeAttendees: true },
    }),
    // OSO-2357: two public events in Aarhus, for Sted around Aarhus C.
    event(512, { title: "Brætspilsaften på Dokk1", groups: [NABO], startsAt: inDays(3, 19), location: "Dokk1, Hack Kampmanns Plads 2", point: { lat: 56.1535, lng: 10.2141 }, isPubliclyVisible: true }),
    event(513, { title: "Juleløb rundt om søen", groups: [LAST], startsAt: inDays(4, 10), location: "Brabrand Sø", point: { lat: 56.1513, lng: 10.1108 }, isPubliclyVisible: true }),
    // A friend's party, by its link only, and the reader removed from it: the calm line, no
    // answer, no discussion. Not in any list (D3): opened by its address, /begivenheder/511.
    event(511, {
      title: "Sofies fødselsdag",
      groups: [],
      groupless: true,
      isPublic: true,
      openSignup: true,
      isPubliclyVisible: true,
      startsAt: inDays(6, 19),
      location: "Hos Sofie",
      createdBy: SOFIE,
      viewerRemoved: true,
      can: { ...can, rsvp: false, rsvpGoing: false, comment: false, commentWithAttachment: false, readDiscussion: false },
    }),
  ];
  removals.set(GROUPLESS_EVENT_ID, new Map([[LARS.id, { user: LARS, removedAt: ago(60 * 20) }]]));
  attendanceRequests.set(508, [
    { user: MAJA, status: "pending", note: "Jeg har hjulpet med drivhuset hele sommeren og vil gerne være med.", responseMessage: null, createdAt: ago(60 * 26), decidedAt: null, ...asker({ mitIdVerifiedAt: ago(60 * 24 * 90), sharedGroups: { groups: [HAVE, CYKEL], total: 3 }, can: { message: true } }) },
    { user: PETER, status: "pending", note: null, responseMessage: null, createdAt: ago(60 * 5), decidedAt: null, ...asker() },
    { user: KAREN, status: "pending", note: "Må jeg tage min søster med?", responseMessage: null, createdAt: ago(40), decidedAt: null, ...asker({ sharedGroups: { groups: [HAVE], total: 1 }, can: { message: true } }) },
    { user: LARS, status: "declined", note: null, responseMessage: "Desværre er der kun plads til dem, der har passet bedene.", createdAt: ago(60 * 50), decidedAt: ago(60 * 30), ...asker() },
  ]);
  const seed: [number, UserSummary[], UserSummary[], RsvpStatus | null][] = [
    [508, [ANNA, JONAS], [], "going"],
    [501, [ANNA, JONAS, MAJA, PETER, KAREN], [LARS, SOFIE], "going"],
    [502, [ANNA, JONAS, MAJA, PETER, KAREN, SOFIE], [LARS], null],
    [503, [PETER, KAREN], [], "interested"],
    [505, [LARS], [ANNA, MAJA], null],
    [504, [ANNA, JONAS, MAJA, KAREN], [PETER], "going"],
    [GROUPLESS_EVENT_ID, [MAJA, KAREN, SOFIE], [PETER], "going"],
    [511, [ANNA, JONAS], [], null],
  ];
  for (const [id, going, interested, mine] of seed) {
    const m = new Map<number, { user: UserSummary; status: RsvpStatus }>();
    going.forEach((u) => m.set(u.id, { user: u, status: "going" }));
    interested.forEach((u) => m.set(u.id, { user: u, status: "interested" }));
    if (mine) m.set(ME.id, { user: ME, status: mine });
    answers.set(id, m);
  }
  events.forEach(recount);
  return events;
}

/** A group named in a write, as the event carries it. */
function groupsOf(ids: number[]): GroupSummary[] {
  return ids.map((id) => [HAVE, CYKEL, NABO, LAST].find((g) => g.id === id) ?? { id: eid<"group">(id), slug: `gruppe-${id}`, name: `Gruppe ${id}` });
}

/** What a create or a PATCH body says, as the event document has it; absent keys are left alone. */
function eventFields(b: Record<string, unknown>): Partial<EventDoc> {
  const out: Record<string, unknown> = {};
  for (const k of ["title", "location", "locationUrl", "startsAt", "endsAt", "capacity", "isPublic", "isPrivate", "openSignup", "inviteOnly", "listed"]) if (k in b) out[k] = b[k];
  if ("description" in b) {
    out.description = b.description;
    out.descriptionBlocks = b.description ? String(b.description).split(/\n{2,}/).map(text) : null;
  }
  if ("faq" in b) out.faq = (b.faq as { question: string; answer: string }[]).map((f) => ({ ...f, answerHtml: null, answerBlocks: null }));
  if ("isPrivate" in b) out.isPubliclyVisible = !b.isPrivate;
  if ("signupGroupId" in b) out.signupGroup = b.signupGroupId ? { ...groupsOf([b.signupGroupId as number])[0], joinsAsRequest: true } : null;
  if ("hostGroupId" in b) out.hostGroup = b.hostGroupId ? { ...groupsOf([b.hostGroupId as number])[0], avatarUrl: null } : null;
  return out as Partial<EventDoc>;
}

/** Invite-only lists (spec 2026-10-30), per event; 509's has three. */
const invitees = new Map<number, { email: string; status: "attending" | "declined" | "not_responded" }[]>([
  [509, [{ email: "anna@example.dk", status: "attending" }, { email: "jonas@example.dk", status: "declined" }, { email: "maja@example.dk", status: "not_responded" }]],
]);
function inviteeList(id: number) {
  const rows = invitees.get(id) ?? [];
  const count = (s: string) => rows.filter((r) => r.status === s).length;
  return { invitees: rows, counts: { total: rows.length, attending: count("attending"), declined: count("declined"), notResponded: count("not_responded") } };
}

function recount(e: EventDoc) {
  const rows = [...(answers.get(e.id)?.values() ?? [])];
  const going = rows.filter((r) => r.status === "going");
  e.rsvpSummary = { goingCount: going.length, interestedCount: rows.filter((r) => r.status === "interested").length, notGoingCount: rows.filter((r) => r.status === "not_going").length };
  e.myRsvp = answers.get(e.id)?.get(ME.id)?.status ?? null;
  e.goingAvatars = going.map((r) => r.user).slice(0, 12);
  if (e.can.manageAttendance) e.pendingRequestCount = (attendanceRequests.get(e.id) ?? []).filter((r) => r.status === "pending").length;
  if (e.can.rsvp) e.can = { ...e.can, rsvpGoing: !e.capacity || going.length < e.capacity || e.myRsvp === "going" };
}

// --- the gallery ------------------------------------------------------------------
function gallery(ref: string): GroupAttachment[] {
  const res = handlePostRequest({ method: "GET", path: `/groups/${ref}/posts` });
  if (!res || res.status !== 200) return [];
  const rows = (res.body as { data: CardPost[] }).data;
  return rows
    .filter((p) => p.publishedAt)
    .flatMap((p) =>
      p.attachments.map((a) => ({
        ...a,
        // A ready video has a playable url on the wire; the post fixtures' carries only HLS.
        url: a.url ?? a.hlsUrl,
        postId: p.id,
        postTitle: null,
        createdAt: p.createdAt,
        author: p.author,
      })),
    )
    .filter((a) => a.kind === "image" || a.kind === "video");
}

// --- documents --------------------------------------------------------------------
const FOLDERS: DocumentFolder[] = [
  { id: eid<"documentFolder">(61), name: "Referater", documentCount: 0 },
  { id: eid<"documentFolder">(62), name: "Vejledninger", documentCount: 0 },
];
let docSeq = 800;
const documents: ThetaDocument[] = [];
function addDocument(title: string, ext: string, size: number, by: UserSummary | null, folder: DocumentFolder | null, minAgo: number, canDelete = true) {
  const id = docSeq++;
  documents.unshift({
    id: eid<"document">(id),
    title,
    uploadId: eid<"upload">(9000 + id),
    filename: `${title.toLowerCase().replace(/[^a-z0-9æøå]+/g, "-")}.${ext}`,
    extension: ext,
    filesize: size,
    // A real signed file URL is ours; the fixture points at a public sample PDF.
    url: "https://www.w3.org/WAI/ER/tests/xhtml/testfiles/resources/pdf/dummy.pdf",
    uploadedBy: by,
    folder: folder ? { id: folder.id, name: folder.name } : null,
    createdAt: ago(minAgo),
    can: { delete: canDelete },
  });
}
addDocument("Referat, generalforsamling 2026", "pdf", 245_000, ANNA, FOLDERS[0], 60 * 24 * 40);
addDocument("Referat, bestyrelsesmøde august", "docx", 38_000, KAREN, FOLDERS[0], 60 * 24 * 20);
addDocument("Sådan passer du kompostbunken", "pdf", 1_200_000, JONAS, FOLDERS[1], 60 * 24 * 60);
addDocument("Vandingsplan efterår", "ods", 18_000, MAJA, null, 60 * 24 * 3);
addDocument("Budget 2027", "odt", 52_000, ME, null, 60 * 5);
const inFolder = (d: ThetaDocument, folderId: string | undefined) =>
  folderId === undefined ? true : folderId === "" ? d.folder === null : String(d.folder?.id) === folderId;

// --- emojis ------------------------------------------------------------------------
const emojis: CustomEmoji[] = [
  { shortcode: "tomat", url: "https://em-content.zobj.net/source/apple/391/tomato_1f345.png", by: ANNA },
  { shortcode: "spade", url: "https://em-content.zobj.net/source/apple/391/shovel_1fa8f.png", by: JONAS },
  { shortcode: "gulerod", url: "https://em-content.zobj.net/source/apple/391/carrot_1f955.png", by: ME },
].map((e, i) => ({ id: eid<"customEmoji">(i + 1), shortcode: e.shortcode, url: e.url, uploadId: eid<"upload">(700 + i), createdBy: e.by, createdAt: ago(60 * 24 * (10 - i)), can: { delete: true } }));
const STANDARD = new Set(["smile", "heart", "thumbsup", "tada"]);

// --- members ----------------------------------------------------------------------
function member(u: UserSummary, g: GroupSummary, role: Membership["role"], inheritedFrom: GroupSummary | null = null): Membership {
  const isInherited = inheritedFrom != null;
  return {
    id: isInherited ? null : eid<"membership">(u.id * 100 + g.id),
    groupId: g.id,
    user: u,
    role,
    status: "active",
    isInherited,
    inheritedFrom,
    joinedAt: ago(60 * 24 * 90),
    createdAt: ago(60 * 24 * 90),
    applicationAnswers: null,
    banReason: null,
    bannedUntil: null,
    suspendedUntil: null,
    suspensionReason: null,
    notifyOnFlags: false,
    isFavourite: false,
    viaEvent: null,
    joinedVia: null,
    can: {
      approve: false,
      reject: false,
      ban: false,
      suspend: false,
      liftSuspension: false,
      expel: false,
      changeRole: false,
      readApplicationAnswers: false,
    },
  };
}
function memberList(g: Group): Membership[] {
  const mine = g.viewerMembership?.status === "active" ? [member(ME, g, g.viewerMembership.role)] : [];
  // A sub-group lists its parent's admin too (`includeInherited`): the affiliation chip.
  // D6: named by the nearest ancestor they run, as the server's `inheritedFrom` does.
  const from = g.ancestors.length > 0 ? g.ancestors[g.ancestors.length - 1] : null;
  const inherited = from ? [member(LARS, g, "admin", { id: from.id, slug: from.slug, name: from.name })] : [];
  return [
    ...inherited,
    ...mine,
    member(ANNA, g, g.id === HAVE.id ? "moderator" : "admin"),
    ...[JONAS, MAJA, PETER, KAREN, SOFIE].map((u) => member(u, g, "member")),
  ];
}

// --- the handler ------------------------------------------------------------------
export function handleTabRequest({ method, path, query, body }: ApiRequest): ApiResponse | null {
  const b = (body ?? {}) as Record<string, unknown>;
  let m: RegExpMatchArray | null;

  // Events.
  if (method === "GET" && path === "/events") {
    const past = query?.past === "true";
    const from = query?.from ? Date.parse(String(query.from)) : null;
    const to = query?.to ? Date.parse(String(query.to)) : null;
    // OSO-2357: around a point, or the profile area's centre (2200 København N here).
    const origin = query?.lat != null ? { point: { lat: Number(query.lat), lng: Number(query.lng) }, label: null, approximate: false } : query?.near === "profile" ? PROFILE_ORIGIN : null;
    const within = Number(query?.within ?? 10);
    const answered = (e: EventDoc) => e.myRsvp === "going" || e.myRsvp === "interested" || e.createdBy?.id === ME.id;
    const others = allEvents()
      .map((e) => withPlace(e, origin?.point ?? null))
      .filter((e) => (query?.group ? e.groups.some((g) => g.slug === query.group || String(g.id) === query.group) : true))
      // A window when given (OSO-2357's time chips), else coming or begun.
      .filter((e) => {
        const at = new Date(e.startsAt).getTime();
        return from !== null || to !== null ? (from === null || at >= from) && (to === null || at < to) : (at < now) === past;
      })
      // `?attending=me`: answered going or interested, or made by the reader.
      .filter((e) => query?.attending !== "me" || answered(e))
      // `?whose=mine` (OSO-2357): the reader's groups' events, and the ones they answered or made.
      .filter((e) => query?.whose !== "mine" || e.groups.some((g) => MY_GROUPS.includes(g.id)) || answered(e))
      // OSO-1643 (D3): a groupless event is listed when shown on Theta, or to its organizers and who answered.
      .filter((e) => !e.groupless || e.listed || answered(e));
    const unplaced = others.filter((e) => !e.mapPoint);
    const rows = (query?.placed === "false" ? unplaced : origin ? others.filter((e) => e.distanceKm !== null && e.distanceKm <= within) : others).sort((x, y) =>
      query?.sort === "nearest" ? x.distanceKm! - y.distanceKm! || x.startsAt.localeCompare(y.startsAt) : past ? y.startsAt.localeCompare(x.startsAt) : x.startsAt.localeCompare(y.startsAt),
    );
    return ok(rows, { page: {}, meta: origin || query?.near === "profile" ? { origin, unplacedCount: unplaced.length } : {} });
  }
  if (method === "GET" && path === "/places/search") {
    const q = String(query?.q ?? "").trim().toLowerCase();
    return ok(q.length < 2 ? [] : PLACES.filter((p) => p.label.toLowerCase().includes(q)));
  }
  // OSO-1268: the native form's writes, so a made or edited event shows on its page and in the lists.
  if (method === "POST" && path === "/events") {
    const made = event(600 + allEvents().length, {
      ...eventFields(b),
      title: String(b.title),
      startsAt: String(b.startsAt),
      groups: groupsOf((b.groupIds as number[] | undefined) ?? []),
      createdBy: ME,
      can: { ...can, edit: true, delete: true, manageEditors: true, manageAttendance: !!b.inviteOnly, removeAttendees: !!b.groupless },
      // OSO-1643: in no group, it is public with open sign-up by itself.
      ...(b.groupless ? { groupless: true, listed: !!b.listed, isPublic: true, openSignup: true, isPubliclyVisible: true } : {}),
    });
    allEvents().push(made);
    return { status: 201, body: { data: made, meta: {} } };
  }
  if (method === "PATCH" && (m = path.match(/^\/events\/(\d+)$/))) {
    const e = allEvents().find((x) => x.id === +m![1]);
    if (!e) return notFound;
    Object.assign(e, eventFields(b), b.groupIds ? { groups: groupsOf(b.groupIds as number[]) } : {});
    return ok(e);
  }
  if ((m = path.match(/^\/events\/(\d+)\/invitees$/))) {
    const id = +m[1];
    if (method === "PUT") {
      const before = new Set((invitees.get(id) ?? []).map((i) => i.email));
      const emails = b.emails as string[];
      invitees.set(id, emails.map((email) => invitees.get(id)?.find((i) => i.email === email) ?? { email, status: "not_responded" as const }));
      return ok({ ...inviteeList(id), added: emails.filter((x) => !before.has(x)).length, removed: [...before].filter((x) => !emails.includes(x)).length, autoApproved: 0 });
    }
    return ok(inviteeList(id));
  }
  if ((m = path.match(/^\/events\/(\d+)\/editors\/(\d+)$/))) {
    const e = allEvents().find((x) => x.id === +m![1]);
    if (!e) return notFound;
    const who = [ANNA, JONAS, MAJA, PETER, KAREN, LARS, SOFIE].find((u) => u.id === +m![2]);
    // A groupless event's co-organizer must be going or interested (OSO-1643): the form shows this message.
    const answer = answers.get(e.id)?.get(+m[2])?.status;
    if (method === "PUT" && e.groupless && answer !== "going" && answer !== "interested") {
      const message = "En medarrangør skal have svaret, at de deltager eller er interesserede.";
      return { status: 422, body: { error: { code: "validationFailed", message, fields: [{ path: "userId", code: "validationFailed", message }] } } };
    }
    e.editors = method === "PUT" && who ? [...e.editors.filter((u) => u.id !== who.id), who] : e.editors.filter((u) => u.id !== +m![2]);
    return noContent;
  }
  // 590/591: events the reader may not see (404), with one and with two groups to name.
  if (method === "GET" && (m = path.match(/^\/events\/(\d+)\/host-groups$/))) {
    const hosts = HIDDEN_EVENTS[+m[1]];
    return hosts ? ok(hosts) : notFound;
  }
  if ((m = path.match(/^\/events\/(\d+)$/))) {
    const e = allEvents().find((x) => x.id === +m![1]);
    if (!e) return notFound;
    if (method === "DELETE") {
      events = allEvents().filter((x) => x !== e);
      return noContent;
    }
    return method === "GET" ? ok(e) : null;
  }
  // OSO-1228: the reader's mute, shown back on the event.
  if ((m = path.match(/^\/events\/(\d+)\/mute$/))) {
    const e = allEvents().find((x) => x.id === +m![1]);
    if (!e) return notFound;
    e.muted = method === "PUT";
    return noContent;
  }
  if (method === "GET" && (m = path.match(/^\/events\/(\d+)\/rsvps$/))) {
    const rows: Rsvp[] = [...(answers.get(+m[1])?.values() ?? [])].filter((r) => r.status === query?.status).map((r) => ({ ...r, createdAt: ago(60) }));
    return ok(rows, { page: {} });
  }
  // The editors' requests (OSO-1269): pending or declined, and decided in one call.
  if (method === "GET" && (m = path.match(/^\/events\/(\d+)\/attendance-requests$/))) {
    const rows = (attendanceRequests.get(+m[1]) ?? []).filter((r) => r.status === query?.status);
    return ok(rows, { page: {} });
  }
  if (method === "POST" && (m = path.match(/^\/events\/(\d+)\/attendance-requests\/decisions$/))) {
    const e = allEvents().find((x) => x.id === +m![1]);
    if (!e) return notFound;
    const ids = (b.userIds as number[]) ?? [];
    const list = attendanceRequests.get(e.id) ?? [];
    attendanceRequests.set(e.id, list);
    const mine = answers.get(e.id) ?? new Map();
    answers.set(e.id, mine);
    if (b.decision === "approve") {
      // All or nothing against the seats, as the server.
      if (e.capacity && e.rsvpSummary.goingCount + ids.length > e.capacity) {
        return { status: 409, body: { error: { code: "eventAtCapacity", message: "Der er ikke pladser nok." } } };
      }
      for (const id of ids) {
        const at = list.findIndex((r) => r.user.id === id);
        if (at < 0) continue;
        mine.set(id, { user: list[at].user, status: "going" });
        list.splice(at, 1);
      }
      recount(e);
      return ok({ approved: ids.length, declined: 0, rsvpSummary: e.rsvpSummary, pendingRequestCount: e.pendingRequestCount ?? 0 });
    }
    const message = typeof b.message === "string" ? b.message : null;
    for (const id of ids) {
      const row = list.find((r) => r.user.id === id);
      const attendee = mine.get(id);
      if (row) Object.assign(row, { status: "declined", responseMessage: message, decidedAt: ago(0) });
      // Removing an attendee is declining them.
      else if (attendee) list.push({ user: attendee.user, status: "declined", note: null, responseMessage: message, createdAt: ago(0), decidedAt: ago(0), ...asker() });
      mine.delete(id);
    }
    recount(e);
    return ok({ approved: 0, declined: ids.length, rsvpSummary: e.rsvpSummary, pendingRequestCount: e.pendingRequestCount ?? 0 });
  }
  // Invite-only (spec 2026-10-30): the reader's request, pending until a web editor decides.
  if ((m = path.match(/^\/events\/(\d+)\/attendance-request$/))) {
    const e = allEvents().find((x) => x.id === +m![1]);
    if (!e) return notFound;
    if (method === "PUT") {
      const note = typeof b.note === "string" ? b.note : null;
      e.myAttendanceRequest = { status: "pending", note, responseMessage: null, createdAt: e.myAttendanceRequest?.createdAt ?? ago(0), decidedAt: null };
    } else if (method === "DELETE" && e.myAttendanceRequest?.status === "pending") e.myAttendanceRequest = null;
    e.can = { ...e.can, requestAttendance: e.myAttendanceRequest === null };
    return ok({ myAttendanceRequest: e.myAttendanceRequest, rsvpSummary: e.rsvpSummary, myRsvp: e.myRsvp });
  }
  // OSO-1643 (D8): a groupless event's organizers remove a person, undo it, and list who.
  if ((m = path.match(/^\/events\/(\d+)\/removals(?:\/(\d+))?$/))) {
    const e = allEvents().find((x) => x.id === +m![1]);
    if (!e) return notFound;
    if (!e.can.removeAttendees) return { status: 403, body: { error: { code: "cannotRemoveAttendees", message: "Kun arrangørerne kan fjerne folk fra begivenheden." } } };
    const list = removals.get(e.id) ?? new Map<number, { user: UserSummary; removedAt: string }>();
    removals.set(e.id, list);
    if (!m[2]) return method === "GET" ? ok([...list.values()].reverse()) : null;
    const who = PEOPLE.find((u) => u.id === +m![2]);
    if (method === "PUT" && who) {
      list.set(who.id, { user: who, removedAt: ago(0) });
      // Their answer and any co-organizer grant go with them.
      answers.get(e.id)?.delete(who.id);
      e.editors = e.editors.filter((u) => u.id !== who.id);
      recount(e);
    } else if (method === "DELETE") list.delete(+m[2]);
    return noContent;
  }
  // OSO-1643 (D10): whom a groupless event's discussion can @-mention; a group event's is a 404.
  if (method === "GET" && (m = path.match(/^\/events\/(\d+)\/mention-candidates$/))) {
    const e = allEvents().find((x) => x.id === +m![1]);
    if (!e?.groupless || !e.can.readDiscussion) return notFound;
    const answered = [...(answers.get(e.id)?.values() ?? [])].filter((r) => r.status !== "not_going").map((r) => r.user);
    const people = [...(e.createdBy ? [e.createdBy] : []), ...e.editors, ...answered].filter((u, i, all) => u.id !== ME.id && all.findIndex((x) => x.id === u.id) === i);
    return ok(people.sort((x, y) => (x.name ?? "").localeCompare(y.name ?? "", "da")));
  }
  if ((m = path.match(/^\/events\/(\d+)\/rsvp$/))) {
    const e = allEvents().find((x) => x.id === +m![1]);
    if (!e) return notFound;
    // A person the organizers removed answers nothing (OSO-1643, D8).
    if (e.viewerRemoved) return { status: 403, body: { error: { code: "forbidden", message: "Arrangøren har fjernet dig fra begivenheden." } } };
    const status = b.status as RsvpStatus | undefined;
    if (method === "PUT" && status === "going" && !e.can.rsvpGoing) return { status: 409, body: { error: { code: "eventAtCapacity", message: "Begivenheden er fuldt booket." } } };
    const mine = answers.get(e.id) ?? new Map();
    answers.set(e.id, mine);
    if (method === "DELETE") mine.delete(ME.id);
    else if (status) mine.set(ME.id, { user: ME, status });
    recount(e);
    return ok({ rsvpSummary: e.rsvpSummary, myRsvp: e.myRsvp });
  }

  // The group's emoji policy (PATCH answers the document, GET shows the change).
  if ((m = path.match(/^\/groups\/([^/]+)$/))) {
    const g = groupDoc(m[1]);
    if (!g) return null;
    if (method === "PATCH" && Object.keys(b).every((k) => k.startsWith("customEmojis"))) {
      policy.set(g.id, { ...policy.get(g.id), ...b });
      return ok(groupDoc(m[1]));
    }
    return method === "GET" && policy.has(g.id) ? ok(g) : null;
  }

  // Sub-groups: `?parent=` on the groups collection.
  if (method === "GET" && path === "/groups" && query?.parent) {
    const parent = groupDoc(String(query.parent));
    const q = String(query.q ?? "").toLowerCase();
    const rows = parent?.id === NABO.id ? [HAVE, CYKEL, LAST].map((s) => groupDoc(s.slug)!).filter((g) => g.name.toLowerCase().includes(q)) : [];
    return ok(rows, { page: {} });
  }

  // Medlemmer's spot for the group's bot (`bots=only`): the list beside it is people only (drizzle/0104).
  if (method === "GET" && query?.bots === "only" && (m = path.match(/^\/groups\/([^/]+)\/members$/))) {
    const g = groupDoc(m[1]);
    if (!g) return notFound;
    return ok([member(BOT, g, "member")], { page: {} });
  }
  // Medlemmer (the tab's own read: `includeInherited`, no role — the facepile and Om ask differently).
  if (method === "GET" && query?.includeInherited === "true" && !query.role && (m = path.match(/^\/groups\/([^/]+)\/members$/))) {
    const g = groupDoc(m[1]);
    if (!g) return notFound;
    const q = String(query.q ?? "").toLowerCase();
    return ok(memberList(g).filter((x) => (x.user.name ?? "").toLowerCase().includes(q)), { page: {} });
  }

  if (method === "GET" && (m = path.match(/^\/groups\/([^/]+)\/attachments$/))) return ok(gallery(m[1]), { page: {} });

  // Documents (Fælleshaven's shelf; every other group's is empty).
  if ((m = path.match(/^\/groups\/([^/]+)\/documents\/folders$/)) && method === "GET") {
    const g = groupDoc(m[1]);
    return ok(g?.id === HAVE.id ? FOLDERS.map((f) => ({ ...f, documentCount: documents.filter((d) => d.folder?.id === f.id).length })) : []);
  }
  if ((m = path.match(/^\/groups\/([^/]+)\/documents$/))) {
    const g = groupDoc(m[1]);
    if (!g) return notFound;
    if (method === "POST") {
      const folder = FOLDERS.find((f) => f.id === b.folderId) ?? null;
      const title = String(b.title ?? "Dokument");
      addDocument(title.replace(/\.[^.]+$/, ""), title.split(".").pop() ?? "pdf", 64_000, ME, folder, 0);
      return { status: 201, body: { data: documents[0], meta: {} } };
    }
    if (g.id !== HAVE.id) return ok([], { page: {} });
    const q = String(query?.q ?? "").toLowerCase();
    const folderId = query?.folderId === undefined || query.folderId === null ? undefined : String(query.folderId);
    return ok(
      documents.filter((d) => inFolder(d, folderId) && d.title.toLowerCase().includes(q)),
      { page: {} },
    );
  }
  if ((m = path.match(/^\/documents\/(\d+)$/))) {
    const d = documents.find((x) => x.id === +m![1]);
    if (!d) return notFound;
    if (method === "DELETE") {
      documents.splice(documents.indexOf(d), 1);
      return noContent;
    }
    return ok({ ...d, group: HAVE });
  }

  // Emojis, by slug (the DM fixtures answer the pickers' numeric-id read).
  if ((m = path.match(/^\/groups\/([^/]+)\/emojis$/)) && !/^\d+$/.test(m[1])) {
    const g = groupDoc(m[1]);
    if (!g) return notFound;
    if (method === "POST") {
      const created: CustomEmoji = {
        id: eid<"customEmoji">(emojis.length + 100),
        shortcode: String(b.shortcode),
        url: "https://em-content.zobj.net/source/apple/391/seedling_1f331.png",
        uploadId: eid<"upload">(Number(b.uploadId)),
        createdBy: ME,
        createdAt: new Date().toISOString(),
        can: { delete: true },
      };
      emojis.push(created);
      return { status: 201, body: { data: created, meta: {} } };
    }
    return ok(g.id === HAVE.id ? emojis : [], { page: {} });
  }
  if ((m = path.match(/^\/groups\/([^/]+)\/emojis\/([^/]+)$/))) {
    const code = decodeURIComponent(m[2]);
    if (method === "DELETE") {
      const i = emojis.findIndex((e) => e.shortcode === code);
      if (i >= 0) emojis.splice(i, 1);
      return noContent;
    }
    const conflict = STANDARD.has(code) ? "standard" : emojis.some((e) => e.shortcode === code) ? "group" : null;
    return ok({ shortcode: code, available: !conflict, conflict });
  }
  return null;
}
