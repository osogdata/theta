import type { FastifyInstance, FastifyRequest } from "fastify";
import { refuseOutsideVouchScope, refuseVouchedOnly } from "../../modules/organisations/vouch-scope.ts";
import { z } from "zod";
import { contentRepo, eventsRepo, groupsRepo } from "../../data/index.ts";
import type { DataContext } from "../../data/context.ts";
import type { SeriesRepeat } from "../../lib/series-repeat.ts";
import {
  cursorFingerprint,
  decodeCursor,
  limitOf,
  pageInfo,
  paginationFields,
} from "../../http/cursor.ts";
import {
  AUTHENTICATED,
  defineRoute,
  VIEWER_SCOPED,
} from "../../http/define-route.ts";
import { ok, okPage } from "../../http/envelope.ts";
import {
  once,
  requestFingerprint,
  requireIdempotencyKey,
} from "../../http/idempotency.ts";
import { Problem, type ProblemField } from "../../http/problems.ts";
import { assembleCards } from "../../modules/content/assemble.ts";
import {
  composePost,
  pictureDescriptions,
  moderationVerdict,
  rejectBodyPolls,
} from "../../modules/content/write.ts";
import { splitAttachments } from "../../modules/content/legacy.ts";
import { parseGroupRef } from "../../modules/groups/ref.ts";
import { contentReadAllows } from "../../modules/groups/access.ts";
import { scopeAdmits } from "../../modules/uploads/scope.ts";
import { canSeeAttendees, eventCapabilities } from "../../modules/events/capabilities.ts";
import { settleRequestsWhenOpened } from "../../modules/events/attendance.ts";
import { requireCan, settleHost } from "../../modules/events/organizers.ts";
import {
  assembleEvents,
  eventSubject,
  serializeRsvp,
} from "../../modules/events/serialize.ts";
import { renderEventDescription } from "../../modules/events/description.ts";
import { renderEventFaq } from "../../modules/events/faq.ts";
import { areaCentre, areasAt, roundPoint, type Point } from "../../modules/places/areas.ts";
import { areaIsNarrow, areaLabel, labelAt } from "../../modules/places/area-label.ts";
import { syncAnnouncements } from "../../modules/events/announcement.ts";
import { localDay, MAX_SERIES_DAYS, seriesOffsets, shiftDays } from "../../modules/events/series.ts";
import { extractMentionUserIds } from "../../lib/markdown.ts";
import { eventPostCard } from "../../modules/events/post-container.ts";
import { eventPostViewer } from "../../modules/events/viewer.ts";
import { answerEvent } from "../../modules/events/rsvp.ts";
import { refuseReviewAccount } from "../../modules/users/review-account.ts";
import {
  notifyEventCancelled,
  notifyEventCards,
  notifyEventCreated,
  notifyEventMentions,
  notifyGrouplessEventPost,
  notifyEventUpdated,
  notifyModerationVerdict,
  withdrawEventRsvp,
} from "../../modules/notifications/producers.ts";
import {
  CreateEventBodySchema,
  CreateEventPostBodySchema,
  EventMapPinSchema,
  EventPostCardSchema,
  EventSchema,
  instantField,
  READ_ONLY_EVENT_FIELDS,
  RSVP_STATUSES,
  RsvpSchema,
  RsvpStateSchema,
  SeriesScopeQuery,
  SetRsvpBodySchema,
  UpdateEventBodySchema,
} from "../../schemas/events.ts";
import { GroupSummarySchema } from "../../schemas/groups.ts";
import { t } from "../../lib/i18n.ts";
import eventMessages from "../../messages/events.ts";
import sharedMessages from "../../messages/shared.ts";
import groupMessages from "../../messages/groups.ts";
import { suspendedProblem } from "../../modules/groups/suspension.ts";

/**
 * EVENTS AND RSVPs — spec §2.8 #66-#76
 *
 * TEN OPERATIONS ON FIVE PATHS, and the first of them is four legacy endpoints
 * (settles SQ 14/E6): `GET /theta/events`, `/theta/events/public`,
 * `/theta/groups/:id/events` and the `?year=&month=` calendar mode are one
 * `GET /events` with `?group=`, `?from=`, `?to=` and `?past=`.
 *
 * THE VISIBILITY RULE IS `eventVisible`, AND IT IS THE ONLY THING HOLDING.
 * An event hangs off one or more groups through `event_groups`: a non-private
 * event is visible to anyone who can see any of its groups, a private one needs
 * an ACTIVE membership in at least one, and a PUBLIC one (OSO-785) opens by its
 * address to anybody — while LISTS, the discussion and the attendee sheet keep
 * to `eventListed`. It is applied in `src/data/events.ts` and
 * nowhere else — and, unlike every other domain, the RLS policy underneath is
 * WIDER than the predicate: `events_all` carries `OR app_is_staff()`, which
 * `app_can_see_group_content` and `app_can_see_post` deliberately do not
 * (ruling 3, no ambient superuser). So a read of `events` that forgot the
 * predicate would serve a secret group's event to a platform admin and pass
 * every test that did not use a staff principal. `test/api-v1-events.test.ts`
 * uses one.
 *
 * Four questions this domain settled, all four divergences from `/theta`:
 *
 *  1. CAPACITY IS ENFORCED (§2.8 #73). `409 eventAtCapacity` exists in the
 *     closed vocabulary for exactly this and nothing else could raise it. The
 *     invariant a capability advertises needs a CONSTRAINT and not a
 *     read-then-insert, so the count and the upsert happen behind a row lock
 *     on the event — see `lockEventForRsvp`. `notifyEventFull` keeps its
 *     `=== capacity` EQUALITY, and the long comment there says why: the
 *     producer is shared with the legacy `/theta` RSVP route, which does NOT
 *     enforce capacity, so a `>=` there fans a "fully booked" notification out
 *     again on every RSVP past the cap.
 *  2. RSVPing REQUIRES MEMBERSHIP (§2.8 #73's `member`). The legacy rule was
 *     "being able to SEE the event is being able to RSVP to it". The predicate
 *     that implements the new one — `isMemberOfAnyEventGroup` — had ZERO
 *     callers in the tree; it is now `eventViewerFactsFor().isMember`, read
 *     once per page, and it is what both `can.rsvp` and the 403 come from.
 *     OSO-785's open sign-up is the one exception: `can.rsvp` again.
 *  3. A COVER IMAGE MUST BE OWNED (quirk E12, and the comment that contradicted
 *     the code for the life of the port). See `resolveCover` at the bottom.
 *  4. COMMENTING REQUIRES MEMBERSHIP OF THE DISCUSSION GROUP — one group, one
 *     predicate, and the write files the post under the id that predicate was
 *     computed from. Attaching a FILE to that comment asks a SECOND question,
 *     because a post's attachments are found by its group and not by its
 *     container, so on a private event in a public group they would outrun the
 *     event. Both live in `eventViewerFactsFor`, and both are re-checked as a
 *     POST-CONDITION on `PATCH /events/{id}`, which can reach the same state
 *     without writing anything.
 *
 * NOT POLLABLE. §1.10 fixes the pollable reads at nine and events are not on
 * that list; the frontend does not poll them today either. The discussion does
 * not get `?ifChanged=` to feel live — that would be a tenth pollable read the
 * spec does not have.
 */

const EventIdParams = z.object({ id: z.coerce.number().int().positive() });
const EventPostParams = z.object({
  id: z.coerce.number().int().positive(),
  postId: z.coerce.number().int().positive(),
});

/** A coordinate inside the box `PointSchema` holds; "" is absent, as on `GET /groups/near`. */
function coordinate(min: number, max: number) {
  const outside = { error: () => t(eventMessages).placeOutsideDenmark };
  return z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.coerce.number().min(min, outside).max(max, outside).optional(),
  );
}

/** OSO-2357: km around a place when `within` is not given. */
const DEFAULT_WITHIN_KM = 10;

/**
 * `?past=` AND `?from=/?to=` COMPOSE. THEY DO NOT OVERRIDE EACH OTHER.
 *
 * §2.8 lists both on the same operation and does not say who wins; the legacy
 * scopes were mutually exclusive (month > past > upcoming), which is what made
 * "the last week, newest first" inexpressible. The rule here:
 *
 *   the WINDOW    `from` (inclusive) and `to` (exclusive) when either is given;
 *                 otherwise `past=true` means "already started" and the default
 *                 means "still to come".
 *   the DIRECTION `past=true` walks backwards (`startsAt DESC`); everything
 *                 else walks forwards (`startsAt ASC`).
 *
 * So `?past=true&from=…&to=…` is "that window, newest first" and is a real
 * request rather than a contradiction to resolve. BOTH parameters are in the
 * cursor fingerprint along with `group`, so a cursor minted under one is a
 * `400 cursorMismatch` under another rather than a silently wrong page.
 */
const ListQuery = z.strictObject({
  /** A group ref — id or slug (D8) — not a group id. */
  group: z.string().min(1).max(200).optional(),
  from: instantField().optional(),
  to: instantField().optional(),
  past: z
    .enum(["true", "false"])
    .transform((v) => v === "true")
    .optional(),
  /**
   * `?attending=me`: only events the caller has answered "going" or
   * "interested" to, or created and not since declined — the side menu's
   * list. The same shape as
   * `GET /groups?member=me`, and like it an anonymous caller gets an empty
   * page rather than a 401: the filter is true of nobody's events.
   */
  attending: z.literal("me").optional(),
  /**
   * OSO-2357 `?whose=mine` (decision 1): events hosted by a group the caller
   * is a member of, or that they answered going or interested to, created,
   * organize or are invited to. Anonymous: an empty page, as `attending=me`.
   */
  whose: z.literal("mine").optional(),
  /** OSO-2357: a place to search around, both or neither; never stored. */
  lat: coordinate(54.4, 57.9),
  lng: coordinate(7.9, 15.3),
  /** OSO-2357: around the centre of the caller's profile area, when it is a postnummer or a kommune. */
  near: z.literal("profile").optional(),
  /** OSO-2357: km around the place, default 10. */
  within: z
    .enum(["5", "10", "25", "50"])
    .transform((v) => Number(v))
    .optional(),
  sort: z.enum(["soonest", "nearest"]).optional(),
  /** OSO-2357 "Vis dem": only the events with no map point. */
  placed: z.literal("false").optional(),
  ...paginationFields,
});

/** OSO-2360: the map takes the list's time window and nothing else. */
const MapQuery = ListQuery.pick({ from: true, to: true, past: true });

const RsvpListQuery = z.strictObject({
  status: z.enum(RSVP_STATUSES).optional(),
  ...paginationFields,
});

const PostListQuery = z.strictObject({ ...paginationFields });

