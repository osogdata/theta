"use client";

import { patchThreadPosts } from "./useConversation";
import {
  useInfiniteQuery,
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import { isThetaError, paginate, type components, type Page } from "@theta/api-client";
import { thetaApi, dataOf, pageOf, unwrapV1, MAX_PAGE_LIMIT } from "@/lib/api/theta";
import { retryUnlessRefused } from "./queryRetry";
import { knownInLists } from "./knownInLists";
import { MY_GROUPS_KEY } from "./useMyGroups";
import type { Distance } from "../begivenhederUrl";

/**
 * EVENTS, ON /api/v1 — spec §2.8
 *
 * `lib/api/events.ts` is gone, and with it SIX read functions that were one
 * collection wearing four hats: `getEvents`, `getPublicEvents`,
 * `getGroupEvents`, `getMonthEvents`, `getPublicMonthEvents` and `getAttendees`
 * are `GET /events` with `?group=`, `?from=`, `?to=`, `?past=` — plus
 * `/events/{id}/rsvps`, which is what `/attendees` is called now.
 *
 * `?year=&month=` is gone in favour of an ISO WINDOW, so the calendar asks for
 * exactly the month it draws and a week view costs nothing. `?past=` still
 * walks backwards in time and composes with the window rather than overriding
 * it.
 *
 * THREE THINGS THE CONTRACT NOW DECIDES THAT THE SCREEN USED TO GUESS:
 *  - `can.edit` / `can.delete` / `can.rsvp` / `can.comment`, from the
 *    predicates the routes enforce. `is_creator` is gone (D11) because
 *    recomputing "may I edit this" from "did I make it" was already wrong for
 *    a group admin.
 *  - CAPACITY. A `going` RSVP on a full event is `409 eventAtCapacity`; the
 *    legacy route let it through and the number went past the cap.
 *  - RSVPing REQUIRES AN ACTIVE MEMBERSHIP of a hosting group. Seeing an event
 *    is no longer the same as being able to answer it.
 *
 * The `"remove"` pseudo-status is deleted from the vocabulary: taking an RSVP
 * back is `DELETE /events/{id}/rsvp`, which answers 200 with the new counts
 * even when there was nothing to remove.
 */

type Schemas = components["schemas"];

export type ThetaEvent = Schemas["Event"];
type Rsvp = Schemas["Rsvp"];
type RsvpState = Schemas["RsvpState"];
export type RsvpStatus = Schemas["SetRsvpBodyInput"]["status"];
export type EventPostCard = Schemas["EventPostCard"];
export type CreateEventInput = Schemas["CreateEventBodyInput"];
export type UpdateEventInput = Schemas["UpdateEventBodyInput"];

/** Where to look (OSO-2357): a point, or the viewer's profile area, which the server resolves. */
export type EventPlaceQuery = { lat: number; lng: number } | { near: "profile" };

/** Where the server measured from, and how many events it left out for having no place. */
export type EventOrigin = NonNullable<Schemas["ResponseMeta"]["origin"]>;

interface EventFilters {
  /** A group id or slug (D8) — a group the viewer may not read is a 404. */
  group?: string | number | undefined;
  /** ISO instant, inclusive. */
  from?: string | undefined;
  /** ISO instant, exclusive. */
  to?: string | undefined;
  /** Walk backwards in time. Composes with the window; it does not override it. */
  past?: boolean | undefined;
  /** Only events the viewer answered "going" or "interested" to — the side menu's list. */
  attending?: boolean | undefined;
  /** Mine (OSO-2357): my groups' events and the ones I answered, organise, made or am invited to. */
  mine?: boolean | undefined;
  /** Only events within `within` km of here (their own pin, else their host group's). */
  place?: EventPlaceQuery | null | undefined;
  within?: Distance | undefined;
  /** Nearest first; needs `place`. */
  nearest?: boolean | undefined;
  /** Only the events with no place at all (the list's "Vis dem"). Never with `place`. */
  unplaced?: boolean | undefined;
  limit?: number | undefined;
}

function placeKey(place: EventPlaceQuery | null | undefined): string {
  if (!place) return "";
  return "near" in place ? "profile" : `${place.lat},${place.lng}`;
}

function eventsKey(filters: EventFilters): string[] {
  const finding = filters.mine || filters.place || filters.nearest || filters.unplaced;
  return [
    "v1",
    "events",
    filters.group === undefined ? "" : String(filters.group),
    filters.from ?? "",
    filters.to ?? "",
    String(filters.past ?? false),
    // Appended only when set, so every existing key stays what it was.
    ...(filters.attending ? ["attending"] : []),
    ...(finding
      ? [
          "find",
          filters.mine ? "mine" : "",
          placeKey(filters.place),
          filters.place ? String(filters.within ?? "") : "",
          filters.nearest ? "nearest" : "",
          filters.unplaced ? "unplaced" : "",
        ]
      : []),
  ];
}

/** `GET /events`' query for these filters. */
function eventsQuery(filters: EventFilters, cursor: string | null) {
  const place = filters.place;
  return {
    ...(filters.group !== undefined ? { group: String(filters.group) } : {}),
    ...(filters.from ? { from: filters.from } : {}),
    ...(filters.to ? { to: filters.to } : {}),
    ...(filters.past ? { past: "true" as const } : {}),
    ...(filters.attending ? { attending: "me" as const } : {}),
    ...(filters.mine ? { whose: "mine" as const } : {}),
    ...(place ? ("near" in place ? { near: "profile" as const } : { lat: place.lat, lng: place.lng }) : {}),
    ...(place && filters.within ? { within: String(filters.within) as `${Distance}` } : {}),
    ...(place && filters.nearest ? { sort: "nearest" as const } : {}),
    ...(!place && filters.unplaced ? { placed: "false" as const } : {}),
    ...(filters.limit ? { limit: filters.limit } : {}),
    ...(cursor ? { cursor } : {}),
  };
}

/**
 * A page of events, with what a place search adds in `meta`: where it was
 * measured from (`null` when `near=profile` found no usable area, and the
 * page is then the unplaced search it fell back to), and how many events it
 * left out for having no place — a count the server stops at 100, with
 * `unplacedMore` when there were more.
 */
export type EventsPage = Page<ThetaEvent> & {
  origin: EventOrigin | null;
  unplacedCount: number | null;
  unplacedMore: boolean;
};

function eventsPageOf(result: Parameters<typeof unwrapV1>[0]): EventsPage {
  const envelope = unwrapV1<ThetaEvent[] | null>(result);
  const meta = envelope.meta as Schemas["ResponseMeta"];
  return {
    items: envelope.data ?? [],
    nextCursor: envelope.page?.nextCursor ?? null,
    prevCursor: envelope.page?.prevCursor ?? null,
    hasMore: envelope.page?.hasMore ?? false,
    origin: meta.origin ?? null,
    unplacedCount: meta.unplacedCount ?? null,
    unplacedMore: meta.unplacedMore ?? false,
  };
}

export function useV1Events(
  filters: EventFilters = {},
  /** `keepPrevious`: a new filter keeps the last answer on screen while it loads (Begivenheder, OSO-2360). */
  options: { enabled?: boolean; keepPrevious?: boolean } = {},
) {
  return useInfiniteQuery({
    queryKey: eventsKey(filters),
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) =>
      thetaApi.http.GET("/events", { params: { query: eventsQuery(filters, pageParam) } }).then(eventsPageOf),
    getNextPageParam: (last: EventsPage) => (last.hasMore ? last.nextCursor : undefined),
    ...(options.keepPrevious ? { placeholderData: keepPreviousData } : {}),
    enabled: options.enabled ?? true,
    retry: retryUnlessRefused,
  });
}

