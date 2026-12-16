import type { DataContext } from "../../data/context.ts";
import { eventOrganizersRepo, eventsRepo } from "../../data/index.ts";
import type { EventEditorRow } from "../../data/event-organizers.ts";
import type {
  EventGroupRow,
  EventRow,
  EventViewerFacts,
  GoingAvatarRow,
  RsvpRow,
  SignupGroupRow,
} from "../../data/events.ts";
import { joinNeedsApproval } from "../groups/access.ts";
import { ownImagesBlocks, ownImagesHtml } from "../../lib/own-images.ts";
import { mediaUrlV1VariantOrNull } from "../media/sign-url.ts";
import { COVER_VARIANT, SQUARE_VARIANT, SQUARE_VARIANT_2X } from "../media/variants.ts";
import { publicTierSet } from "../media/tier.ts";
import { groupSummary } from "../groups/serialize.ts";
import { userSummary } from "../users/serialize.ts";
import type { Event, RsvpStatus } from "../../schemas/events.ts";
import { canSeeAttendees, eventCapabilities, type EventSubject } from "./capabilities.ts";

/**
 * THE /api/v1 EVENT — spec §2.8
 *
 * `./serialize.ts` is the `/theta/*` payload and is untouched. Everything this
 * file does differently is a decision the spec names:
 *
 *  - EVERY PERSON IS A `UserSummary`, built by `userSummary()` (ruling O-21).
 *    The old `{id, username, display_name, avatar_template}` stanza is gone
 *    from the creator, from the avatar row and from the attendee sheet, and
 *    `displayName()` is applied in exactly one place so no two surfaces
 *    disagree about what an unnamed account is called.
 *  - `is_creator` IS REPLACED BY `can` (D11), computed by the same predicate
 *    the write routes enforce with — so it also answers correctly for a group
 *    admin, which the boolean never did.
 *  - NO `meta.total` ANYWHERE (D4/E10).
 *
 * ONE ASSEMBLY FOR A PAGE, so a card and a detail page cannot drift: both go
 * through `assembleEvents`, which batches the per-page reads (groups, avatars,
 * viewer facts, cover tier, anonymous visibility) exactly as
 * `modules/content/assemble.ts` batches the post side tables.
 */

/**
 * How many "going" avatars ride on an event.
 *
 * §2.8 #69 says the first 12 on the detail page. The LIST gets the same
 * number, on purpose: an `Event` is one shape, and a card that carried five
 * where the detail carries twelve is two shapes with one name — the drift this
 * file exists to prevent. It is one windowed query for the whole page either
 * way (`goingAvatars`), so the number costs nothing per row.
 */
export const GOING_AVATAR_LIMIT = 12;

export interface EventExtras {
  groups: EventGroupRow[];
  avatars: GoingAvatarRow[];
  facts: EventViewerFacts;
  /**
   * WHETHER THE COVER MAY BE ADDRESSED UNSIGNED — from `publicTierSet`, one
   * statement for the page, resolved by `assembleEvents`.
   *
   * `coverUrl` used to be `mediaUrlOrNull()`: `/theta/media/<id>`, which §2.14
   * deletes at Step 4, unsigned whether or not the event is private. The tier
   * for an event cover is `eventVisible()` evaluated for the ANONYMOUS viewer
   * (`src/data/media.ts`) — which `row.isPrivate` alone does not decide, since
   * an event's visibility also runs through the groups hosting it. So it is
   * read from the one predicate and never derived from the flag two fields up.
   */
  coverIsPublic: boolean;
  /**
   * WHETHER A STRANGER COULD OPEN THIS EVENT — from `publiclyVisibleEvents`,
   * one statement for the page, resolved by `assembleEvents`.
   *
   * NOT `coverIsPublic` BY ANOTHER NAME, however alike the two reads look.
   * That one answers "may these bytes be addressed unsigned" and is FALSE for
   * every event with no cover at all; this one answers "does the URL work
   * without a session", which is a fact about the event and true of plenty of
   * events that have no image.
   */
  isPubliclyVisible: boolean;
  signupGroup: SignupGroupRow | null;
  /** OSO-1228: the co-editors in force (`activeEditorsFor`). */
  editors: EventEditorRow[];
  /** OSO-1228: the organizing group, with its cover small, or null. */
  hostGroup: { id: number; name: string; imageUrl: string | null } | null;
}

