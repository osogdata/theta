import { and, asc, desc, eq, inArray, isNull, sql, type SQL, type SQLWrapper } from "drizzle-orm";
import {
  effectiveMemberships,
  eventEditors,
  eventGroups,
  eventRemovals,
  eventRsvps,
  events,
  groups,
  memberships,
  postAttachments,
  posts,
  reactions,
  uploads,
  users,
} from "../db/schema/index.ts";
import { discussionEventSql } from "../db/discussion-event.ts";
import { vouchedOnlySql } from "../db/verified.ts";
import {
  eventAttendee,
  eventFindable,
  eventInvited,
  eventListed,
  eventPublic,
  eventVisible,
  groupExists,
  grouplessOrganizer,
  removedFromEvent,
  heldPostVisible,
  postReadable,
  publishedRow,
  publishedSql,
  suspensionInForce,
  EVENT_ROW,
  eventRowSql,
  type EventRowColumns,
  type ViewerId,
} from "../db/visibility.ts";
import type { Block } from "../lib/body-blocks.ts";
import type { EventFaqItem, SeriesRepeat } from "../db/schema/events.ts";
import type { DataContext } from "./context.ts";
import type { MemberStatus } from "./groups.ts";
import { roundPoint, type Point } from "../modules/places/areas.ts";
import { packKey, unpackKey } from "../http/cursor.ts";
/**
 * The discussion is content, and it is deliberately not re-implemented here.
 *
 * `FeedPostRow` is the shape `modules/content/assemble.ts` assembles a
 * `PostCard` from, and `replaceAttachments` / `replaceMentions` are the two
 * container-agnostic row-writers `contentRepo.insertPost` uses. Importing them
 * is what stops this file growing a second definition of what a post is —
 * quirk E11, which is exactly the drift the /theta serializers below were
 * logged for. `src/data/reactions.ts` imports `PollRow` from the same place
 * for the same reason.
 */
import type { FeedPostRow, NewAttachment } from "./content.ts";
import { bookmarkableSql, HELD_REASON, replaceAttachments, replaceMentions } from "./content.ts";

/** The FAQ's stored item (OSO-1227), for the modules that render it. */
export type { EventFaqItem };

/**
 * EVENTS, RSVPs AND EVENT DISCUSSION — the repository
 *
 * Everything here follows src/data/groups.ts: `ctx` first, the predicate from
 * `src/db/visibility.ts`, invisible reads as absent.
 *
 * The predicates are `eventVisible` (may OPEN it, by address) and `eventListed`
 * (may FIND it in a list, and read its discussion and attendees), not
 * `groupVisible`. An event hangs off one or more groups through
 * `event_groups`: a non-private event is listed to anyone who can see any of
 * its groups, a private one needs an active membership in at least one, and a
 * PUBLIC one (OSO-785) opens to anybody with the link. Do not re-derive that
 * anywhere else.
 *
 * There is no topic. `theta_events.topic_id` was a nullable, lazily-created
 * Discourse topic whose title was "Diskussion: <event title>". An event is a
 * post CONTAINER now (`posts.container_type = 'event'`), so a discussion exists
 * from the moment somebody writes in it and nothing has to be created first.
 *
 * The discussion's group. Every post carries a denormalised `group_id` — that
 * is what makes the RLS policy a single-column test — and an event may live in
 * several groups, so one has to be chosen. `discussionGroupSelect` is the ONE
 * place that choice is spelled; `EventViewerFacts` is what the denormalisation
 * costs, because the group-keyed readers of `post_attachments` do not know the
 * container exists.
 */

/**
 * The row remembers which reader minted it — the type is the pin, the tests
 * are the proof.
 *
 * `commentCount` is the only field on this row whose value depends on which
 * SURFACE is going to render it (see `CommentAudience`), and the round-two
 * regression was precisely a row minted for one surface being read by the
 * other: the badge said 2 and the list under it had one row, live, on
 * `/theta`. A comment saying "keep these in step" is what was there and it
 * did not hold.
 *
 * So the audience is a TYPE PARAMETER and a real column. `serializeEvent` in
 * `modules/events/serialize.ts` takes `EventRow<"legacyList">` and the one in
 * `serialize.ts` takes `EventRow<"discussionPage">`, so handing either
 * surface the other's row is a COMPILE ERROR rather than a wrong number on a
 * screen. `comment_audience` rides along as a selected literal so a test can
 * assert the wiring directly instead of inferring it from a count.
 */
export interface EventRow<A extends CommentAudience = CommentAudience> {
  /** Which reader's rules `commentCount` was counted under. */
  commentAudience: A;
  id: number;
  title: string;
  description: string | null;
  /** `description` rendered at write time (`modules/events/description.ts`); `null` on events saved before it existed. */
  descriptionHtml: string | null;
  /** Beside `descriptionHtml`, from the same parse (OSO-838); `null` wherever it is, or until the backfill reaches the row. */
  descriptionBlocks: Block[] | null;
  /** OSO-1227, in its order; `[]` when there is none. */
  faq: EventFaqItem[];
  location: string | null;
  locationUrl: string | null;
  locationLat: number | null;
  locationLng: number | null;
  locationAddress: string | null;
  /**
   * OSO-2357 (decision 4): where the event stands on a map when it has no pin
   * of its own: the pin of its first host group that the viewer could see on
   * `/grupper` (`mapPointRows`), and that group. Null when the event has its
   * own pin.
   */
  groupPin: GroupPin | null;
  /** OSO-2357: km from the list's place, one decimal; only on a list read with a place. */
  distanceKm?: number | null;
  /** OSO-2357: the list this row came from shows its series by the next date only (`Event.series.laterOnList`). */
  seriesCollapsed?: boolean;
  startsAt: Date;
  endsAt: Date | null;
  capacity: number | null;
  isPrivate: boolean;
  /** OSO-785 — the stored flag; whether it is in force is `eventPublic`. */
  isPublic: boolean;
  /**
   * Open sign-up IN FORCE: the stored flag AND `eventPublic` — so a group's
   * kill switch (`allow_public_posts` off) stops strangers signing up at once,
   * while the author's setting is kept for when it is turned back on. What
   * `can.rsvp`, the sign-up group and the wire read.
   */
  openSignup: boolean;
  signupGroupId: number | null;
  /** OSO-1228: the organizing group, or null when the creator organizes it. */
  hostGroupId: number | null;
  coverImageId: number | null;
  createdAt: Date;
  /**
   * `events.author_id` — THE COLUMN, not the left-joined user row.
   *
   * `creatorId` below comes from `users.id` through a LEFT JOIN, so it is NULL
   * both when the event has no author and when the author's account is gone.
   * `can.edit` is "are you the creator", and asking that of a joined row makes
   * a deleted account's event editable by nobody for a reason the code does
   * not state. They coincide today only because both are ON DELETE SET NULL.
   */
  authorId: number | null;
  creatorId: number | null;
  creatorName: string | null;
  creatorAvatarUploadId: number | null;
  creatorNameVerified: boolean | null;
  goingCount: number;
  interestedCount: number;
  /**
   * `not_going` IS A FIRST-CLASS ANSWER (quirk E2): the RSVP button has always
   * offered "Kan ikke" and the `rsvp_status` enum has always had the label.
   * The legacy payload counted only going/interested, so the third answer was
   * storable and invisible; `Event.rsvpSummary` on the v1 wire carries all
   * three.
   */
  notGoingCount: number;
  /**
   * The viewer's ANSWER — `going`, `interested` or `not_going` — and null for
   * an attendance request (`requested`/`declined`), which is `viewerRequest`.
   */
  viewerRsvp: "going" | "interested" | "not_going" | null;
  /** "Efter invitation" (drizzle/0124), the stored flag. */
  inviteOnly: boolean;
  /** OSO-1340: the organizers' question to requesters (drizzle/0129); null = none. */
  requestQuestion: string | null;
  /** The viewer's own attendance request, pending or declined; null otherwise. */
  viewerRequest: ViewerRequestRow | null;
  /**
   * Requests waiting on the editors — counted for every viewer, ON THE ROW
   * ONLY: the serializer hands it out to `can.manageAttendance` alone.
   */
  pendingRequestCount: number;
  commentCount: number;
  /** The discussion's posts alone, under the same rules as `commentCount`. */
  postCount: number;
  /** OSO-1283: the series this event is a date of, counted over its remaining dates; null for a lone event. */
  series: EventSeriesRow | null;
  /** OSO-1643: in no group; see `eventListed`. */
  groupless: boolean;
  /** OSO-1643 "Vis på Theta": a groupless event listed where public events are. */
  listed: boolean;
}

/** `EventRow.series`. */
export interface EventSeriesRow {
  id: number;
  repeat: SeriesRepeat;
  lastStartsAt: Date;
  laterCount: number;
}

function seriesFromJson(value: unknown): EventSeriesRow | null {
  if (value == null) return null;
  const v = (typeof value === "string" ? JSON.parse(value) : value) as Record<string, unknown>;
  return {
    id: Number(v["id"]),
    repeat: v["repeat"] as SeriesRepeat,
    lastStartsAt: new Date(String(v["lastStartsAt"])),
    laterCount: Number(v["laterCount"]),
  };
}

/** A host group's pin standing in for the event's own, and that group (review round 2). */
export interface GroupPin extends Point {
  groupId: number;
  groupName: string;
}

function groupPinFromJson(value: unknown): GroupPin | null {
  if (value == null) return null;
  const v = (typeof value === "string" ? JSON.parse(value) : value) as Record<string, unknown>;
  return {
    lat: Number(v["lat"]),
    lng: Number(v["lng"]),
    groupId: Number(v["groupId"]),
    groupName: String(v["groupName"]),
  };
}

/** The columns of an `events` row its map point is read from. */
interface MapRow {
  id: SQLWrapper;
  lat: SQLWrapper;
  lng: SQLWrapper;
  hostGroupId: SQLWrapper;
}

const EVENT_MAP_ROW: MapRow = {
  id: events.id,
  lat: events.locationLat,
  lng: events.locationLng,
  hostGroupId: events.hostGroupId,
};
const SERIES_MAP_ROW: MapRow = {
  id: sql`s.id`,
  lat: sql`s.location_lat`,
  lng: sql`s.location_lng`,
  hostGroupId: sql`s.host_group_id`,
};

/**
 * OSO-2357 (decision 4): where the row stands on a map, as zero or one row
 * `(lat, lng, group_id, group_name)`: its own pin (no group), else `app_event_group_pin` (drizzle/0220), the
 * first host group pin the viewer could see on `/grupper` (`groupListed`,
 * read past `event_groups`' RLS), so a Skjult group's pin never places an
 * event for anybody outside that group, platform staff included. Each arm is
 * gated on the row's own pin, so a pinned event never reads its groups.
 */
function mapPointRows(row: MapRow, viewerId: ViewerId): SQL {
  return sql`(SELECT ${row.lat} AS lat, ${row.lng} AS lng, NULL::bigint AS group_id, NULL::text AS group_name
       WHERE ${row.lat} IS NOT NULL
      UNION ALL
      SELECT gp.lat, gp.lng, gp.group_id, gp.name
        FROM app_event_group_pin(${row.id}, ${row.hostGroupId}, ${viewerId}::bigint) gp
       WHERE ${row.lat} IS NULL)`;
}

/** The viewer's attendance request on the row — `EventRow.viewerRequest`. */
export interface ViewerRequestRow {
  status: "pending" | "declined";
  note: string | null;
  responseMessage: string | null;
  createdAt: Date;
  decidedAt: Date | null;
}

/**
 * EVERY STATUS THE COLUMN CAN HOLD — the wire's `RsvpStatus` plus the two
 * request states (drizzle/0124). `requested` and `declined` are NOT answers:
 * they never count, never list and never open anything. A reader that does
 * not filter on a status names the answers it means; see `ANSWER_STATUSES`.
 */
export type DbRsvpStatus = RsvpStatus | "requested" | "declined";

/** The statuses that are an answer to the event — what the wire calls an RSVP. */
export const ANSWER_STATUSES = ["going", "interested", "not_going"] as const;

function viewerRequestFromJson(value: unknown): ViewerRequestRow | null {
  if (value == null) return null;
  const v = (typeof value === "string" ? JSON.parse(value) : value) as {
    status: string;
    note: string | null;
    responseMessage: string | null;
    createdAt: string;
    decidedAt: string | null;
  };
  return {
    status: v.status === "declined" ? "declined" : "pending",
    note: v.note,
    responseMessage: v.responseMessage,
    createdAt: new Date(v.createdAt),
    decidedAt: v.decidedAt == null ? null : new Date(v.decidedAt),
  };
}

export interface EventGroupRow {
  eventId: number;
  id: number;
  name: string;
}

export interface GoingAvatarRow {
  eventId: number;
  /**
   * The person's id. Added for ruling O-21: `UserSummary` is `{id, name,
   * avatar}` and anything addressing a person is ID-ADDRESSED, so an avatar
   * row that carried only a handle could not be serialized onto the v1 wire at
   * all. The handle went with the `/theta` serializer that read it (O-22).
   */
  userId: number;
  name: string | null;
  avatarUploadId: number | null;
  nameVerified: boolean;
}

/**
 * The badge and the list are one decision — and there are TWO discussions.
 *
 * `comment_count` / `commentCount` is the number over an event's discussion,
 * and the ONLY property that makes it worth anything is that the reader can
 * count the same number on the screen underneath it. There were two screens,
 * served by two different readers that did NOT agree about a post held for
 * approval:
 *
 *   "discussionPage"   `eventPostsPage` -> `GET /api/v1/events/{id}/posts`.
 *                      Admits a held ROOT to its author and to a moderator of
 *                      the group it is filed under (`heldPostVisible`) and
 *                      marks it `isHidden: true`, which is the same rule
 *                      `GET /posts/{id}` gives a held GROUP post.
 *
 *   "legacyList"       hard `hidden_at IS NULL` FOR EVERY PRINCIPAL, author
 *                      and moderator included. It was the badge over
 *                      `GET /theta/events/:id/comments`, whose payload had no
 *                      `isHidden` field — a held comment served there would
 *                      have been indistinguishable from a published one — and
 *                      a surface on its way out must not GAIN behaviour.
 *                      Step 4 deleted the route and its reader
 *                      (`listComments`); the ARM SURVIVES because `findEvent`
 *                      still does, for `routes/v1/link-previews.ts`, and a
 *                      link-preview card carries no badge at all. There is no
 *                      list left for this count to disagree with, which is
 *                      exactly why it must not quietly become the other arm:
 *                      the day something reads this badge again, it inherits
 *                      an answer nobody chose. See `findEvent`.
 *
 * So the count is a parameter of the reader, not of the row. This function
 * exists because a round widened the count with `heldPostVisible` and left the
 * legacy list alone — a defensible decision for the LIST, applied to only one
 * half of a pair — and the deployed `EventDiscussion.tsx`, which called both
 * legacy endpoints, then showed the author of a held comment "2 kommentarer"
 * over a list of one, with nothing on the wire to explain the missing row. A
 * count and its collection have to move together or not at all; making the
 * audience an ARGUMENT with no default is how the next caller is made to
 * answer the question instead of inheriting somebody else's answer.
 *
 * `test/api-v1-events.test.ts` pins the surviving pair by asserting the badge
 * against the rows the matching reader actually returns, per principal, rather
 * than against a constant — so moving one without the other is red.
 */
export type CommentAudience = "legacyList" | "discussionPage";

/**
 * `posts` is RLS-filtered on `group_id`, so a viewer is never told how many
 * comments sit in a group they cannot read; the arms below decide only what
 * the HOLD does.
 *
 * The `discussionPage` arm is asked per row depth, because the collection
 * renders roots and replies differently:
 *
 *   a ROOT     is on the page when `heldPostVisible` admits it (unheld for
 *              everyone; held for its author and the group's moderators);
 *   a REPLY    arrives as one of its root's `comments`, assembled by
 *              `commentPreviewsFor` — which since OSO-582 admits a held reply
 *              to the SAME two principals, so this arm asks `heldPostVisible`
 *              of the reply as well; it used to filter `hidden_at IS NULL` for
 *              every principal, and a count that kept doing so would have put
 *              "2 kommentarer" over three rendered rows for a moderator —
 *              AND it only ever renders UNDER A ROOT THIS VIEWER CAN SEE. A
 *              published reply under a HELD root is visible to exactly the
 *              people the root is visible to, and to nobody else; counting it
 *              for everybody put "1 kommentar" over an empty discussion for a
 *              stranger. The root's visibility is therefore asked again, of
 *              the parent row, rather than assumed.
 *
 * One level of nesting is not an assumption: `routes/events.ts` attaches a
 * reply to a reply to the reply's PARENT (`parent.parentId ?? parent.id`) and
 * `insertEventPost` writes roots only, so `parent_id` always points at a root.
 */
function commentCountSql(
  ctx: DataContext,
  audience: CommentAudience,
  /** Root posts only (`postCount`): the discussion's posts, not their comments. */
  rootsOnly = false,
): SQL.Aliased<number> {
  const readable =
    audience === "legacyList"
      ? sql`p.hidden_at IS NULL`
      : sql`(CASE WHEN p.parent_id IS NULL
                  THEN ${heldPostVisible(
                    sql`p.hidden_at`,
                    sql`p.staff_hidden_at`,
                    sql`p.author_id`,
                    sql`p.group_id`,
                    ctx.viewer,
                    { type: sql`p.container_type`, id: sql`p.container_id` },
                  )}
                  ELSE ${heldPostVisible(
                    sql`p.hidden_at`,
                    sql`p.staff_hidden_at`,
                    sql`p.author_id`,
                    sql`p.group_id`,
                    ctx.viewer,
                    { type: sql`p.container_type`, id: sql`p.container_id` },
                  )} AND EXISTS (
                    SELECT 1 FROM posts rp
                     WHERE rp.id = p.parent_id
                       AND rp.container_type = p.container_type
                       AND rp.container_id = p.container_id
                       AND rp.deleted_at IS NULL
                       AND ${publishedSql("rp", ctx.viewer.id)}
                       AND ${heldPostVisible(
                         sql`rp.hidden_at`,
                         sql`rp.staff_hidden_at`,
                         sql`rp.author_id`,
                         sql`rp.group_id`,
                         ctx.viewer,
                         { type: sql`rp.container_type`, id: sql`rp.container_id` },
                       )})
             END)`;

  /**
   * `publishedSql` is outside the arms, because it is true of BOTH of them
   * (OSO-490). A comment waiting on its transcode is on its author's screen
   * and on nobody else's, whichever reader minted this badge — that is not a
   * decision about the HOLD, which is what the arms above are for, and making
   * it one would have given the two audiences two answers to a question they
   * do not differ on. The reply arm asks it of the PARENT as well, for the
   * same reason it asks `heldPostVisible` of the parent: a published reply
   * under a root that has not arrived is on nobody's screen but the root
   * author's, so counting it for everybody puts "1 kommentar" over an empty
   * discussion — the exact failure the reply arm exists to prevent.
   */
  return sql<number>`(
      SELECT count(*)::int FROM posts p
      WHERE p.container_type = 'event' AND p.container_id = ${events.id}
        AND p.deleted_at IS NULL
        AND ${publishedSql("p", ctx.viewer.id)}
        AND ${readable}
        ${rootsOnly ? sql`AND p.parent_id IS NULL` : sql``}
    )`.as(rootsOnly ? "post_count" : "comment_count");
}