export function flatEvents(data: { pages: Page<ThetaEvent>[] } | undefined): ThetaEvent[] {
  return data?.pages.flatMap((page) => page.items) ?? [];
}

/**
 * A MONTH, WHOLE — the calendar cannot render half a window
 *
 * The calendar asked `useV1Events({...monthWindow, limit: 100})` and never
 * called `fetchNextPage`, so a busy month drew only its first page: days late
 * in the month came out EMPTY and the grid looked entirely correct while being
 * wrong. `MAX_LIMIT` is 100 (http/cursor.ts) so the limit cannot simply be
 * raised — and a partially-loaded calendar is not a short list, it is a false
 * one, which is why this walks the cursors instead of offering a "load more"
 * the way a list does.
 *
 * `paginate` keeps the cursor inside itself, so a filter change cannot feed a
 * cursor minted under another window back to the server (`400 cursorMismatch`,
 * §1.3). Mine and a place (OSO-2357) narrow the month as they narrow the list.
 */
export function useV1EventWindow(
  window: EventFilters & { from: string; to: string },
  options: { enabled?: boolean } = {},
) {
  return useQuery({
    queryKey: [...eventsKey(window), "all"],
    queryFn: async () => {
      const events: ThetaEvent[] = [];
      for await (const event of paginate<ThetaEvent>((cursor) =>
        thetaApi.http
          .GET("/events", { params: { query: eventsQuery({ ...window, limit: MAX_PAGE_LIMIT }, cursor) } })
          .then(pageOf<ThetaEvent>),
      )) {
        events.push(event);
      }
      return events;
    },
    enabled: options.enabled ?? true,
    retry: retryUnlessRefused,
  });
}

