import type { EntityId } from "@theta/api-client";

import type { ApiRequest, ApiResponse } from "../dm/transport";
import type { UserSummary } from "../dm/types";
import type { Notification, NotificationId } from "./rows";
import { STORE_SHOTS } from "../config";

/**
 * The Notifikationer list in fixture mode (`EXPO_PUBLIC_DM_FIXTURES=1`, `pnpm
 * web`): one row for EVERY `NotificationType` the API names, plus a type this
 * build has never heard of (the open enum, OSO-728). Sentences and hrefs are
 * what backend/src/modules/notifications/render.ts writes for them;
 * scripts/check-notifications.cjs fails when the API grows a type this list
 * lacks. src/dm/fixtures.ts hands every request it does not know here.
 *
 * The top row (newest, unread) opens post 3000 — the first post in
 * src/post/fixtures.ts, Anna's in Fælleshaven — which the Maestro flow taps.
 */

const eid = <E extends string>(n: number) => n as EntityId<E>;
const av = (seed: string) => {
  const u = STORE_SHOTS ? "" : `https://i.pravatar.cc/128?u=${seed}`; // initials in the store screenshots
  return { small: u, medium: u, large: u };
};
const user = (id: number, name: string): UserSummary => ({ id: eid<"user">(id), name, avatar: av(name), isBot: false, nameVerified: false });
const ANNA = user(2, "Anna Holm");
const JONAS = user(3, "Jonas Friis");
const MAJA = user(4, "Maja Lund");
const PETER = user(5, "Peter Vang");
const KAREN = user(6, "Karen Dahl");

const HAVE = { id: eid<"group">(71), slug: "faelleshaven", name: "Fælleshaven" };
const CYKEL = { id: eid<"group">(72), slug: "cykelvaerkstedet", name: "Cykelværkstedet" };

const now = Date.now();
const ago = (min: number) => new Date(now - min * 60_000).toISOString();
let seq = 9000;

type Spec = {
  type: string;
  text: string;
  href: string;
  min: number;
  actor?: UserSummary | null;
  others?: UserSummary[];
  unread?: boolean;
  excerpt?: string;
  group?: typeof HAVE | null;
  postId?: number;
  /** The template's params beyond `actorName`: a decision's rule and removal. `{id}` in `href` is the row's own. */
  params?: Record<string, string | number | boolean>;
  /** A collapsed row: this many notifications behind it. */
  count?: number;
  /** A reaction row: what was reacted with, newest first (OSO-1590). */
  emojis?: string[];
};

function row(s: Spec): Notification {
  const id = seq++;
  const count = s.count ?? 1;
  const grouped = Array.from({ length: count }, (_, i) => eid<"notification">(i === 0 ? id : 90000 + id * 10 + i));
  return {
    id: eid<"notification">(id),
    // An open enum: a type the generated union does not list yet still arrives.
    notificationType: s.type as Notification["notificationType"],
    isRead: !s.unread,
    createdAt: ago(s.min),
    text: s.text,
    href: s.href.replace("{id}", String(id)),
    // The server's actorName is the whole "Ada, Bo og 2 andre"; the actor's own name is near enough for the preview.
    template: { key: s.type, params: { ...(s.actor?.name && s.text.includes(s.actor.name) ? { actorName: s.actor.name } : {}), ...s.params } },
    actor: s.actor ?? null,
    otherActors: s.others ?? [],
    uniqueActorCount: (s.actor ? 1 : 0) + (s.others?.length ?? 0),
    groupedIds: grouped,
    notificationCount: count,
    unreadCount: s.unread ? count : 0,
    excerpt: s.excerpt ?? null,
    group: s.group ?? null,
    groupCoverImageUrl: null,
    postId: s.postId ? eid<"post">(s.postId) : null,
    commentId: null,
    can: { markRead: true, delete: true },
    ...(s.emojis ? { reactionEmojis: s.emojis.map((emoji) => ({ emoji, url: null })) } : {}),
  };
}

const POST = "/grupper/faelleshaven/opslag/3000";