export async function eventRoutes(app: FastifyInstance): Promise<void> {
  /* the list */

  defineRoute(app, {
    method: "GET",
    url: "/events",
    /**
     * ANONYMOUS IS A VIEWER (§1.6). The legacy `/theta/events` required a
     * session and then ran the identical query `/theta/events/public` ran
     * without one — a controller gate standing in for a data rule (quirk E6,
     * the same call C11 made on the group feed). The predicate is the
     * authority: a signed-out caller gets exactly the events `eventVisible`
     * admits, which is what `/events/public` was.
     */
    visibility: VIEWER_SCOPED,
    summary: "Begivenheder: listen, kalenderen, gruppens og den anonyme.",
    description:
      "FOUR legacy listings in one collection (§2.8 #66-68). `?group=` takes " +
      "a group id or slug; `?from=`/`?to=` are ISO instants and replace " +
      "`?year=&month=`, so a week view is free; `?past=true` walks backwards " +
      "in time; `?attending=me` keeps only the events the caller answered " +
      "going or interested to, or created and has not declined. Cursor-paginated (§1.3), never a `total`. A PRIVATE event " +
      "inside a public group is not listed to a non-member (E3). " +
      "OSO-2357: `?whose=mine` keeps the events of the caller's groups and the ones they answered, created, " +
      "organize or are invited to. `?lat=&lng=` (never stored) or `?near=profile` (the centre of the caller's " +
      "postnummer or kommune; none, and the list is not narrowed) with `?within=5|10|25|50` km (default 10) keeps " +
      "the events whose `mapPoint` is that close; then `meta.origin` says where from, every event carries " +
      "`distanceKm`, `?sort=nearest` orders by distance, then time, and the first page's `meta.unplacedCount` " +
      "counts, to 100, the events left out for having no `mapPoint`, which `?placed=false` lists.",
    schema: { querystring: ListQuery },
    response: { collection: EventSchema },
    handler: async (request) => {
      const query = request.query;
      const past = query.past ?? false;
      const limit = limitOf(query);

      if (query.from && query.to && query.from.getTime() >= query.to.getTime()) {
        throw fieldProblem("to", t(eventMessages).toAfterFrom);
      }
      // OSO-2357: the place, its distance, the sort and `placed=false`.
      if ((query.lat === undefined) !== (query.lng === undefined)) {
        throw fieldProblem(query.lat === undefined ? "lat" : "lng", t(groupMessages).latLngTogether);
      }
      const coords = query.lat !== undefined && query.lng !== undefined ? { lat: query.lat, lng: query.lng } : null;
      if (coords && query.near) throw fieldProblem("near", t(eventMessages).placeTwice);
      const placeAsked = coords != null || query.near === "profile";
      if (query.placed === "false" && placeAsked) {
        throw fieldProblem("placed", t(eventMessages).unplacedWithPlace);
      }
      if (query.sort === "nearest" && !placeAsked) {
        throw fieldProblem("sort", t(eventMessages).nearestNeedsPlace);
      }

      /**
       * `?group=` IS A REF, RESOLVED UNDER THE CONTENT RULE, AND A DENIED
       * RESOLUTION IS A 404.
       *
       * That is the legacy `canSeeGroupContent` check on
       * `/theta/groups/:id/events`, preserved: a private group's calendar is
       * not a shell detail. It is a 404 and not an empty list because the
       * caller NAMED this group — unlike `GET /groups?parent=`, where the
       * listing is readable on its own terms and filtering to nothing is the
       * true answer. Here there is no listing without the group.
       */
      let groupId: number | undefined;
      if (query.group !== undefined) {
        const ref = parseGroupRef(query.group);
        if (!ref) throw new Problem("notFound");
        const access = await request.data((ctx) =>
          groupsRepo.loadGroupAccessByRef(ctx, ref),
        );
        // Absent, secret, and private-to-a-stranger are ONE answer (D7).
        if (!access || !contentReadAllows(access)) throw new Problem("notFound");
        groupId = access.groupId;
      }

      /**
       * OSO-2357: the place is resolved BEFORE the fingerprint, so a cursor
       * names the origin it was measured from: a profile area changed
       * mid-scroll is a `cursorMismatch`, never a page measured from elsewhere.
       */
      const origin = coords
        ? { point: roundPoint(coords)!, label: labelAt(coords), approximate: false }
        : query.near === "profile"
          ? await request.data(profileOrigin)
          : null;
      const withinKm = query.within ?? DEFAULT_WITHIN_KM;
      // `near=profile` with no usable area is a list with no place: no 422 on
      // `nearest`, which the client could not have known to leave out.
      const sort = origin && query.sort === "nearest" ? "nearest" : "soonest";
      const mine = query.whose === "mine";
      const unplacedOnly = query.placed === "false";

      /**
       * §1.3: the fingerprint covers the sort AND EVERY FILTER. The DIRECTION
       * is in it too — a cursor minted under `past=true` fed into a forward
       * query would name a `starts_at` the predicate walks the other way from,
       * which is a page of silently wrong rows.
       */
      const fingerprint = cursorFingerprint(
        "events",
        groupId ?? "",
        query.from?.toISOString() ?? "",
        query.to?.toISOString() ?? "",
        String(past),
        query.attending ?? "",
        // OSO-2357: only what is not the default, so a cursor minted before
        // these filters existed still pages the list it came from.
        ...(mine ? ["whose=mine"] : []),
        ...(origin ? [`near=${origin.point.lat},${origin.point.lng},${withinKm}`] : []),
        ...(sort === "nearest" ? ["sort=nearest"] : []),
        ...(unplacedOnly ? ["placed=false"] : []),
      );
      const after = query.cursor
        ? decodeCursor(query.cursor, fingerprint)
        : null;

      const result = await request.data(async (ctx) => {
        const filters = {
          ...(query.from ? { from: query.from } : {}),
          ...(query.to ? { to: query.to } : {}),
          past,
          ...(groupId == null ? {} : { groupId }),
          ...(query.attending === "me" ? { attendingOnly: true } : {}),
          ...(mine ? { mine } : {}),
        };
        const page = await eventsRepo.listEventsPage(ctx, {
          ...filters,
          ...(origin ? { place: { origin: origin.point, withinKm } } : {}),
          ...(unplacedOnly ? { unplacedOnly } : {}),
          sort,
          limit,
          after: after ? { key: after.key, id: after.id } : null,
        });
        // The note under the first page only: a later page has it already.
        const unplaced = origin && !after ? await eventsRepo.countUnplacedEvents(ctx, filters) : null;
        return { page, unplaced, events: await assembleEvents(ctx, page.rows) };
      });

      return okPage(
        result.events,
        pageInfo({
          limit,
          hasMore: result.page.hasMore,
          fingerprint,
          last: result.page.last
            ? { unpinned: true, key: result.page.last.key, id: result.page.last.id }
            : null,
        }),
        {
          ...(placeAsked ? { origin } : {}),
          ...(result.unplaced == null
            ? {}
            : {
                unplacedCount: Math.min(result.unplaced, eventsRepo.UNPLACED_COUNT_CAP),
                unplacedMore: result.unplaced > eventsRepo.UNPLACED_COUNT_CAP,
              }),
        },
      );
    },
  });

  /* the map */

  defineRoute(app, {
    method: "GET",
    url: "/events/map",
    visibility: VIEWER_SCOPED,
    summary: "Begivenhedskortet: alle begivenheder med et sted, som prikker.",
    description:
      "OSO-2360. Every event in the window the caller may find (the rows `GET /events` lists for them) " +
      "that has a `mapPoint`, as a light dot: id, title, time, point, the host group whose pin it is, and " +
      "a series' other dates on the map. `?from=`/`?to=`/`?past=` as on `GET /events`; nothing else " +
      "filters the map. A series is one dot, at its first date in the window (newest under `past`). " +
      "Ordered by `startsAt` (newest first under `past`), at most 2,000. `meta.capped` says there may be more: " +
      "more than 2,000, or the first 4,000 events with a point in that order were read and not all were the caller's.",
    schema: { querystring: MapQuery },
    response: { data: z.array(EventMapPinSchema) },
    handler: async (request) => {
      const { from, to } = request.query;
      if (from && to && from.getTime() >= to.getTime()) {
        throw fieldProblem("to", t(eventMessages).toAfterFrom);
      }
      const result = await request.data((ctx) =>
        eventsRepo.listEventMapPins(ctx, {
          ...(from ? { from } : {}),
          ...(to ? { to } : {}),
          past: request.query.past ?? false,
        }),
      );
      return ok(
        result.rows.map((r) => ({
          id: r.id,
          title: r.title,
          startsAt: r.startsAt.toISOString(),
          endsAt: r.endsAt ? r.endsAt.toISOString() : null,
          point: { lat: r.lat, lng: r.lng },
          groupName: r.groupName,
          laterCount: r.laterCount,
        })),
        { capped: result.capped },
      );
    },
  });

  /* the detail */

  defineRoute(app, {
    method: "GET",
    url: "/events/:id",
    visibility: VIEWER_SCOPED,
    summary: "Én begivenhed, med tilmeldinger, grupper og rettigheder.",
    description:
      "`rsvpSummary`, `myRsvp`, the first 12 `goingAvatars` (empty for an " +
      "anonymous caller, OSO-695), `groups[]`, " +
      "`commentCount` and `can` (§2.8 #69). A soft-deleted event is a 404, " +
      "not a 410 (E7), byte-identical to one that never existed — and so is " +
      "an event the viewer may not see.",
    schema: { params: EventIdParams },
    response: { data: EventSchema },
    handler: async (request) => {
      const event = await request.data(async (ctx) => {
        const row = await requireVisibleEvent(ctx, request.params.id);
        const [serialized] = await assembleEvents(ctx, [row]);
        if (!serialized) throw new Problem("internalError");
        return serialized;
      });
      return ok(event);
    },
  });

  defineRoute(app, {
    method: "GET",
    url: "/events/:id/host-groups",
    visibility: VIEWER_SCOPED,
    summary: "Grupperne bag en begivenhed — til siden for den, der ikke må se den.",
    description:
      "For the page a non-member lands on from a PRIVATE event's link: which " +
      "groups host it, so the page can say whose members it is for and offer " +
      "to join. Group id and name only — nothing about the event itself. A " +
      "SECRET group is never named to someone outside it. A 404 when the event " +
      "does not exist, is deleted, or every hosting group is secret to the " +
      "caller. Deliberately narrower than `GET /events/{id}`, which stays a 404 " +
      "for an event the caller may not see (E7).",
    schema: { params: EventIdParams },
    response: { data: z.array(GroupSummarySchema) },
    handler: async (request) => {
      const groups = await request.data((ctx) =>
        eventsRepo.hostGroupsForHiddenEvent(ctx, request.params.id),
      );
      if (groups.length === 0) throw new Problem("notFound");
      return ok(groups.map((g) => ({ id: g.id, slug: String(g.id), name: g.name })));
    },
  });

  /* the create */

  defineRoute(app, {
    method: "POST",
    url: "/events",
    visibility: AUTHENTICATED,
    // Its groups are in the body: checked below (drizzle/0217).
    vouched: "handler",
    status: 201,
    summary: "Opret en begivenhed i én eller flere grupper.",
    description:
      "Requires an `Idempotency-Key` (D13 names `event` explicitly): a " +
      "replay of the same key with the same body returns the original event " +
      "and `meta.idempotentReplay`. The caller must be an ACTIVE member of " +
      "EVERY named group; a group that does not exist — or that they may not " +
      "see — is `422`, a group they can see and are not in is `403`.",
    schema: { body: CreateEventBodySchema },
    response: { data: EventSchema },
    handler: async (request, reply) => {
      const user = request.optionalUser();
      if (!user) throw new Problem("unauthenticated");
      const body = request.body;

      const key = requireIdempotencyKey(request);
      const requestHash = requestFingerprint(request);
      if (body.groupless === true) requireVerifiedAccount(request);

      const created = await request.data(async (ctx) =>
        once(
          ctx,
          { userId: user.id, key, requestHash, status: 201 },
          async () => {
            // OSO-1643: an event in no group, or one in at least one.
            const groupless = body.groupless === true;
            if (groupless) refuseGrouplessShape(body);
            else if (!body.groupIds?.length) throw fieldProblem("groupIds", t(eventMessages).groupsRequired);
            else if (body.listed === true) throw fieldProblem("listed", t(eventMessages).listedNeedsGroupless);
            const groupIds = groupless ? [] : await assertGroupsWritable(ctx, body.groupIds ?? []);
            // Vouched for by an organisation: only in the groups it runs (drizzle/0217).
            await refuseOutsideVouchScope(request, ctx, "group", groupIds);
            await refuseSuspendedHosts(ctx, groupIds);
            // Strangers sign up for a public event, and join its group.
            if (groupless || body.isPublic === true || body.openSignup === true) {
              await refuseReviewAccount(ctx, user.id);
            }
            const coverId = await resolveCover(ctx, body.coverUploadId, groupIds, groupless);
            // OSO-1228: a group the creator administers may organize it from the start.
            const hostGroupId = await settleHost(ctx, { current: null, next: body.hostGroupId ?? null, groupIds });

            const description = await renderEventDescription(ctx, body.description ?? null);
            const pub = publicity(body);
            const faq = await renderEventFaq(ctx, body.faq ?? []);
            // OSO-1283: one event per date of a series, each its own; [0] alone otherwise.
            const offsets = body.repeat ? seriesDays(body.startsAt, body.repeat) : [0];
            const ids: number[] = [];
            for (const days of offsets) {
              const id = await eventsRepo.createEvent(ctx, {
                authorId: user.id,
                title: body.title,
                description: body.description ?? null,
                descriptionHtml: description.html,
                descriptionBlocks: description.blocks,
                faq,
                location: body.location ?? null,
                locationUrl: body.locationUrl ?? null,
                point: refuseOutsideDenmark(body.point) ?? null,
                address: body.address ?? null,
                startsAt: shiftDays(body.startsAt, days),
                endsAt: body.endsAt ? shiftDays(body.endsAt, days) : null,
                coverImageId: coverId,
                capacity: body.capacity ?? null,
                // A groupless event is open by its link and takes sign-ups (D2).
                isPrivate: groupless ? false : (pub.isPrivate ?? false),
                isPublic: groupless ? true : (pub.isPublic ?? false),
                openSignup: groupless ? true : (body.openSignup ?? false),
                signupGroupId: body.signupGroupId ?? null,
                hostGroupId: hostGroupId ?? null,
                inviteOnly: body.inviteOnly ?? false,
                requestQuestion: body.requestQuestion ?? null,
                groupIds,
                groupless,
                listed: groupless && body.listed === true,
              });
              await settleSignup(ctx, id, body, true);
              ids.push(id);
            }
            const id = ids[0]!;
            const series = body.repeat ? { repeat: body.repeat.every, startsAt: body.startsAt } : undefined;
            if (series) await eventsRepo.linkSeries(ctx, ids, series.repeat);
            // Its card in each group's feed (OSO-1209). It notifies nobody:
            // the notification is the line below, and it stays the only one.
            // A series has ONE card and ONE notification, its first date's;
            // the other dates are silent (OSO-1283).
            //
            // OSO-1643 (D12): a groupless event has no group to announce it
            // in or to tell: no card, no "new event" notification.
            const chatCards = groupless
              ? []
              : await syncAnnouncements(
                  ctx,
                  { id, title: body.title, startsAt: body.startsAt, series: series ?? null },
                  true,
                  { shareInChats: true },
                );

            // Inside the transaction, as on /theta: the notification and the
            // event are one act or neither happened.
            if (!groupless) {
              await notifyEventCreated(ctx, { eventId: id, actorId: user.id, ...(series ? { series } : {}) });
            }
            // Everyone the description names is new on a new event. A person
            // in the audience gets BOTH rows: "new event" and "named in it".
            await notifyEventMentions(ctx, {
              eventId: id,
              actorId: user.id,
              userIds: description.mentionUserIds,
            });
            // The cards in the groups' chats push once per person for the
            // whole event, and nobody the two producers above already told.
            await notifyEventCards(ctx, {
              eventId: id,
              messageIds: chatCards,
              named: description.mentionUserIds,
              series,
            });

            /**
             * READ IT BACK THROUGH THE SAME ASSEMBLY THE LIST USES, so "what
             * an event looks like" has one definition and the `can` block on
             * the 201 is computed by the same predicate as everywhere else.
             */
            const row = await eventsRepo.findEventForDiscussionPage(ctx, id);
            if (!row) throw new Problem("internalError");
            const [serialized] = await assembleEvents(ctx, [row]);
            if (!serialized) throw new Problem("internalError");
            return serialized;
          },
        ),
      );

      void reply.header("Location", `/api/v1/events/${created.result.id}`);
      return ok(created.result, created.replay ? { idempotentReplay: true } : {});
    },
  });

  /* the patch */

  defineRoute(app, {
    method: "PATCH",
    url: "/events/:id",
    // An organisers' write: every group of the event in the vouch (drizzle/0217).
    vouched: "organiser",
    visibility: AUTHENTICATED,
    summary: "Ret en begivenhed.",
    description:
      "PUT became PATCH (§1.7): an absent key is untouched, an explicit " +
      "`null` clears. Server-owned fields answer `400 readOnlyField` BY NAME " +
      "rather than being silently ignored. `groupIds`, when present, replaces " +
      "the set wholesale and re-checks membership on every named group (E4). " +
      "On a groupless event it moves the event into those groups for good " +
      "(its organizer only): `groupless` and `listed` turn false, the " +
      "discussion is re-filed under the group and its removals are dropped. " +
      "Only a title, location or time change wakes the attendees.",
    schema: { params: EventIdParams, querystring: SeriesScopeQuery, body: UpdateEventBodySchema },
    response: { data: EventSchema },
    handler: async (request) => {
      const user = request.optionalUser();
      if (!user) throw new Problem("unauthenticated");
      type Body = typeof request.body;

      /**
       * One event's edit. `first` is the one the editor is on: only it names
       * new mentions (OSO-1283). `rendered` is the description and FAQ,
       * rendered once for every date; `told` who has heard of the change.
       */
      const patchOne = async (
        ctx: DataContext,
        id: number,
        body: Body,
        first: boolean,
        rendered: Rendered,
        told: Set<number>,
      ) => {
        const before = await requireVisibleEvent(ctx, id);
        /**
         * A 403 AND NOT A 404 (§1.5): the editor is looking at the event
         * right now — they just read it through the same rule — so its
         * existence is not a secret from them. The predicate is the one that
         * produced `can.edit` on the row they are looking at (D11).
         */
        await requireCan(ctx, id, "canEdit");

        /**
         * §1.7's server-owned rule, and the reason it is a check rather than
         * a schema omission: `strictObject` would answer "unknown key", which
         * tells a composer that echoes the document back that something was
         * wrong without saying WHICH field it may not set.
         */
        const readOnly: ProblemField[] = READ_ONLY_EVENT_FIELDS.filter(
          (field) => (body as Record<string, unknown>)[field] !== undefined,
        ).map((field) => ({
          path: field,
          code: "readOnlyField" as const,
          message: t(sharedMessages).fieldReadOnly,
        }));
        if (readOnly.length > 0) {
          throw new Problem("readOnlyField", { fields: readOnly });
        }

        /**
         * OSO-1643: a groupless event keeps its shape, and "Vis på Theta" is
         * the one thing about it an organizer switches, until its organizer
         * moves it into a group by naming groups. That is ONE WAY: it becomes
         * a group event like any other (the group set below is checked as any
         * change of groups is), its discussion is re-filed under the group,
         * and nothing turns a group event back.
         */
        const movesIntoGroup = before.groupless && body.groupIds !== undefined;
        if (movesIntoGroup) {
          if (body.listed === true) throw fieldProblem("listed", t(eventMessages).listedNeedsGroupless);
        } else if (before.groupless) {
          refuseGrouplessShape(body);
          if (body.listed === true && !before.listed) requireVerifiedAccount(request);
        } else if (body.listed === true) {
          throw fieldProblem("listed", t(eventMessages).listedNeedsGroupless);
        }

        /**
         * THE GROUP SET IS SETTLED BEFORE THE COVER, because the cover's scope
         * is checked against the groups the event WILL be in. Attaching a
         * cover minted for the group you are simultaneously removing would
         * otherwise pass.
         *
         * OSO-1228: WHICH GROUPS the event is in is the organizer's call
         * (`can.manageEditors`), not every editor's. The composer sends the
         * groups back with every edit, so the set the viewer was shown is no
         * change at all, and is neither re-checked nor written: rewriting it
         * would drop the links the viewer cannot see (a deleted group, a
         * secret one).
         */
        let groupIds: number[] | null = null;
        if (body.groupIds !== undefined) {
          const asked = [...new Set(body.groupIds)];
          const current = await currentGroupIds(ctx, id);
          if (current.length !== asked.length || !asked.every((g) => current.includes(g))) {
            if (!(await eventsRepo.eventViewerFactsFor(ctx, [id])).get(id)?.canManageEditors) {
              throw new Problem("forbidden", { message: t(eventMessages).cannotChangeGroups });
            }
            groupIds = await assertGroupsWritable(ctx, asked);
            // Vouched for by an organisation: only into the groups it runs (drizzle/0217).
            await refuseOutsideVouchScope(request, ctx, "group", groupIds);
          }
        }

        const patch: eventsRepo.EventPatch = {};
        const description = rendered.description;
        if (body.title !== undefined) patch.title = body.title;
        if (description) {
          patch.description = body.description ?? null;
          patch.descriptionHtml = description.html;
          patch.descriptionBlocks = description.blocks;
        }
        if (rendered.faq) patch.faq = rendered.faq;
        if (body.location !== undefined) patch.location = body.location;
        if (body.locationUrl !== undefined) patch.locationUrl = body.locationUrl;
        if (body.point !== undefined) {
          const p = roundPoint(refuseOutsideDenmark(body.point));
          patch.locationLat = p?.lat ?? null;
          patch.locationLng = p?.lng ?? null;
        }
        if (body.address !== undefined) patch.locationAddress = body.address;
        if (body.startsAt !== undefined) patch.startsAt = body.startsAt;
        if (body.endsAt !== undefined) patch.endsAt = body.endsAt;
        if (body.capacity !== undefined) patch.capacity = body.capacity;
        Object.assign(patch, publicity(body));
        if (body.openSignup !== undefined) patch.openSignup = body.openSignup;
        if (patch.isPublic === true || patch.openSignup === true) {
          await refuseReviewAccount(ctx, user.id);
        }
        if (body.signupGroupId !== undefined) patch.signupGroupId = body.signupGroupId;
        if (body.inviteOnly !== undefined) patch.inviteOnly = body.inviteOnly;
        if (body.requestQuestion !== undefined) patch.requestQuestion = body.requestQuestion;
        // `listed: false` on a group event is the value it has: a no-op echo.
        if (body.listed !== undefined && before.groupless) patch.listed = body.listed;
        // Written before the groups, which `posts_enforce_container` reads as
        // they will be: a groupless event's posts must name the host group.
        if (movesIntoGroup) {
          patch.groupless = false;
          patch.listed = false;
        }
        // OSO-1228: the organizer, held to the groups the event will be in.
        if (body.hostGroupId !== undefined || groupIds) {
          const host = await settleHost(ctx, {
            current: before.hostGroupId,
            next: body.hostGroupId,
            groupIds: groupIds ?? (await currentGroupIds(ctx, id)),
          });
          if (host !== undefined) patch.hostGroupId = host;
        }
        if (body.coverUploadId !== undefined) {
          patch.coverImageId = await resolveCover(
            ctx,
            body.coverUploadId,
            groupIds ?? (await currentGroupIds(ctx, id)),
            before.groupless && !movesIntoGroup,
          );
        }

        await eventsRepo.updateEvent(ctx, id, patch);
        // Switched off: nobody is left waiting on a decision that is gone.
        if (before.inviteOnly && patch.inviteOnly === false) {
          await settleRequestsWhenOpened(ctx, { eventId: id, editorId: user.id });
        }

        /**
         * Replacing the set RE-POINTS the discussion's denormalised
         * `group_id` at the new primary group (E5). It is not optional:
         * `posts.group_id` is what the RLS policy tests and
         * `posts_enforce_container` requires it to be one of the event's
         * groups, so leaving old comments pointing at a group the event no
         * longer appears in would leave the denormalisation lying.
         */
        if (groupIds) await eventsRepo.replaceEventGroups(ctx, id, groupIds);
        if (movesIntoGroup) await eventsRepo.clearEventRemovals(ctx, id);
        await settleSignup(
          ctx,
          id,
          body,
          groupIds != null || patch.isPublic !== undefined || patch.isPrivate !== undefined,
        );

        /**
         * THE ATTACHMENT INVARIANT, RE-CHECKED AFTER THE FACT
         *
         * `can.commentWithAttachment` promises that no file in an event's
         * discussion is readable by a wider audience than the event itself.
         * `POST /events/{id}/posts` enforces it on the WRITE — but an EDIT can
         * reach the same state with no write at all: moving the event into a
         * PUBLIC group re-points the discussion's denormalised `group_id`
         * there (see `replaceEventGroups`, three lines up), and flipping
         * `isPrivate` narrows the event without narrowing the group. Either
         * one republishes files that are already written.
         *
         * A third path never reaches this route, and it is now closed
         * somewhere else: `PATCH /api/v1/groups/{ref}
         * {"privacyLevel":"public_group"}` widens the DISCUSSION GROUP without
         * touching the event at all, so neither `body.groupIds` nor
         * `body.isPrivate` moves and nothing here fires. It was reported to
         * the groups/media owners with two honest fixes named — a
         * post-condition on the group patch, or the container predicate in the
         * readers that publish the bytes — and the SECOND one landed:
         * `listGroupAttachmentsPage`, `listGroupMediaPosts` and
         * `referencedAndVisible` all carry `postContainerVisible` /
         * `postReadable` now, so widening the group no longer re-tiers a file
         * that lives in a private event's discussion. MEASURED as part of this
         * pass, reader by reader; the list is in
         * `modules/events/capabilities.ts`.
         *
         * This half stays because it is the WRITE-SIDE one, and the write
         * side is where §0.2 wants the invariant: the readers are
         * application SQL with no RLS backstop under them on this one shape
         * (`posts_all` is the group arm alone), and this post-condition is
         * what stops the state existing at all. Both halves go the day
         * `app_can_see_post` grows a container arm — see the exit condition in
         * `modules/events/capabilities.ts`.
         *
         * It is a post-condition, not a pre-check: the change is applied and
         * THEN the invariant is asked of the resulting state, in the same
         * transaction, with the same predicate the capability is computed
         * from; the throw rolls the whole patch back. Checking beforehand
         * would mean re-deriving "what would the discussion group be after
         * this" — a second implementation of `discussionGroupSelect`, and the
         * two would drift.
         *
         * ONLY WHEN THE PATCH TOUCHES ONE OF THE TWO INPUTS. An event already
         * in the bad state (a migrated row, or one the legacy `/theta` route
         * put there) must still be editable — refusing to let somebody fix its
         * title because of a file somebody else uploaded is a worse answer
         * than the one it protects.
         *
         * 409 AND NOT 422: the body is well-formed, and it is the current
         * state of the discussion that conflicts with it. The message says
         * what to do about it, because "remove the files first" is an action
         * the editor can actually take.
         */
        // `groupIds`, not `body.groupIds`: the set sent back unchanged is no
        // change, here as above (review round 2).
        if (groupIds != null || patch.isPrivate !== undefined) {
          /**
           * ONE PREDICATE, ASKED OF THE FILES. This was
           * `eventViewerFactsFor(...).discussionGroupWiderThanEvent && count > 0`,
           * and the first half is read through `event_groups`, whose RLS policy
           * — unlike `events_all` — has no staff arm: for PLATFORM STAFF on a
           * private event it came back `false` and the refusal never ran. See
           * `overPublishedAttachmentCount` for the measurement. The capability
           * still reads `discussionGroupWiderThanEvent`; the ENFORCEMENT no
           * longer depends on a viewer-shaped fact.
           */
          if ((await eventsRepo.overPublishedAttachmentCount(ctx, id)) > 0) {
            throw new Problem("conflict", {
              message: t(eventMessages).discussionHasFiles,
            });
          }
        }

        // Only people ADDED by this edit hear about it, so a fixed comma pings
        // nobody twice. The old text still holds its `@[id]` tokens, so "added"
        // is a diff against `before`, read by the same parser as the new text.
        // And only once the group set is final: the audience is its groups.
        if (description && first) {
          const known = new Set(extractMentionUserIds(before.description ?? ""));
          await notifyEventMentions(ctx, {
            eventId: id,
            actorId: user.id,
            userIds: description.mentionUserIds.filter((userId) => !known.has(userId)),
          });
        }

        await notifyEventUpdated(ctx, {
          eventId: id,
          actorId: user.id,
          changedFields: notableChanges(before, body),
          told,
        });

        /**
         * `findEditedEvent…` AND NOT `findEventForDiscussionPage`: the read
         * rule is one of the things this handler just changed. Asking
         * `eventVisible` again answered null — and 500 — for platform staff
         * who had narrowed the event they were authorised to narrow, and the
         * transaction then rolled the whole edit back. See the header on that
         * reader for the measurement and for why `eventVisible` itself does
         * not learn about staff. Null here is now what it claims to be: the
         * row went away between the write and the read.
         */
        const row = await eventsRepo.findEditedEventForDiscussionPage(ctx, id);
        if (!row) throw new Problem("internalError");
        // The cards follow the edit (OSO-1209): new body, a group added or
        // taken off, members-only switched on or off. In place, no bump.
        await syncAnnouncements(ctx, row, false, { shareInChats: true });
      };

      const patched = await request.data(async (ctx) => {
        const body = request.body;
        const rendered: Rendered = {
          description: body.description === undefined ? null : await renderEventDescription(ctx, body.description),
          faq: body.faq === undefined ? null : await renderEventFaq(ctx, body.faq),
        };
        // OSO-1283: "Alle kommende" is the same edit on each later date of the
        // series, a new time moved onto each by its own distance in days. Its
        // attendees hear of it once, by the first of their dates it reaches.
        const told = new Set<number>();
        const targets = await scopedEvents(ctx, request.params.id, request.query.scope);
        for (const [index, target] of targets.entries()) {
          const moved: Body = {
            ...body,
            ...(body.startsAt ? { startsAt: shiftDays(body.startsAt, target.days) } : {}),
            ...(body.endsAt ? { endsAt: shiftDays(body.endsAt, target.days) } : {}),
          };
          await patchOne(ctx, target.id, moved, index === 0, rendered, told);
        }
        // Read back once every date is written, so its series line is current.
        const row = await eventsRepo.findEditedEventForDiscussionPage(ctx, request.params.id);
        if (!row) throw new Problem("internalError");
        const [serialized] = await assembleEvents(ctx, [row]);
        if (!serialized) throw new Problem("internalError");
        return serialized;
      });

      return ok(patched);
    },
  });

  /* the delete */

  defineRoute(app, {
    method: "DELETE",
    url: "/events/:id",
    // An organisers' write: every group of the event in the vouch (drizzle/0217).
    vouched: "organiser",
    visibility: AUTHENTICATED,
    summary: "Aflys begivenheden.",
    description:
      "204, no body (the old endpoint answered `{success: true}`). A SOFT " +
      "delete (E7): `deleted_at` is set, every read filters it, and the " +
      "RSVPs are RETAINED — the plugin's `destroy!` cascaded them, which made " +
      "'who had signed up for the event somebody deleted by accident' " +
      "unanswerable.",
    schema: { params: EventIdParams, querystring: SeriesScopeQuery },
    response: { noContent: true },
    handler: async (request) => {
      const user = request.optionalUser();
      if (!user) throw new Problem("unauthenticated");

      await request.data(async (ctx) => {
        // OSO-1283: `?scope=following` cancels every later date of the series
        // too; each attendee is told once, by the first of their dates.
        const scoped = await scopedEvents(ctx, request.params.id, request.query.scope);
        const targets = scoped.map((e) => e.id);
        // Several dates go: the attendees are told the series stops from the first of them.
        const from = scoped.length > 1 ? scoped[0]!.startsAt : undefined;
        const heir = await eventsRepo.seriesCardHeir(ctx, targets);
        const told = new Set<number>();
        for (const id of targets) {
          await requireVisibleEvent(ctx, id);
          // OSO-1228: narrower than editing — no co-editor, and no creator once
          // a group organizes the event.
          await requireCan(ctx, id, "canDelete");

          /**
           * TOLD BEFORE THE SOFT DELETE, AND THE ORDER IS LOAD-BEARING: the
           * producer reads the event and its RSVP list to decide who to wake,
           * and every one of those reads filters `deleted_at IS NULL`. Called
           * afterwards it would silently notify nobody.
           */
          await notifyEventCancelled(ctx, { eventId: id, actorId: user.id, told, from });
          await eventsRepo.softDeleteEvent(ctx, id);
        }
        // OSO-1283: the series' one card went with a deleted date, so the
        // series' first remaining date gets it, as a new card, when this
        // editor may write that date's cards.
        if (heir != null && (await eventsRepo.eventViewerFactsFor(ctx, [heir])).get(heir)?.canEdit) {
          const row = await eventsRepo.findEditedEventForDiscussionPage(ctx, heir);
          if (row) await syncAnnouncements(ctx, row, true);
        }
      });
    },
  });

  /* the RSVP */

  defineRoute(app, {
    method: "PUT",
    url: "/events/:id/rsvp",
    visibility: AUTHENTICATED,
    summary: "Sæt eller skift din tilmelding.",
    description:
      "A singleton at a fixed address (D10b), idempotent by construction, so " +
      "no `Idempotency-Key`. `not_going` is a real answer (E2) — the button " +
      "has always offered 'Kan ikke' and the plugin answered 422. TWO " +
      "DIVERGENCES FROM THE LEGACY RSVP: the caller must be an ACTIVE MEMBER " +
      "of a " +
      "hosting group — or the event has `openSignup` (OSO-785) — " +
      "(`403 membershipRequired`, i.e. `can.rsvp`), and CAPACITY IS ENFORCED " +
      "(`409 eventAtCapacity` for a new `going` on a full event). " +
      "`joinGroup: true` with `going`/`interested` also joins the event's " +
      "`signupGroup` when the caller has no row there — a pending request " +
      "where it approves members. On an `inviteOnly` event the caller must " +
      "be on its invite list (an active account with that e-mail), an editor " +
      "or already going/interested: anybody else — and a declined requester — " +
      "is `403 approvalRequired` and asks through " +
      "`PUT /events/{id}/attendance-request` instead. The " +
      "response is the complete, authoritative summary — splice it.",
    schema: { params: EventIdParams, body: SetRsvpBodySchema },
    response: { data: RsvpStateSchema },
    handler: async (request) => {
      const user = request.optionalUser();
      if (!user) throw new Problem("unauthenticated");
      const id = request.params.id;
      const status = request.body.status;

      const state = await request.data(async (ctx) => {
        const event = await requireVisibleEvent(ctx, id);

        /**
         * MEMBERSHIP — OR OPEN SIGN-UP (OSO-785) — AND THE CHECK ORDER IS THE
         * 403/404 SPLIT.
         *
         * The event's visibility is decided FIRST — an event the caller may
         * not see is a 404 identical to one that does not exist — and only
         * then their capability in it, which is a 403 because they are
         * looking at the thing. Asking the capability first would answer 403
         * for an event that does not exist and turn the pair into an
         * enumeration oracle over the id space, which is what batch 3
         * shipped. The capability is `can.rsvp` itself (D11).
         */
        const facts =
          (await eventsRepo.eventViewerFactsFor(ctx, [id])).get(id) ??
          eventsRepo.NO_EVENT_VIEWER_FACTS;
        const can = eventCapabilities(eventSubject(event), facts, user.id);
        // OSO-1643 (D8): the organizers took them off the event.
        if (facts.isRemoved) throw new Problem("forbidden", { message: t(eventMessages).removedFromEvent });
        if (!can.rsvp) {
          /**
           * INVITE-ONLY: not on the list, no seat already, or declined — the
           * way in is a request (`can.requestAttendance`), and the code says
           * so, so a client can offer that button rather than a dead end.
           */
          if (event.inviteOnly) {
            throw new Problem("approvalRequired", {
              message:
                event.viewerRequest?.status === "declined"
                  ? t(eventMessages).requestDeclined
                  : t(eventMessages).approvalRequired,
            });
          }
          throw new Problem("membershipRequired", {
            message: t(eventMessages).memberToSignUp,
          });
        }

        return answerEvent(ctx, {
          eventId: id,
          userId: user.id,
          status,
          // A member of any of the event's groups is not asked to join another.
          joinGroupId:
            request.body.joinGroup === true && event.openSignup && !facts.isMember
              ? event.signupGroupId
              : null,
        });
      });

      return ok(rsvpState(state));
    },
  });

  defineRoute(app, {
    method: "DELETE",
    url: "/events/:id/rsvp",
    unverified: "allowed",
    visibility: AUTHENTICATED,
    summary: "Træk din tilmelding tilbage.",
    description:
      "Replaces the `\"remove\"` pseudo-status AND the empty-body arm of the " +
      "old request schema; both are deleted from the vocabulary. 200 with " +
      "the new counts rather than 204 — the caller needs them — and 200 even " +
      "when there was nothing to remove, on the same argument as QR8 for " +
      "reactions: the button fires this on every second tap and a 404 for a " +
      "no-op is a hard error for having done nothing. No notification, as " +
      "today: leaving is not an event anybody is woken for. Never touches an " +
      "attendance request: a pending one is withdrawn at " +
      "`/attendance-request`, and a declined one stays.",
    schema: { params: EventIdParams },
    response: { data: RsvpStateSchema },
    handler: async (request) => {
      const user = request.optionalUser();
      if (!user) throw new Problem("unauthenticated");
      const id = request.params.id;

      const state = await request.data(async (ctx) => {
        await requireVisibleEvent(ctx, id);
        /**
         * NO MEMBERSHIP CHECK HERE, AND THE ASYMMETRY IS DELIBERATE. Setting
         * an RSVP is participation and needs membership; RETRACTING one only
         * ever deletes the caller's own row. Requiring membership would strand
         * a "going" row belonging to somebody who has since left or been
         * expelled from the group — a person permanently listed as attending
         * with no way to say otherwise. `can.rsvp` gates the PUT, which is
         * what D11's correspondence is about; there is nothing for it to
         * advertise here.
         */
        await eventsRepo.removeRsvp(ctx, id, user.id);
        await withdrawEventRsvp(ctx, { eventId: id, userIds: [user.id] });
        return eventsRepo.rsvpSummary(ctx, id);
      });

      return ok(rsvpState(state));
    },
  });

  /* the attendee sheet */

  defineRoute(app, {
    method: "GET",
    url: "/events/:id/rsvps",
    /**
     * SIGNED IN, AND THE EVENT RULE — NOT MEMBERSHIP. Legacy served
     * `/attendees` to anyone who could see the event, anonymous callers
     * included; OSO-695 ended the anonymous half, because who is going is a
     * list of people and people are login-only, public event or not. Any
     * signed-in viewer the event is LISTED to may read it: the gate is
     * `requireListedEvent`, so a private event's sheet is a 404 for a
     * non-member — identical to an event that does not exist — and so is a
     * PUBLIC event's (OSO-785) for a stranger who only holds its link.
     */
    visibility: AUTHENTICATED,
    summary: "Hvem har svaret på begivenheden.",
    description:
      "SIGNED-IN ONLY (OSO-695); the event itself and its counts stay " +
      "anonymous-readable. " +
      "Renamed from `/attendees` (§2.8 #74). Cursor-paged on the order people " +
      "answered, oldest first; the 30-per-page offset pager and its " +
      "COUNT-based `meta.total` are gone (E10). `?status=` narrows to one " +
      "answer — all three, including `not_going`, which the old query schema " +
      "already accepted and the old UI never sent. Attendance requests are " +
      "never listed here. On an `inviteOnly` event the sheet is for its " +
      "editors and the people going or interested: anybody else the event is " +
      "listed to gets `403 forbidden` (they are looking at the event and its " +
      "counts, so its existence is no secret — the D7 split), and the counts " +
      "on the event stay theirs.",
    schema: { params: EventIdParams, querystring: RsvpListQuery },
    response: { collection: RsvpSchema },
    handler: async (request) => {
      const id = request.params.id;
      const status = request.query.status ?? null;
      const limit = limitOf(request.query);

      const fingerprint = cursorFingerprint("eventRsvps", id, status ?? "");
      const after = request.query.cursor
        ? decodeCursor(request.query.cursor, fingerprint)
        : null;

      const result = await request.data(async (ctx) => {
        await requireListedEvent(ctx, id);
        const event = await requireVisibleEvent(ctx, id);
        if (event.inviteOnly) {
          const facts =
            (await eventsRepo.eventViewerFactsFor(ctx, [id])).get(id) ??
            eventsRepo.NO_EVENT_VIEWER_FACTS;
          if (!canSeeAttendees(eventSubject(event), facts, ctx.viewer.id)) {
            throw new Problem("forbidden");
          }
        }
        return eventsRepo.listRsvpsPage(ctx, id, {
          status,
          limit,
          after: after ? { key: after.key, id: after.id } : null,
        });
      });

      return okPage(
        result.rows.map(serializeRsvp),
        pageInfo({
          limit,
          hasMore: result.hasMore,
          fingerprint,
          last: result.last
            ? { unpinned: true, key: result.last.key, id: result.last.id }
            : null,
        }),
      );
    },
  });

  /* the discussion */

  defineRoute(app, {
    method: "GET",
    url: "/events/:id/posts",
    visibility: VIEWER_SCOPED,
    summary: "Begivenhedens diskussion.",
    description:
      "Renamed from `/comments` (§2.8 #75). `topicId` is GONE from the " +
      "payload entirely rather than shipped as a hard-coded `null` (E8) — " +
      "there are no topics. Cursor-paged, oldest first; the legacy read " +
      "returned the whole discussion unpaged. Each row is the SAME `PostCard` " +
      "the group feed serves, with the permalink pointed at the event, plus " +
      "`isHidden`. A comment HELD for approval is on this page for its author " +
      "and for a moderator of the group the discussion is filed under, marked " +
      "`isHidden: true` and with `can.react` withdrawn, and is absent for " +
      "everybody else — an event post has no `GET /posts/{id}` of its own, so " +
      "this is where a held one is read back. `commentCount` on the event " +
      "counts exactly these rows.",
    schema: { params: EventIdParams, querystring: PostListQuery },
    response: { collection: EventPostCardSchema },
    handler: async (request) => {
      const id = request.params.id;
      const limit = limitOf(request.query);

      const fingerprint = cursorFingerprint("eventPosts", id);
      const after = request.query.cursor
        ? decodeCursor(request.query.cursor, fingerprint)
        : null;

      const result = await request.data(async (ctx) => {
        await requireListedEvent(ctx, id);
        const page = await eventsRepo.eventPostsPage(ctx, id, {
          limit,
          after: after ? { key: after.key, id: after.id } : null,
        });

        /**
         * ONE VIEWER FOR THE WHOLE DISCUSSION, from the EVENT (2026-10-07):
         * an event post belongs to its event, so the reader's standing —
         * member, moderator — is their standing in any group the event is
         * shared in, whichever group a row is filed under.
         */
        const viewer = await eventPostViewer(ctx, id);
        const cards = await assembleCards(
          ctx,
          page.rows,
          () => viewer,
          { permalink: (row) => eventPostPermalink(id, row.id) },
        );
        /**
         * THE HOLD COMES FROM THE ROW THE CARD WAS BUILT FROM, matched by id
         * rather than by position: `assembleCards` promises the card order,
         * but a card whose row is missing would silently shift every hold by
         * one, and "which comment is under review" is not a fact to get from
         * an array index.
         */
        const heldById = new Map(page.rows.map((row) => [row.id, row.hiddenAt]));
        return {
          page,
          cards: cards.map((card) =>
            eventPostCard(card, { hiddenAt: heldById.get(card.id) ?? null }),
          ),
        };
      });

      return okPage(
        result.cards,
        pageInfo({
          limit,
          hasMore: result.page.hasMore,
          fingerprint,
          last: result.page.last
            ? { unpinned: true, key: result.page.last.key, id: result.page.last.id }
            : null,
        }),
      );
    },
  });

  defineRoute(app, {
    method: "GET",
    url: "/events/:id/posts/:postId",
    visibility: VIEWER_SCOPED,
    summary: "Ét opslag i begivenhedens diskussion.",
    description:
      "The post's own page. The same `EventPostCard` the discussion serves " +
      "for this row — same `can`, same `isHidden`, same permalink — and the " +
      "same visibility: a post the discussion would not show this viewer " +
      "(deleted, held and not theirs to see, unpublished, a reply rather " +
      "than a root post, or on another event) is a 404, byte-identical to " +
      "one that never existed, as is an event the viewer may not see.",
    schema: { params: EventPostParams },
    response: { data: EventPostCardSchema },
    handler: async (request) => {
      const { id, postId } = request.params;
      const card = await request.data(async (ctx) => {
        await requireListedEvent(ctx, id);
        const row = await eventsRepo.findEventPost(ctx, id, postId);
        if (!row) throw new Problem("notFound");
        const viewer = await eventPostViewer(ctx, id);
        const [built] = await assembleCards(ctx, [row], () => viewer, {
          permalink: (r) => eventPostPermalink(id, r.id),
        });
        if (!built) throw new Problem("notFound");
        return eventPostCard(built, { hiddenAt: row.hiddenAt });
      });
      return ok(card);
    },
  });

  defineRoute(app, {
    method: "POST",
    url: "/events/:id/posts",
    visibility: AUTHENTICATED,
    status: 201,
    summary: "Skriv i begivenhedens diskussion.",
    description:
      "Requires an `Idempotency-Key` (D13, `comment`). The post is filed under " +
      "the event's DISCUSSION GROUP — its most permissive hosting group (E5) " +
      "— and the writer must hold an ACTIVE MEMBERSHIP in THAT group: the " +
      "same `can.comment` the event carries, from the same predicate. The " +
      "legacy rule was the weaker `canSeeGroupContent`, which let any " +
      "signed-in reader of a public group write; ruling 4 closes that. " +
      "`raw` and `replyToPostNumber` are both gone (§1.2, C4). ATTACHMENTS " +
      "additionally require `can.commentWithAttachment`: a private event " +
      "filed under a public group answers `422`, because the RLS policy under " +
      "`post_attachments` keys on the group alone and would outrun the " +
      "event's own visibility. A FILE OR A POLL WRITTEN INTO THE TEXT is a " +
      "`422` naming `bodyMarkdown`, never a silent rewrite: `attachments` and " +
      "nothing else declares a file. When the group holds new posts for " +
      "approval the answer is still `201`, with `isHidden: true` on the card.",
    schema: { params: EventIdParams, body: CreateEventPostBodySchema },
    response: { data: EventPostCardSchema },
    handler: async (request, reply) => {
      const user = request.optionalUser();
      if (!user) throw new Problem("unauthenticated");
      const eventId = request.params.id;
      const body = request.body;

      const key = requireIdempotencyKey(request);
      const requestHash = requestFingerprint(request);

      const created = await request.data(async (ctx) =>
        once(
          ctx,
          { userId: user.id, key, requestHash, status: 201 },
          async () => {
            const event = await requireVisibleEvent(ctx, eventId);

            /**
             * THE GATE IS THE CAPABILITY FUNCTION ITSELF (D11)
             *
             * Not "the same rule spelled again" — literally
             * `eventCapabilities()`, over the row this request already loaded
             * and the facts the `can` block on `GET /events/{id}` is built
             * from. The three statements this replaces (a capability computed
             * from "member of ANY hosting group", a gate checking the same,
             * and a write filing the post under a DIFFERENT group) were one
             * rule pulled apart in three places, and they disagreed in both
             * directions on any co-hosted event.
             *
             * VISIBILITY FIRST, CAPABILITY SECOND — the same order the RSVP
             * route takes, and the same enumeration oracle if reversed.
             */
            const facts =
              (await eventsRepo.eventViewerFactsFor(ctx, [eventId])).get(eventId) ??
              eventsRepo.NO_EVENT_VIEWER_FACTS;
            const can = eventCapabilities(eventSubject(event), facts, user.id);

            /**
             * ONE ANSWER FOR THREE STATES, and that is deliberate: not a
             * member of the discussion group, not a member of ANY hosting
             * group, and an event whose groups have all been soft-deleted (so
             * there is no discussion group at all — `eventVisible`'s
             * membership arm reads `effective_memberships`, which keeps a row
             * for a member of a soft-deleted group, so the event stays
             * READABLE with nowhere to file a comment). All three are
             * "`can.comment` was false", all three are a 403, and none of
             * them tells the caller anything about a group they may not see.
             * The `409 conflict` that used to answer the third is gone with
             * the capability that advertised it.
             */
            const groupId = facts.discussionGroupId;
            if (facts.discussionSuspendedUntil != null) {
              throw suspendedProblem(facts.discussionSuspendedUntil);
            }
            if (!can.comment || groupId == null) {
              throw new Problem("membershipRequired", {
                message: t(eventMessages).memberToDiscuss,
              });
            }

            /**
             * THE ATTACHMENT ARM, and it is a REFUSAL rather than a silent
             * drop because a composer that posted without the picture is a
             * bug the author cannot see.
             *
             * `can.commentWithAttachment` is false on exactly one shape — a
             * PRIVATE event whose discussion group is PUBLIC — and the
             * derivation is in `EventViewerFacts`. This route is the first
             * writer in the system that puts `post_attachments` rows on a
             * `container_type = 'event'` post, and the readers of that table
             * key on the post's denormalised `group_id` with no container
             * predicate, so the row would be published to everyone who can
             * read the group while the event itself 404s for them. `422`
             * until those readers learn about containers; the capability said
             * so first, so a client never has to discover it here.
             */
            if ((body.attachments?.length ?? 0) > 0 && !can.commentWithAttachment) {
              throw new Problem("validationFailed", {
                message: t(eventMessages).noFilesInPublicDiscussion,
                fields: [
                  {
                    path: "attachments",
                    code: "validationFailed",
                    message: t(eventMessages).noFilesInPublicDiscussionField,
                  },
                ],
              });
            }

            /**
             * A FILE IS DATA, NOT TEXT — the attachment twin of §1.12's poll
             * refusal, and the thing that was holding the ATTACHMENT ACL up
             * BY ACCIDENT
             *
             * `splitAttachments` DELETES every attachment token out of the
             * body — `![x](…)`, `[x|attachment](…)`, `upload://…` — before a
             * single line of this route sees the text, and it does that
             * whether or not anything is ever resolved from it
             * (`modules/content/legacy.ts`). What happens next depends on the
             * shape of the request, and all three outcomes were wrong:
             *
             *   no `attachments` key, token resolves   -> a `post_attachments`
             *       row out of the TEXT, which is the side channel;
             *   `attachments` sent, token resolves     -> `composePost` prefers
             *       the structured list, so the token is deleted from the body
             *       and the file it named is simply GONE. 201, silently;
             *   token resolves to nothing              -> deleted from the body,
             *       no row, no error. 201, silently.
             *
             * ROUND ONE CLOSED THE FIRST ONE ONLY (`requested.length === 0 &&
             * composed.attachments.length > 0`), so the author's markup was
             * still being deleted in the other two — the identical silent data
             * loss this batch fixed for `[poll]`.
             *
             * SO THE RULE IS ABOUT THE BODY THE CALLER SENT, not about what
             * the composer managed to resolve out of it: an attachment token
             * in `bodyMarkdown` is refused, and a file is declared in
             * `attachments`, where the capability, the scope check (§1.11) and
             * the ACL gate can all see it. That is also why it runs BEFORE
             * `composePost`: it is a statement about the request, like a
             * schema check, and it costs one regex over a string.
             *
             * IT IS LOAD-BEARING, NOT TIDINESS. The `can.commentWithAttachment`
             * gate above keys on `body.attachments`, so a token never meets
             * it: on a PRIVATE event in a PUBLIC group that gate is silent,
             * and the only thing that ever stopped the file being published to
             * everyone who can read the group was an accidental count
             * mismatch (`requested.length !== composed.attachments.length`,
             * which answered `422 attachmentNotOwned` / "Filen tilhører en
             * anden bruger" / `fields: []` for a file the caller OWNS).
             * Removing that accident without putting this in its place
             * reopens the batch-4 critical.
             *
             * THE SIBLING WRITES STILL DISAGREE, AND IT IS NAMED RATHER
             * THAN HIDDEN. ONE INPUT, FOUR ANSWERS — measured through
             * `app.inject` on this tree, same principal, same owned upload:
             *
             *   POST /events/{id}/posts   422 validationFailed, `bodyMarkdown`
             *   POST /groups/{ref}/posts  422 attachmentNotOwned, "Filen
             *                             tilhører en anden bruger",
             *                             `fields: []` — untrue, unactionable;
             *                             and 201 with the token deleted and
             *                             the file LOST when `attachments` is
             *                             also sent
             *   POST /posts/{id}/comments 201, token deleted from the text and
             *                             the file ATTACHED out of it — the
             *                             side channel, still open
             *   PATCH /posts/{id}         200, token deleted from the text and
             *                             NOTHING attached (`replaceAttachments`
             *                             only runs when `attachments` is
             *                             present) — pure silent data loss
             *
             * The exact change for each is handed to their owners; when it
             * lands, this refusal wants to move next to `rejectBodyPolls` in
             * `modules/content/write.ts` and be called four times rather than
             * spelled once here.
             */
            /**
             * TWO ARMS, BECAUSE `splitAttachments` ANSWERS A WIDER QUESTION
             * THAN THIS REFUSAL DOES — and a refusal whose remedy the caller
             * cannot follow is the same dead end as the `polls` field above.
             *
             * `kindOf()` (modules/content/legacy.ts) returns `"image"` for
             * EVERY `![alt](url)` embed, whatever the url points at. It is
             * careful about a plain LINK — "an attachment only when it points
             * at an upload; otherwise it is a link the author wrote and must
             * stay in the text" — and then does not apply that same test to an
             * embed. So `![diagram](https://eksempel.dk/d.png)`, which names
             * no upload and never could, arrived here as an "attachment" and
             * earned `422` telling the author to "send it in `attachments`" —
             * a field that takes `uploadId`s. There is no request shape that
             * carries that instruction: exactly the defect fixed one guard
             * over, re-introduced with different words.
             *
             * BOTH SHAPES ARE STILL REFUSED, and that is the deliberate half.
             * `composePost` DELETES every token `splitAttachments` recognised
             * out of the body it writes (`bodyRaw: split.text`), so admitting
             * an external embed means answering 201 and silently throwing the
             * author's markup away — which is what the sibling group write
             * does today and what this batch spent two rounds refusing to do
             * for `[poll]`. Refusing is the honest answer until the parser
             * stops claiming a foreign URL; what changes here is that each
             * shape is told the truth about itself and given a remedy that
             * exists.
             *
             * THE ROOT FIX IS ONE LINE IN SOMEBODY ELSE'S FILE — `kindOf`'s
             * embed arm applying the same "does it name an upload" test its
             * link arm already applies — and it is NOT a one-liner to land:
             * `TOKEN_RE` mirrors `next-app/lib/postRaw.ts`, so the composer's
             * round-trip (`parsePostBody`/`buildPostBody`) moves with it.
             * Handed to the owner of modules/content/** with that caveat.
             */
            const bodyTokens = splitAttachments(body.bodyMarkdown).attachments;
            if (bodyTokens.length > 0) {
              const namesAnUpload = bodyTokens.some(
                (token) =>
                  token.url.startsWith("upload://") ||
                  token.url.startsWith("/uploads/"),
              );
              throw new Problem("validationFailed", {
                message: namesAnUpload
                  ? t(eventMessages).attachmentIsData
                  : t(eventMessages).imageAsFile,
                fields: [
                  {
                    path: "bodyMarkdown",
                    code: "validationFailed",
                    message: namesAnUpload
                      ? t(eventMessages).mentionedFileNotAttached
                      : t(eventMessages).externalImage,
                  },
                ],
              });
            }

            /**
             * THE STRICTEST RULE AMONG THE EVENT'S GROUPS (2026-10-07): approval
             * if any of them asks for it, anonymity only if all allow it, and
             * every group's word list — read past the RLS that hides another
             * group's settings from a writer in only one of them.
             */
            const rules = await eventsRepo.eventWriteRules(ctx, eventId);

            if (body.isAnonymous === true && !rules.allowAnonymous) {
              throw new Problem("anonymousNotAllowed");
            }

            const composed = await composePost(ctx, {
              raw: body.bodyMarkdown,
              title: null,
              anonymous: body.isAnonymous,
              attachments: body.attachments?.map((a) => ({
                upload_id: a.uploadId,
                alt_text: a.altText,
              })),
              allowAnonymous: rules.allowAnonymous,
              // The group whose `:shortcode:` custom emoji resolve (OSO-431).
              groupId,
              /**
               * §1.11's third condition: owned, unconsumed AND SCOPE-
               * COMPATIBLE. The scope is the GROUP the comment is filed under
               * — the same `{scope: "group"}` a post in that group declares —
               * because that is where the file becomes readable from.
               */
              attachmentScope: facts.groupless
                ? // OSO-1643: nobody may upload into the host group.
                  { scope: "event", target: eventId }
                : { scope: "group", target: groupId },
              /**
               * `"rows"`, AND THERE ARE NO ROWS — §1.12, AND THE SILENT DATA
               * LOSS THIS CLOSES
               *
               * THIS CALL USED TO PASS NOTHING, so it ran in `composePost`'s
               * DEFAULT `"markdown"` mode, and that mode is a side channel:
               * `extractPolls` consumed a `[poll]` block out of the body, the
               * STRIPPED text was what got written, `composed.polls` was
               * discarded (nothing in this file calls `replacePolls`) — and
               * the route answered 201. The author's markup was deleted and
               * no ballot ever existed. Nobody could see it: not the writer,
               * whose post came back 201, and not a reader, who has nothing
               * to compare it against.
               *
               * The identical body is a `422` on `POST /groups/{ref}/posts`,
               * `PATCH /posts/{id}` and `POST /posts/{id}/comments`, so this
               * was also ONE INPUT WITH THREE OUTCOMES across four sibling v1
               * write operations.
               *
               * AN EVENT DISCUSSION DOES NOT GET STRUCTURED POLLS, and the
               * question was re-opened and re-decided rather than inherited.
               * §2.8 #76 states the request body as `{bodyMarkdown,
               * attachments[]}` and #75 the response as `PostCard[]`: a
               * discussion, not a feed. `CreateEventPostBody` is therefore
               * COMMENT-SHAPED — no title, no polls — exactly like
               * `CreateCommentBody`, and the refusal below uses the `comment`
               * arm so its message names a remedy that exists. Adding `polls`
               * here would be a contract addition against the spec table: a
               * new request field, a new serialized field, a regenerated
               * `openapi.json` and a poll surface (`PATCH`, votes, the
               * `replacePolls` call this route does not make) on a row that
               * has no address of its own on `/posts/*`. If a later batch
               * wants a ballot in an event discussion, that is a decision to
               * make deliberately, with §2.8 amended, and not a parser side
               * effect.
               */
              pollSource: "rows",
            });

            /**
             * §1.12's refusal, and it is the SAME function the sibling writes
             * call rather than a fourth spelling of the rule — so the status,
             * the code and the named field are identical wherever a caller
             * meets it.
             *
             * `"comment"`, AND THE ARGUMENT IS THE WHOLE POINT. This call used
             * to pass nothing, i.e. the default `"post"`, whose message is
             * "Send afstemningen i feltet `polls`" — a field
             * `CreateEventPostBody` does not have, so obeying the instruction
             * earned `400 unknownParameter` under §1.4 on the very next
             * request. Round one added the `"comment"` arm for exactly this
             * dead end and fixed `POST /posts/{id}/comments` with it; this
             * site was missed, and a test then pinned the wrong message by
             * asserting it byte-identical to the GROUP write's.
             *
             * The sibling to be identical to is the comment one, for the
             * reason `pollSource` above gives: §2.8 #76's body is
             * `{bodyMarkdown, attachments[]}`, so the actionable answer is the
             * one a comment author gets — a poll belongs on an opslag.
             */
            rejectBodyPolls(composed.bodyPollCount, "comment");

            /**
             * ATTACHMENTS ARE VERIFIED, NOT TRUSTED. `composePost` silently
             * drops an upload the viewer cannot use; here that silence becomes
             * `422 attachmentNotOwned`, per field, because a composer that
             * posted without the picture the author attached is a bug the
             * author cannot see and cannot report.
             */
            const requested = body.attachments ?? [];
            const kept = new Set(composed.attachments.map((a) => a.uploadId));
            const dropped = requested
              .map((a, index) => ({ a, index }))
              .filter(({ a }) => !kept.has(a.uploadId));
            if (dropped.length > 0) {
              throw new Problem("attachmentNotOwned", {
                fields: dropped.map(({ index }) => ({
                  path: `attachments.${index}.uploadId`,
                  code: "notOwned" as const,
                  message: t(sharedMessages).fileNotFoundOrNotOwned,
                })),
              });
            }

            if (
              composed.bodyRaw.trim() === "" &&
              composed.attachments.length === 0
            ) {
              throw new Problem("bodyEmpty", { message: t(sharedMessages).commentEmpty });
            }

            /**
             * THE GROUP'S MODERATION RULES APPLY HERE TOO, and that is a
             * deliberate widening: the legacy event-comment route ran neither
             * the wordlist nor approval mode, so a banned word passed in an
             * event discussion and was caught one screen away in the group
             * feed.
             *
             * THE MODERATOR CAN READ WHAT THEY ARE RULING ON — BOTH HALVES
             * are in. Neither "the queue can already render it" nor its
             * correction "`content: null` is still what `assembleFlags`
             * produces" holds in this tree:
             * `hydrateFlaggedContent` (src/data/content.ts) carries
             * `postContainerVisible(posts.containerType, posts.containerId,
             * viewerId)`, so an event post resolves for a viewer the EVENT
             * admits.
             *
             * MEASURED, this tree, and PINNED so it cannot rot a third time:
             * `GET /api/v1/groups/{ref}/flags` on a comment this write held
             * returns `content.post.bodyHtml` with the body and
             * `isHidden: true` — asserted in test/api-v1-events.test.ts ("the
             * QUEUE row carries the text too — a cross-domain tripwire"),
             * deliberately in the EVENTS suite, because this domain is the one
             * that widened group moderation into event discussions.
             *
             * THE OTHER HALF, ALSO IN: `GET /events/{id}/posts` shows a held
             * comment to its author and to a moderator of the group it is
             * filed under (`heldPostVisible`) and marks it `isHidden`, which
             * is the rule `GET /posts/{id}` gives a held GROUP post, applied
             * at the only address an event post has.
             *
             * THE THIRD HALF WAS OPEN AND IS NOW IN, IN TWO FILES THIS DOMAIN
             * DOES NOT OWN. The queue's embedded card advertised `react: true`
             * and `comment: true` on a held event post whose reaction and
             * comment routes both answer 404 —
             * `modules/moderation/serialize.ts` was not running it through
             * `eventPostCard()` and `modules/content/capabilities.ts` computed
             * `react` without consulting `isHidden`. Both have since landed
             * with their owners; MEASURED against this tree, the queue card
             * for the comment this write holds now carries `react: false` and
             * `comment: false`, and the tripwire test above asserts BOTH the
             * capabilities and the two 404s, so undoing either fix is red in
             * the events suite rather than silent on the moderation screen.
             */
            const verdict = await moderationVerdict(ctx, {
              groupId,
              moderationMode: rules.approval ? "approval_mode" : "flag_mode",
              role: rules.role,
              words: rules.words,
              text: composed.bodyRaw,
              descriptions: pictureDescriptions(composed),
            });

            const post = await eventsRepo.insertEventPost(
              ctx,
              {
                eventId,
                groupId,
                authorId: user.id,
                bodyRaw: composed.bodyRaw,
                bodyHtml: composed.bodyHtml,
                bodyBlocks: composed.bodyBlocks,
                isAnonymous: composed.isAnonymous,
                hidden: verdict?.hold ?? false,
              },
              composed.attachments,
              composed.mentionUserIds,
            );

            if (verdict) {
              await contentRepo.flagPostForReview(ctx, {
                postId: post.id,
                groupId,
                reason: verdict.reason,
              });
              // Which of the two queue sentences is `notifyModerationVerdict`'s
              // call to make, and it is the only caller's job to hand it the
              // verdict — see there for why the dispatch does not live here.
              await notifyModerationVerdict(ctx, {
                postId: post.id,
                groupId,
                verdict,
              });
            }

            /**
             * A NEW EVENT POST NOTIFIES NOBODY YET (NP7). The link was the
             * reason: a notification about an event post used to point at the
             * group-post page, which says "findes ikke". `notificationHref`
             * now sends it to `/begivenheder/{id}/opslag/{postId}` (via
             * `data.event_id`, stored by `notify`), and COMMENTS on an event
             * post already notify through `POST /posts/{id}/comments` like
             * any other. Notifying on the post itself — mentions, the group's
             * "new post" fan-out — is a product decision, not a missing link.
             *
             * OSO-1643 (D9) made that decision for a GROUPLESS event: its
             * organizers and attendees hear of a new post, not the author.
             * Not a held one, as for every fan-out (NP5).
             */
            if (facts.groupless && !verdict?.hold) {
              await notifyGrouplessEventPost(ctx, { eventId, postId: post.id, actorId: user.id });
            }

            const writer = await eventPostViewer(ctx, eventId);
            const row = await eventsRepo.findEventPostAsAuthor(ctx, eventId, post.id);
            if (!row) throw new Problem("internalError");
            const [card] = await assembleCards(
              ctx,
              [row],
              () => writer,
              { permalink: (r) => eventPostPermalink(eventId, r.id) },
            );
            if (!card) throw new Problem("internalError");
            /**
             * `row` IS THE ROW JUST WRITTEN, so a comment the group held for
             * approval comes back saying so. Without it the author is handed
             * a 201 that looks exactly like a published comment and then finds
             * it missing from every other reader's screen — which is the shape
             * of the bug this pass is here for.
             */
            return eventPostCard(card, row);
          },
        ),
      );

      /**
       * THE LOCATION IS THE DISCUSSION, NOT THE POST, because an event post
       * has no address of its own in this surface: `GET /posts/{id}` goes
       * through `hydrateFeed`, which filters `container_type = 'group'`, so a
       * Location pointing there would 404. Pointing at the collection the post
       * is now in is the honest alternative. See `reachableOnEventPost` for
       * the other half of the same gap.
       */
      void reply.header("Location", `/api/v1/events/${eventId}/posts`);
      return ok(created.result, created.replay ? { idempotentReplay: true } : {});
    },
  });
}