/** The most dots `GET /events/map` sends; past it, `meta.capped` (OSO-2360). */
export const EVENT_MAP_CAP = 2000;

export type EventMapPin = components["schemas"]["EventMapPin"];

/**
 * THE MAP (OSO-2360): every event in the time window that has a place, as a
 * light dot, in one request (`GET /events/map`). Only the time applies: the
 * map is all of them, and the reader pans to a place. A series is one dot
 * (`laterCount` its other dates). A new window keeps the old dots drawn while
 * it loads.
 */
export function useV1EventMap(window: { from?: string; to?: string; past?: boolean }, options: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: ["v1", "events", "map", window.from ?? null, window.to ?? null, !!window.past],
    queryFn: async () => {
      const envelope = unwrapV1<EventMapPin[]>(
        await thetaApi.http.GET("/events/map", {
          params: {
            query: {
              ...(window.from ? { from: window.from } : {}),
              ...(window.to ? { to: window.to } : {}),
              ...(window.past ? { past: "true" as const } : {}),
            },
          },
        }),
      );
      const meta = envelope.meta as { capped?: boolean };
      return { pins: envelope.data ?? [], capped: !!meta.capped };
    },
    placeholderData: keepPreviousData,
    enabled: options.enabled ?? true,
    retry: retryUnlessRefused,
  });
}

/**
 * One event.
 *
 * A soft-deleted event is a 404 and not a 410 (E7), byte-identical to one that
 * never existed — and so is an event this viewer may not see. The screen
 * renders both as "findes ikke".
 */
export function useV1Event(
  id: number,
  /** `live: false` reads the event once: a link's card in a chat (OSO-1612), as `useFeedItem`'s. */
  { live = true }: { live?: boolean } = {},
) {
  // AN EVENT FROM A LIST READ BEFORE — Begivenheder, a group's tab, the side
  // menu's — starts from that row, the same document (2026-10-23): the page
  // is there at once, and read again behind it as the list was read.
  const queryClient = useQueryClient();
  // Looked up when the query is made, not on every render.
  const known = () => knownInLists<ThetaEvent>(queryClient, ["v1", "events"], (e) => e.id === id);
  return useQuery({
    queryKey: ["v1", "event", id],
    queryFn: () =>
      thetaApi.http.GET("/events/{id}", { params: { path: { id } } }).then(dataOf<ThetaEvent>),
    enabled: id > 0,
    retry: retryUnlessRefused,
    initialData: () => known()?.item,
    initialDataUpdatedAt: () => known()?.updatedAt,
    ...(live ? {} : { refetchOnWindowFocus: false, staleTime: Infinity }),
  });
}

/**
 * WHICH GROUPS HOST AN EVENT THIS VIEWER MAY NOT SEE — asked only once
 * `useV1Event` has answered 404, so the page a non-member lands on from a
 * private event's link can name the group and offer to join it. Group id and
 * name only; never a secret group the viewer is not in. A 404 here means the
 * event really is gone (or hidden behind secret groups only): "findes ikke".
 */