function selection<A extends CommentAudience>(ctx: DataContext, audience: A) {
  const viewer = ctx.viewer.id;
  return {
    commentAudience: sql<A>`${audience}::text`.as("comment_audience"),
    id: events.id,
    title: events.title,
    description: events.description,
    descriptionHtml: events.descriptionHtml,
    descriptionBlocks: events.descriptionBlocks,
    faq: events.faq,
    location: events.location,
    locationUrl: events.locationUrl,
    locationLat: events.locationLat,
    locationLng: events.locationLng,
    locationAddress: events.locationAddress,
    groupPin: sql<GroupPin | null>`(
      SELECT json_build_object('lat', gp.lat, 'lng', gp.lng, 'groupId', gp.group_id, 'groupName', gp.name)
        FROM app_event_group_pin(${events.id}, ${events.hostGroupId}, ${viewer}::bigint) gp
       WHERE ${events.locationLat} IS NULL)`
      .mapWith(groupPinFromJson)
      .as("group_pin"),
    startsAt: events.startsAt,
    endsAt: events.endsAt,
    capacity: events.capacity,
    isPrivate: events.isPrivate,
    isPublic: events.isPublic,
    openSignup: sql<boolean>`(${events.openSignup} AND ${eventPublic(events.id, events.isPublic, events.isPrivate, EVENT_ROW)})`.as(
      "open_signup_in_force",
    ),
    signupGroupId: events.signupGroupId,
    // OSO-1228: a soft-deleted group organizes nothing. Its admins can no
    // longer act for it, so a dead organizer would leave the event with
    // nobody who may cancel it or change its groups; it reads as "no group".
    hostGroupId: sql<number | null>`(
      SELECT hgl.id FROM groups hgl
       WHERE hgl.id = ${events.hostGroupId} AND hgl.deleted_at IS NULL)`
      .mapWith(events.hostGroupId)
      .as("host_group_id"),
    coverImageId: events.coverImageId,
    createdAt: events.createdAt,
    authorId: events.authorId,
    creatorId: users.id,
    creatorName: users.name,
    creatorAvatarUploadId: users.avatarUploadId,
    creatorNameVerified: users.nameVerified,
    goingCount: sql<number>`(
      SELECT count(*)::int FROM event_rsvps r
      WHERE r.event_id = ${events.id} AND r.status = 'going'
    )`.as("going_count"),
    interestedCount: sql<number>`(
      SELECT count(*)::int FROM event_rsvps r
      WHERE r.event_id = ${events.id} AND r.status = 'interested'
    )`.as("interested_count"),
    /** Quirk E2: the third answer is real, and v1 reports it. */
    notGoingCount: sql<number>`(
      SELECT count(*)::int FROM event_rsvps r
      WHERE r.event_id = ${events.id} AND r.status = 'not_going'
    )`.as("not_going_count"),
    // An attendance request is not an answer: `viewerRequest` below carries it.
    viewerRsvp:
      viewer == null
        ? sql<null>`NULL::rsvp_status`.as("viewer_rsvp")
        : sql<EventRow["viewerRsvp"]>`(
            SELECT r.status FROM event_rsvps r
            WHERE r.event_id = ${events.id} AND r.user_id = ${viewer}
              AND r.status IN ('going', 'interested', 'not_going')
          )`.as("viewer_rsvp"),
    inviteOnly: events.inviteOnly,
    requestQuestion: events.requestQuestion,
    viewerRequest:
      viewer == null
        ? sql<null>`NULL::json`.as("viewer_request")
        : sql<ViewerRequestRow | null>`(
            SELECT json_build_object(
                     'status', CASE WHEN r.status = 'declined' THEN 'declined' ELSE 'pending' END,
                     'note', r.request_note,
                     'responseMessage', CASE WHEN r.status = 'declined' THEN r.response_message END,
                     'createdAt', r.created_at,
                     'decidedAt', r.decided_at)
              FROM event_rsvps r
             WHERE r.event_id = ${events.id} AND r.user_id = ${viewer}
               AND r.status IN ('requested', 'declined')
          )`
            .mapWith(viewerRequestFromJson)
            .as("viewer_request"),
    pendingRequestCount: sql<number>`(CASE WHEN ${events.inviteOnly} THEN (
      SELECT count(*)::int FROM event_rsvps r
      WHERE r.event_id = ${events.id} AND r.status = 'requested'
    ) ELSE 0 END)`.as("pending_request_count"),
    commentCount: commentCountSql(ctx, audience),
    postCount: commentCountSql(ctx, audience, true),
    series: seriesSql(ctx, null),
    groupless: events.groupless,
    listed: events.listed,
  };
}

/**
 * The list a series is counted on: a group's, the viewer's own (`?attending=me`,
 * OSO-1490), the viewer's Mine (`?whose=mine`, OSO-2357), or several at once,
 * and within a place or without one (OSO-2357): a date counts only where the
 * list would show it.
 */
interface SeriesList {
  groupId?: number | undefined;
  attending?: boolean | undefined;
  mine?: boolean | undefined;
  place?: EventPlace | undefined;
  unplaced?: boolean | undefined;
  /** OSO-2360: only dates with a map point (`GET /events/map`). */
  placed?: boolean | undefined;
  /** The list's time window (`listWindow`), on a date's `starts_at`. */
  window?: ((startsAt: SQLWrapper) => SQL) | undefined;
}

/**
 * OSO-1283: a date `s` of the row's series the viewer may see — undeleted and
 * `eventVisible`, or, for a list, `eventListed` and on that list (in that
 * group, answered by the viewer) — so "+N flere datoer" and "til <dato>"
 * never count or date one they cannot, and a list counts only its own.
 */
function seriesDateSeen(ctx: DataContext, list: SeriesList | null): SQL {
  const viewer = ctx.viewer.id;
  if (list == null) {
    return sql`s.deleted_at IS NULL AND ${eventVisible(sql`s.id`, sql`s.is_private`, sql`s.is_public`, viewer, eventRowSql("s"))}`;
  }
  const inGroup =
    list.groupId == null
      ? sql``
      : sql` AND EXISTS (SELECT 1 FROM event_groups sg WHERE sg.event_id = s.id AND sg.group_id = ${list.groupId})`;
  const answered = !list.attending
    ? sql``
    : viewer == null
      ? sql` AND FALSE`
      : sql` AND ${attendedBy(sql`s.id`, sql`s.author_id`, viewer)}`;
  const mine = !list.mine
    ? sql``
    : viewer == null
      ? sql` AND FALSE`
      : sql` AND ${mineBy(sql`s.id`, eventRowSql("s"), viewer)}`;
  const placed = list.place
    ? sql` AND EXISTS (SELECT 1 FROM ${mapPointRows(SERIES_MAP_ROW, viewer)} smp
                        WHERE ${withinPlace(sql`smp.lat`, sql`smp.lng`, list.place)})`
    : list.unplaced
      ? sql` AND NOT EXISTS (SELECT 1 FROM ${mapPointRows(SERIES_MAP_ROW, viewer)} smp)`
      : list.placed
        ? sql` AND EXISTS (SELECT 1 FROM ${mapPointRows(SERIES_MAP_ROW, viewer)} smp)`
        : sql``;
  const inWindow = list.window ? sql` AND ${list.window(sql`s.starts_at`)}` : sql``;
  return sql`s.deleted_at IS NULL AND ${eventListed(sql`s.id`, sql`s.is_private`, viewer, eventRowSql("s"))}${inGroup}${answered}${mine}${placed}${inWindow}`;
}

/**
 * OSO-2357, `?whose=mine` (decision 1): an event hosted by a group the viewer
 * is a member of, or one they answered going or interested to, created,
 * organize or are invited to. Never a visibility rule: every caller ANDs it
 * with `eventFindable`/`eventListed`, so an answer or a membership left behind
 * does not keep a private event of a group the viewer left.
 *
 * "A member" is `app_user_sees_event_groups(…, true)`, the members-only arm of
 * `eventListed` (an effective membership, drizzle/0184): a definer probe of
 * the one event, so `event_groups`' RLS is not run per row of the table. A
 * group event's co-organizer in force is a member of one of its groups
 * (`app_event_editor_ids`), so only a groupless event needs the organizer arm.
 */
function mineBy(id: SQL, row: EventRowColumns, viewerId: number): SQL {
  return sql`(
      ${row.authorId} = ${viewerId}
      OR EXISTS (
        SELECT 1 FROM event_rsvps mer
         WHERE mer.event_id = ${id}
           AND mer.user_id = ${viewerId}
           AND mer.status IN ('going', 'interested'))
      OR app_user_sees_event_groups(${id}, ${viewerId}::bigint, true)
      OR ${grouplessOrganizer(id, viewerId, row)}
      OR ${eventInvited(id, viewerId, row)}
    )`;
}

/**
 * `?attending=me`: the viewer answered going or interested to the event, or
 * created it — the host is coming — and has not since said they are not going.
 */
function attendedBy(id: SQL, authorId: SQL, viewerId: number): SQL {
  return sql`(
      EXISTS (
        SELECT 1 FROM event_rsvps er
        WHERE er.event_id = ${id}
          AND er.user_id = ${viewerId}
          AND er.status IN ('going', 'interested')
      )
      OR (
        ${authorId} = ${viewerId}
        AND NOT EXISTS (
          SELECT 1 FROM event_rsvps er
          WHERE er.event_id = ${id}
            AND er.user_id = ${viewerId}
            AND er.status NOT IN ('going', 'interested')
        )
      )
    )`;
}

/**
 * `EventRow.series`, over the row itself and the series' other dates the
 * viewer may see (`seriesDateSeen`). `lastStartsAt` is the series' own last
 * date whatever list the row is on — the event page is seeded from list rows —
 * and only `laterCount` is the list's: its "+N flere datoer" (review round 1).
 *
 * `s.deleted_at IS NULL` stands at the top, not inside the OR, so the partial
 * index `events_series_idx` serves it. A deleted row has no series here
 * (HAVING), never a null `lastStartsAt`.
 */
function seriesSql(ctx: DataContext, list: SeriesList | null) {
  return sql<EventSeriesRow | null>`(CASE WHEN ${events.seriesId} IS NULL THEN NULL ELSE (
      SELECT json_build_object(
               'id', ${events.seriesId},
               'repeat', ${events.seriesRepeat},
               'lastStartsAt', max(s.starts_at),
               'laterCount', count(*) FILTER (WHERE s.starts_at > ${events.startsAt}${list ? sql` AND ${seriesDateSeen(ctx, list)}` : sql``}))
        FROM events s
       WHERE s.series_id = ${events.seriesId}
         AND s.deleted_at IS NULL
         AND (s.id = ${events.id} OR (${seriesDateSeen(ctx, null)}))
      HAVING count(*) > 0) END)`
    .mapWith(seriesFromJson)
    .as("series");
}

/**
 * `GET /theta/events/:id`. Null when absent OR invisible — same answer.
 *
 * The legacy badge: `comment_count` is every principal's `hidden_at IS NULL`,
 * which is what `GET /theta/events/:id/comments` returned before Step 4 took
 * the route and `listComments` with it. See `CommentAudience`.
 * `findEventForDiscussionPage` is the /api/v1 twin and the ONLY difference
 * between them is which reader the badge has to agree with.
 *
 * `routes/v1/link-previews.ts` is now the only caller, and it is correct here
 * because a link-preview card carries `{title, startsAt, location, imageUrl}`
 * and no badge at all — nothing reads the count this function computes. If the
 * card ever grows one, this moves to the twin rather than the badge changing
 * arms underneath it.
 */
export async function findEvent(
  ctx: DataContext,
  id: number,
): Promise<EventRow<"legacyList"> | null> {
  return findEventRow(ctx, id, "legacyList");
}

/**
 * The same row for `/api/v1`, with the badge that agrees with
 * `eventPostsPage` — a held ROOT counted for its author and for a moderator,
 * a published reply counted only for the people its root is visible to.
 *
 * Two functions and not an optional argument, deliberately: an option with a
 * default is a question a caller can fail to answer, and the last round's
 * regression was exactly a caller inheriting the other surface's answer.
 */
export async function findEventForDiscussionPage(
  ctx: DataContext,
  id: number,
): Promise<EventRow<"discussionPage"> | null> {
  return findEventRow(ctx, id, "discussionPage");
}

/**
 * The row as it stands after a write — because the READ rule can be the thing
 * the write just changed.
 *
 * `PATCH /events/{id}` ends the way both edit routes used to: apply the patch,
 * then read the event back and serialize it. Re-asking `eventVisible` there
 * asks a question the caller already answered on the way in — and the answer
 * can have MOVED IN BETWEEN, because `isPrivate` and `groupIds` are two of the
 * inputs the predicate reads.
 *
 * Measured on this tree, on both surfaces of the day, before this function
 * existed — the `/theta` half is quoted because it is the second, independent
 * measurement of one bug, not because that route still exists. Platform
 * staff (`canEdit` was `isStaff || author || group admin` then; the staff arm
 * went with OSO-517) editing a public event in a public group they held no
 * membership in:
 *
 *   PATCH /api/v1/events/{id} {"isPrivate": true}
 *       -> 500 internalError.  `findEventForDiscussionPage` returned null, the
 *          handler's `if (!row) throw new Problem("internalError")` fired.
 *   PUT   /theta/events/{id}  {"is_private": true}
 *       -> 404 "Begivenheden blev ikke fundet." from the SECOND
 *          `visibleEvent(ctx, id)` in the handler.
 *
 * and in both cases `request.data`'s transaction rolled the write back, so the
 * edit did not happen: `events.is_private` was still `false`. A group ADMIN
 * of the same event gets 200 and the row changes; only a principal whose
 * read authority is not an ACTIVE membership loses it by acting. Staff no
 * longer edits at all (OSO-517); the class is not empty for that — an author
 * who has since left the group still holds `is_author`, and `is_author` is
 * not a membership.
 *
 * `eventVisible` does not gain a staff arm, and that is the deliberate half:
 * `events_all` carries `OR app_is_staff()` where `app_can_see_group_content`
 * does not, so the explicit predicate in this file is the only thing between a
 * platform admin and a secret group's event, and ruling 3 keeps it that way.
 * The fix is not "the editor may read every event"; it is "the principal who
 * was authorised to make this change may read the result of it".
 *
 * So the gate is the union, `eventVisible OR canEdit`, and it is strictly
 * WIDER than what was there — an editor who could already read the result
 * still can, so no read that worked stops working. `canEdit` comes from
 * `eventViewerFactsFor`, the SAME query `can.edit` is computed from, rather
 * than a second spelling of the rule.
 */
export async function findEditedEventForDiscussionPage(
  ctx: DataContext,
  id: number,
): Promise<EventRow<"discussionPage"> | null> {
  return findEventRow(ctx, id, "discussionPage", await editorGate(ctx, id));
}

/**
 * The same row behind `eventListed` rather than `eventVisible` — for what is
 * INSIDE an event: its discussion and its attendee sheet. A public event
 * (OSO-785) opens its page to anybody with the link and nothing more, so these
 * reads are absent to a viewer whose only way in is `eventPublic`.
 */
export async function findListedEventForDiscussionPage(
  ctx: DataContext,
  id: number,
): Promise<EventRow<"discussionPage"> | null> {
  return findEventRow(ctx, id, "discussionPage", eventListed(events.id, events.isPrivate, ctx.viewer.id, EVENT_ROW));
}

/**
 * The events a page of feed cards announces (OSO-1209), in one statement,
 * behind `eventListed`: a card in a feed is a listing, not a visit by address.
 * The card's own eligibility rule (`syncEventAnnouncements`) already keeps a
 * card out of every feed whose readers may not list its event; this gate is
 * the second half, so an event that stopped being listable is simply absent
 * and its card falls back to the stored body.
 */
export async function findListedEventsForCards(
  ctx: DataContext,
  ids: number[],
): Promise<EventRow<"discussionPage">[]> {
  if (ids.length === 0) return [];
  const rows = await ctx.tx
    .select(selection(ctx, "discussionPage"))
    .from(events)
    .leftJoin(users, eq(users.id, events.authorId))
    .leftJoin(uploads, eq(uploads.id, events.coverImageId))
    .where(
      and(
        inArray(events.id, ids),
        isNull(events.deletedAt),
        eventListed(events.id, events.isPrivate, ctx.viewer.id, EVENT_ROW),
      ),
    );
  return rows as EventRow<"discussionPage">[];
}

/**
 * `eventVisible OR canEdit`, resolved to one of the two before the read.
 *
 * Two statements rather than one predicate because `canEdit` is a LATERAL over
 * `event_groups` that `eventViewerFactsFor` already spells correctly, and a
 * second spelling of an authorisation rule is how a capability and its route
 * drift apart (D11). It runs inside the same transaction as the write.
 */
async function editorGate(ctx: DataContext, id: number): Promise<SQL> {
  const facts = await eventViewerFactsFor(ctx, [id]);
  if (facts.get(id)?.canEdit === true) return sql`true`;
  return eventVisible(events.id, events.isPrivate, events.isPublic, ctx.viewer.id, EVENT_ROW);
}

async function findEventRow<A extends CommentAudience>(
  ctx: DataContext,
  id: number,
  audience: A,
  gate: SQL = eventVisible(events.id, events.isPrivate, events.isPublic, ctx.viewer.id, EVENT_ROW),
): Promise<EventRow<A> | null> {
  const rows = await ctx.tx
    .select(selection(ctx, audience))
    .from(events)
    .leftJoin(users, eq(users.id, events.authorId))
    .leftJoin(uploads, eq(uploads.id, events.coverImageId))
    .where(and(eq(events.id, id), isNull(events.deletedAt), gate))
    .limit(1);

  return (rows[0] as EventRow<A> | undefined) ?? null;
}

/**
 * The groups an event appears in, for a batch of events.
 *
 * Filtered by `groupExists`, the page rule — the shell rule, not the content
 * rule. Since OSO-932 that names a SKJULT co-host to anybody who can see the
 * event, exactly as it names a private one: a host chip is a link the hosts
 * published by co-hosting, not a listing, and Skjult hides a group from
 * listings only (`src/db/visibility.ts`).
 */
export async function groupsForEvents(
  ctx: DataContext,
  eventIds: number[],
): Promise<EventGroupRow[]> {
  if (eventIds.length === 0) return [];
  const rows = await ctx.tx
    .select({
      eventId: eventGroups.eventId,
      id: groups.id,
      name: groups.name,
    })
    .from(eventGroups)
    .innerJoin(groups, eq(groups.id, eventGroups.groupId))
    .where(
      and(
        inArray(eventGroups.eventId, eventIds),
        isNull(groups.deletedAt),
        groupExists(groups.id, ctx.viewer.id),
      ),
    )
    // In the order the groups were linked: clients open `groups[0]`, and the
    // event reminder names the same one. By group id until OSO-883 made ids
    // random.
    .orderBy(asc(eventGroups.eventId), asc(eventGroups.createdAt), asc(groups.id));
  return rows as EventGroupRow[];
}

/**
 * WHAT A WRITE INTO AN EVENT'S DISCUSSION IS HELD TO — the strictest rule
 * among every group the event is shared in (2026-10-07):
 *
 *   approval      any group in approval mode holds the post for approval
 *   anonymous     allowed only when every group allows it
 *   words         every group's word list, together
 *   role          the writer's highest role in any of the groups — a
 *                 moderator of one of them is a moderator of the event
 *
 * Group rules and words come from `app_event_group_rules` /
 * `app_event_moderation_words` (drizzle/0090), which read past the RLS that
 * hides another group's settings from a writer in only one of them; both
 * answer nothing to someone who cannot see the event.
 */
export interface EventWriteRules {
  groupIds: number[];
  approval: boolean;
  allowAnonymous: boolean;
  words: string[];
  role: "member" | "moderator" | "admin" | null;
}