/* shared */

/** `{rsvpSummary, myRsvp}` — built once, so both verbs answer identically. */
export function rsvpState(summary: eventsRepo.RsvpSummary) {
  return {
    rsvpSummary: {
      goingCount: summary.going,
      interestedCount: summary.interested,
      notGoingCount: summary.notGoing,
    },
    myRsvp: summary.viewerStatus,
  };
}

/**
 * An event the viewer may see, or a 404 (D7).
 *
 * `findEventForDiscussionPage` applies `eventVisible` and filters
 * `deleted_at`, so ABSENT, SOFT-DELETED and INVISIBLE are one answer whose
 * body is byte-identical. It is the `discussionPage` twin of `findEvent` and
 * the ONLY difference is the badge (`CommentAudience`); the visibility
 * predicate is one expression shared by both, so this paragraph is true of
 * either. It names the one this file actually calls.
 */
export async function requireVisibleEvent(
  ctx: DataContext,
  id: number,
): Promise<eventsRepo.EventRow<"discussionPage">> {
  const row = await eventsRepo.findEventForDiscussionPage(ctx, id);
  if (!row) throw new Problem("notFound");
  return row;
}

/**
 * The gate for what is INSIDE an event — its discussion and its attendee
 * sheet: `eventListed`, so a PUBLIC event (OSO-785) opened by its link alone
 * answers these 404, the same as its page answers `can.readDiscussion: false`.
 */