/** The event-side facts `eventCapabilities` takes, from a row. One spelling for every caller. */
export function eventSubject(
  row: Pick<
    EventRow,
    "capacity" | "goingCount" | "viewerRsvp" | "openSignup" | "inviteOnly" | "viewerRequest"
  >,
): EventSubject {
  return {
    capacity: row.capacity,
    goingCount: row.goingCount,
    viewerRsvp: row.viewerRsvp,
    openSignup: row.openSignup,
    inviteOnly: row.inviteOnly,
    viewerRequest: row.viewerRequest?.status ?? null,
  };
}

/** `EventRow.viewerRequest` on the wire (`MyAttendanceRequest`). */
export function serializeViewerRequest(
  request: EventRow["viewerRequest"],
): Event["myAttendanceRequest"] {
  if (!request) return null;
  return {
    status: request.status,
    note: request.note,
    responseMessage: request.status === "declined" ? request.responseMessage : null,
    createdAt: request.createdAt.toISOString(),
    decidedAt: request.decidedAt ? request.decidedAt.toISOString() : null,
  };
}

/** OSO-2357 (decision 4): the event's own pin, else the host group's the row carries. */
function mapPoint(row: EventRow<"discussionPage">): Event["mapPoint"] {
  if (row.locationLat != null && row.locationLng != null) {
    return { lat: row.locationLat, lng: row.locationLng, source: "event", groupId: null, groupName: null };
  }
  const pin = row.groupPin;
  return pin
    ? { lat: pin.lat, lng: pin.lng, source: "group", groupId: pin.groupId, groupName: pin.groupName }
    : null;
}