export function useV1EventHostGroups(id: number, enabled: boolean) {
  return useQuery({
    queryKey: ["v1", "event", id, "host-groups"],
    queryFn: () =>
      thetaApi.http
        .GET("/events/{id}/host-groups", { params: { path: { id } } })
        .then(dataOf<components["schemas"]["GroupSummary"][]>),
    enabled: enabled && id > 0,
    retry: retryUnlessRefused,
  });
}

/**
 * Who answered, oldest first. `/attendees` renamed; the offset pager and its
 * `meta.total` are gone (E10). Signed-in only since OSO-695 — the caller
 * gates `enabled` on `useSignedIn()`, because the 401 a signed-out ask would
 * get is already known.
 */
export function useV1EventRsvps(
  id: number,
  status?: RsvpStatus,
  options: { enabled?: boolean } = {},
) {
  return useInfiniteQuery({
    queryKey: ["v1", "event-rsvps", id, status ?? ""],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) =>
      thetaApi.http
        .GET("/events/{id}/rsvps", {
          params: {
            path: { id },
            query: {
              ...(status ? { status } : {}),
              ...(pageParam ? { cursor: pageParam } : {}),
            },
          },
        })
        .then(pageOf<Rsvp>),
    getNextPageParam: (last: Page<Rsvp>) => (last.hasMore ? last.nextCursor : undefined),
    enabled: id > 0 && (options.enabled ?? true),
    retry: retryUnlessRefused,
  });
}

/**
 * ONE POST OF THE DISCUSSION, for its own page (`/begivenheder/{id}/opslag/
 * {postId}`) — the same card the discussion serves for it, or a 404 when this
 * viewer may not see it there. Keyed UNDER the discussion's key, so whatever
 * refreshes the discussion (`["v1", "event-posts", id]`) refreshes this too.
 */
/** Every event discussion and event post page — what an edit or hide of an event post re-reads. */
export const eventPostsPrefix = ["v1", "event-posts"] as const;

export function useV1EventPost(eventId: number, postId: number) {
  return useQuery({
    queryKey: [...eventPostsPrefix, eventId, "post", postId],
    queryFn: () =>
      thetaApi.http
        .GET("/events/{id}/posts/{postId}", { params: { path: { id: eventId, postId } } })
        .then(dataOf<EventPostCard>),
    enabled: eventId > 0 && postId > 0,
    retry: retryUnlessRefused,
    // Every visit reads afresh: the page's new-to-you highlight is frozen
    // from this read, never from a copy cached on an earlier visit (OSO-633).
    refetchOnMount: "always",
  });
}

/**
 * The event's discussion. `/comments` renamed to `/posts`, and each row is the
 * SAME card the group feed serves — `topicId` is gone entirely rather than
 * shipped as a hard-coded `null` (E8), because there are no topics.
 *
 * Cursor-paged, oldest first; the legacy read returned the whole discussion
 * unpaged.
 */
export function useV1EventPosts(id: number, options: { enabled?: boolean } = {}) {
  return useInfiniteQuery({
    queryKey: [...eventPostsPrefix, id],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) =>
      thetaApi.http
        .GET("/events/{id}/posts", {
          params: { path: { id }, query: pageParam ? { cursor: pageParam } : {} },
        })
        .then(pageOf<EventPostCard>),
    getNextPageParam: (last: Page<EventPostCard>) => (last.hasMore ? last.nextCursor : undefined),
    // Not asked when `can.readDiscussion` says the answer is a 404 (OSO-785).
    enabled: id > 0 && (options.enabled ?? true),
    retry: retryUnlessRefused,
  });
}

function invalidateEvents(queryClient: QueryClient, id?: number) {
  void queryClient.invalidateQueries({ queryKey: ["v1", "events"] });
  if (id !== undefined) {
    void queryClient.invalidateQueries({ queryKey: ["v1", "event", id] });
  }
}