async function requireListedEvent(ctx: DataContext, id: number): Promise<void> {
  if (!(await eventsRepo.findListedEventForDiscussionPage(ctx, id))) throw new Problem("notFound");
}

/**
 * EVERY NAMED GROUP MUST EXIST AND HAVE THE CALLER IN IT.
 *
 * One function for create AND patch, which is quirk E4: the plugin required
 * membership on create and checked only EXISTENCE on update, so an event could
 * be moved into any group whose id you could guess — private and secret
 * included.
 *
 * A GROUP THE CALLER MAY NOT SEE IS "DOES NOT EXIST" (`existingGroupIds`
 * carries the existence rule), and the 422 does NOT name which id failed: the
 * composer only ever offers groups you are in, and naming them would make this
 * an enumeration oracle over the group id space for the price of a marginally
 * better message.
 */
/**
 * OSO-1105: a member suspended in a group does not put a NEW event in it.
 * Create only — editing an event they already host stays theirs, as their
 * posts stay theirs to delete; `assertGroupsWritable` runs on every edit.
 */
async function refuseSuspendedHosts(ctx: DataContext, groupIds: number[]): Promise<void> {
  const accessById = await groupsRepo.loadGroupAccessMany(ctx, groupIds);
  // In request order, so which suspension is reported does not depend on row order.
  for (const id of groupIds) {
    const access = accessById.get(id);
    if (access?.status === "active" && access.suspendedUntil != null) {
      throw suspendedProblem(access.suspendedUntil);
    }
  }
}