export function serializeEvent(
  row: EventRow<"discussionPage">,
  extras: EventExtras,
  viewerId: number | null,
): Event {
  const subject = eventSubject(row);
  const can = eventCapabilities(subject, extras.facts, viewerId);
  // Invite-only: the avatar row is people, and people are the attendees' and editors'.
  const avatars = canSeeAttendees(subject, extras.facts, viewerId) ? extras.avatars : [];
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    descriptionHtml: ownImagesHtml(row.descriptionHtml),
    descriptionBlocks: ownImagesBlocks(row.descriptionBlocks),
    faq: row.faq.map((item) => ({
      ...item,
      answerHtml: ownImagesHtml(item.answerHtml),
      answerBlocks: ownImagesBlocks(item.answerBlocks) ?? [],
    })),
    location: row.location,
    locationUrl: row.locationUrl,
    point: row.locationLat != null && row.locationLng != null ? { lat: row.locationLat, lng: row.locationLng } : null,
    address: row.locationAddress,
    mapPoint: mapPoint(row),
    distanceKm: row.distanceKm ?? null,
    startsAt: row.startsAt.toISOString(),
    endsAt: row.endsAt ? row.endsAt.toISOString() : null,
    isPrivate: row.isPrivate,
    isPubliclyVisible: extras.isPubliclyVisible,
    isPublic: row.isPublic,
    openSignup: row.openSignup,
    inviteOnly: row.inviteOnly,
    // Asked only while it takes requests; its editors always see it, so the form keeps it.
    requestQuestion: row.inviteOnly || can.edit ? row.requestQuestion : null,
    // An editor's decline has no effect (`can.rsvp`), so it is not shown to them.
    myAttendanceRequest: can.edit ? null : serializeViewerRequest(row.viewerRequest),
    pendingRequestCount: can.manageAttendance ? row.pendingRequestCount : null,
    signupGroup: extras.signupGroup
      ? {
          ...groupSummary(extras.signupGroup),
          joinsAsRequest: joinNeedsApproval(extras.signupGroup),
          viewerStatus: extras.signupGroup.viewerStatus,
          offerJoin:
            viewerId != null && !extras.facts.isMember && extras.signupGroup.viewerStatus === null,
        }
      : null,
    capacity: row.capacity,
    coverUploadId: row.coverImageId,
    // `cover`, not `full` — see COVER_VARIANT in `modules/media/variants.ts`.
    coverUrl: mediaUrlV1VariantOrNull(
      row.coverImageId,
      COVER_VARIANT,
      extras.coverIsPublic,
    ),
    coverSquareUrl: mediaUrlV1VariantOrNull(row.coverImageId, SQUARE_VARIANT, extras.coverIsPublic),
    coverSquareUrl2x: mediaUrlV1VariantOrNull(row.coverImageId, SQUARE_VARIANT_2X, extras.coverIsPublic),
    createdAt: row.createdAt.toISOString(),
    /**
     * The joined user row, not `events.author_id`: an event whose creator's
     * account was deleted has an author id and nobody to name. `can.edit` asks
     * the column instead — see `EventRow.authorId`.
     */
    createdBy:
      row.creatorId == null
        ? null
        : userSummary({
            id: row.creatorId,
            name: row.creatorName,
            avatarUploadId: row.creatorAvatarUploadId,
            // A bot never creates an event in v1.
            isBot: false,
            nameVerified: row.creatorNameVerified ?? false,
          }),
    // A group's event names the group alone, so its co-editors are only for
    // the people who edit it, in the form (OSO-2347). Otherwise they are the
    // "Arrangeret af" line, the event's byline, shown to whoever reads it.
    editors: (extras.hostGroup && !can.edit ? [] : extras.editors).map((e) =>
      userSummary({ id: e.userId, name: e.name, avatarUploadId: e.avatarUploadId, isBot: false, nameVerified: e.nameVerified }),
    ),
    hostGroup: extras.hostGroup
      ? { ...groupSummary(extras.hostGroup), imageUrl: extras.hostGroup.imageUrl }
      : null,
    muted: extras.facts.muted,
    groups: extras.groups.map((g) => groupSummary(g)),
    /**
     * `facts.discussionGroupId` VERBATIM — the server's own answer, and the
     * one the viewer's OWN write files the post under.
     *
     * IT NEEDS NO NARROWING AGAINST `groups` ABOVE, and the reason is worth
     * stating because the opposite looks prudent. `discussionGroupSelect` runs
     * inside the viewer's RLS transaction, where `groups_select` admits every
     * live group (drizzle/0080) — the same PAGE rule, `groupExists()`, that
     * `groupsForEvents` filters the array with. Every candidate for the
     * discussion group is therefore in the array, so this field cannot name
     * one the array withholds.
     * Filtering it here again would be that rule stated a third time, in a
     * place that cannot enforce it.
     *
     * It used to be a PER-VIEWER answer on an event hosted by two secret
     * groups, because the policy hid each from the other's members. Since
     * OSO-932 a Skjult co-host is treated like a private one: the most
     * permissive, lowest-id host is the discussion group for everybody, and a
     * member of only the other host is told `can.comment: false` — the same
     * answer a member of only the second of two PRIVATE co-hosts gets. Pinned
     * in test/api-v1-events.test.ts.
     */
    // OSO-1643: never the host group a groupless discussion is filed under;
    // a client reaches that discussion through the event.
    discussionGroupId: row.groupless ? null : extras.facts.discussionGroupId,
    rsvpSummary: {
      goingCount: row.goingCount,
      interestedCount: row.interestedCount,
      notGoingCount: row.notGoingCount,
    },
    myRsvp: row.viewerRsvp,
    goingAvatars: avatars.map((a) =>
      userSummary({
        id: a.userId,
        name: a.name,
        avatarUploadId: a.avatarUploadId,
        // A bot never RSVPs in v1.
        isBot: false,
        nameVerified: a.nameVerified,
      }),
    ),
    commentCount: row.commentCount,
    postCount: row.postCount,
    series: row.series && {
      ...row.series,
      lastStartsAt: row.series.lastStartsAt.toISOString(),
      laterOnList: row.seriesCollapsed ? row.series.laterCount : null,
    },
    groupless: row.groupless,
    listed: row.listed,
    viewerRemoved: row.groupless && extras.facts.isRemoved,
    can,
  };
}