export function useCreateEvent() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateEventInput) =>
      thetaApi.http.POST("/events", { body }).then(dataOf<ThetaEvent>),
    onSuccess: (event) => invalidateEvents(queryClient, event.id),
  });
}

/** OSO-1283: an edit or cancel of a date in a series, for it alone or for it and every later date. */
export type SeriesScope = "one" | "following";

/** PUT became PATCH (§1.7): an absent key is untouched, an explicit `null` clears. `scope` is OSO-1283's. */
export function useUpdateEvent(id: number) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ scope, ...body }: UpdateEventInput & { scope?: SeriesScope }) =>
      thetaApi.http
        .PATCH("/events/{id}", { params: { path: { id }, query: scope ? { scope } : {} }, body })
        .then(dataOf<ThetaEvent>),
    onSuccess: () => invalidateEvents(queryClient, id),
  });
}

export function useDeleteEvent() {
  const queryClient = useQueryClient();
  return useMutation({
    // A number, or the date of a series with OSO-1283's scope.
    mutationFn: (vars: number | { id: number; scope: SeriesScope }) => {
      const { id, scope } = typeof vars === "number" ? { id: vars, scope: undefined } : vars;
      return thetaApi.http
        .DELETE("/events/{id}", { params: { path: { id }, query: scope ? { scope } : {} } })
        .then(dataOf<null>);
    },
    onSuccess: (_data, vars) => invalidateEvents(queryClient, typeof vars === "number" ? vars : vars.id),
  });
}

/**
 * Set, swap or withdraw the viewer's RSVP.
 *
 * The response is the COMPLETE, AUTHORITATIVE summary — splice it into the
 * event already in the cache instead of recomputing the transition, which is
 * what the old hook did by hand and got wrong the moment capacity started
 * being enforced (a refused `going` used to leave the optimistic count up).
 * `null` withdraws.
 *
 * `joinGroup` (OSO-785) also joins the event's sign-up group, or asks to. An
 * answer can change more than the counts for somebody who is not a member —
 * whether they read the discussion, and their standing in that group — so the
 * event is re-read as well as spliced, and the side menu's groups with a join.
 */
/**
 * THE ANSWER, ON EVERY FEED CARD OF THE EVENT (OSO-1209). An event has a card
 * in each of its groups' feeds and one on the home feed — different posts —
 * plus the post page; each carries its own copy of the event in
 * `post.event`. The authoritative `{rsvpSummary, myRsvp}` is written into all
 * of them, found by shape (an object whose `event.id` is this event) the way
 * `usePostReaction` splices reactions, so no query key is spelled here and an
 * answer given on the event page reaches the cards too. `undefined` from the
 * updater leaves a query that holds no card alone (see `applyReactionToCaches`
 * for why that matters).
 */
export function applyRsvpToCards(queryClient: QueryClient, eventId: number, state: RsvpState): void {
  const splice = (node: unknown): unknown => {
    if (Array.isArray(node)) {
      let changed = false;
      const next = node.map((item) => {
        const updated = splice(item);
        if (updated !== item) changed = true;
        return updated;
      });
      return changed ? next : node;
    }
    if (node === null || typeof node !== "object") return node;
    const record = node as Record<string, unknown>;
    const event = record.event as { id?: unknown } | undefined;
    if (event && typeof event === "object" && event.id === eventId && "myRsvp" in event) {
      return { ...record, event: { ...event, rsvpSummary: state.rsvpSummary, myRsvp: state.myRsvp } };
    }
    let changed = false;
    const next: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(record)) {
      const updated = splice(value);
      if (updated !== value) changed = true;
      next[key] = updated;
    }
    return changed ? next : node;
  };
  queryClient.setQueriesData({ queryKey: ["v1"] }, (data: unknown) => {
    const next = splice(data);
    return next === data ? undefined : next;
  });
  // A chat's card of the event lives in the thread's tiles, not only its cache (OSO-1612).
  patchThreadPosts(queryClient, (post) =>
    post.event?.id === eventId
      ? { ...post, event: { ...post.event, rsvpSummary: state.rsvpSummary, myRsvp: state.myRsvp } }
      : post,
  );
}