async function assertGroupsWritable(
  ctx: DataContext,
  groupIds: number[],
): Promise<number[]> {
  const unique = [...new Set(groupIds)];
  const existing = await eventsRepo.existingGroupIds(ctx, unique);
  if (existing.length !== unique.length) {
    throw new Problem("validationFailed", {
      fields: [
        {
          path: "groupIds",
          code: "notFound",
          message: t(eventMessages).groupsNotFound,
        },
      ],
    });
  }
  const mine = await eventsRepo.activeMembershipGroupIds(ctx, unique);
  if (mine.length !== unique.length) {
    throw new Problem("membershipRequired", {
      message: t(eventMessages).activeMemberOfAll,
    });
  }
  return unique;
}

/**
 * `isPublic` and `isPrivate` as ONE decision (OSO-785). They are two columns —
 * `is_private` keeps its meaning and no row was backfilled — but a body that
 * makes the event public clears `isPrivate`, and one that makes it private
 * clears `isPublic`, so a PATCH naming one never leaves the pair contradicting
 * itself. Naming both `true` is a 422.
 */
function publicity(body: {
  isPrivate?: boolean | null | undefined;
  isPublic?: boolean | null | undefined;
}): { isPrivate?: boolean; isPublic?: boolean } {
  const isPrivate = body.isPrivate ?? undefined;
  const isPublic = body.isPublic ?? undefined;
  if (isPrivate === true && isPublic === true) {
    throw new Problem("validationFailed", {
      fields: [{ path: "isPublic", code: "validationFailed", message: t(eventMessages).publicAndPrivate }],
    });
  }
  return {
    ...(isPrivate !== undefined ? { isPrivate } : {}),
    ...(isPublic !== undefined ? { isPublic } : {}),
    ...(isPublic === true ? { isPrivate: false } : {}),
    ...(isPrivate === true ? { isPublic: false } : {}),
  };
}