export async function eventWriteRules(
  ctx: DataContext,
  eventId: number,
): Promise<EventWriteRules> {
  const rules = await ctx.tx.execute<{
    group_id: string | number;
    moderation_mode: string;
    allow_anonymous_posts: boolean;
  }>(sql`SELECT group_id, moderation_mode, allow_anonymous_posts FROM app_event_group_rules(${eventId})`);
  const groupIds = rules.map((r) => Number(r.group_id));
  const words = (
    await ctx.tx.execute<{ word: string }>(sql`SELECT word FROM app_event_moderation_words(${eventId})`)
  ).map((r) => r.word);
  let role: EventWriteRules["role"] = null;
  if (ctx.viewer.id != null && groupIds.length > 0) {
    const roles = await ctx.tx
      .select({ role: effectiveMemberships.effectiveRole })
      .from(effectiveMemberships)
      .where(
        and(
          eq(effectiveMemberships.userId, ctx.viewer.id),
          inArray(effectiveMemberships.groupId, groupIds),
        ),
      );
    const rank = { member: 1, moderator: 2, admin: 3 } as const;
    for (const r of roles) {
      if (r.role && (role == null || rank[r.role] > rank[role])) role = r.role;
    }
  }
  return {
    groupIds,
    approval: rules.some((r) => r.moderation_mode === "approval_mode"),
    allowAnonymous: rules.length > 0 && rules.every((r) => r.allow_anonymous_posts),
    words,
    role,
  };
}

/**
 * The active members of every group an event is shared in, by group — the
 * candidates for the notifications about a post in its discussion
 * (`app_event_member_ids`, drizzle/0090: past the RLS that hides another
 * group's member list from a writer in only one of them).
 *
 * AND ITS ATTENDEES (OSO-785): somebody going to a public event reads and
 * writes its discussion member or not, so they hear about it as a member
 * does. One who is a member of none of the groups is filed under the event's
 * first group, where they hold no settings of their own — so their own
 * account-wide settings decide, as for anybody without a group override.
 */
export async function eventMemberIds(
  ctx: DataContext,
  eventId: number,
): Promise<{ groupId: number; userId: number }[]> {
  const rows = await ctx.tx.execute<{ group_id: string | number; user_id: string | number }>(
    sql`SELECT group_id, user_id FROM app_event_member_ids(${eventId})`,
  );
  const members = rows.map((r) => ({ groupId: Number(r.group_id), userId: Number(r.user_id) }));
  const attendees = await ctx.tx.execute<{ group_id: string | number | null; user_id: string | number }>(sql`
    SELECT (SELECT ega.group_id FROM event_groups ega
             WHERE ega.event_id = ema.id
             ORDER BY ega.created_at, ega.group_id LIMIT 1) AS group_id,
           emr.user_id
      FROM events ema
      JOIN event_rsvps emr ON emr.event_id = ema.id
     WHERE ema.id = ${eventId}
       AND ${eventPublic(sql`ema.id`, sql`ema.is_public`, sql`ema.is_private`, eventRowSql("ema"))}
       AND emr.status IN ('going', 'interested')`);
  const known = new Set(members.map((m) => m.userId));
  for (const a of attendees) {
    if (a.group_id == null || known.has(Number(a.user_id))) continue;
    members.push({ groupId: Number(a.group_id), userId: Number(a.user_id) });
  }
  // OSO-1643: a groupless event has no members; its discussion's people are
  // its organizers and attendees, filed under the host group it is written in
  // (where nobody holds settings, so their own account-wide ones decide).
  if (members.length === 0) {
    const people = await grouplessPeopleIds(ctx, eventId);
    if (people.length > 0) {
      const host = await hostGroupId(ctx);
      for (const userId of people) members.push({ groupId: host, userId });
    }
  }
  return members;
}

/**
 * OSO-1643: the people of a GROUPLESS event's discussion (D6, D9, D10): its
 * author, its co-organizers in force, and everybody going or interested whom
 * the organizers have not removed. Empty for a group event. A removal deletes
 * the person's answer and editor grant, so the removal probe is a second
 * lock on a door already shut.
 */
export async function grouplessPeopleIds(ctx: DataContext, eventId: number): Promise<number[]> {
  const rows = await ctx.tx.execute<{ user_id: string | number }>(sql`
    SELECT gpp.user_id FROM (
      SELECT gpe.author_id AS user_id FROM events gpe
       WHERE gpe.id = ${eventId} AND gpe.groupless AND gpe.author_id IS NOT NULL
      UNION
      SELECT ged.user_id FROM app_event_editor_ids(${eventId}) ged
       WHERE EXISTS (SELECT 1 FROM events gpx WHERE gpx.id = ${eventId} AND gpx.groupless)
      UNION
      SELECT gpr.user_id FROM event_rsvps gpr
        JOIN events gpv ON gpv.id = gpr.event_id AND gpv.groupless
       WHERE gpr.event_id = ${eventId}
         AND gpr.status IN ('going', 'interested')
    ) gpp
     WHERE NOT EXISTS (SELECT 1 FROM event_removals gpm
                        WHERE gpm.event_id = ${eventId} AND gpm.user_id = gpp.user_id)
     ORDER BY gpp.user_id`);
  return rows.map((r) => Number(r.user_id));
}

/**
 * OSO-1643: the one group every groupless event's discussion is filed under
 * (`groups.system_role = 'event_host'`, drizzle/0178). Never read from
 * `groups`, which hides it from every reader: named by its marker through a
 * definer function. Throws when the migration has not made it.
 */
export async function hostGroupId(ctx: DataContext): Promise<number> {
  const rows = await ctx.tx.execute<{ id: string | number | null }>(
    sql`SELECT app_event_host_group_id() AS id`,
  );
  const id = rows[0]?.id;
  if (id == null) throw new Error("the event host group is missing (drizzle/0178)");
  return Number(id);
}

/**
 * OSO-1643 (D8): take a person off a groupless event. Their answer and any
 * co-organizer grant go; the row keeps them from answering again or reading
 * the discussion until `restoreToEvent`. Idempotent. The caller has checked
 * the viewer may (`can.removeAttendees`) and that `userId` is not the author.
 */
export async function removeFromEvent(
  ctx: DataContext,
  input: { eventId: number; userId: number; removedById: number },
): Promise<void> {
  // The same row lock an RSVP, a request and a sign-up take first: without it
  // one that read "not removed" before this commits could land after the
  // deletes below and survive the removal it raced.
  await lockEventForRsvp(ctx, input.eventId, input.userId);
  await ctx.tx
    .insert(eventRemovals)
    .values({ eventId: input.eventId, userId: input.userId, removedById: input.removedById })
    .onConflictDoNothing();
  await ctx.tx
    .delete(eventRsvps)
    .where(and(eq(eventRsvps.eventId, input.eventId), eq(eventRsvps.userId, input.userId)));
  await ctx.tx
    .delete(eventEditors)
    .where(and(eq(eventEditors.eventId, input.eventId), eq(eventEditors.userId, input.userId)));
}

/**
 * OSO-1643: is `userId` going or interested in the event, and not removed
 * from it? A groupless event's co-organizer has to be: having answered is
 * their consent to being named on its public page.
 */
export async function isActiveAttendee(ctx: DataContext, eventId: number, userId: number): Promise<boolean> {
  const rows = await ctx.tx.execute<{ attending: boolean }>(sql`
    SELECT EXISTS (SELECT 1 FROM event_rsvps aar
                    WHERE aar.event_id = ${eventId} AND aar.user_id = ${userId}
                      AND aar.status IN ('going', 'interested'))
           AND NOT app_event_removed(${eventId}, ${userId}) AS attending`);
  return rows[0]?.attending === true;
}

/** OSO-1643 (D8): is `userId` removed from the event, whoever is asking. */
export async function isRemovedFromEvent(ctx: DataContext, eventId: number, userId: number): Promise<boolean> {
  const rows = await ctx.tx.execute<{ removed: boolean }>(
    sql`SELECT app_event_removed(${eventId}, ${userId}) AS removed`,
  );
  return rows[0]?.removed === true;
}

/** OSO-1643 (D8): undo a removal. They may answer again; nothing else comes back. */
export async function restoreToEvent(
  ctx: DataContext,
  input: { eventId: number; userId: number },
): Promise<void> {
  await ctx.tx
    .delete(eventRemovals)
    .where(and(eq(eventRemovals.eventId, input.eventId), eq(eventRemovals.userId, input.userId)));
}

/**
 * A groupless event moved into a group: its removals go with its groupless
 * shape. From here the group's membership decides who is in, and a removal
 * row would otherwise keep shutting someone out of a group event, where
 * nothing lists it or undoes it.
 */
export async function clearEventRemovals(ctx: DataContext, eventId: number): Promise<void> {
  await ctx.tx.delete(eventRemovals).where(eq(eventRemovals.eventId, eventId));
}

/** OSO-1643 (D8): who the organizers removed, newest first. Organizers only, by RLS. */
export async function eventRemovalsFor(
  ctx: DataContext,
  eventId: number,
): Promise<{ userId: number; removedAt: Date }[]> {
  return ctx.tx
    .select({ userId: eventRemovals.userId, removedAt: eventRemovals.createdAt })
    .from(eventRemovals)
    .where(eq(eventRemovals.eventId, eventId))
    .orderBy(desc(eventRemovals.createdAt), asc(eventRemovals.userId));
}

/**
 * THE GROUPS HOSTING AN EVENT THIS VIEWER MAY NOT SEE — for the page a
 * non-member lands on from a private event's link, which names the group so
 * they can ask to join it. Ids from `app_event_host_groups` (drizzle/0089),
 * which reads past RLS and leaves out a secret group the viewer is not in;
 * names under the viewer's own `groupExists`, in the function's order.
 * Empty when the event does not exist or is deleted — the caller's 404.
 */
export async function hostGroupsForHiddenEvent(
  ctx: DataContext,
  eventId: number,
): Promise<{ id: number; name: string }[]> {
  const idRows = await ctx.tx.execute<{ group_id: string | number }>(
    sql`SELECT group_id FROM app_event_host_groups(${eventId})`,
  );
  const ids = idRows.map((r) => Number(r.group_id));
  if (ids.length === 0) return [];
  const rows = await ctx.tx
    .select({ id: groups.id, name: groups.name })
    .from(groups)
    .where(and(inArray(groups.id, ids), isNull(groups.deletedAt), groupExists(groups.id, ctx.viewer.id)));
  const byId = new Map(rows.map((r) => [Number(r.id), { id: Number(r.id), name: r.name }]));
  return ids.flatMap((id) => byId.get(id) ?? []);
}

/**
 * Which of these events a stranger could open — the whole page in one
 * statement.
 *
 * `eventVisible(..., null)` is the SAME predicate the media ACL evaluates for
 * an event cover (`src/data/media.ts`) and the same one `GET /events` applies
 * to a signed-out caller, asked here for the ANONYMOUS viewer rather than for
 * `ctx.viewer`. It is therefore a property of the EVENT, identical for
 * everyone who is served the row, which is why it does not live in `can`.
 *
 * `events.is_private` alone does not answer it, and that is the reason this
 * read exists at all: an event that is not private but is hosted only in a
 * private group is visible to its members and to nobody else, so a link to it
 * is dead in a stranger's hands while the flag says "public".
 *
 * Only ever asked about rows the viewer has already been served, so RLS on
 * `events` cannot narrow the answer; the inner arms read `event_groups` (whose
 * policy is the viewer's own view of this event) and PUBLIC `groups`, which
 * `groups_select` admits for everybody.
 */
export async function publiclyVisibleEvents(
  ctx: DataContext,
  eventIds: number[],
): Promise<Set<number>> {
  const ids = [...new Set(eventIds)];
  if (ids.length === 0) return new Set();

  // `evp` appears once, and every correlation is written qualified — the
  // alias-shadowing lesson `eventViewerFactsFor` states at length.
  const rows = await ctx.tx.execute<{ id: string | number }>(sql`
    SELECT evp.id
      FROM events evp
     WHERE evp.id IN (${sql.join(
       ids.map((id) => sql`${id}`),
       sql`, `,
     )})
       AND ${eventVisible(sql`evp.id`, sql`evp.is_private`, sql`evp.is_public`, null, eventRowSql("evp"))}
  `);

  return new Set([...rows].map((r) => Number(r.id)));
}

/**
 * The first five "going" attendees per event — the avatar row on the card.
 *
 * One window function instead of one query per event. Note the bare
 * `IN ${eventIds}`: drizzle already renders a JS array as a parenthesised
 * parameter list, so adding parentheses of your own emits a row constructor
 * and Postgres refuses it.
 *
 * NOTHING FOR AN ANONYMOUS VIEWER — OSO-695. The row is the first page of
 * `GET /events/{id}/rsvps`, which is signed-in only, and an `Event` is served
 * signed out; so the rule is applied HERE, where the rows are read, the way
 * `contentRepo.pollVotersByOption` applies its own — not in a caller that
 * could forget it. The counts on the event are unaffected: a count is not a
 * person.
 *
 * And nothing for a viewer the event is not LISTED to (OSO-785): a public
 * event opens to strangers, its attendees do not — the same `eventListed`
 * that gates `GET /events/{id}/rsvps`.
 */
export async function goingAvatars(
  ctx: DataContext,
  eventIds: number[],
  perEvent = 5,
): Promise<GoingAvatarRow[]> {
  if (eventIds.length === 0 || ctx.viewer.id == null) return [];
  const rows = await ctx.tx.execute<{
    event_id: number;
    user_id: number;
    name: string | null;
    avatar_upload_id: number | null;
    name_verified: boolean;
  }>(sql`
    SELECT event_id, user_id, name, avatar_upload_id, name_verified FROM (
      SELECT r.event_id, u.id AS user_id, u.name, u.avatar_upload_id, u.name_verified,
             row_number() OVER (PARTITION BY r.event_id ORDER BY r.created_at, r.id) AS rn
      FROM event_rsvps r
      JOIN users u ON u.id = r.user_id
      JOIN events gae ON gae.id = r.event_id
      WHERE r.status = 'going' AND r.event_id IN ${eventIds}
        AND ${eventListed(sql`gae.id`, sql`gae.is_private`, ctx.viewer.id, eventRowSql("gae"))}
    ) ranked
    WHERE rn <= ${perEvent}
    ORDER BY event_id, rn
  `);

  return [...rows].map((r) => ({
    eventId: Number(r.event_id),
    userId: Number(r.user_id),
    name: r.name,
    avatarUploadId: r.avatar_upload_id == null ? null : Number(r.avatar_upload_id),
    nameVerified: Boolean(r.name_verified),
  }));
}

// writes

export interface NewEvent {
  authorId: number;
  title: string;
  description: string | null;
  descriptionHtml: string | null;
  descriptionBlocks: Block[] | null;
  faq: EventFaqItem[];
  location: string | null;
  locationUrl: string | null;
  point?: Point | null;
  address?: string | null;
  startsAt: Date;
  endsAt: Date | null;
  coverImageId: number | null;
  capacity: number | null;
  isPrivate: boolean;
  isPublic: boolean;
  openSignup: boolean;
  signupGroupId: number | null;
  /** OSO-1228: the organizing group, or null. */
  hostGroupId: number | null;
  /** "Efter invitation" (drizzle/0124). */
  inviteOnly: boolean;
  /** OSO-1340, or null. */
  requestQuestion: string | null;
  /** Empty for a groupless event, and only for one. */
  groupIds: number[];
  /** OSO-1643. */
  groupless: boolean;
  listed: boolean;
}

/**
 * Which of `groupIds` the viewer is an ACTIVE member of.
 *
 * The route compares the answer with what it was given: creating or moving an
 * event into a group you are not a member of is refused. The plugin checked
 * this on create and forgot to on update, so an event could be moved into any
 * group whose id you could guess (registered divergence E4).
 */
export async function activeMembershipGroupIds(
  ctx: DataContext,
  groupIds: number[],
): Promise<number[]> {
  const viewer = ctx.viewer.id;
  if (viewer == null || groupIds.length === 0) return [];
  const rows = await ctx.tx
    .select({ id: memberships.groupId })
    .from(memberships)
    .where(
      and(
        inArray(memberships.groupId, groupIds),
        eq(memberships.userId, viewer),
        eq(memberships.status, "active"),
      ),
    );
  return rows.map((r) => Number(r.id));
}