/**
 * ONE PAGE OF EVENTS, A FIXED NUMBER OF QUERIES.
 *
 * Five batched reads whatever the page size: the hosting groups (existence-
 * filtered), the avatar row (one window function), the viewer facts every
 * `can` block is computed from, the cover tier and the anonymous-visibility
 * set. Asking per event would be `5 × limit` round trips and — worse — five
 * chances for two rows on one page to be answered by different rules.
 */
export async function assembleEvents(
  ctx: DataContext,
  rows: EventRow<"discussionPage">[],
): Promise<Event[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);

  const [groups, avatars, facts, publicCovers, publicEvents, signupGroups, editors, hostGroups] = await Promise.all([
    eventsRepo.groupsForEvents(ctx, ids),
    eventsRepo.goingAvatars(ctx, ids, GOING_AVATAR_LIMIT),
    eventsRepo.eventViewerFactsFor(ctx, ids),
    // The FOURTH batched read: "sign this cover, or do not", for every event
    // on the page in one statement. See `EventExtras.coverIsPublic`.
    publicTierSet(
      ctx,
      rows.map((r) => r.coverImageId),
    ),
    // And the FIFTH: "would a link to this work signed out", same shape. It
    // runs for a list page as well as a detail page because `Event` is ONE
    // document (see the header) — a field that appeared only on the detail
    // would be two shapes under one name.
    eventsRepo.publiclyVisibleEvents(ctx, ids),
    eventsRepo.signupGroupsFor(ctx, rows),
    // OSO-1228: who organizes it — the co-editors and the organizing group.
    eventOrganizersRepo.activeEditorsFor(ctx, ids),
    eventOrganizersRepo.hostGroupsFor(
      ctx,
      rows.flatMap((r) => (r.hostGroupId == null ? [] : [r.hostGroupId])),
    ),
  ]);
  // The organizing groups' covers, signed or not by the same tier rule as the
  // event's own — a statement only when a group on the page organizes one.
  const hostCovers = hostGroups.flatMap((g) => (g.coverImageId == null ? [] : [g.coverImageId]));
  const publicHostCovers = hostCovers.length > 0 ? await publicTierSet(ctx, hostCovers) : new Set<number>();
  const hostById = new Map(
    hostGroups.map((g) => [
      g.id,
      {
        id: g.id,
        name: g.name,
        // The cover's square at 192 px (OSO-1429): the app's 36 pt circle on a
        // 3x phone (108 px) and the web's 32 px one at 2x. It was `s512` of
        // the 3:1 picture, 171 px tall, of which the circle showed the middle.
        imageUrl: mediaUrlV1VariantOrNull(g.coverImageId, SQUARE_VARIANT_2X, g.coverImageId != null && publicHostCovers.has(g.coverImageId)),
      },
    ]),
  );

  return rows.map((row) =>
    serializeEvent(
      row,
      {
        groups: groups.filter((g) => g.eventId === row.id),
        avatars: avatars.filter((a) => a.eventId === row.id),
        // An event missing from the map is a row that went away between two
        // statements. It gets no capabilities — never an accidental grant.
        facts: facts.get(row.id) ?? eventsRepo.NO_EVENT_VIEWER_FACTS,
        coverIsPublic:
          row.coverImageId != null && publicCovers.has(row.coverImageId),
        isPubliclyVisible: publicEvents.has(row.id),
        signupGroup: signupGroups.find((g) => g.eventId === row.id) ?? null,
        editors: editors.filter((e) => e.eventId === row.id),
        hostGroup: (row.hostGroupId != null && hostById.get(row.hostGroupId)) || null,
      },
      ctx.viewer.id,
    ),
  );
}

/** One row of the attendee sheet (§2.8 #74). */
export function serializeRsvp(row: RsvpRow): {
  user: ReturnType<typeof userSummary>;
  status: RsvpStatus;
  createdAt: string;
} {
  return {
    // A bot never RSVPs in v1.
    user: userSummary({
      id: row.userId,
      name: row.name,
      avatarUploadId: row.avatarUploadId,
      isBot: false,
      nameVerified: row.nameVerified,
    }),
    status: row.status,
    createdAt: row.createdAt.toISOString(),
  };
}