/**
 * OPEN SIGN-UP AND ITS GROUP, HELD TO THE STATE THE WRITE PRODUCED (OSO-785).
 * Run after the event row and its groups are written, in the same
 * transaction, against `eventPublic` itself rather than a re-derivation:
 *
 *   · asking for open sign-up on an event that is not public — not public,
 *     private, or in no group that allows public posts — is a 422;
 *   · a sign-up group must be one of the event's groups, with open sign-up
 *     on, or it is a 422;
 *   · an edit that itself changes the event's publicity or its groups
 *     (`structural`) and so makes it stop being public, or moves it out of
 *     the sign-up group, CLEARS what no longer holds rather than refusing
 *     the edit — the author changed what the sign-up rested on.
 *
 * Any OTHER edit leaves the stored settings alone, even while they are not in
 * force: a group admin turning `allow_public_posts` off must not have a title
 * edit wipe the author's sign-up for good. What is in force is read, not
 * stored — `EventRow.openSignup` is the flag AND `eventPublic`.
 */
async function settleSignup(
  ctx: DataContext,
  id: number,
  body: { openSignup?: boolean | null | undefined; signupGroupId?: number | null | undefined },
  structural: boolean,
): Promise<void> {
  const state = await eventsRepo.signupState(ctx, id);
  if (!state) throw new Problem("internalError");
  const refuse = (path: string, message: string): never => {
    throw new Problem("validationFailed", {
      fields: [{ path, code: "validationFailed", message }],
    });
  };
  if (body.openSignup === true && !state.isPublicNow) {
    refuse("openSignup", t(eventMessages).openSignupNeedsPublic);
  }
  if (body.signupGroupId != null) {
    if (!state.openSignup) refuse("signupGroupId", t(eventMessages).signupGroupNeedsOpenSignup);
    if (!state.groupIds.includes(body.signupGroupId)) {
      refuse("signupGroupId", t(eventMessages).signupGroupNotHost);
    }
  }
  if (!structural) return;
  const openSignup = state.openSignup && state.isPublicNow;
  const signupGroupId =
    openSignup && state.signupGroupId != null && state.groupIds.includes(state.signupGroupId)
      ? state.signupGroupId
      : null;
  if (openSignup !== state.openSignup || signupGroupId !== state.signupGroupId) {
    await eventsRepo.updateEvent(ctx, id, { openSignup, signupGroupId });
  }
}