/** Whether `userId` is an ACTIVE member of a group hosting the event. */
export async function isActiveMemberOfHost(
  ctx: DataContext,
  eventId: number,
  userId: number,
): Promise<boolean> {
  const rows = await ctx.tx
    .select({ id: memberships.id })
    .from(eventGroups)
    .innerJoin(memberships, eq(memberships.groupId, eventGroups.groupId))
    .where(
      and(
        eq(eventGroups.eventId, eventId),
        eq(memberships.userId, userId),
        eq(memberships.status, "active"),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

/** Which of `groupIds` exist and are visible as shells to the viewer. */
export async function existingGroupIds(
  ctx: DataContext,
  groupIds: number[],
): Promise<number[]> {
  if (groupIds.length === 0) return [];
  const rows = await ctx.tx
    .select({ id: groups.id })
    .from(groups)
    .where(
      and(
        inArray(groups.id, groupIds),
        isNull(groups.deletedAt),
        groupExists(groups.id, ctx.viewer.id),
      ),
    );
  return rows.map((r) => Number(r.id));
}

/**
 * A cover image the caller owns — and the contradiction this settles.
 *
 * The bug: for the life of the port, three statements of this rule disagreed.
 * `routes/events.ts#resolveCover` said "Ownership is NOT required"; quirk E12
 * recorded that as a deliberate decision ("a cover image is decoration");
 * the SQL below has always read `AND uploads.user_id = :viewer`, i.e.
 * ownership IS required, and it returns false outright for an anonymous
 * viewer. One of the three was wrong and nothing could tell which, because
 * every test that exercised it uploaded the file as the caller.
 *
 * Settled for v1: ownership IS required, the code was right, and the two
 * comments were wrong. §1.11 makes an upload "owned by the author, unconsumed
 * and SCOPE-COMPATIBLE" the rule for every file that becomes part of
 * something, and `422 attachmentNotOwned` / `notOwned` are in the closed
 * problem vocabulary for exactly this. "Decoration" is not a category the
 * upload ACL has: `src/data/media.ts` derives a file's tier from what
 * references it, so attaching somebody else's upload as an event cover
 * republishes their file under an event's visibility — which is the same
 * cross-scope promotion the batch-1 review found on post attachments.
 *
 * This function is the ownership half. The SCOPE half is `scopeAdmits(row,
 * {scope: "cover", target: <one of the event's groups>})` in the route, over
 * the vocabulary batch 1 froze — `cover` is spelled "a group's or an event's
 * cover image, in that group" and `canWriteToScope("cover", groupId)` is its
 * write-side twin, already satisfied by `assertGroupsWritable` requiring an
 * active membership in every named group. Hence the scope columns come back
 * with the row rather than a bare boolean.
 *
 * `legacy` rows pass the scope test (every migrated upload is one), so this
 * does not break re-attaching a file that predates the vocabulary.
 *
 * The FK (`ON DELETE SET NULL`) is still what keeps the reaper off a live
 * cover (PR #108); checking here only buys a 422 instead of a constraint
 * violation surfacing as a 500.
 */
export interface OwnedUploadRow {
  id: number;
  scopeType: string;
  scopeId: number | null;
}

export async function findOwnedUpload(
  ctx: DataContext,
  uploadId: number,
): Promise<OwnedUploadRow | null> {
  const viewer = ctx.viewer.id;
  if (viewer == null) return null;
  const rows = await ctx.tx
    .select({
      id: uploads.id,
      scopeType: uploads.scopeType,
      scopeId: uploads.scopeId,
    })
    .from(uploads)
    .where(and(eq(uploads.id, uploadId), eq(uploads.userId, viewer)))
    .limit(1);
  const row = rows[0];
  return row ? { id: Number(row.id), scopeType: row.scopeType, scopeId: row.scopeId } : null;
}

export async function createEvent(
  ctx: DataContext,
  input: NewEvent,
): Promise<number> {
  const [row] = await ctx.tx
    .insert(events)
    .values({
      authorId: input.authorId,
      title: input.title,
      description: input.description,
      descriptionHtml: input.descriptionHtml,
      descriptionBlocks: input.descriptionBlocks,
      faq: input.faq,
      location: input.location,
      locationUrl: input.locationUrl,
      locationLat: roundPoint(input.point)?.lat ?? null,
      locationLng: roundPoint(input.point)?.lng ?? null,
      locationAddress: input.address ?? null,
      startsAt: input.startsAt,
      endsAt: input.endsAt,
      coverImageId: input.coverImageId,
      capacity: input.capacity,
      isPrivate: input.isPrivate,
      isPublic: input.isPublic,
      openSignup: input.openSignup,
      signupGroupId: input.signupGroupId,
      hostGroupId: input.hostGroupId,
      inviteOnly: input.inviteOnly,
      requestQuestion: input.requestQuestion,
      groupless: input.groupless,
      listed: input.listed,
    })
    .returning({ id: events.id });

  const id = row?.id;
  if (id == null) throw new Error("event insert returned no row");

  if (input.groupIds.length > 0) {
    await ctx.tx
      .insert(eventGroups)
      .values(input.groupIds.map((groupId) => ({ eventId: id, groupId })));
  }

  return Number(id);
}

/**
 * OSO-1283: make the just-created `ids` one series, named after the first.
 * After the inserts because the first id is the series id.
 */
export async function linkSeries(ctx: DataContext, ids: number[], repeat: SeriesRepeat): Promise<void> {
  await ctx.tx
    .update(events)
    .set({ seriesId: ids[0]!, seriesRepeat: repeat })
    .where(inArray(events.id, ids));
}

/**
 * OSO-1283 "Alle kommende": this event and every later date of its series that
 * is not deleted, in date order; just this one for a lone event. The route asks
 * its own read and edit rules of each.
 */
export async function seriesFrom(
  ctx: DataContext,
  id: number,
): Promise<{ id: number; startsAt: Date }[]> {
  const rows = await ctx.tx.execute<{ id: string; starts_at: string }>(sql`
    SELECT s.id, s.starts_at::text AS starts_at
      FROM events e
      JOIN events s ON s.series_id = e.series_id AND s.deleted_at IS NULL
                   AND (s.starts_at, s.id) >= (e.starts_at, e.id)
     WHERE e.id = ${id} AND e.series_id IS NOT NULL AND e.deleted_at IS NULL
     ORDER BY s.starts_at, s.id`);
  return [...rows].map((r) => ({ id: Number(r.id), startsAt: new Date(r.starts_at) }));
}

/**
 * OSO-1283: the date a series' one feed card moves to when the dates `ids`
 * (`ids[0]` the one the editor is on) are about to be deleted and one of them
 * holds it: the series' first date not among them. Null when no card goes, or
 * no date is left.
 */
export async function seriesCardHeir(ctx: DataContext, ids: number[]): Promise<number | null> {
  const list = sql.join(ids.map((id) => sql`${id}`), sql`, `);
  const rows = await ctx.tx.execute<{ id: string }>(sql`
    SELECT s.id
      FROM events d
      JOIN events s ON s.series_id = d.series_id AND s.deleted_at IS NULL AND s.id NOT IN (${list})
     WHERE d.id = ${ids[0]!}
       AND EXISTS (SELECT 1 FROM posts c WHERE c.event_id IN (${list}) AND c.deleted_at IS NULL)
     ORDER BY s.starts_at, s.id
     LIMIT 1`);
  const row = [...rows][0];
  return row ? Number(row.id) : null;
}

/**
 * OSO-1283: for each deleted date of a series among `ids`, the series' first
 * remaining date: where its "new series" notification now links, as its card
 * moved there (`seriesCardHeir`).
 */
export async function liveSeriesDates(ctx: DataContext, ids: number[]): Promise<Map<number, number>> {
  if (ids.length === 0) return new Map();
  const rows = await ctx.tx.execute<{ id: string; live: string | null }>(sql`
    SELECT d.id, (SELECT s.id FROM events s
                   WHERE s.series_id = d.series_id AND s.deleted_at IS NULL
                   ORDER BY s.starts_at, s.id LIMIT 1) AS live
      FROM events d
     WHERE d.id IN (${sql.join(ids.map((id) => sql`${id}`), sql`, `)})
       AND d.deleted_at IS NOT NULL AND d.series_id IS NOT NULL`);
  return new Map([...rows].filter((r) => r.live != null).map((r) => [Number(r.id), Number(r.live)]));
}

export interface EventPatch {
  title?: string;
  description?: string | null;
  descriptionHtml?: string | null;
  descriptionBlocks?: Block[] | null;
  faq?: EventFaqItem[];
  location?: string | null;
  locationUrl?: string | null;
  locationLat?: number | null;
  locationLng?: number | null;
  locationAddress?: string | null;
  startsAt?: Date;
  endsAt?: Date | null;
  coverImageId?: number | null;
  capacity?: number | null;
  isPrivate?: boolean;
  isPublic?: boolean;
  openSignup?: boolean;
  signupGroupId?: number | null;
  hostGroupId?: number | null;
  inviteOnly?: boolean;
  requestQuestion?: string | null;
  /** OSO-1643: a groupless event's "Vis på Theta". */
  listed?: boolean;
  /** Only ever `false`: a groupless event moved into a group, for good (`PATCH groupIds`). */
  groupless?: false;
}

export async function updateEvent(
  ctx: DataContext,
  id: number,
  patch: EventPatch,
): Promise<void> {
  if (Object.keys(patch).length === 0) return;
  await ctx.tx.update(events).set(patch).where(eq(events.id, id));
}

/**
 * Replace an event's groups, and re-point its existing discussion posts at the
 * new primary group.
 *
 * The re-point is not optional: `posts.group_id` is what the RLS policy tests,
 * and `posts_enforce_container` requires it to be one of the event's groups.
 * Leaving old comments pointing at a group the event no longer appears in
 * would leave the denormalisation lying — which is the one thing it may never
 * do.
 */
export async function replaceEventGroups(
  ctx: DataContext,
  eventId: number,
  groupIds: number[],
): Promise<void> {
  // A diff, the new rows FIRST. `event_groups_all` checks every row written
  // against `app_can_see_event`, which reads these very rows: emptying the set
  // before refilling it made the event invisible mid-write to anyone whose
  // sight of it is a group rather than authorship, and refused a non-creator
  // organizer's every change (OSO-1228).
  //
  // The cards are synced once BEFORE the change, without a body (it only
  // retires what is already ineligible): `app_sync_event_cards` checks its
  // caller against the groups as they are now and remembers them for the
  // transaction, so the sync after the edit still admits an organizer whose
  // standing was the group this call removes (review round 2).
  await syncEventAnnouncements(ctx, eventId, null, { created: false });
  const had = (
    await ctx.tx
      .select({ groupId: eventGroups.groupId })
      .from(eventGroups)
      .where(eq(eventGroups.eventId, eventId))
  ).map((r) => Number(r.groupId));
  const added = groupIds.filter((id) => !had.includes(id));
  const removed = had.filter((id) => !groupIds.includes(id));
  if (added.length > 0) {
    await ctx.tx.insert(eventGroups).values(added.map((groupId) => ({ eventId, groupId })));
  }
  if (removed.length > 0) {
    await ctx.tx
      .delete(eventGroups)
      .where(and(eq(eventGroups.eventId, eventId), inArray(eventGroups.groupId, removed)));
  }

  const primary = await primaryGroupId(ctx, eventId);
  if (primary == null) return;

  await ctx.tx
    .update(posts)
    .set({ groupId: primary })
    .where(
      and(
        eq(posts.containerType, "event"),
        eq(posts.containerId, eventId),
        sql`${posts.groupId} <> ${primary}`,
      ),
    );
}

/**
 * WHAT AN EVENT'S SIGN-UP SETTINGS REST ON (OSO-785), read after a write so the
 * route can hold them to the state the write produced: whether the event is
 * public right now — `eventPublic` itself, not a re-spelling — its stored
 * settings, and its hosting groups.
 */
export interface SignupState {
  isPublicNow: boolean;
  openSignup: boolean;
  signupGroupId: number | null;
  groupIds: number[];
}

export async function signupState(ctx: DataContext, id: number): Promise<SignupState | null> {
  const rows = await ctx.tx.execute<{
    open_signup: boolean;
    signup_group_id: string | number | null;
    is_public_now: boolean;
    group_ids: (string | number)[];
  }>(sql`
    SELECT sse.open_signup, sse.signup_group_id,
           ${eventPublic(sql`sse.id`, sql`sse.is_public`, sql`sse.is_private`, eventRowSql("sse"))} AS is_public_now,
           ARRAY(SELECT ssg.group_id FROM event_groups ssg WHERE ssg.event_id = sse.id) AS group_ids
      FROM events sse
     WHERE sse.id = ${id}`);
  const row = [...rows][0];
  if (!row) return null;
  return {
    isPublicNow: Boolean(row.is_public_now),
    openSignup: Boolean(row.open_signup),
    signupGroupId: row.signup_group_id == null ? null : Number(row.signup_group_id),
    groupIds: (row.group_ids ?? []).map(Number),
  };
}

/** The group an open sign-up may join, as the event's page offers it. */
export interface SignupGroupRow {
  eventId: number;
  id: number;
  name: string;
  /** For `joinNeedsApproval` — whether joining makes a PENDING request. */
  privacyLevel: "public_group" | "private_group" | "secret_group";
  requiresApproval: boolean;
  /** The viewer's own row there, any status; null for none (or anonymous). */
  viewerStatus: MemberStatus | null;
}

/**
 * The sign-up group of every event on a page that has one, with the viewer's
 * standing in it. Named under `groupExists`, the shell rule — as a host chip
 * is. `"groups"."id"` is spelled out in the subquery: drizzle leaves a column
 * unqualified in a one-table select, and inside `FROM memberships` a bare
 * `"id"` is the membership's (see `eventViewerFactsFor`).
 */
export async function signupGroupsFor(
  ctx: DataContext,
  rows: { id: number; openSignup: boolean; signupGroupId: number | null }[],
): Promise<SignupGroupRow[]> {
  const wanted = rows.filter((r) => r.openSignup && r.signupGroupId != null);
  if (wanted.length === 0) return [];
  const groupIds = [...new Set(wanted.map((r) => r.signupGroupId as number))];
  const viewer = ctx.viewer.id;
  const found = await ctx.tx
    .select({
      id: groups.id,
      name: groups.name,
      privacyLevel: groups.privacyLevel,
      requiresApproval: groups.requiresApproval,
      viewerStatus:
        viewer == null
          ? sql<null>`NULL::text`
          : sql<MemberStatus | null>`(
              SELECT sgm.status::text FROM memberships sgm
               WHERE sgm.group_id = "groups"."id" AND sgm.user_id = ${viewer})`,
    })
    .from(groups)
    .where(and(inArray(groups.id, groupIds), isNull(groups.deletedAt), groupExists(groups.id, viewer)));
  const byId = new Map(found.map((g) => [Number(g.id), g]));
  return wanted.flatMap((r) => {
    const g = byId.get(r.signupGroupId as number);
    if (!g) return [];
    return [{
      eventId: r.id,
      id: Number(g.id),
      name: g.name,
      privacyLevel: g.privacyLevel,
      requiresApproval: g.requiresApproval,
      viewerStatus: (g.viewerStatus as MemberStatus | null) ?? null,
    }];
  });
}

/**
 * Soft delete. Nothing is erased; every read filters `deleted_at IS NULL`.
 * The event's feed cards (OSO-1209) go with it, in the same transaction, so
 * the feeds' `?ifChanged=` tokens move and the cards leave every screen —
 * ALL of them, including those in groups the deleting editor cannot read
 * (`app_sync_event_cards` is SECURITY DEFINER for exactly that).
 */
export async function softDeleteEvent(
  ctx: DataContext,
  id: number,
): Promise<void> {
  await ctx.tx.update(events).set({ deletedAt: new Date() }).where(eq(events.id, id));
  await syncEventAnnouncements(ctx, id, null, { created: false });
}

/** The stored body of an event's feed card — what an app without the card shows. */
export interface AnnouncementBody {
  bodyRaw: string;
  bodyHtml: string;
  bodyBlocks: Block[];
}

/**
 * THE EVENT'S CARD IN EACH OF ITS GROUPS' FEEDS (OSO-1209).
 *
 * A card is an ordinary top-level group post, authored by the event's
 * creator, so the feeds, their cursors, their `?ifChanged=` tokens, the
 * frozen order, unread and the app's offline copy all take it as they take
 * any post. It is written here and not through `publishPost`, on purpose: the
 * event has already notified its audience (`notifyEventCreated`), and the card
 * must not notify them a second time, nor have a group's bot answer it.
 *
 * The work is `app_sync_event_cards` (drizzle/0119), SECURITY DEFINER: which
 * groups are eligible, the three idempotent steps, and why it cannot run as
 * the caller's own SQL — an editor need not be able to read every group the
 * event is shared in — are written there, once. A null `body` only retires
 * the cards that are no longer eligible (the event deleted, a group made
 * open).
 */
export async function syncEventAnnouncements(
  ctx: DataContext,
  eventId: number,
  body: AnnouncementBody | null,
  opts: { created: boolean },
): Promise<void> {
  await ctx.tx.execute(sql`SELECT app_sync_event_cards(
    ${eventId}::bigint,
    ${body?.bodyRaw ?? null}::text,
    ${body?.bodyHtml ?? null}::text,
    ${body ? JSON.stringify(body.bodyBlocks) : null}::jsonb,
    ${opts.created}::boolean)`);
}

/**
 * The event's live card posts (OSO-1610), as the caller may read them. An
 * editor who cannot read one of the event's groups does not see that group's
 * card here, so that group's chat gets no card from this editor's edit.
 */
export async function eventCardPostIds(ctx: DataContext, eventId: number): Promise<number[]> {
  const rows = await ctx.tx.execute<{ id: string }>(sql`
    SELECT p.id::text AS id FROM posts p
     WHERE p.event_id = ${eventId} AND p.deleted_at IS NULL
     ORDER BY p.id`);
  return [...rows].map((r) => Number(r.id));
}

/**
 * A group's privacy changed (OSO-1209): retire the cards of its events that
 * its readers may no longer list — a members-only event's card in a group
 * that just became open. Called by the group PATCH, whose caller is an admin
 * of the group and therefore an editor of every event shared in it.
 */
export async function syncGroupEventCards(ctx: DataContext, groupId: number): Promise<void> {
  await ctx.tx.execute(sql`
    SELECT app_sync_event_cards(eg.event_id, NULL::text, NULL::text, NULL::jsonb, false)
      FROM event_groups eg
     WHERE eg.group_id = ${groupId}
       AND EXISTS (SELECT 1 FROM posts c WHERE c.event_id = eg.event_id AND c.group_id = ${groupId}
                     AND c.deleted_at IS NULL)`);
}

/**
 * The discussion group — one spelling, correlated on whatever names the event.
 *
 * Every post carries a denormalised `group_id`; that is what makes the RLS
 * policy a single-column test and what `posts_enforce_container` insists is
 * really one of the event's groups. An event may hang off several, so ONE has
 * to be chosen: the MOST PERMISSIVE (public < private < secret), lowest id as
 * the tie-break — quirk E5, against the plugin's `event_groups.first`, which
 * was insertion order and could file the discussion in the most restrictive
 * group by accident.
 *
 * It is a fragment and not two queries on purpose. `primaryGroupId` (what
 * `replaceEventGroups` re-points with) and `eventViewerFactsFor` (what `can`
 * and the /api/v1 write gate read) both need this row, and two spellings of
 * one selection rule is how the capability and the write end up disagreeing —
 * which is precisely the bug the batch-4 review found here.
 *
 * `privacy_level` rides along because the ATTACHMENT rule needs it; see
 * `discussionGroupWiderThanEvent` below.
 */
function discussionGroupSelect(eventIdExpr: SQL): SQL {
  // OSO-1643: a groupless event has no `event_groups` rows; its discussion is
  // filed under the host group, which no reader can see (`groups_select`), so
  // it is named by `app_event_host_group_id()` rather than read.
  return sql`(
    SELECT dsel.id, dsel.privacy_level FROM (
      SELECT grp.id AS id, grp.privacy_level::text AS privacy_level
        FROM event_groups egr
        JOIN groups grp ON grp.id = egr.group_id
       WHERE egr.event_id = ${eventIdExpr}
         AND grp.deleted_at IS NULL
      UNION ALL
      SELECT app_event_host_group_id(), 'secret_group'
        FROM events egl
       WHERE egl.id = ${eventIdExpr} AND egl.groupless
    ) dsel
     ORDER BY array_position(
                ARRAY['public_group','private_group','secret_group']::text[],
                dsel.privacy_level),
              dsel.id
     LIMIT 1)`;
}

/**
 * What is this viewer to this event? — one query for a whole page.
 *
 * D11 requires the `can` block on a representation to come from the SAME
 * predicate the route enforces, and `src/modules/content/capabilities.ts`
 * states the shape that has to take: the capability function is PURE over
 * facts already loaded. Two per-event queries existed (`canEditEvent`, and an
 * `isMemberOfAnyEventGroup` with no callers at all), so a twenty-row page with
 * a `can` block would have run forty extra statements — and `assemble.ts`
 * batches the CONTENT side tables and knows nothing about events.
 *
 * So every fact an event capability needs is read once, for the whole page,
 * here. `eventCapabilities()` in src/modules/events/capabilities.ts is then a
 * pure function of them and of the row.
 *
 * The rules reproduced, exactly:
 *
 *   canEdit      the CREATOR (of an event a group organizes: while an active
 *                member of one of its live groups, as a co-editor), an
 *                active `admin` of one of the event's live groups,
 *                or a CO-EDITOR in force (OSO-1228: an `event_editors` row
 *                whose person is an active member of one of the groups —
 *                `app_event_editor_ids`, so a leave drops it and a rejoin
 *                brings it back). A moderator is NOT enough and that is
 *                deliberate — an event spans groups, so a moderator of one
 *                could otherwise rewrite an event belonging to another. It
 *                reads `events.author_id`, the column, rather than a joined
 *                user row. Not platform staff (OSO-517).
 *   canDelete    OSO-1228. While a GROUP organizes the event: an active
 *                admin of THAT group, and nobody else — its creator is an
 *                ordinary editor of it from then on, and so is an admin of
 *                another of its groups (or anyone could take a group's event
 *                over by sharing it into a group they run; anyone may create
 *                one). While no group organizes it: the creator, or an admin
 *                of one of its groups. Never a co-editor.
 *   canManageEditors
 *                who may add and remove co-editors and change the event's
 *                groups (`PATCH groupIds`) — the same principals as
 *                `canDelete`, for the same reason: an editor edits the event
 *                and does not decide who runs it. Who may change the
 *                organizing group itself is `settleHost`, which comes to the
 *                same people.
 *   isMember     an ACTIVE membership row in one of the event's LIVE groups.
 *                Nothing weaker: not an inherited parent admin, not staff.
 *                This is the predicate `PUT /events/{id}/rsvp` enforces and
 *                the one `isMemberOfAnyEventGroup` used to state and nothing
 *                called. It is NOT the comment rule — see below.
 *
 *   discussionGroupId
 *                the ONE group the discussion is filed under, or null when
 *                every hosting group has been soft-deleted.
 *   isDiscussionMember
 *                an ACTIVE membership row in THAT group.
 *
 * Why commenting is `isDiscussionMember` and not `isMember`: the capability
 * said "active member of ANY hosting group", the gate checked the same thing,
 * and the WRITE filed the post under the discussion group —
 * three statements of what was supposed to be one rule. On a multi-group event
 * they came apart in both directions:
 *
 *   · a member of only the NON-primary group was advertised `can.comment:
 *     true` and then answered `409 conflict` with a message naming nothing,
 *     because `findGroupForWrite` could not see the group the post was headed
 *     for; and
 *   · where they COULD see it — a private group's member commenting on an
 *     event co-hosted by a public group — the post was written into a group
 *     they have never been a member of, with their image landing in that
 *     group's media gallery. Ruling 4 ("participating in a group is
 *     membership, in a public group too") is the rule the route claimed to
 *     enforce; checking membership against one group and writing into another
 *     does not enforce it.
 *
 * One predicate now: you may write in an event's discussion exactly when you
 * hold an active membership in the group that discussion is filed under. It is
 * what `can.comment` reports and what the 403 tests, and the write uses the
 * SAME `discussionGroupId` the predicate was computed from. A null
 * `discussionGroupId` makes it false, which retires the reachable `409` the
 * route used to answer for an event whose groups were all deleted.
 *
 * `discussionGroupWiderThanEvent` — the attachment arm.
 * TRUE when `groupVisible(discussionGroup)` admits people `eventVisible` does
 * not, which is exactly one shape: a PRIVATE event whose discussion group is a
 * PUBLIC group.
 *
 * Derived, not guessed. `postVisible` IS `groupVisible` (see
 * src/db/visibility.ts), so anything keyed on a post's denormalised `group_id`
 * answers `groupVisible(discussionGroup)`:
 *
 *   · a NON-private event is visible to anyone who can see ANY hosting group,
 *     and the discussion group is one of them — so `groupVisible(dg) ⟹
 *     eventVisible`. The group key is a SUBSET. Nothing leaks.
 *   · a PRIVATE event needs an effective membership in a hosting group.
 *     `groupVisible(dg)` is `dg is public OR effectiveMembership(dg)`. The
 *     membership arm implies `eventVisible`; the "dg is public" arm does not.
 *     That arm — and only that arm — is the leak.
 *
 * What it is for: `POST /events/{id}/posts` is the first writer in the system
 * that puts `post_attachments` rows on a `container_type = 'event'` post, and
 * on this one shape the row's ACL would be wider than its subject.
 *
 * The readers have since learned about containers — this header used to say
 * `listGroupAttachmentsPage`, `listGroupMediaPosts` and the
 * `post_attachments` branch of `referencedAndVisible` carry no container
 * predicate, and measured against this tree all three do
 * (`postContainerVisible` / `postReadable`), as does the media TIER that
 * decides whether the bytes are served without a session. So does every
 * `/posts/*` reader: `GET /posts/{root}/comments` and
 * `GET /posts/{root}/reactions`, which this domain measured as an anonymous
 * leak and reported, both answer 404 now for the principal the event refuses.
 *
 * What keeps the refusal is that the DATABASE still does not know: `posts_all
 * USING app_can_see_group_content(group_id)` is the group arm alone, and
 * `post_attachments_all` defers to it, so this invariant is the one in the
 * system with no RLS backstop under its predicate. The derivation, the
 * reader-by-reader measurement and the exit condition (a container arm on
 * `app_can_see_post`) live in `modules/events/capabilities.ts`, once.
 */
export interface EventViewerFacts {
  canEdit: boolean;
  canDelete: boolean;
  canManageEditors: boolean;
  /** OSO-1228: the viewer switched this event's notifications off. */
  muted: boolean;
  isMember: boolean;
  /** The group the discussion is filed under, or null if there is none left. */
  discussionGroupId: number | null;
  /** An ACTIVE membership row in `discussionGroupId`. The comment rule. */
  isDiscussionMember: boolean;
  /**
   * OSO-1105: the viewer is suspended in `discussionGroupId` until then. The
   * discussion is filed under that group, so writing in it is writing there.
   */
  discussionSuspendedUntil: Date | null;
  /** A PRIVATE event filed under a PUBLIC group: the attachment ACL widens. */
  discussionGroupWiderThanEvent: boolean;
  /**
   * OSO-785: going or interested to a PUBLIC event — the attendee arm of
   * `eventListed`, which reads and writes the discussion member or not.
   */
  isAttendee: boolean;
  /** `eventListed` for this viewer: may read the discussion and the attendees. */
  isListed: boolean;
  /**
   * On the invite list of an event that is invite-only now, as a signed-in,
   * ACTIVE account (`eventInvited`) — checked at RSVP time, not cached.
   */
  isInvited: boolean;
  /** OSO-1643: the event is in no group. */
  groupless: boolean;
  /** OSO-1643: the author or a co-organizer in force of a GROUPLESS event (`grouplessOrganizer`). */
  isOrganizer: boolean;
  /** OSO-1643 (D8): the organizers took the viewer off this event. */
  isRemoved: boolean;
  /**
   * On an organisation's vouch alone (drizzle/0217): may the viewer answer it
   * and write in its discussion (any of its groups in the vouch)? True for
   * everybody else. Organising it needs every group, and is folded into
   * `canEdit`, `canDelete`, `canManageEditors` and `isOrganizer`.
   */
  vouchReaches: boolean;
}

/**
 * The facts for an event that is not in the map — never an accidental grant.
 *
 * A constant and not a function, and that is the honest shape rather than a
 * dodge. It used to be an exported no-argument function, which broke
 * `test/chokepoint.test.ts`: every EXPORTED FUNCTION in `src/data` must take
 * `ctx: DataContext` first, because that is what makes "a repository read that
 * forgot the viewer" unrepresentable. Giving this one a `ctx` it would never
 * read would have satisfied the letter of that rule and destroyed its meaning
 * — the parameter is the marker of a database read, and this touches no
 * database. It is the zero value of `EventViewerFacts`, so it is a frozen
 * value, and the chokepoint keeps its teeth.
 */
export const NO_EVENT_VIEWER_FACTS: EventViewerFacts = Object.freeze({
  canEdit: false,
  canDelete: false,
  canManageEditors: false,
  muted: false,
  isMember: false,
  discussionGroupId: null,
  isDiscussionMember: false,
  discussionSuspendedUntil: null,
  discussionGroupWiderThanEvent: false,
  // Nothing is refused for a vouch where nothing is granted anyway.
  vouchReaches: true,
  isAttendee: false,
  isListed: false,
  isInvited: false,
  groupless: false,
  isOrganizer: false,
  isRemoved: false,
});

export async function eventViewerFactsFor(
  ctx: DataContext,
  eventIds: number[],
): Promise<Map<number, EventViewerFacts>> {
  const facts = new Map<number, EventViewerFacts>();
  const ids = [...new Set(eventIds)];
  if (ids.length === 0) return facts;

  const viewer = ctx.viewer.id;
  const idList = sql.join(
    ids.map((id) => sql`${id}`),
    sql`, `,
  );

  /**
   * Every correlation is written as `evt.id`, and every alias is three letters
   * and unique. Neither is a style choice.
   *
   * Drizzle renders a column reference UNQUALIFIED (`"id"`) when the query it
   * builds has a single table in its FROM. Inside a correlated subquery over
   * `event_groups JOIN memberships`, a bare `"id"` resolves INNERMOST FIRST
   * and lands on the membership row, so `event_id = "id"` silently became
   * "this event's group has a membership row whose id equals the event id" —
   * false almost always and TRUE BY COINCIDENCE when the two sequences line
   * up, which is exactly what a fresh test database does. This statement is
   * written as raw SQL for that reason, plus one more: it needs a LATERAL,
   * which the query builder has no arm for.
   *
   * The alias discipline is the second half of the same lesson, and
   * src/data/media.ts states it: an alias reused across nesting levels
   * SHADOWS the outer one, and `x.id = x.id` is always true. `evt`, `egr`,
   * `grp`, `egm`, `mgr`, `agr`, `mem`, `dmb`, `dsu`, `dgr`, `edi`, `emu`,
   * `hmb`, `hgr`, `lgm`, `lgr` and `lmb` appear once each.
   */
  const memberOfAnyGroup =
    viewer == null
      ? sql`false`
      : sql`EXISTS (
          SELECT 1 FROM event_groups egm
          JOIN groups mgr ON mgr.id = egm.group_id AND mgr.deleted_at IS NULL
          JOIN memberships mem ON mem.group_id = egm.group_id
          WHERE egm.event_id = evt.id
            AND mem.user_id = ${viewer}
            AND mem.status = 'active'
        )`;

  // A soft-deleted group's admins run nothing in it, and so organize nothing
  // through it (review round 2).
  const adminOfAnyGroup =
    viewer == null
      ? sql`false`
      : sql`EXISTS (
          SELECT 1 FROM event_groups egm
          JOIN groups agr ON agr.id = egm.group_id AND agr.deleted_at IS NULL
          JOIN memberships mem ON mem.group_id = egm.group_id
          WHERE egm.event_id = evt.id
            AND mem.user_id = ${viewer}
            AND mem.status = 'active'
            AND mem.role = 'admin'
        )`;

  // OSO-1228: an ACTIVE membership in a LIVE group the event is in — the rule
  // a co-editor's grant holds under (`app_event_editor_ids`), asked of the
  // creator of an event a group organizes.
  const memberOfLiveGroup =
    viewer == null
      ? sql`false`
      : sql`EXISTS (
          SELECT 1 FROM event_groups lgm
          JOIN groups lgr ON lgr.id = lgm.group_id AND lgr.deleted_at IS NULL
          JOIN memberships lmb ON lmb.group_id = lgm.group_id
          WHERE lgm.event_id = evt.id
            AND lmb.user_id = ${viewer}
            AND lmb.status = 'active'
        )`;

  // OSO-1228: an active admin of THE organizing group, the one group whose
  // admins call off a group's event and appoint its editors.
  const adminOfHostGroup =
    viewer == null
      ? sql`false`
      : sql`EXISTS (
          SELECT 1 FROM memberships hmb
          WHERE hmb.group_id = evt.host_group_id
            AND hmb.user_id = ${viewer}
            AND hmb.status = 'active'
            AND hmb.role = 'admin'
        )`;

  const memberOfDiscussionGroup =
    viewer == null
      ? sql`false`
      : sql`(dgr.id IS NOT NULL AND EXISTS (
          SELECT 1 FROM memberships dmb
          WHERE dmb.group_id = dgr.id
            AND dmb.user_id = ${viewer}
            AND dmb.status = 'active'
        ))`;

  const discussionSuspension =
    viewer == null
      ? sql`NULL::timestamptz`
      : sql`(SELECT dsu.suspended_until FROM memberships dsu
              WHERE dsu.group_id = dgr.id
                AND dsu.user_id = ${viewer}
                AND ${suspensionInForce(sql`dsu.status`, sql`dsu.suspended_until`)})`;

  // The viewer's own vouch, once (drizzle/0217): nearly always false, and then nothing more is asked.
  const vouchOnly = viewer == null ? sql`false` : sql`(SELECT ${vouchedOnlySql(sql`${viewer}::bigint`)})`;

  const rows = await ctx.tx.execute<{
    id: string | number;
    is_author: boolean;
    is_admin: boolean;
    is_editor: boolean;
    is_hosted: boolean;
    is_host_admin: boolean;
    is_live_member: boolean;
    is_muted: boolean;
    is_member: boolean;
    discussion_group_id: string | number | null;
    is_discussion_member: boolean;
    discussion_suspended_until: string | Date | null;
    discussion_group_wider: boolean;
    is_attendee: boolean;
    is_listed: boolean;
    is_invited: boolean;
    groupless: boolean;
    is_organizer: boolean;
    is_removed: boolean;
    vouch_any: boolean;
    vouch_every: boolean;
  }>(sql`
    SELECT evt.id AS id,
           ${viewer == null ? sql`false` : sql`(evt.author_id = ${viewer})`}
             AS is_author,
           ${adminOfAnyGroup} AS is_admin,
           ${viewer == null ? sql`false` : sql`EXISTS (SELECT 1 FROM app_event_editor_ids(evt.id) edi WHERE edi.user_id = ${viewer})`}
             AS is_editor,
           EXISTS (SELECT 1 FROM groups hgr WHERE hgr.id = evt.host_group_id AND hgr.deleted_at IS NULL)
             AS is_hosted,
           ${adminOfHostGroup} AS is_host_admin,
           ${memberOfLiveGroup} AS is_live_member,
           ${viewer == null ? sql`false` : sql`EXISTS (SELECT 1 FROM event_mutes emu WHERE emu.event_id = evt.id AND emu.user_id = ${viewer})`}
             AS is_muted,
           ${memberOfAnyGroup} AS is_member,
           dgr.id AS discussion_group_id,
           ${memberOfDiscussionGroup} AS is_discussion_member,
           ${discussionSuspension} AS discussion_suspended_until,
           COALESCE(
             evt.is_private AND dgr.privacy_level::text = 'public_group',
             false
           ) AS discussion_group_wider,
           ${eventAttendee(sql`evt.id`, viewer, eventRowSql("evt"))} AS is_attendee,
           ${eventListed(sql`evt.id`, sql`evt.is_private`, viewer, eventRowSql("evt"))} AS is_listed,
           ${eventInvited(sql`evt.id`, viewer, eventRowSql("evt"))} AS is_invited,
           evt.groupless AS groupless,
           ${grouplessOrganizer(sql`evt.id`, viewer, eventRowSql("evt"))} AS is_organizer,
           ${viewer == null ? sql`false` : removedFromEvent(sql`evt.id`, viewer)} AS is_removed,
           CASE WHEN ${vouchOnly} THEN NOT app_vouched_may_write('event', evt.id) ELSE false END AS vouch_any,
           CASE WHEN ${vouchOnly} THEN NOT app_vouched_may_write('event_organiser', evt.id) ELSE false END AS vouch_every
      FROM events evt
      LEFT JOIN LATERAL ${discussionGroupSelect(sql`evt.id`)} AS dgr ON true
     WHERE evt.id IN (${idList})
  `);

  for (const row of rows) {
    // NOT platform staff in any of the three (OSO-517): a site admin is an
    // ordinary user in a group they hold no role in, and an event belongs to
    // its groups.
    // A group's event is its admins' alone; an admin of a group the event is
    // merely shared in is an editor of it, or could take it over by adding a
    // group of their own.
    // NAMED FOR WHAT THEY REFUSE: true is "outside the vouch" (drizzle/0217).
    const outsideVouch = Boolean(row.vouch_any);
    const notOrganising = Boolean(row.vouch_every);
    const organizes =
      !notOrganising && (row.is_hosted ? Boolean(row.is_host_admin) : Boolean(row.is_author) || Boolean(row.is_admin));
    facts.set(Number(row.id), {
      // The creator of a GROUP's event is one of its editors, and holds the
      // pen as they do: while a member of one of its groups. Their own event
      // stays theirs whatever their memberships.
      canEdit:
        !notOrganising &&
        ((Boolean(row.is_author) && (!row.is_hosted || Boolean(row.is_live_member))) ||
          Boolean(row.is_admin) ||
          Boolean(row.is_editor)),
      canDelete: organizes,
      canManageEditors: organizes,
      muted: Boolean(row.is_muted),
      isMember: Boolean(row.is_member),
      discussionGroupId:
        row.discussion_group_id == null ? null : Number(row.discussion_group_id),
      isDiscussionMember: Boolean(row.is_discussion_member),
      discussionSuspendedUntil:
        row.discussion_suspended_until == null ? null : new Date(row.discussion_suspended_until),
      discussionGroupWiderThanEvent: Boolean(row.discussion_group_wider),
      isAttendee: Boolean(row.is_attendee),
      isListed: Boolean(row.is_listed),
      isInvited: Boolean(row.is_invited),
      groupless: Boolean(row.groupless),
      isOrganizer: !notOrganising && Boolean(row.is_organizer),
      isRemoved: Boolean(row.is_removed),
      vouchReaches: !outsideVouch,
    });
  }
  return facts;
}

// RSVPs

export type RsvpStatus = "going" | "interested" | "not_going";

export async function setRsvp(
  ctx: DataContext,
  eventId: number,
  userId: number,
  status: RsvpStatus,
): Promise<void> {
  await ctx.tx
    .insert(eventRsvps)
    .values({ eventId, userId, status })
    .onConflictDoUpdate({
      target: [eventRsvps.eventId, eventRsvps.userId],
      set: { status, updatedAt: new Date() },
    });
}

/**
 * Retract an ANSWER. Never an attendance request: a pending one is withdrawn
 * by `DELETE /events/{id}/attendance-request`, and a declined one is not its
 * owner's to delete — a delete would let them ask again.
 */
export async function removeRsvp(
  ctx: DataContext,
  eventId: number,
  userId: number,
): Promise<void> {
  await ctx.tx
    .delete(eventRsvps)
    .where(
      and(
        eq(eventRsvps.eventId, eventId),
        eq(eventRsvps.userId, userId),
        inArray(eventRsvps.status, [...ANSWER_STATUSES]),
      ),
    );
}

export interface RsvpSummary {
  going: number;
  interested: number;
  /** Quirk E2 — the third answer is real and v1 reports it. */
  notGoing: number;
  viewerStatus: RsvpStatus | null;
}

export async function rsvpSummary(
  ctx: DataContext,
  eventId: number,
): Promise<RsvpSummary> {
  const viewer = ctx.viewer.id;
  const rows = await ctx.tx
    .select({
      going: sql<number>`count(*) FILTER (WHERE ${eventRsvps.status} = 'going')::int`,
      interested: sql<number>`count(*) FILTER (WHERE ${eventRsvps.status} = 'interested')::int`,
      notGoing: sql<number>`count(*) FILTER (WHERE ${eventRsvps.status} = 'not_going')::int`,
      viewerStatus:
        viewer == null
          ? sql<null>`NULL::rsvp_status`
          : sql<RsvpStatus | null>`max(${eventRsvps.status}::text) FILTER (WHERE ${eventRsvps.userId} = ${viewer}
              AND ${eventRsvps.status} IN ('going', 'interested', 'not_going'))`,
    })
    .from(eventRsvps)
    .where(eq(eventRsvps.eventId, eventId));

  const row = rows[0];
  return {
    going: row?.going ?? 0,
    interested: row?.interested ?? 0,
    notGoing: row?.notGoing ?? 0,
    viewerStatus: (row?.viewerStatus as RsvpStatus | null) ?? null,
  };
}

// the discussion

/**
 * The group an event's discussion posts hang off, resolved on its own.
 *
 * Its one caller is now `replaceEventGroups`, in this file. The legacy comment
 * route used to call it too and is gone; this is not a stranded reader.
 * Re-pointing existing comments after an event's groups change has no viewer
 * facts in hand — there is no request-shaped read to piggyback on — so it has
 * to ask for the primary group directly.
 *
 * It is `discussionGroupSelect` and nothing else, so the re-point and the
 * write gate cannot file a comment in two different groups. /api/v1's WRITE
 * path does not call this: `eventViewerFactsFor` already carries the same id,
 * read in the SAME statement that decided whether the caller may write there
 * at all, and asking twice is how the capability and the write drift apart.
 */
async function primaryGroupId(
  ctx: DataContext,
  eventId: number,
): Promise<number | null> {
  const rows = await ctx.tx.execute<{ id: string | number | null }>(
    sql`SELECT dgr.id AS id FROM ${discussionGroupSelect(sql`${eventId}`)} AS dgr`,
  );
  const id = rows[0]?.id;
  return id == null ? null : Number(id);
}

/**
 * How many files in this discussion are readable by more people than the event
 * is — the whole invariant in one predicate, asked of the ROWS.
 *
 * `can.commentWithAttachment` refuses the WRITE that would put a file under a
 * discussion group whose audience is wider than the event's. An EDIT reaches
 * the same state with no write at all — moving the event into a public group
 * re-points the discussion's denormalised `group_id` there, or flipping
 * `isPrivate` narrows the event without narrowing the group — so
 * `PATCH /events/{id}` re-asks the invariant AFTER applying the change, in the
 * same transaction, and rolls back if it now fails.
 *
 * It used to be two halves and one of them was viewer-shaped.
 * This was `eventPostAttachmentCount` — "are there ANY files" — AND'ed at the
 * route with `eventViewerFactsFor(...).discussionGroupWiderThanEvent`. That
 * second half is computed through `discussionGroupSelect`, a LATERAL over
 * `event_groups`, and `event_groups_all` is `USING (app_can_see_event(...))`
 * with NO staff arm — where `events_all` has one. So for PLATFORM STAFF, on a
 * PRIVATE event, the LATERAL matched nothing and the fact came back
 * `discussionGroupId: null, discussionGroupWiderThanEvent: false`.
 *
 * MEASURED on this tree: `PATCH /api/v1/events/{id} {"isPrivate": true}` as a
 * site admin, on a public event in a public group holding one uploaded file,
 * SKIPPED the refusal entirely — `false && …` — where the identical request
 * from a group admin answers 409. The invariant a capability advertises was
 * off for exactly the principal who is not a member of anything. It was
 * masked, not survived: the read-back a few lines later then 404'd for the
 * same RLS reason and the transaction rolled back, so the leak arrived as a
 * 500. Fixing that read-back (see `findEditedEventForDiscussionPage`)
 * uncovered this.
 *
 * So the predicate is asked of the files themselves. The question is "is any
 * file in this discussion keyed to an audience wider than the event", and
 * every column that answers it is on the rows already:
 * a `post_attachments` row is found through `posts.group_id`, its ACL is
 * therefore `groupVisible(that group)`, and per
 * `discussionGroupWiderThanEvent`'s derivation the ONLY shape where that
 * exceeds `eventVisible` is a PRIVATE event whose group is PUBLIC. No
 * `event_groups` read, so no RLS arm to be missing; `posts` and `groups` are
 * both filtered on a PUBLIC group here, which admits every principal there is,
 * staff included.
 *
 * It is deliberately narrower than the old pair in one case, and that case is
 * a false positive being retired: a file on a post filed under a PRIVATE or
 * SECRET group inside a private event is not over-published — its group key is
 * a SUBSET of the event's audience — and the old check refused the edit for it
 * anyway, because "any file at all" is not the question. (`replaceEventGroups`
 * re-points every discussion post at the primary group, so the mixed state is
 * not one this system produces; the narrowing is about being able to state the
 * rule, not about a shape in the data.)
 *
 * No viewer predicate, and that is the point. This is the right-hand side of a
 * post-condition, not a read: nothing here reaches a wire, and the failure
 * mode of a post-condition is the OPPOSITE of a read's — an UNDERCOUNT admits
 * the edit and republishes the files. Every other reader in this file was
 * swept the other way (`postReadable` where it was `groupVisible` alone); this
 * one says why it is not, and `test/api-v1-events.test.ts` asks it directly as
 * platform staff, the principal RLS is least likely to admit.
 */
export async function overPublishedAttachmentCount(
  ctx: DataContext,
  eventId: number,
): Promise<number> {
  const rows = await ctx.tx
    .select({ total: sql<number>`count(*)::int` })
    .from(postAttachments)
    .innerJoin(posts, eq(posts.id, postAttachments.postId))
    .innerJoin(groups, eq(groups.id, posts.groupId))
    .innerJoin(events, eq(events.id, posts.containerId))
    .where(
      and(
        sql`${posts.containerType} = 'event'`,
        eq(posts.containerId, eventId),
        isNull(posts.deletedAt),
        isNull(groups.deletedAt),
        isNull(events.deletedAt),
        sql`${events.isPrivate}`,
        sql`${groups.privacyLevel} = 'public_group'`,
      ),
    );
  return rows[0]?.total ?? 0;
}

/**
 * `isMemberOfAnyEventGroup` USED TO BE HERE, and it had ZERO callers anywhere
 * in the tree — a predicate stating the RSVP rule that nothing asked. §2.8 #73
 * makes that rule real (`member`), so it is not deleted as dead code but
 * MOVED: `eventViewerFactsFor().isMember` is the same EXISTS, batched for a
 * page, and it is what `PUT /events/{id}/rsvp` and `can.rsvp` read.
 *
 * It is not the comment rule, and briefly being used as one is what the
 * batch-4 review found: `POST /events/{id}/posts` files its post under the
 * DISCUSSION group, so "member of ANY hosting group" gated a write into a
 * group the writer need not belong to. That predicate is
 * `isDiscussionMember`, one field over, and the write uses the group id read
 * in the same statement.
 */

export interface CommentReactionRow {
  postId: number;
  emoji: string;
  url: string | null;
  count: number;
  mine: boolean;
}

/**
 * Reaction tallies for a batch of comments, plus whether they are the viewer's.
 *
 * It carries the visibility predicate itself, and that is not redundancy.
 * This is a post-keyed FAN-OUT: it is handed ids and answers about them. Both
 * of its shapes were "clean as called" — the `/theta` list produced the ids
 * and that list was gated — and that is exactly the reasoning that produced
 * this batch's original critical: a reader whose safety is a property of its
 * CALLER is safe until somebody adds a second caller. `src/data` is the
 * chokepoint, so the rule is asked here, of each row, over `posts`:
 * `postReadable` = the group half AND the container half (`eventVisible`), so
 * a stranger who can see a public hosting group but not its PRIVATE event
 * cannot learn how a comment inside it was received by naming its id.
 *
 * The hold is not asked here, deliberately: which held rows exist on a screen
 * is the LIST's decision (the `/theta` list showed none to anybody; the
 * /api/v1 `eventPostsPage` shows a held root to its author and its
 * moderators), and a
 * fourth spelling of `heldPostVisible` in a fan-out would be a second answer
 * to a question the collection has already answered. Nothing is disclosed by
 * the omission: `reactionsRepo.findVisiblePost` filters `hidden_at IS NULL`
 * for EVERY principal, so a held post has no reactions to tally.
 */
export async function reactionsForPosts(
  ctx: DataContext,
  postIds: number[],
): Promise<CommentReactionRow[]> {
  if (postIds.length === 0) return [];
  const viewer = ctx.viewer.id;
  const rows = await ctx.tx
    .select({
      postId: reactions.postId,
      emoji: reactions.emoji,
      url: sql<string | null>`max(${reactions.customEmojiUrl})`,
      count: sql<number>`count(*)::int`,
      mine:
        viewer == null
          ? sql<boolean>`false`
          : sql<boolean>`bool_or(${reactions.userId} = ${viewer})`,
    })
    .from(reactions)
    .innerJoin(posts, eq(posts.id, reactions.postId))
    .where(
      and(
        inArray(reactions.postId, postIds),
        isNull(posts.deletedAt),
        postReadable(
          posts.groupId,
          posts.containerType,
          posts.containerId,
          ctx.viewer.id,
        ),
      ),
    )
    .groupBy(reactions.postId, reactions.emoji)
    .orderBy(desc(sql`count(*)`), asc(reactions.emoji));

  return rows as CommentReactionRow[];
}

export interface CommentImageRow {
  postId: number;
  uploadId: number;
}

/**
 * The files hanging off a batch of comments.
 *
 * The same fan-out shape as `reactionsForPosts` above and the same answer to
 * it: the predicate is asked HERE, not inherited from whoever produced the
 * ids. It matters more on this one than on the tallies — the payload is an
 * upload id, which is a URL, and a file published out of a private event's
 * discussion is the batch-4 critical verbatim.
 */
export async function imagesForPosts(
  ctx: DataContext,
  postIds: number[],
): Promise<CommentImageRow[]> {
  if (postIds.length === 0) return [];
  const rows = await ctx.tx
    .select({
      postId: postAttachments.postId,
      uploadId: postAttachments.uploadId,
    })
    .from(postAttachments)
    .innerJoin(uploads, eq(uploads.id, postAttachments.uploadId))
    .innerJoin(posts, eq(posts.id, postAttachments.postId))
    .where(
      and(
        inArray(postAttachments.postId, postIds),
        isNull(posts.deletedAt),
        postReadable(
          posts.groupId,
          posts.containerType,
          posts.containerId,
          ctx.viewer.id,
        ),
      ),
    )
    .orderBy(asc(postAttachments.postId), asc(postAttachments.position));
  return rows as CommentImageRow[];
}

/**
 * The parent a reply points at, but only if it belongs to THIS event AND this
 * surface will show it — `POST /theta/events/:id/comments`.
 *
 * A reply may only name a comment the caller can read, and the refusal is the
 * same one a missing id gets.
 *
 * This filtered `deleted_at` and not `hidden_at`, and the route turns the two
 * outcomes into `201` and `422 "kommentaren findes ikke i denne begivenhed"`.
 * Post ids are ONE GLOBAL SEQUENCE, so that pair was an existence oracle: a
 * stranger — not a member, not the author, not a moderator — could walk ids
 * and learn exactly which of them are comments held for approval in this
 * event, against principals the hold was applied to. Measured on the live
 * legacy surface: `201`, and the reply then rendered in
 * `GET /theta/events/:id/comments` for everyone, an answer under a question
 * nobody can see.
 *
 * So the predicate is the legacy list's, exactly: `hidden_at IS NULL` for
 * every principal (`CommentAudience`'s `legacyList` arm, which is all that is
 * left of that reader). This surface shows a held comment to NOBODY, so a held
 * comment is not a legal parent for ANYBODY here either — the author of the
 * held row included, because they cannot see the row they would be answering.
 * The list, the badge and the write are then one rule with one spelling, and
 * the refusal is byte-identical to the one an absent id gets (D7 / §1.5: a
 * subject the viewer may not read is "not there", never "you may not").
 *
 * It is enforced here and not at the route on purpose. src/data is the
 * chokepoint; a reader that returns a row it expects its caller to re-check
 * is how this batch's original critical happened.
 */
export async function findCommentInEvent(
  ctx: DataContext,
  eventId: number,
  postId: number,
): Promise<{ id: number; parentId: number | null } | null> {
  const rows = await ctx.tx
    .select({ id: posts.id, parentId: posts.parentId })
    .from(posts)
    .where(
      and(
        eq(posts.id, postId),
        eq(posts.containerType, "event"),
        eq(posts.containerId, eventId),
        isNull(posts.deletedAt),
        isNull(posts.hiddenAt),
      ),
    )
    .limit(1);
  const row = rows[0];
  return row ? { id: Number(row.id), parentId: row.parentId } : null;
}

/*
 * /api/v1 — the keyset readers (spec §1.3 / D4).
 *
 * The `/theta/*` readers that used to sit above this line were offset-paginated
 * with a `COUNT`-based total (quirk E10). None of that survived into v1: D4
 * forbids a total and §1.3 puts a cursor on every collection, so these were
 * written as second readers of the same rows rather than as edits to the first,
 * and the originals went with `src/routes/events.ts` at step 4. What remains
 * above is what BOTH surfaces shared — the row shape, the discussion-group
 * fragment and the writes.
 */

/** Where one row sits in a keyset stream. `key` is TEXT — see src/http/cursor.ts. */
export interface EventCursorPosition {
  key: string;
  id: number;
}

export interface EventsPage {
  rows: EventRow<"discussionPage">[];
  /** Honest: computed by asking for `limit + 1` rows, never by a COUNT. */
  hasMore: boolean;
  last: EventCursorPosition | null;
}

export interface EventPageOptions {
  /** Inclusive lower bound on `starts_at`. */
  from?: Date | undefined;
  /** EXCLUSIVE upper bound on `starts_at`, so adjacent windows do not overlap. */
  to?: Date | undefined;
  /**
   * Walk BACKWARDS in time (newest first). With no window it also means "the
   * events that have already started"; with one it only chooses the direction.
   * See the route for why the two compose instead of one winning.
   */
  past?: boolean | undefined;
  groupId?: number | undefined;
  /** `?attending=me`: only events the viewer answered going or interested to, or created (and has not declined). */
  attendingOnly?: boolean | undefined;
  /** OSO-2357 `?whose=mine`: `mineBy`. */
  mine?: boolean | undefined;
  /** OSO-2357: only events whose map point (`EventRow.groupPin` or their own) is within `withinKm` of `origin`. */
  place?: EventPlace | undefined;
  /** OSO-2357 `?placed=false`: only events with no map point at all. Never with `place`. */
  unplacedOnly?: boolean | undefined;
  /** OSO-2357: `nearest` needs `place`; distance, then time in the list's direction, then id. */
  sort?: "soonest" | "nearest" | undefined;
  limit: number;
  after: EventCursorPosition | null;
}

/** OSO-2357: a place to search around. */
export interface EventPlace {
  origin: Point;
  withinKm: number;
}

/**
 * One collection for list, calendar, per-group and anonymous (§2.8 #66-68).
 *
 * The three WHERE arms are the old ones, verbatim, and that is the point of
 * writing a second reader rather than a second RULE:
 *
 *   deleted_at IS NULL   a soft-deleted event is absent, never a 410 (E7)
 *   eventListed(...)     the predicate, applied here and nowhere else. It is
 *                        applied ON TOP of the group filter, which is quirk E3
 *                        and must not regress: a PRIVATE event inside a PUBLIC
 *                        group is not listed to a non-member.
 *   EXISTS(event_groups) the per-group filter
 *
 * The predicate is load-bearing in a way the other domains' are not. The
 * `events_all` RLS policy carries `OR app_is_staff()` — unlike
 * `app_can_see_group_content` and `app_can_see_post`, which deliberately do
 * not (ruling 3, no ambient superuser). So for events the explicit
 * `eventListed(...)` in this WHERE clause is the ONLY thing standing between
 * a platform admin and a secret group's event. Every new read of `events` must
 * carry it; test/api-v1-events.test.ts has the staff-vs-secret-group case.
 *
 * What is gone: `?year=&month=` — the month window was resolved in the DATABASE
 * in Europe/Copenhagen because `starts_at` is a `timestamptz` and "August
 * 2026" is a local-calendar question. `?from=&to=` are INSTANTS, so the
 * calendar sends the window it wants and a week view is free — but whoever
 * builds those instants owns the timezone question the deleted `?year=&month=`
 * reader resolved in Europe/Copenhagen. `publicOnly` is gone too: an anonymous
 * viewer already gets exactly the non-private events through `eventListed`,
 * which was the whole of `/theta/events/public`.
 *
 * `eventListed`, NOT `eventVisible` (OSO-785): a public event in a private
 * group opens by its link and is not handed out here — not in a group's tab,
 * the calendar, or a stranger's list. An attendee's own events are, which is
 * what puts an open sign-up in "Mine begivenheder".
 */
export async function listEventsPage(
  ctx: DataContext,
  opts: EventPageOptions,
): Promise<EventsPage> {
  const plan = listPlan(ctx, opts);
  if (!plan) return { rows: [], hasMore: false, last: null };
  const { conditions, list } = plan;

  const distance = opts.place ? distanceKmSql(MAP_LAT, MAP_LNG, opts.place.origin) : null;
  // Rounded to a millimetre and compared as numeric, so the cursor's text
  // key is the exact value the next page's bound is compared with.
  const distanceKey = distance ? sql`round((${distance})::numeric, 6)` : null;
  const nearest = distanceKey != null && opts.sort === "nearest";

  const after = opts.after;
  if (after && nearest) {
    const [distanceBound, startsAtBound] = unpackKey(after.key, 2);
    const d = sql`${distanceBound}::numeric`;
    const at = sql`${startsAtBound}::timestamptz`;
    conditions.push(
      opts.past
        ? sql`(${distanceKey} > ${d} OR (${distanceKey} = ${d} AND (${events.startsAt} < ${at}
               OR (${events.startsAt} = ${at} AND ${events.id} < ${after.id}))))`
        : sql`((${distanceKey}, ${events.startsAt}, ${events.id}) > (${d}, ${at}, ${after.id}))`,
    );
  } else if (after) {
    const bound = sql`${after.key}::timestamptz`;
    conditions.push(
      opts.past
        ? sql`(${events.startsAt} < ${bound}
               OR (${events.startsAt} = ${bound} AND ${events.id} < ${after.id}))`
        : sql`(${events.startsAt} > ${bound}
               OR (${events.startsAt} = ${bound} AND ${events.id} > ${after.id}))`,
    );
  }

  const time = opts.past
    ? [desc(events.startsAt), desc(events.id)]
    : [asc(events.startsAt), asc(events.id)];
  const query = ctx.tx
    .select({
      ...selection(ctx, "discussionPage"),
      // OSO-1283: a list counts the series' dates on that list.
      ...(list ? { series: seriesSql(ctx, list) } : {}),
      // The pin the filter used, read once from the join below.
      ...(plan.pinJoin ? { groupPin: GROUP_PIN_JOINED } : {}),
      ...(distance
        ? { distanceKm: sql<number>`round((${distance})::numeric, 1)`.mapWith(Number).as("distance_km") }
        : {}),
      /**
       * The sort key as text, and it is not optional: `timestamptz` stores
       * MICROSECONDS and a JavaScript `Date` holds milliseconds, so a bound
       * minted from a Date silently skips every row that shares a millisecond
       * with the page boundary. `timestampKey` in src/http/cursor.ts throws on
       * a Date precisely so this cannot be forgotten.
       */
      sortKey: sql<string>`${events.startsAt}::text`.as("sort_key"),
      ...(nearest ? { distanceSortKey: sql<string>`${distanceKey}::text`.as("distance_sort_key") } : {}),
    })
    .from(events)
    .leftJoin(users, eq(users.id, events.authorId))
    .$dynamic();
  const rows = await (plan.pinJoin ? query.leftJoinLateral(mapPointJoin(ctx), sql`true`) : query)
    .where(and(...conditions))
    .orderBy(...(nearest ? [asc(sql`${distanceKey}`), ...time] : time))
    .limit(opts.limit + 1);

  const all = rows as (EventRow<"discussionPage"> & { sortKey: string; distanceSortKey?: string })[];
  const hasMore = all.length > opts.limit;
  const page = hasMore ? all.slice(0, opts.limit) : all;
  const tail = page[page.length - 1];

  return {
    rows: page.map(({ sortKey: _key, distanceSortKey: _distance, ...row }) => ({
      ...(row as EventRow<"discussionPage">),
      seriesCollapsed: plan.collapsed,
    })),
    hasMore,
    last:
      tail === undefined
        ? null
        : {
            key: nearest ? packKey([tail.distanceSortKey ?? "", tail.sortKey]) : tail.sortKey,
            id: Number(tail.id),
          },
  };
}

/** OSO-2357: how many events `placed=false` would list, counted to this many and no further. */
export const UNPLACED_COUNT_CAP = 100;

/**
 * OSO-2357 (decision 11): the events matching every filter but the place that
 * have no map point, for "N begivenheder uden sted er ikke med". The rows
 * `listEventsPage` with `unplacedOnly` walks, counted to one past the cap and
 * no further, so it is never a total of the collection (D4).
 */
export async function countUnplacedEvents(
  ctx: DataContext,
  opts: Omit<EventPageOptions, "place" | "sort" | "unplacedOnly" | "limit" | "after">,
): Promise<number> {
  const plan = listPlan(ctx, { ...opts, unplacedOnly: true, limit: 0, after: null });
  if (!plan) return 0;
  const rows = await ctx.tx.execute<{ n: number }>(sql`
    SELECT count(*)::int AS n FROM (
      SELECT 1 FROM events
        LEFT JOIN LATERAL ${mapPointJoin(ctx)} ON true
       WHERE ${and(...plan.conditions)}
       LIMIT ${UNPLACED_COUNT_CAP + 1}) unplaced`);
  return Number([...rows][0]?.n ?? 0);
}

/** OSO-2360: the most `GET /events/map` draws; `meta.capped` says there were more. */
export const EVENT_MAP_CAP = 2000;
/** OSO-2360: how many events with a map point the map reads, in its order, to find its dots. */
const EVENT_MAP_SCAN = 2 * EVENT_MAP_CAP;

/** OSO-2360: one dot on the events map. */
export interface EventMapPinRow {
  id: number;
  title: string;
  startsAt: Date;
  endsAt: Date | null;
  lat: number;
  lng: number;
  /** The host group whose pin stands in for the event's own; null when it has its own. */
  groupName: string | null;
  /** The series' other dates on this map; 0 for an event that is not a series. */
  laterCount: number;
}

/**
 * OSO-2360 (decision 2): every event in the window the viewer may find that
 * has a map point, as a dot: no author, no answers, no `can`. Two queries, the
 * candidate ids and then the dots, never one per row.
 *
 * The rows are the list's (`listPlan` with only the time window: the same
 * `eventFindable`, the same window rule) less the ones with no map point, and
 * the point is the list's (`mapPointRows`, so a Skjult group's pin places an
 * event for its members alone). A series is one dot, at its first date on the
 * map in the window (its newest under `past`, the end the map is read from),
 * and `laterCount` counts its other dates on the map in the window. Ordered by
 * `startsAt` (newest first under `past`), at most `EVENT_MAP_CAP`; `capped`
 * when there were more, or when the candidates ran out first.
 */
export async function listEventMapPins(
  ctx: DataContext,
  opts: Pick<EventPageOptions, "from" | "to" | "past">,
): Promise<{ rows: EventMapPinRow[]; capped: boolean }> {
  const plan = listPlan(ctx, { ...opts, limit: 0, after: null });
  if (!plan) return { rows: [], capped: false };
  const past = opts.past === true;
  const window = listWindow(opts, false);
  const onMap: SeriesList = { placed: true, window: window.exact };
  const first = past ? sql`>` : sql`<`;

  /**
   * THE SCAN STARTS FROM THE EVENTS THAT CAN STAND ON THE MAP (drizzle/0223):
   * the first `EVENT_MAP_SCAN` of them in the map's order, read past RLS.
   * Read from `events` by time, every row paid for `events`' policy and
   * `eventFindable` before the map-point join dropped it, and most events
   * have no point (2.6 s at 10 % pinned in review). The set is a prefix of
   * time, so the visible ones in it are a prefix too; a full set means the
   * map may have stopped early, which `capped` says.
   */
  const candidates = await ctx.tx.execute<{ id: number }>(sql`
    SELECT app_event_ids_placed(${window.lower}, ${window.upper}, ${past}, ${EVENT_MAP_SCAN}) AS id`);
  const ids = [...candidates].map((r) => Number(r.id));
  if (ids.length === 0) return { rows: [], capped: false };

  const rows = await ctx.tx
    .select({
      id: events.id,
      title: events.title,
      startsAt: events.startsAt,
      endsAt: events.endsAt,
      lat: sql<number>`mp.lat`.mapWith(Number),
      lng: sql<number>`mp.lng`.mapWith(Number),
      groupName: sql<string | null>`mp.group_name`,
      laterCount: sql<number>`(CASE WHEN ${events.seriesId} IS NULL THEN 0 ELSE (
          SELECT count(*)::int FROM events s
           WHERE s.series_id = ${events.seriesId} AND s.deleted_at IS NULL
             AND s.id <> ${events.id}
             AND ${seriesDateSeen(ctx, onMap)}) END)`.mapWith(Number),
    })
    .from(events)
    .innerJoinLateral(mapPointJoin(ctx), sql`true`)
    .where(
      and(
        ...plan.conditions,
        sql`${events.id} = ANY (${`{${ids.join(",")}}`}::bigint[])`,
        // `mp.lat IS NULL` is never true on an inner-joined row: it is there
        // so the test names `mp`, and Postgres runs it after the join has
        // dropped the rows with no map point rather than in the scan of
        // `events`, where every unplaced k-th date of a series walked its
        // k-1 earlier dates (11 s at 10 % pinned in review).
        sql`(${events.seriesId} IS NULL OR mp.lat IS NULL OR NOT EXISTS (
          SELECT 1 FROM events s
           WHERE s.series_id = ${events.seriesId} AND s.deleted_at IS NULL
             AND (s.starts_at, s.id) ${first} (${events.startsAt}, ${events.id})
             AND ${seriesDateSeen(ctx, onMap)}))`,
      ),
    )
    .orderBy(...(past ? [desc(events.startsAt), desc(events.id)] : [asc(events.startsAt), asc(events.id)]))
    .limit(EVENT_MAP_CAP + 1);
  return {
    rows: rows.slice(0, EVENT_MAP_CAP),
    capped: rows.length > EVENT_MAP_CAP || ids.length === EVENT_MAP_SCAN,
  };
}

/** `mapPointRows` of the listed row, joined as `mp`, for a list that filters on the map point. */
function mapPointJoin(ctx: DataContext): SQL {
  return sql`${mapPointRows(EVENT_MAP_ROW, ctx.viewer.id)} mp`;
}

const GROUP_PIN_JOINED = sql<GroupPin | null>`(CASE WHEN ${events.locationLat} IS NULL AND mp.lat IS NOT NULL
    THEN json_build_object('lat', mp.lat, 'lng', mp.lng, 'groupId', mp.group_id, 'groupName', mp.group_name) END)`
  .mapWith(groupPinFromJson)
  .as("group_pin");
/** The listed row's map point; needs `mapPointJoin`. */
const MAP_LAT = sql`mp.lat`;
const MAP_LNG = sql`mp.lng`;

/** Great-circle km from `origin` (haversine, as `listNearGroups`). */
function distanceKmSql(lat: SQLWrapper, lng: SQLWrapper, origin: Point): SQL<number> {
  return sql<number>`2 * 6371 * asin(sqrt(least(1,
      power(sin(radians((${lat} - ${origin.lat}::float8) / 2)), 2)
      + cos(radians(${origin.lat}::float8)) * cos(radians(${lat}))
        * power(sin(radians((${lng} - ${origin.lng}::float8) / 2)), 2))))`;
}

/** Km per degree of latitude at its shortest (the equator), so the box errs wide. */
const KM_PER_DEG_LAT = 110.574;

/**
 * The box around a place's circle: half its height and width in degrees,
 * widened 1 % and by the latitude of its far edge, where a degree of
 * longitude is shortest.
 */
function placeBox({ origin, withinKm }: EventPlace) {
  const dLat = (withinKm / KM_PER_DEG_LAT) * 1.01;
  const farLat = Math.min(89, Math.abs(origin.lat) + dLat);
  const dLng = (withinKm / (KM_PER_DEG_LAT * Math.cos((farLat * Math.PI) / 180))) * 1.01;
  return {
    minLat: origin.lat - dLat,
    maxLat: origin.lat + dLat,
    minLng: origin.lng - dLng,
    maxLng: origin.lng + dLng,
  };
}

function inBox(lat: SQLWrapper, lng: SQLWrapper, place: EventPlace): SQL {
  const b = placeBox(place);
  return sql`(${lat} BETWEEN ${b.minLat}::float8 AND ${b.maxLat}::float8
      AND ${lng} BETWEEN ${b.minLng}::float8 AND ${b.maxLng}::float8)`;
}

/** The map point `(lat, lng)` is within the place's distance: the box first, then the haversine. */
function withinPlace(lat: SQLWrapper, lng: SQLWrapper, place: EventPlace): SQL {
  return sql`(${inBox(lat, lng, place)} AND ${distanceKmSql(lat, lng, place.origin)} <= ${place.withinKm}::float8)`;
}

/** OSO-2357: how far back "Tidligere" sorted by distance reaches without a window of its own. */
const PAST_NEAREST_REACH = sql`interval '12 months'`;

/**
 * THE LIST'S TIME WINDOW, AS ONE RULE (review round 2): the list's own rows,
 * the series dates it collapses and counts, and the id sets it starts from
 * all read it from here, so no reader can be narrower than another.
 *
 *   `exact`  `from` (inclusive) and `to` (exclusive) when either is given;
 *            otherwise "still to come" or, `past`, "already started"; and
 *            "Tidligere" by distance reaches back `PAST_NEAREST_REACH`.
 *   `lower`/`upper`  the same as an inclusive-exclusive range for the sets,
 *            NULL where unbounded: a superset of `exact`.
 *
 * The bounds go in as text with an explicit cast, not as `Date` objects. A
 * `Date` interpolated into a drizzle `sql` fragment reaches postgres-js with
 * no type hint and the driver refuses it outright ("the string argument must
 * be of type string ... received an instance of Date"). The same convention
 * the cursor bound uses, for the same reason.
 */
function listWindow(opts: Pick<EventPageOptions, "from" | "to" | "past">, nearest: boolean) {
  const from = opts.from ? sql`${opts.from.toISOString()}::timestamptz` : null;
  const to = opts.to ? sql`${opts.to.toISOString()}::timestamptz` : null;
  const implicit = !from && !to;
  const past = opts.past === true;
  // OSO-2357: "Tidligere" by distance has to read every past event it could
  // rank, so without a window of its own it reaches back a year, not forever.
  const pastReach = past && nearest && !from ? sql`now() - ${PAST_NEAREST_REACH}` : null;
  return {
    implicit,
    exact: (startsAt: SQLWrapper): SQL => {
      const parts: SQL[] = [];
      if (from) parts.push(sql`${startsAt} >= ${from}`);
      if (to) parts.push(sql`${startsAt} < ${to}`);
      if (implicit) parts.push(past ? sql`${startsAt} <= now()` : sql`${startsAt} > now()`);
      if (pastReach) parts.push(sql`${startsAt} >= ${pastReach}`);
      return sql`(${sql.join(parts, sql` AND `)})`;
    },
    lower: from ?? pastReach ?? (implicit && !past ? sql`now()` : sql`NULL::timestamptz`),
    upper: to ?? (implicit && past ? sql`now() + interval '1 second'` : sql`NULL::timestamptz`),
  };
}

/**
 * The WHERE arms every reader of the list shares: the list itself and the
 * unplaced count, so the two cannot disagree. Null: a list that is empty for
 * this viewer whatever the rows (`attending=me` or `whose=mine` signed out).
 */
function listPlan(
  ctx: DataContext,
  opts: EventPageOptions,
): { conditions: SQL[]; list: SeriesList | null; collapsed: boolean; pinJoin: boolean } | null {
  const conditions: SQL[] = [
    sql`${events.deletedAt} IS NULL`,
    // OSO-1643: plus a groupless event its organizer put on Theta.
    eventFindable(events.id, events.isPrivate, ctx.viewer.id, EVENT_ROW),
  ];
  const nearest = opts.place != null && opts.sort === "nearest";

  const window = listWindow(opts, nearest);
  conditions.push(window.exact(events.startsAt));

  // Nobody's answers or groups are an anonymous caller's: the same empty page
  // `listGroupsPage` gives `?member=me`.
  if ((opts.attendingOnly || opts.mine) && ctx.viewer.id == null) return null;

  /**
   * OSO-1283: a group's upcoming list shows a series by its next date only;
   * the card says "+N flere datoer" from `series.laterCount`. So does your own
   * (`?attending=me`, the side menu; OSO-1490) and Mine (OSO-2357), and so
   * does any upcoming list sorted by distance (OSO-2357), where every date of
   * a nearby series stands at the same distance and would fill the page. "On
   * the list" includes the place: an earlier date outside it does not hide
   * this one, and a later one outside it is not counted.
   */
  const ownList = opts.groupId != null || opts.attendingOnly || opts.mine;
  const collapsed = (ownList || nearest) && !opts.past && (window.implicit || nearest);
  const list: SeriesList | null =
    ownList || nearest
      ? {
          groupId: opts.groupId,
          attending: opts.attendingOnly,
          mine: opts.mine,
          place: opts.place,
          unplaced: opts.unplacedOnly,
          // Only a collapsed list counts its window: elsewhere `laterCount`
          // stays "the dates after this one" on the list (review round 3).
          window: collapsed ? window.exact : undefined,
        }
      : null;
  if (collapsed) {
    // An earlier date counts only if it would be on this same list (review
    // round 1), window included: a window is only ever collapsed by distance.
    conditions.push(sql`(${events.seriesId} IS NULL OR NOT EXISTS (
      SELECT 1 FROM events s
       WHERE s.series_id = ${events.seriesId}
         AND (s.starts_at, s.id) < (${events.startsAt}, ${events.id})
         AND ${seriesDateSeen(ctx, list)}))`);
  }

  if (opts.groupId != null) {
    // `events.id`, qualified — see the note on `eventViewerFactsFor`. Here it
    // is correct either way (`event_groups` has no `id` column to capture it),
    // and it is written the safe way so the next subquery is copied from a
    // correct one.
    conditions.push(sql`EXISTS (
      SELECT 1 FROM event_groups eg
      WHERE eg.event_id = events.id AND eg.group_id = ${opts.groupId}
    )`);
  }
  const viewer = ctx.viewer.id;
  if (opts.attendingOnly && viewer != null) {
    // ON TOP of `eventListed`, never instead of it: an answer given before
    // leaving a group must not keep its PRIVATE event in the list (an RSVP
    // keeps a non-private one — the attendee arm, OSO-785).
    conditions.push(attendedBy(sql`events.id`, sql`events.author_id`, viewer));
  }
  if (opts.mine && viewer != null) {
    conditions.push(mineBy(sql`events.id`, EVENT_ROW, viewer));
  }

  /**
   * THE NARROW FILTERS START FROM A SET OF IDS (drizzle/0220), read past RLS
   * and bounded by the list's window: the events a place could find, the
   * events that can have no place, the viewer's Mine. `events`' own policy
   * runs on every row the scan reads before any filter that is not leakproof,
   * so without them every upcoming event in the country paid for a definer
   * call (1.4 s a page for a stranger over 20,000). They are supersets; the
   * exact tests stay below and `eventFindable` above.
   */
  const { lower: windowFrom, upper: windowTo } = window;
  // ONE set to start from, the narrowest as a rule: a planner handed two
  // tends to drive from the wrong one. Mine and attending are a person's own
  // events, and attending is the narrower of the two.
  const mineSet = opts.mine && viewer != null;
  if (mineSet) {
    conditions.push(sql`${events.id} IN (
      SELECT app_user_mine_event_ids(${viewer}::bigint, ${windowFrom}, ${windowTo}))`);
  }
  // `?attending=me` (the side menu): the events the viewer answered or
  // created, drizzle/0230. Without it every upcoming event paid for the
  // visibility test, and a series' dates for each other's (2026-12-22: 1.6 s
  // a call on production).
  const attendingSet = !mineSet && opts.attendingOnly === true && viewer != null;
  if (attendingSet) {
    conditions.push(sql`${events.id} IN (
      SELECT app_user_attending_event_ids(${viewer}::bigint, ${windowFrom}, ${windowTo}))`);
  }
  const ownSet = mineSet || attendingSet;
  if (opts.place) {
    const b = placeBox(opts.place);
    if (!ownSet) {
      conditions.push(sql`${events.id} IN (
        SELECT app_event_ids_near(${b.minLat}::float8, ${b.maxLat}::float8,
                                  ${b.minLng}::float8, ${b.maxLng}::float8,
                                  ${windowFrom}, ${windowTo}))`);
    }
    conditions.push(withinPlace(MAP_LAT, MAP_LNG, opts.place));
  } else if (opts.unplacedOnly) {
    if (!ownSet) {
      conditions.push(sql`${events.id} IN (SELECT app_event_ids_unplaced(${windowFrom}, ${windowTo}))`);
    }
    conditions.push(sql`${MAP_LAT} IS NULL`);
  }

  return { conditions, list, collapsed, pinJoin: opts.place != null || opts.unplacedOnly === true };
}

export interface RsvpRow {
  /** `event_rsvps.id` — the cursor tiebreak, not the user's id. */
  id: number;
  userId: number;
  name: string | null;
  avatarUploadId: number | null;
  nameVerified: boolean;
  status: RsvpStatus;
  createdAt: Date;
}

export interface RsvpsPage {
  rows: RsvpRow[];
  hasMore: boolean;
  last: EventCursorPosition | null;
}

/**
 * The attendee sheet (§2.8 #74), keyset-paged on `(created_at, id)`.
 *
 * Replaced the legacy attendee pair (deleted with `/theta/*`): 30-per-page
 * offsets and a COUNT-based `meta.total` (E10). Order is the order people
 * answered, oldest first, which is also the order `goingAvatars` picks its
 * window in — so the avatar row on the card is a prefix of the first page of
 * this sheet rather than a differently-sorted sample of it.
 *
 * Visibility is `eventListed` — not `eventVisible`: a public event (OSO-785)
 * opens to strangers, its attendee sheet does not — applied by the caller
 * through `requireListedEvent` and again below.
 * Legacy served this sheet to anyone who could see the event, anonymous
 * callers included; OSO-695 ended the anonymous half — who is going is a list
 * of people, and people are signed-in only. The route is `AUTHENTICATED`, and
 * the same rule is applied HERE, where the rows are read (the `goingAvatars`
 * principle), so a caller that forgot its gate still hands an anonymous
 * viewer nothing.
 */
export async function listRsvpsPage(
  ctx: DataContext,
  eventId: number,
  opts: { status: RsvpStatus | null; limit: number; after: EventCursorPosition | null },
): Promise<RsvpsPage> {
  if (ctx.viewer.id == null) return { rows: [], hasMore: false, last: null };
  const conditions: SQL[] = [
    sql`${eventRsvps.eventId} = ${eventId}`,
    // OSO-785: a public event's strangers see the counts, not the people.
    sql`EXISTS (SELECT 1 FROM events lre WHERE lre.id = ${eventId}
      AND ${eventListed(sql`lre.id`, sql`lre.is_private`, ctx.viewer.id, eventRowSql("lre"))})`,
  ];
  // An attendance request is nobody's answer: the sheet never lists one.
  conditions.push(
    opts.status
      ? sql`${eventRsvps.status} = ${opts.status}`
      : sql`${eventRsvps.status} IN ('going', 'interested', 'not_going')`,
  );

  const after = opts.after;
  if (after) {
    const bound = sql`${after.key}::timestamptz`;
    conditions.push(sql`(${eventRsvps.createdAt} > ${bound}
      OR (${eventRsvps.createdAt} = ${bound} AND ${eventRsvps.id} > ${after.id}))`);
  }

  const rows = await ctx.tx
    .select({
      id: eventRsvps.id,
      userId: users.id,
      name: users.name,
      avatarUploadId: users.avatarUploadId,
      nameVerified: users.nameVerified,
      status: eventRsvps.status,
      createdAt: eventRsvps.createdAt,
      // `::text`, for the same microsecond reason as above.
      sortKey: sql<string>`${eventRsvps.createdAt}::text`.as("sort_key"),
    })
    .from(eventRsvps)
    .innerJoin(users, eq(users.id, eventRsvps.userId))
    .where(and(...conditions))
    .orderBy(asc(eventRsvps.createdAt), asc(eventRsvps.id))
    .limit(opts.limit + 1);

  const all = rows as (RsvpRow & { sortKey: string })[];
  const hasMore = all.length > opts.limit;
  const page = hasMore ? all.slice(0, opts.limit) : all;
  const tail = page[page.length - 1];

  return {
    rows: page.map(({ sortKey: _key, ...row }) => ({
      ...row,
      id: Number(row.id),
      userId: Number(row.userId),
      status: row.status as RsvpStatus,
    })),
    hasMore,
    last: tail === undefined ? null : { key: tail.sortKey, id: Number(tail.id) },
  };
}

/**
 * The capacity gate — a lock, not a read-then-insert.
 *
 * §2.8 #73 makes an RSVP capacity-bounded and `409 eventAtCapacity` is already
 * in the closed problem vocabulary. That is a real behaviour change (the
 * legacy route says in a comment that capacity is deliberately NOT enforced),
 * and it brings the failure mode every enforced cap has: two people RSVPing
 * into the last seat at the same instant both count `capacity - 1` under READ
 * COMMITTED, both insert, and the event is over capacity. Batch 3 shipped
 * exactly that race and had to fix it with a unique index afterwards.
 *
 * A unique index cannot express this one. `event_rsvps_event_id_user_id_key`
 * already makes an RSVP one-per-person; the cap is about the SIZE OF A SET,
 * which no constraint on a row can state. `src/data/context.ts#lockActor`
 * documents the other shape of the same problem and rejects `FOR UPDATE` for
 * it — because the caps IT describes have no row that owns the set and are
 * scoped to one ACTOR. This one is the opposite on both counts: the set is
 * "the RSVPs of event N", the row that owns it is the event (it is where
 * `capacity` lives), and the contention is precisely BETWEEN different users.
 *
 * So: `SELECT capacity … FOR UPDATE` on the events row, as the first statement
 * of the same transaction that counts and upserts. Two RSVPs to the same event
 * serialise; RSVPs to different events never wait for each other; the lock is
 * released by COMMIT or ROLLBACK, so there is nothing to leak and nothing to
 * unlock. `test/api-v1-events.test.ts` fires the two concurrent requests and
 * asserts one 200 and one 409.
 *
 * RLS: `events_all` is a `FOR ALL` policy whose USING clause admits anyone who
 * may see the event, and `SELECT … FOR UPDATE` consults the UPDATE policy's
 * USING as well as SELECT's — the same expression here, so a member who may
 * RSVP may take the lock. An event the viewer cannot see returns no row, which
 * the caller has already turned into a 404 through `requireVisibleEvent`.
 */
export interface CapacityState {
  capacity: number | null;
  goingCount: number;
  /** The row's real status, request states included — callers decide what an answer is. */
  viewerStatus: DbRsvpStatus | null;
}

export async function lockEventForRsvp(
  ctx: DataContext,
  eventId: number,
  userId: number,
): Promise<CapacityState | null> {
  const locked = await ctx.tx.execute<{ capacity: number | null }>(
    sql`SELECT capacity FROM events WHERE id = ${eventId} FOR UPDATE`,
  );
  const row = [...locked][0];
  if (!row) return null;

  const counts = await ctx.tx
    .select({
      going: sql<number>`count(*) FILTER (WHERE ${eventRsvps.status} = 'going')::int`,
      viewerStatus: sql<
        DbRsvpStatus | null
      >`max(${eventRsvps.status}::text) FILTER (WHERE ${eventRsvps.userId} = ${userId})`,
    })
    .from(eventRsvps)
    .where(eq(eventRsvps.eventId, eventId));

  const count = counts[0];
  return {
    capacity: row.capacity == null ? null : Number(row.capacity),
    goingCount: count?.going ?? 0,
    viewerStatus: (count?.viewerStatus as DbRsvpStatus | null) ?? null,
  };
}

/*
 * The event discussion, as post cards (§2.8 #75/#76).
 *
 * Why this is not `contentRepo.hydrateFeed`: that function, `groupFeedPage`,
 * `feedItemPredicateSql`, `findVisiblePost` and `findPostAsAuthor` ALL hard-
 * filter `container_type = 'group'` — deliberately, and the content domain's
 * own comment at src/data/content.ts:232 says so. An event's discussion lives
 * in `container_type = 'event'`, so it needs its own read; what it does NOT
 * need is its own SHAPE. These return `FeedPostRow`, so
 * `modules/content/assemble.ts#assembleCards` serializes the discussion
 * with the same six batched queries and the same `serializePostCard` the group
 * feed uses. That closes quirk E11 — the local `reactionsForPosts` /
 * `imagesForPosts` pair above are the /theta duplicates it was logged for, and
 * they go with the legacy route.
 *
 * `postReadable` is carried here — the group half `hydrateFeed` carries, AND
 * the container half, with the attendee arm (OSO-785): the predicate is what
 * the planner pushes down, RLS is the backstop, and dropping it is precisely
 * PR #107. A viewer who may see the EVENT but not the group its discussion was
 * filed under (an event spanning a public and a private group, seen by a
 * stranger) therefore gets an empty discussion rather than its contents —
 * quirk E5's consequence, stated where it happens — unless they are going.
 */

/** The columns `FeedPostRow` needs, for a post whose container is an event. */
function eventPostSelection(ctx: DataContext) {
  const viewerId = ctx.viewer.id;
  return {
    id: posts.id,
    groupId: sql<number>`${posts.groupId}`.mapWith(Number),
    /**
     * OSO-1643: a LEFT join, and the event's title where the group is not
     * there to name: a groupless event's discussion is filed under the host
     * group, which `groups_select` hides from every reader, so an inner join
     * would drop the whole discussion and the host's name must never show.
     */
    groupName: sql<string>`COALESCE(${groups.name},
      (SELECT epn.title FROM events epn WHERE epn.id = ${posts.containerId}), '')`,
    allowAnonymousPosts: sql<boolean>`COALESCE(${groups.allowAnonymousPosts}, false)`,
    discussionEvent: discussionEventSql(),
    title: posts.title,
    bodyHtml: posts.bodyHtml,
    bodyBlocks: posts.bodyBlocks,
    /** OSO-568: travels with the row; the card is derived at render time. */
    dismissedLinkPreviewUrl: posts.dismissedLinkPreviewUrl,
    createdAt: posts.createdAt,
    bumpedAt: posts.bumpedAt,
    editedAt: posts.editedAt,
    replyCount: posts.replyCount,
    /**
     * An event discussion has no pinning affordance, but the column is real
     * and selecting it is cheaper than promising it is null: a row pinned by
     * some other path would otherwise render unpinned.
     */
    pinnedAt: posts.pinnedAt,
    // OSO-931: an event discussion is never public — the visibility arm and
    // the toggle both refuse a non-group container.
    isPublic: sql<boolean>`false`,
    mayBePublic: sql<boolean>`false`,
    isPublicStored: posts.isPublic,
    /**
     * The hold travels with the row, because a card that is only sometimes on
     * the page has to say WHY it is there. `eventPostsPage` admits a held post
     * to its author and to a moderator (see `heldPostVisible`), and neither of
     * them can act on it correctly if it renders identically to a published
     * one: the author would believe it is live, and the moderator could not
     * tell the row under review from the rows around it. It is serialized as
     * `EventPostCard.isHidden` and it is what withdraws `can.react`.
     */
    hiddenAt: posts.hiddenAt,
    /**
     * Null while the post waits on a transcode (OSO-490 §4) — on
     * `FeedPostRow`, so it is selected here too. This slice threads the
     * PREDICATE through the group feeds only; selecting the column keeps an
     * event row from carrying `undefined` where every other card carries a
     * value, which is what a serializer would publish as a lie.
     */
    publishedAt: posts.publishedAt,
    isAnonymous: posts.isAnonymous,
    authorId: posts.authorId,
    authorName: users.name,
    authorAvatarUploadId: users.avatarUploadId,
    authorIsBot: users.isBot,
    authorNameVerified: users.nameVerified,
    /**
     * A broadcast fans a parent group's post out into its sub-GROUPS, so an
     * event post is never one. The id is selected rather than nulled for the
     * same reason as `pinnedAt`; the parent stanza is null because there is no
     * join here to produce it and no row that would need it.
     */
    broadcastId: posts.broadcastId,
    broadcastParentId: sql<number | null>`NULL::bigint`,
    broadcastParentName: sql<string | null>`NULL::text`,
    broadcastParentSlug: sql<string | null>`NULL::text`,
    viewerRole:
      viewerId == null
        ? sql<null>`NULL::membership_role`
        : sql<
            "member" | "moderator" | "admin" | null
          >`(SELECT vm.role FROM memberships vm
              WHERE vm.group_id = ${posts.groupId}
                AND vm.user_id = ${viewerId}
                AND vm.status = 'active' LIMIT 1)`,
    viewerBookmarked:
      viewerId == null
        ? sql<boolean>`false`
        : sql<boolean>`EXISTS (SELECT 1 FROM bookmarks bm
              WHERE bm.post_id = ${posts.id} AND bm.user_id = ${viewerId})`,
    // Always false here (an event's discussion), but from the one predicate;
    // its root half alone, which is false here all the same and cheaper to plan.
    viewerMayBookmark: bookmarkableSql(ctx, { rows: "roots" }),
    viewerMutedNotifications:
      viewerId == null
        ? sql<boolean>`false`
        : sql<boolean>`EXISTS (SELECT 1 FROM post_mutes pmu
              WHERE pmu.post_id = ${posts.id} AND pmu.user_id = ${viewerId})`,
    /**
     * OSO-622. Event-card UNREAD TREATMENT is out of scope — the client only
     * highlights on the home feed — but the field is on `FeedPostRow`, so it
     * is selected honestly here rather than hard-coded `null`: a null would
     * claim "everything seen" for a mark that exists, and the serializer
     * cannot tell an honest null from a lazy one. Same `.mapWith` argument
     * as `hydrateFeed`'s copy (a raw subselect bypasses the column decoders).
     */
    viewerLastSeenAt:
      viewerId == null
        ? sql<null>`NULL::timestamptz`
        : sql`(SELECT pr.last_seen_at FROM post_reads pr
              WHERE pr.post_id = ${posts.id} AND pr.user_id = ${viewerId})`.mapWith(
            (v: unknown): Date | null => (v == null ? null : new Date(v as string)),
          ),
  };
}

/**
 * A discussion row: the card shape, plus the one fact a card does not carry.
 *
 * `FeedPostRow` has no `hiddenAt` because the FEED has no hidden rows — every
 * reader that produces one filters them out. This collection does not (see
 * `heldPostVisible` on the query below), so the hold has to travel with the
 * row and reach `EventPostCard.isHidden`.
 */
export interface EventPostRow extends FeedPostRow {
  /** Non-null when the post is held for review — `approval_mode` or a verdict. */
  hiddenAt: Date | null;
}

export interface EventPostsPage {
  rows: EventPostRow[];
  hasMore: boolean;
  last: EventCursorPosition | null;
}

/**
 * The discussion, OLDEST FIRST — a conversation is read forwards, and the
 * legacy read ordered it the same way. Keyset on `(created_at, id)`; the
 * legacy read returned the whole discussion unpaged, which §1.3 does not allow
 * and which a busy event would have made unbounded.
 *
 * Root posts only. A reply carries `parent_id` and arrives as one of the
 * card's `comments`, assembled by the same `commentPreviewsFor` the group feed
 * uses — that function walks `parent_id` and is container-agnostic, so a reply
 * written through the legacy route is still rendered, under its parent, rather
 * than silently dropped.
 */
export async function eventPostsPage(
  ctx: DataContext,
  eventId: number,
  opts: { limit: number; after: EventCursorPosition | null },
): Promise<EventPostsPage> {
  const conditions = visibleEventRootPost(ctx, eventId);

  const after = opts.after;
  if (after) {
    const bound = sql`${after.key}::timestamptz`;
    conditions.push(sql`(${posts.createdAt} > ${bound}
      OR (${posts.createdAt} = ${bound} AND ${posts.id} > ${after.id}))`);
  }

  const rows = await ctx.tx
    .select({
      ...eventPostSelection(ctx),
      sortKey: sql<string>`${posts.createdAt}::text`.as("sort_key"),
    })
    .from(posts)
    .leftJoin(groups, eq(groups.id, posts.groupId))
    .leftJoin(users, eq(users.id, posts.authorId))
    .where(and(...conditions))
    .orderBy(asc(posts.createdAt), asc(posts.id))
    .limit(opts.limit + 1);

  const all = rows as (Omit<EventPostRow, "feedAt"> & { sortKey: string })[];
  const hasMore = all.length > opts.limit;
  const page = hasMore ? all.slice(0, opts.limit) : all;
  const tail = page[page.length - 1];

  return {
    rows: page.map(({ sortKey: _key, ...row }) => ({
      ...row,
      // `feedAt` is the home feed's sort key and means nothing here; the same
      // value `hydrateFeed` gives a row it did not rank.
      feedAt: row.createdAt,
    })),
    hasMore,
    last: tail === undefined ? null : { key: tail.sortKey, id: Number(tail.id) },
  };
}

/**
 * ONE POST OF THE DISCUSSION, for its own page (`GET /events/{id}/posts/{postId}`)
 * — or `null` when this viewer may not see it there. Exactly the rows
 * `eventPostsPage` would show them, because it is the same predicate
 * (`visibleEventRootPost`), not a second reading of it: a post the discussion
 * hides is not reachable by its id either.
 */
export async function findEventPost(
  ctx: DataContext,
  eventId: number,
  postId: number,
): Promise<EventPostRow | null> {
  const conditions = visibleEventRootPost(ctx, eventId);
  conditions.push(sql`${posts.id} = ${postId}`);

  const [row] = await ctx.tx
    .select(eventPostSelection(ctx))
    .from(posts)
    .leftJoin(groups, eq(groups.id, posts.groupId))
    .leftJoin(users, eq(users.id, posts.authorId))
    .where(and(...conditions))
    .limit(1);

  if (!row) return null;
  const found = row as Omit<EventPostRow, "feedAt">;
  return { ...found, feedAt: found.createdAt };
}

/**
 * WHICH OF AN EVENT'S POSTS A VIEWER SEES — shared by the discussion page and
 * the single post, so the two cannot disagree. Root posts of this event that
 * are not deleted, with the hold, publication and group rules below.
 */
function visibleEventRootPost(ctx: DataContext, eventId: number): SQL[] {
  return [
    sql`${posts.containerType} = 'event'`,
    sql`${posts.containerId} = ${eventId}`,
    sql`${posts.parentId} IS NULL`,
    sql`${posts.deletedAt} IS NULL`,
    /**
     * A held comment is not invisible — it is WITHDRAWN, and two people still
     * have to read it.
     *
     * This was `hidden_at IS NULL` for EVERY principal, and that made a
     * comment held by `approval_mode` unreadable at every /api/v1 address
     * there is: the author got a 201 and then watched their words vanish, and
     * the moderator's queue row carried `content: null`, so the verdict that
     * publishes the text was cast without anybody having seen it.
     *
     * `heldPostVisible` is the rule `GET /posts/{id}` already applies to a
     * held GROUP post — author or moderator, everyone else the same 404 an
     * absent post gets — and it is applied HERE, in the collection, because a
     * post whose container is an event HAS no `/posts/{id}`: `hydrateFeed`
     * filters `container_type = 'group'`, so that address answers 404 for
     * this row (see `modules/events/post-container.ts`). The discussion is
     * the only address this domain owns, so it is where the rule has to land.
     * Same two principals, same `isHidden` flag on the wire, everybody else
     * unchanged.
     */
    heldPostVisible(posts.hiddenAt, posts.staffHiddenAt, posts.authorId, posts.groupId, ctx.viewer, {
      type: posts.containerType,
      id: posts.containerId,
    }),
    /**
     * And a comment waiting on its transcode is the author's alone (OSO-490).
     *
     * Orthogonal to the hold in both directions — a held post is published and
     * merely withdrawn; an unpublished one is not held — so it is a predicate
     * of its own beside `heldPostVisible` rather than a fourth case inside it.
     * `commentCountSql` carries the same conjunct over the same rows, which is
     * what keeps the badge equal to this screen for every principal.
     *
     * Nothing writes such a row through this domain yet — `insertEventPost` is
     * born published — but `posts` is one table: a group post moved into an
     * event, or a future event write that goes through `publishPost`, arrives
     * here, and a reader that assumed its own writer is the only source is how
     * the group feed's version of this bug was written in the first place.
     */
    publishedRow(posts.publishedAt, posts.authorId, ctx.viewer),
    // The group half AND the container half — and so the attendee arm
    // (OSO-785), which reads a private group's event discussion without the
    // group. It was `groupVisible` alone, the container left to the route.
    postReadable(posts.groupId, posts.containerType, posts.containerId, ctx.viewer.id),
  ];
}

/**
 * One event post, INCLUDING a hidden one — the author reading back what they
 * just wrote.
 *
 * The exact counterpart of `contentRepo.findPostAsAuthor`, and it exists for
 * the same reason: a group in `approval_mode` holds the comment for review,
 * which sets `hidden_at`, and the author still has to be told what they wrote.
 * Building the card from what was just composed instead would be a SECOND
 * definition of what a post looks like.
 *
 * It takes the event, and it carries `postReadable` — because the day this
 * gets a second caller is the day the id stops being one we just minted.
 *
 * This selected the FULL row — `body_html`, the author's identity, the hold —
 * on `id` + `container_type = 'event'` + `groupVisible` and NOTHING ELSE. No
 * container scope, so any event's post; and `groupVisible` is the group half
 * ALONE, which is the precise `postVisible`-only shape that two rounds of
 * this batch existed to close: a viewer who can see a public HOSTING group
 * but is not in the PRIVATE event filed under it passes it. It was safe only
 * because its one caller hands it the id it inserted three lines earlier.
 *
 * That is not a property of this function, it is a property of today's call
 * graph, and it is exactly how the original critical happened. So:
 *
 *   · `eventId` IS A PARAMETER. A post is looked up IN an event, never
 *     globally; the caller always has the event in hand, and the container
 *     scope is now a fact of the query rather than of the caller's care.
 *   · `postReadable` REPLACES `groupVisible`. Group half AND container half
 *     (`eventVisible`) — the same predicate every other resolved-post reader
 *     in the tree carries.
 *
 * What it deliberately still does not filter is `hidden_at`: reading back a
 * HELD post is the entire reason this function exists, and `eventPostCard()`
 * marks the row `isHidden` so the 201 cannot pretend it is live. The caller
 * is the author of the row it just inserted; if a future caller resolves an
 * id it did not mint, it owes `heldPostVisible` on top — say so there, in the
 * same breath as the widening.
 */
export async function findEventPostAsAuthor(
  ctx: DataContext,
  eventId: number,
  postId: number,
): Promise<EventPostRow | null> {
  const rows = await ctx.tx
    .select(eventPostSelection(ctx))
    .from(posts)
    .leftJoin(groups, eq(groups.id, posts.groupId))
    .leftJoin(users, eq(users.id, posts.authorId))
    .where(
      and(
        eq(posts.id, postId),
        sql`${posts.containerType} = 'event'`,
        eq(posts.containerId, eventId),
        isNull(posts.deletedAt),
        postReadable(
          posts.groupId,
          posts.containerType,
          posts.containerId,
          ctx.viewer.id,
        ),
      ),
    )
    .limit(1);

  const row = rows[0];
  return row === undefined ? null : { ...row, feedAt: row.createdAt };
}

export interface NewEventPost {
  eventId: number;
  /** The event's PRIMARY group — most permissive, lowest id (E5). */
  groupId: number;
  authorId: number;
  bodyRaw: string;
  bodyHtml: string;
  bodyBlocks: Block[];
  isAnonymous: boolean;
  hidden: boolean;
}

/**
 * Write a post into an event's container.
 *
 * `contentRepo.insertPost` cannot: it hardcodes
 * `containerType: "group", containerId: input.groupId`. Parameterising it
 * would be an edit to the content domain's repository for one caller, so the
 * INSERT is here and the two row-writers it needs afterwards
 * (`replaceAttachments`, `replaceMentions`) are reused from there — both are
 * container-agnostic and neither is duplicated.
 *
 * `posts_enforce_container` (the trigger) insists the denormalised `group_id`
 * really is one of the event's groups; `primaryGroupId` is what satisfies it.
 */
export async function insertEventPost(
  ctx: DataContext,
  input: NewEventPost,
  attachments: NewAttachment[],
  mentionUserIds: number[],
): Promise<{ id: number; createdAt: Date }> {
  const now = new Date();
  const rows = await ctx.tx
    .insert(posts)
    .values({
      containerType: "event",
      containerId: input.eventId,
      groupId: input.groupId,
      parentId: null,
      authorId: input.authorId,
      bodyRaw: input.bodyRaw,
      bodyHtml: input.bodyHtml,
      bodyBlocks: input.bodyBlocks,
      isAnonymous: input.isAnonymous,
      bumpedAt: now,
      // Born published (OSO-490) — an event's discussion post is visible the
      // moment it is written. When OSO-490's write path lands, this is the
      // next call site to move onto `publishPost`: it takes `attachments`, so
      // it CAN carry a transcoding video. Until then it must stamp the column
      // itself, or the `published` predicate would hide every event comment.
      publishedAt: now,
      ...(input.hidden
        ? { hiddenAt: now, hiddenReason: HELD_REASON }
        : {}),
    })
    .returning({ id: posts.id, createdAt: posts.createdAt });

  const row = rows[0];
  if (!row) throw new Error("event post insert returned no row");

  await replaceAttachments(ctx, Number(row.id), attachments);
  await replaceMentions(ctx, Number(row.id), mentionUserIds);
  return { id: Number(row.id), createdAt: row.createdAt };
}