export function useV1Rsvp(id: number, options: { joinGroup?: boolean } = {}) {
  const queryClient = useQueryClient();
  const joinGroup = options.joinGroup === true;
  return useMutation({
    mutationFn: (status: RsvpStatus | null) =>
      status === null
        ? thetaApi.http
            .DELETE("/events/{id}/rsvp", { params: { path: { id } } })
            .then(dataOf<RsvpState>)
        : thetaApi.http
            .PUT("/events/{id}/rsvp", {
              params: { path: { id } },
              body: { status, ...(joinGroup ? { joinGroup: true } : {}) },
            })
            .then(dataOf<RsvpState>),
    onSuccess: (state) => {
      queryClient.setQueryData<ThetaEvent>(["v1", "event", id], (old) =>
        old ? { ...old, rsvpSummary: state.rsvpSummary, myRsvp: state.myRsvp } : old,
      );
      applyRsvpToCards(queryClient, id, state);
      void queryClient.invalidateQueries({ queryKey: ["v1", "events"] });
      void queryClient.invalidateQueries({ queryKey: ["v1", "event", id] });
      void queryClient.invalidateQueries({ queryKey: ["v1", "event-rsvps", id] });
      void queryClient.invalidateQueries({ queryKey: [...eventPostsPrefix, id] });
      if (joinGroup) void queryClient.invalidateQueries({ queryKey: MY_GROUPS_KEY });
    },
    /**
     * FULL MEANWHILE (`409 eventAtCapacity`): re-read the event and the feeds
     * that carry its card, so "Deltager" stops being offered (OSO-1209). Their
     * `?ifChanged=` tokens moved with the seat somebody else took.
     */
    onError: (err) => {
      // INVITE-ONLY and not on the list (`403 approvalRequired`): the event is
      // re-read, and with it `can.requestAttendance` — the page then offers
      // "Anmod om at deltage" in the button's place.
      if (isThetaError(err, "approvalRequired")) {
        void queryClient.invalidateQueries({ queryKey: ["v1", "event", id] });
        void queryClient.invalidateQueries({ queryKey: ["v1", "home-feed"] });
        void queryClient.invalidateQueries({ queryKey: ["v1", "group-posts"] });
        return;
      }
      if (!isThetaError(err, "eventAtCapacity")) return;
      void queryClient.invalidateQueries({ queryKey: ["v1", "event", id] });
      void queryClient.invalidateQueries({ queryKey: ["v1", "home-feed"] });
      void queryClient.invalidateQueries({ queryKey: ["v1", "group-posts"] });
    },
  });
}

/**
 * The anonymous sign-up form (OSO-785). ANSWERS NOTHING, and that is the
 * feature: the same empty `202` whether the address was new or had an account
 * — the mail says which. A `409` means the event filled up meanwhile, so the
 * event is re-read and the page shows it full.
 */
export function useEventSignup(id: number) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: {
      firstName: string;
      lastName: string;
      email: string;
      joinGroup: boolean;
      /** Invite-only: goes with the request the redeem makes for an unlisted address. */
      note?: string | null;
      /** "Jeg er fyldt 18 år", for somebody who may be new. */
      confirmedAdult?: true;
    }) =>
      thetaApi.http
        .POST("/events/{id}/signups", { params: { path: { id } }, body })
        .then(dataOf<null>),
    onError: () => void queryClient.invalidateQueries({ queryKey: ["v1", "event", id] }),
  });
}

/**
 * Post in an event's discussion: `PostComposer`'s event target (OSO-1227).
 * Requires `can.comment`; a file additionally requires
 * `can.commentWithAttachment`.
 */
export function createEventPost(id: number, body: Schemas["CreateEventPostBodyInput"]) {
  return thetaApi.http
    .POST("/events/{id}/posts", { params: { path: { id } }, body })
    .then(dataOf<EventPostCard>);
}

/** What a new event post changes: the discussion, and the event's own `postCount`. */
export function invalidateEventDiscussion(queryClient: QueryClient, id: number) {
  void queryClient.invalidateQueries({ queryKey: [...eventPostsPrefix, id] });
  void queryClient.invalidateQueries({ queryKey: ["v1", "event", id] });
}