/** The groups an event is in RIGHT NOW, for a patch that does not move it. */
async function currentGroupIds(
  ctx: DataContext,
  eventId: number,
): Promise<number[]> {
  const rows = await eventsRepo.groupsForEvents(ctx, [eventId]);
  return rows.map((r) => r.id);
}

/**
 * A COVER IMAGE — OWNED, AND SCOPED TO A GROUP THE EVENT IS IN
 *
 * THE CONTRADICTION THIS SETTLES. `routes/events.ts#resolveCover` said
 * "Ownership is NOT required" and quirk E12 recorded that as deliberate; the
 * SQL underneath has always required it. v1 settles it the way §1.11 settles
 * every other file that becomes part of something: an upload must be OWNED by
 * the caller, and its declared SCOPE must admit the destination.
 *
 * "Decoration" is not a category the upload ACL has. `src/data/media.ts`
 * derives a file's tier from what REFERENCES it, so attaching somebody else's
 * upload as an event cover republishes their file under this event's
 * visibility — the same cross-scope promotion the batch-1 review found on post
 * attachments, one table over.
 *
 * THE SCOPE IS `cover`, over the vocabulary batch 1 froze and spelled "a
 * group's or an event's cover image, IN THAT GROUP" — so the target is one of
 * the event's groups. `canWriteToScope("cover", groupId)` is the write-side
 * twin of this check and is already satisfied by `assertGroupsWritable`, which
 * demands an active membership in every named group; asking it again here
 * would be a second statement of one rule. `legacy` rows pass (`scopeAdmits`),
 * so every migrated upload keeps working.
 *
 * BOTH FAILURES ARE ONE ANSWER — `422 attachmentNotOwned` naming the field.
 * Telling "no such upload" apart from "not yours" apart from "wrong scope"
 * would make this an enumeration oracle over every upload id on the site.
 */