// Newest first, as the server orders them.
const all: Notification[] = [
  row({ type: "post_created", text: "Anna Holm skrev et nyt opslag i Fælleshaven", href: POST, min: 3, actor: ANNA, unread: true, group: HAVE, postId: 3000, excerpt: "Tak til alle, der kom forbi i går! 🌱" }),
  row({ type: "reaction", text: "Jonas Friis, Maja Lund og 2 andre reagerede på dit opslag", href: POST, min: 12, actor: JONAS, others: [MAJA, PETER], unread: true, count: 4, group: HAVE, postId: 3000, emojis: ["❤️", "🎉", "👍"] }),
  row({ type: "reply", text: "Maja Lund svarede på din kommentar", href: `${POST}#kommentar-5000`, min: 25, actor: MAJA, unread: true, group: HAVE, excerpt: "Jeg kan tage lørdag formiddag" }),
  row({ type: "group_mention", text: "Peter Vang nævnte dig", href: "/grupper/cykelvaerkstedet", min: 40, actor: PETER, group: CYKEL, excerpt: "@Jakob kan du låne os din pumpe?" }),
  row({ type: "co_comment", text: "Karen Dahl kommenterede også et opslag du har kommenteret på", href: POST, min: 55, actor: KAREN, group: HAVE }),
  row({ type: "group_comment", text: "Anna Holm og Jonas Friis kommenterede i Fælleshaven", href: POST, min: 70, actor: ANNA, others: [JONAS], count: 2, group: HAVE }),
  row({ type: "direct_message", text: "Anna Holm sendte dig en besked", href: "/beskeder/1", min: 90, actor: ANNA }),
  row({ type: "membership_request", text: "Karen Dahl anmoder om at deltage i Fælleshaven", href: "/grupper/faelleshaven/admin/anmodninger", min: 100, actor: KAREN, unread: true, group: HAVE }),
  // OSO-1643: a new post in a groupless event's discussion (the post fixtures' 510); no group to name.
  row({ type: "event_post", text: "Karen Dahl skrev et nyt opslag i «Loppemarked i gården»", href: "/begivenheder/510/opslag/3035", min: 60 * 25, actor: KAREN, excerpt: "Må man komme med kage og sælge kaffe?" }),
  row({ type: "event_mention", text: "Jonas Friis nævnte dig i «Arbejdsdag i haven»", href: "/begivenheder/501", min: 60 * 26, actor: JONAS }),
  row({ type: "event_created", text: "Maja Lund oprettede begivenheden «Arbejdsdag i haven»", href: "/begivenheder/501", min: 60 * 27, actor: MAJA }),
  row({ type: "event_reminder", text: "«Arbejdsdag i haven» starter om 1 time", href: "/begivenheder/501", min: 60 * 28 }),
  row({ type: "event_updated", text: "«Arbejdsdag i haven» er blevet opdateret", href: "/begivenheder/501", min: 60 * 30 }),
  row({ type: "event_cancelled", text: "«Cykeltur til Amager» er blevet aflyst", href: "/begivenheder/502", min: 60 * 32 }),
  row({ type: "event_rsvp", text: "Peter Vang deltager i «Arbejdsdag i haven»", href: "/begivenheder/501", min: 60 * 34, actor: PETER }),
  row({ type: "event_editor_added", text: "Maja Lund har gjort dig til redaktør af «Arbejdsdag i haven»", href: "/begivenheder/501", min: 60 * 35, actor: MAJA }),
  // OSO-2342: an organizer invited you by name; opens the event.
  row({ type: "event_invitation", text: "Maja Lund har inviteret dig til «Arbejdsdag i haven»", href: "/begivenheder/501", min: 60 * 35 + 5, actor: MAJA, unread: true }),
  // Invite-only events (spec 2026-10-30). A request opens the event: deciding is the web's (the requests tab).
  row({ type: "event_attendance_requested", text: "Karen Dahl og Jonas Friis anmoder om at deltage i «Arbejdsdag i haven»", href: "/begivenheder/501", min: 60 * 35 + 10, actor: KAREN, others: [JONAS], count: 2 }),
  // From "the organisers", never an editor by name: no actor.
  row({ type: "event_attendance_approved", text: "Din anmodning om at deltage i «Cykeltur til Amager» blev godkendt", href: "/begivenheder/502", min: 60 * 35 + 20 }),
  row({ type: "event_attendance_declined", text: "Din anmodning om at deltage i «Høstfest» blev afvist", href: "/begivenheder/503", min: 60 * 35 + 30 }),
  row({ type: "event_full", text: "«Arbejdsdag i haven» er nu fuldt booket", href: "/begivenheder/501", min: 60 * 36 }),
  row({ type: "membership_approved", text: "Du er blevet godkendt i Cykelværkstedet", href: "/grupper/cykelvaerkstedet", min: 60 * 40, group: CYKEL }),
  row({ type: "invite_received", text: "Karen Dahl har inviteret dig til Cykelværkstedet", href: "/invitationer/fixture-token", min: 60 * 44, actor: KAREN, group: CYKEL }),
  row({ type: "invite_accepted", text: "Peter Vang har accepteret din invitation", href: "/grupper/faelleshaven", min: 60 * 48, actor: PETER, group: HAVE }),
  row({ type: "invitee_joined", text: "Peter Vang kom på Theta via dit link", href: `/profil/${PETER.id}`, min: 60 * 49, actor: PETER }),
  // Kontakter (OSO-2339): a request opens the asker's profile, which answers it too; an acceptance the accepter's profile.
  row({ type: "contact_request", text: "Karen Dahl vil gerne være din kontakt", href: "/profil/6", min: 60 * 49 + 10, actor: KAREN, unread: true, params: { contactRequestId: 41 } }),
  // R17: several rolled into one row open Kontakter (the sheet) and carry no request id: no Accepter / Afvis on it.
  row({ type: "contact_request", text: "Anna, Maja og Peter vil gerne være din kontakt", href: "/kontakter", min: 60 * 49 + 15, actor: ANNA, others: [MAJA, PETER], count: 3 }),
  row({ type: "contact_accepted", text: "Jonas Friis har accepteret din kontaktanmodning", href: `/profil/${JONAS.id}`, min: 60 * 49 + 20, actor: JONAS }),
  // OSO-1495: to a parent group's admins, when a sub-group's invitation brought somebody in.
  row({ type: "joined_via_sub_group", text: "Jonas Friis kom ind i Fælleshaven via Køkkenhaven", href: "/grupper/faelleshaven/admin/medlemmer", min: 60 * 50, actor: JONAS, group: HAVE }),
  // drizzle/0193: once, to whoever's group chat seat the opt-in cleanup took. No actor: the group's face.
  row({ type: "group_chat_opt_in", text: "Chatten i Fælleshaven er nu frivillig. Deltag igen, når du vil", href: "/grupper/faelleshaven/chat", min: 60 * 51, group: HAVE }),
  row({ type: "content_flagged", text: "Anmeldt indhold i Fælleshaven", href: "/grupper/faelleshaven/admin/moderering", min: 60 * 52, group: HAVE }),
  row({ type: "pending_approval", text: "Nyt opslag venter på godkendelse i Fælleshaven", href: "/grupper/faelleshaven/admin/moderering", min: 60 * 56, group: HAVE }),
  row({ type: "dm_report", text: "Spam-anmeldelse i Fælleshaven", href: "/grupper/faelleshaven/admin/spam", min: 60 * 60, group: HAVE }),
  row({
    type: "post_rejected",
    text: "Dit opslag er skjult med henvisning til regel 2 (Ingen salg)",
    href: "/afgoerelser/{id}",
    min: 60 * 72,
    group: HAVE,
    postId: 3000,
    excerpt: "Sælger 3 sække kompost, 50 kr. stykket. Skriv til mig!",
    params: { isComment: false, removal: "hidden", rulePosition: 2, ruleTitle: "Ingen salg", reviewNote: "Brug Markedspladsen til salg." },
  }),
  row({ type: "membership_suspended", text: "Du er suspenderet fra at skrive i Fælleshaven indtil 24. oktober kl. 11.26. Begrundelse: Personangreb", href: "/grupper/faelleshaven", min: 60 * 74, group: HAVE }),
  row({ type: "membership_suspension_ended", text: "Du kan skrive i Cykelværkstedet igen", href: "/grupper/cykelvaerkstedet", min: 60 * 76, group: CYKEL }),
  // OSO-1527: Theta's team closed your report of a group. No actor, no verdict.
  row({ type: "group_report_resolved", text: "Thetas team har set på din anmeldelse af Cykelværkstedet", href: "/grupper/cykelvaerkstedet", min: 60 * 77, group: CYKEL }),
  // OSO-1595: Theta's team removed reported content. The author's opens the decision.
  row({
    type: "content_removed_by_theta",
    text: "Theta har skjult dit opslag i Cykelværkstedet. Årsag: Hadtale",
    href: "/afgoerelser/{id}",
    min: 60 * 78,
    group: CYKEL,
    excerpt: "En vits, der ikke var sjov",
    params: { isComment: false, removal: "hidden", category: "hate_speech", byTheta: true, reviewNote: "Racistisk indhold." },
  }),
  row({ type: "group_content_removed_by_theta", text: "Theta har skjult et opslag af Peter Vang i Cykelværkstedet. Årsag: Hadtale", href: "/grupper/cykelvaerkstedet", min: 60 * 79, group: CYKEL }),
  row({ type: "content_report_resolved", text: "Theta har fjernet det opslag, du anmeldte i Cykelværkstedet", href: "/grupper/cykelvaerkstedet", min: 60 * 79, group: CYKEL }),
  row({ type: "media_failed", text: "Videoen i dit opslag kunne ikke behandles", href: "/grupper/cykelvaerkstedet", min: 60 * 80, group: CYKEL }),
  row({ type: "app_notification", text: "Kalenderen: Din kalender er synkroniseret", href: "/notifikationer", min: 60 * 85 }),
  row({ type: "theta_message", text: "Theta: Der er nu en gruppe for administratorer på Theta", href: "/grupper/cykelvaerkstedet", min: 60 * 87 }),
  // OSO-2326: a new post on Nyheder fra Theta, from Theta (no actor, no group); it opens the post screen (src/post/fixtures.ts's 3037).
  row({ type: "theta_news", text: "Theta: Velkommen til Nyheder fra Theta", href: "/om/nyheder/3037", min: 60 * 88 }),
  // To Theta's staff, from Theta: only what kind of thing was reported. Opens the queue, a web page.
  row({ type: "staff_report", text: "Ny anmeldelse til Theta: et opslag", href: "/admin/reports", min: 60 * 89 }),
  row({ type: "unknown", text: "Ny notifikation", href: "/notifikationer", min: 60 * 90 }),
  // A type from a newer server than this build: the server's sentence is all it takes.
  row({ type: "poll_closed", text: "Afstemningen «Hvornår holder vi høstfest?» er lukket", href: POST, min: 60 * 100, actor: ANNA, group: HAVE }),
];