async function resolveCover(
  ctx: DataContext,
  uploadId: number | null | undefined,
  groupIds: number[],
  groupless = false,
): Promise<number | null> {
  if (uploadId == null) return null;

  const refuse = (): never => {
    throw new Problem("attachmentNotOwned", {
      fields: [
        {
          path: "coverUploadId",
          code: "notOwned",
          message: t(sharedMessages).fileNotFoundOrNotOwned,
        },
      ],
    });
  };

  const upload = await eventsRepo.findOwnedUpload(ctx, uploadId);
  if (!upload) return refuse();
  // OSO-1643: a groupless event's cover names no group (`event_cover`).
  const admitted = groupless
    ? scopeAdmits(upload, { scope: "event_cover", target: null })
    : groupIds.some((groupId) => scopeAdmits(upload, { scope: "cover", target: groupId }));
  if (!admitted) return refuse();
  return upload.id;
}

/**
 * OSO-2357 `near=profile`: the centre of the caller's profile area, when it is
 * narrow enough to search around (a postnummer or a kommune; a region or the
 * whole country is treated as no area). Null signed out and without one.
 */
async function profileOrigin(
  ctx: DataContext,
): Promise<{ point: Point; label: string | null; approximate: true } | null> {
  const token = await groupsRepo.findViewerBaseLocation(ctx);
  const centre = token && areaIsNarrow(token) ? areaCentre(token) : null;
  if (!token || !centre) return null;
  return { point: centre, label: areaLabel(token), approximate: true };
}

/** A 422 naming one field. */
function fieldProblem(path: string, message: string): Problem {
  return new Problem("validationFailed", { fields: [{ path, code: "validationFailed", message }] });
}

/**
 * OSO-1643 (D1): only a VERIFIED account puts an event in no group on Theta
 * (creates one, or switches "Vis på Theta" on), whether or not
 * `THETA_VERIFICATION_REQUIRED_FROM` makes verification mandatory for every
 * write. The same 403 the general gate answers, so a client opens its
 * verification sheet on it.
 */
function requireVerifiedAccount(request: FastifyRequest): void {
  if (request.authVerification === null) throw new Problem("identityVerificationRequired");
  // An organisation's vouch counts in its groups only (drizzle/0217), and this is in none.
  refuseVouchedOnly(request);
}

/**
 * OSO-1643: what a groupless event cannot have (the builder calls, and the
 * `events_groupless_shape` CHECK): a group, an organizing or sign-up group,
 * members-only, being closed or without sign-up, a series. Refused by name
 * rather than ignored, as §1.7 asks of every field.
 */
function refuseGrouplessShape(body: {
  groupIds?: number[] | undefined;
  hostGroupId?: number | null | undefined;
  signupGroupId?: number | null | undefined;
  isPrivate?: boolean | null | undefined;
  isPublic?: boolean | null | undefined;
  openSignup?: boolean | null | undefined;
  repeat?: unknown;
}): void {
  const message = t(eventMessages).grouplessShape;
  if (body.groupIds?.length) throw fieldProblem("groupIds", message);
  if (body.hostGroupId != null) throw fieldProblem("hostGroupId", message);
  if (body.signupGroupId != null) throw fieldProblem("signupGroupId", message);
  if (body.isPrivate === true) throw fieldProblem("isPrivate", message);
  if (body.isPublic === false) throw fieldProblem("isPublic", message);
  if (body.openSignup === false) throw fieldProblem("openSignup", message);
  if (body.repeat != null) throw fieldProblem("repeat", message);
}

/** OSO-1343: a pin must be in Denmark (the same code as a group's). */
function refuseOutsideDenmark(point: Point | null | undefined): Point | null | undefined {
  if (point && areasAt(point).length === 0) {
    throw new Problem("pinOutsideDenmark", {
      fields: [{ path: "point", code: "pinOutsideDenmark", message: t(eventMessages).pinOutsideDenmark }],
    });
  }
  return point;
}

/**
 * WHICH OF THE FOUR FIELDS WORTH WAKING AN ATTENDEE FOR ACTUALLY MOVED.
 *
 * The plugin's `notable_fields` set exactly — `title`, `location`, `startsAt`,
 * `endsAt` — compared the same way (stringified), and it is ported verbatim
 * because it is the only thing stopping a composer that resends the whole form
 * from waking every attendee on every save. Anything else about an event may
 * be edited without notifying anybody.
 */
function notableChanges(
  before: eventsRepo.EventRow<"discussionPage">,
  body: {
    title?: string | undefined;
    location?: string | null | undefined;
    point?: Point | null | undefined;
    address?: string | null | undefined;
    startsAt?: Date | undefined;
    endsAt?: Date | null | undefined;
  },
): string[] {
  const same = (a: unknown, b: unknown): boolean =>
    (a instanceof Date ? a.toISOString() : (a ?? "")).toString() ===
    (b instanceof Date ? b.toISOString() : (b ?? "")).toString();

  const changed: string[] = [];
  if (body.title !== undefined && !same(before.title, body.title)) {
    changed.push("title");
  }
  // OSO-1343: the pin (after rounding) and the address are part of "where".
  const was = roundPoint(
    before.locationLat != null && before.locationLng != null
      ? { lat: before.locationLat, lng: before.locationLng }
      : null,
  );
  const now = body.point === undefined ? was : roundPoint(body.point);
  if (
    (body.location !== undefined && !same(before.location, body.location)) ||
    was?.lat !== now?.lat ||
    was?.lng !== now?.lng ||
    (body.address !== undefined && !same(before.locationAddress, body.address))
  ) {
    changed.push("location");
  }
  if (body.startsAt !== undefined && !same(before.startsAt, body.startsAt)) {
    changed.push("starts_at");
  }
  if (body.endsAt !== undefined && !same(before.endsAt, body.endsAt)) {
    changed.push("ends_at");
  }
  return changed;
}

/**
 * WHERE AN EVENT POST LIVES. `serializePostCard` hardcodes
 * `/grupper/{slug}/opslag/{id}`, which does not exist for a post whose
 * container is an event — the override exists precisely so Events and the
 * moderation queue do not each fork the serializer.
 */
function eventPostPermalink(eventId: number, postId: number): string {
  // The post's own page (`GET /events/{id}/posts/{postId}`), with a way back
  // to the event — not the event page scrolled to an anchor that its
  // discussion, drawn after the page, was not there yet to receive.
  return `/begivenheder/${eventId}/opslag/${postId}`;
}

/**
 * AN EVENT POST CARD ADVERTISES ONLY WHAT THE `/posts/*` ROUTES CAN HONOUR
 *
 * D11 requires the `can` block and the route to agree IN BOTH DIRECTIONS. On
 * an event post they do not agree by default, because `/posts/*` was built for
 * `container_type = 'group'`: `POST /posts/{id}/comments` refuses a non-group
 * parent outright (quirk E8, and §2.8 #76's body has no parent field), and
 * `PATCH /posts/{id}` and `POST /posts/{id}/hide` both 404 on the re-read that
 * follows their write — `readPostDetail` goes through `findPostAsAuthor` and
 * `hydrateFeed`, which filters the container. So the write RAN and was rolled
 * back by a 404: work done to answer "no".
 *
 * THE PREVIOUS SPELLING OF THIS WITHDREW `comment` AND NOTHING ELSE, and its
 * own comment asserted that `edit` and `hide` were honest. They were not —
 * measured, per principal: the author's card carried `edit: true` and a group
 * moderator's carried `hide: true`, and both routes answered 404.
 *
 * THE FIX IS NOT A THIRD FIELD IN THE STRIPPER. It is that the answer stops
 * living here at all: `modules/events/post-container.ts` holds one table
 * naming the reader each `/posts/*` operation resolves its subject through,
 * and `eventPostCard()` is the one function EVERY card site goes through —
 * four of them: the discussion page (:840), the 201 read-back (:1349) and,
 * since the moderation domain took the handoff, both queue paths
 * (`modules/moderation/serialize.ts` :242 and :345). Two files deciding
 * independently what an event post's reachability means is how this bug was
 * born, so there is one place to change and a test that probes all six
 * against their real routes.
 *
 * AND A SECOND AXIS, ADDED WITH THE HELD-COMMENT FIX: a post the discussion
 * shows because the viewer AUTHORED it or MODERATES it is still held, and
 * `reactionsRepo.findVisiblePost` filters `hidden_at IS NULL` for everyone. So
 * `eventPostCard` takes the row's hold as well as its container, withdraws
 * `react` (and `flag`) on a held row, and stamps `isHidden` on the card —
 * which is also what stops the author reading a 201 as "published".
 *
 * STILL NOTHING TO WITHDRAW ONE LEVEL DOWN — MEASURED, NOT ASSUMED. A feed
 * card's `comments[]` is `PostCommentSchema`, which carries NO `can` block at
 * all ("deliberately thinner than a post"), so there is no nested `reply: true`
 * to correct and adding a `can` in order to withdraw it would invent a field
 * the schema does not have. A test pins that absence.
 */

/**
 * OSO-1283: the day offsets of a new series' dates. Its end date must leave
 * at least a second date and lie at most a year after the first (`422`).
 */
function seriesDays(startsAt: Date, repeat: { every: SeriesRepeat; until: string }): number[] {
  const offsets = seriesOffsets(startsAt, repeat.every, repeat.until);
  const span = Date.parse(`${repeat.until}T00:00:00Z`) / 86_400_000 - localDay(startsAt);
  if (offsets.length < 2 || span > MAX_SERIES_DAYS) {
    throw new Problem("validationFailed", {
      fields: [{ path: "repeat.until", code: "validationFailed", message: t(eventMessages).seriesUntil }],
    });
  }
  return offsets;
}

/** OSO-1283: an edit's description and FAQ, rendered once for every date it reaches. */
type Rendered = {
  description: Awaited<ReturnType<typeof renderEventDescription>> | null;
  faq: Awaited<ReturnType<typeof renderEventFaq>> | null;
};

/**
 * OSO-1283: the events a write with `?scope=` reaches, oldest first: this one,
 * and with `following` every later date of its series. `days` is each one's
 * distance from this one in local calendar days, which carries a new time.
 */
async function scopedEvents(
  ctx: DataContext,
  id: number,
  scope: "one" | "following" | undefined,
): Promise<{ id: number; days: number; startsAt?: Date }[]> {
  const series = scope === "following" ? await eventsRepo.seriesFrom(ctx, id) : [];
  if (series.length === 0) return [{ id, days: 0 }];
  const first = localDay(series[0]!.startsAt);
  return series.map((e) => ({ id: e.id, days: localDay(e.startsAt) - first, startsAt: e.startsAt }));
}