const PAGE = 25; // two pages hold every fixture (scripts/check-notifications.cjs reads two)
let version = 1;
const ok = (data: unknown, extra: object = {}): ApiResponse => ({ status: 200, body: { data, meta: { state: `n${version}`, pollAfterMs: 5000 }, ...extra } });

export function handleNotificationRequest({ method, path, query, body }: ApiRequest): ApiResponse | null {
  if (method === "GET" && path === "/notifications") {
    if (query?.ifChanged === `n${version}`) return { status: 200, body: { data: null, meta: { state: `n${version}`, unchanged: true, pollAfterMs: 5000 } } };
    const start = query?.cursor ? Number(query.cursor) : 0;
    // Ulæste (OSO-1280), as the server filters it.
    const list = query?.unreadOnly === "true" ? all.filter((n) => !n.isRead) : all;
    const items = list.slice(start, start + PAGE);
    const more = start + PAGE < list.length;
    return ok(items, { page: { nextCursor: more ? String(start + PAGE) : null, prevCursor: null, hasMore: more } });
  }
  const one = method === "GET" && path.match(/^\/notifications\/(\d+)$/);
  if (one) {
    const n = all.find((x) => x.groupedIds.includes(Number(one[1]) as NotificationId));
    return n ? ok(n) : { status: 404, body: { title: "Ikke fundet" } };
  }
  const read = path === "/notifications/read";
  if (method === "POST" && (read || path === "/notifications/unread")) {
    const b = (body ?? {}) as { ids?: NotificationId[]; all?: boolean };
    version++;
    if (b.all) {
      for (const n of all) Object.assign(n, { isRead: true, unreadCount: 0 });
      return ok({ results: [], okCount: 0, failedCount: 0 });
    }
    const results = (b.ids ?? []).map((id) => {
      const n = all.find((x) => x.groupedIds.includes(id));
      if (!n) return { id, status: "not_found" };
      if (n.isRead === read) return { id, status: read ? "already_read" : "already_unread" };
      const unreadCount = Math.min(Math.max(n.unreadCount + (read ? -1 : 1), 0), n.notificationCount);
      Object.assign(n, { unreadCount, isRead: unreadCount === 0 });
      return { id, status: "marked" };
    });
    return ok({ results, okCount: results.filter((r) => r.status === "marked").length, failedCount: 0 });
  }
  if (method === "POST" && path === "/notifications/delete") {
    const ids = ((body ?? {}) as { ids?: NotificationId[] }).ids ?? [];
    version++;
    // A collapsed row goes whole, so every one of its ids is "deleted" — not just the first.
    const gone = new Set<NotificationId>();
    for (const id of ids) {
      const i = all.findIndex((x) => x.groupedIds.includes(id));
      if (i >= 0) for (const g of all.splice(i, 1)[0].groupedIds) gone.add(g);
    }
    const results = ids.map((id) => ({ id, status: gone.has(id) ? "deleted" : "not_found" }));
    return ok({ results, okCount: results.filter((r) => r.status === "deleted").length, failedCount: 0 });
  }
  return null;
}
