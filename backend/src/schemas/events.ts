import { z } from "zod";
import { BodyBlockSchema } from "./body-blocks.ts";
import { entityId, timestamp } from "./common.ts";
import { GroupSummarySchema } from "./groups.ts";
import { PointSchema } from "./places.ts";
import { MAX_POST_BODY, PostCardSchema, attachmentAltText, postBody } from "./posts.ts";
import { SharedGroupsPreviewSchema, UserSummarySchema } from "./user.ts";
import { httpUrl } from "../lib/http-url.ts";
import { t } from "../lib/i18n.ts";
import eventMessages from "../messages/events.ts";
import groupMessages from "../messages/groups.ts";

/**
 * Events and RSVPs, on the wire — spec §2.8 #66-#76.
 *
 * FOUR LEGACY LISTINGS COLLAPSE INTO ONE COLLECTION (settles SQ 14/E6).
 * `GET /theta/events`, `/theta/events/public` and `/theta/groups/:id/events`
 * were three endpoints running one query with one flag flipped, plus a
 * `?year=&month=` calendar mode that made a fourth. There is one `GET /events`
 * now, with `?group=`, `?from=`, `?to=` and `?past=`, which is also how a WEEK
 * view becomes free.
 *
 * WHAT LEFT WITH THE OLD PAYLOAD:
 *
 *   `meta: {total, page, per_page}`  quirk E10. D4 forbids a total; the
 *                                   calendar counts what it received.
 *   `is_creator`                    replaced by the `can` block (D11), which
 *                                   answers the question the flag was a proxy
 *                                   for and answers it for group admins too.
 *   `topic_id`                      quirk E8. There are no topics, and a
 *                                   hard-coded `null` is a field that lies
 *                                   about having a meaning.
 *   `{username, display_name, avatar_template}`  ruling O-21. Every person on
 *                                   this wire is a `UserSummary`, built by
 *                                   `userSummary()`.
 *   `rsvp_counts: {going, interested}`  quirk E2: `not_going` has been a real,
 *                                   storable answer all along and the button
 *                                   has always offered it. It is counted here.
 */

// Moved to ./event-card.ts (OSO-1209) so the feed card can embed them.
import { EventSeriesSchema, RSVP_STATUSES, RsvpSummarySchema } from "./event-card.ts";
import { SERIES_REPEATS } from "../lib/series-repeat.ts";
export { RSVP_STATUSES, RsvpSummarySchema };
export type { RsvpStatus } from "./event-card.ts";

/**
 * An instant on the request side, parsed ONCE, here, so no handler below ever
 * sees a string. The value must be something `Date` accepts and must denote a
 * real instant; a `+02:00` offset in a QUERY STRING has to be percent-encoded
 * (`%2B02:00`) or sent as `Z`, because a bare `+` is a space in a query string
 * and would arrive as garbage.
 *
 * THE TIMEZONE MOVED, AND WHOEVER BUILDS THE WINDOW OWNS IT NOW.
 * `data/events.ts#timeCondition` used to resolve "August 2026" inside Postgres
 * in Europe/Copenhagen, precisely because `starts_at` is a `timestamptz` and a
 * month is a LOCAL-CALENDAR question — that is how an event drifted an hour
 * across a DST boundary in Rails. `?from=&to=` are instants, so the calendar
 * decides where a month begins. It must build those bounds as real instants
 * (`Temporal.ZonedDateTime`, or `Date` arithmetic in the user's zone), not by
 * pasting `T00:00:00Z` onto a local date, or the DST bug comes back on the
 * other side of the wire.
 */
export const instantField = (): z.ZodType<Date, string> =>
  z
    .string()
    .min(1)
    .meta({ format: "date-time", description: "ISO-8601 instant" })
    .transform((value, ctx) => {
      const date = new Date(value);
      if (Number.isNaN(date.getTime())) {
        ctx.addIssue({ code: "custom", message: t(eventMessages).notIsoDate });
        return z.NEVER;
      }
      return date;
    });

/**
 * D11: computed by `eventCapabilities()` in src/modules/events/capabilities.ts
 * — the SAME function the five write routes enforce with.
 */
export const EventCapabilitiesSchema = z
  .object({
    /**
     * Creator, an active ADMIN of one of the hosting groups, or a co-editor
     * who is still an active member of one of them (OSO-1228). The creator of
     * an event a group organizes holds it as a co-editor does: while an
     * active member of one of its groups.
     */
    edit: z.boolean(),
    /**
     * While a group organizes the event (`hostGroup`): an ADMIN of THAT
     * group. Otherwise: the creator, or an ADMIN of one of the hosting groups.
     * Never a co-editor (OSO-1228).
     */
    delete: z.boolean(),
    /**
     * Add and remove co-editors (`editors`) and change the event's
     * `groupIds`: the same people as `delete`.
     */
    manageEditors: z.boolean(),
    /**
     * MAY I ANSWER AT ALL — an ACTIVE membership of a hosting group (§2.8 #73
     * says `member`). Being able to SEE a public event is no longer being able
     * to RSVP to it; see the capability module for why.
     */
    rsvp: z.boolean(),
    /**
     * MAY I ANSWER "GOING" *RIGHT NOW* — the capacity arm, and the reason it
     * is a second boolean rather than a note on the first.
     *
     * v1 ENFORCES capacity (`409 eventAtCapacity`), which the legacy route
     * deliberately did not. A full event still takes "interested" and
     * "not_going", so collapsing the two flags would either hide the two
     * answers that still work or advertise the one that does not. It stays
     * TRUE for somebody who is already going — their PUT is a no-op, not a
     * refusal.
     */
    rsvpGoing: z.boolean(),
    /**
     * WRITE IN THE DISCUSSION — an ACTIVE membership of the ONE group the
     * discussion is filed under (the most permissive hosting group, E5), not
     * of "any hosting group". The two are the same on a single-group event and
     * come apart on a co-hosted one, where the weaker rule advertised a
     * comment the write answered `409` to. False when every hosting group has
     * been deleted: there is then nowhere to file a post.
     */
    comment: z.boolean(),
    /**
     * MAY THAT COMMENT CARRY A FILE — `comment`, AND the discussion group's
     * audience is not wider than the event's own.
     *
     * FALSE ON EXACTLY ONE SHAPE: a PRIVATE event whose discussion group is
     * PUBLIC. `POST /events/{id}/posts` answers `422` there rather than
     * writing a `post_attachments` row whose ACL is wider than its subject,
     * and this flag is how a composer knows before it tries.
     *
     * The readers are no longer the reason: measured against this tree, every
     * attachment reader now carries a container predicate, and so does the
     * media ACL that decides whether the bytes are served without a session.
     * What keeps the refusal is that the RLS policy behind them does NOT —
     * `posts_all USING app_can_see_group_content(group_id)`, the group arm
     * alone — so this one invariant has no backstop under it. The full
     * derivation, the reader-by-reader measurement and the exit condition are
     * in `modules/events/capabilities.ts`.
     *
     * IT WAS NEVER THE WHOLE BOUNDARY EITHER, and the other half is now
     * closed: the anonymous read of a private event's discussion through
     * `GET /posts/{id}/comments` and `/reactions` — measured and reported by
     * this domain — is fixed in `src/data`, which those readers belong to.
     * Both of those addresses answer 404 for the principal the event refuses.
     */
    commentWithAttachment: z.boolean(),
    /**
     * See the discussion and who is coming (OSO-785). False only for a viewer
     * who opened a PUBLIC event by its link without being a member or an
     * attendee: `GET /events/{id}/posts` and `/rsvps` answer 404 to them, and
     * `goingAvatars` is empty.
     */
    readDiscussion: z.boolean(),
    /**
     * INVITE-ONLY (`inviteOnly`): the viewer is signed in, NOT on the invite
     * list, and holds neither an RSVP nor a request — so the one thing to
     * offer is "Anmod om at deltage" (`PUT /events/{id}/attendance-request`).
     * A listed viewer gets `rsvp` instead.
     */
    requestAttendance: z.boolean(),
    /**
     * `edit` on an invite-only event: the invite list, the pending requests
     * and the approve/decline decisions (`/invitees`, `/attendance-requests`).
     */
    manageAttendance: z.boolean(),
    /**
     * OSO-1643 (D8): take a person off a GROUPLESS event and undo it
     * (`PUT`/`DELETE /events/{id}/removals/{userId}`, `GET .../removals`).
     * The author and the co-organizers; never on a group event.
     */
    removeAttendees: z.boolean(),
  })
  .meta({ id: "EventCapabilities" });

/** At most this many characters in a request's note and in a decline's message. */
export const ATTENDANCE_TEXT_MAX = 500;
/** At most this many characters in the organizers' question to requesters (OSO-1340). */
export const REQUEST_QUESTION_MAX = 300;

/** The organizers' question, as written: trimmed, and blank is no question. */
const requestQuestionField = z
  .string()
  .trim()
  .max(REQUEST_QUESTION_MAX)
  .transform((q) => (q === "" ? null : q));
/** The invite list's cap, on write. */
export const MAX_EVENT_INVITEES = 5000;

/**
 * THE VIEWER'S OWN ATTENDANCE REQUEST on an invite-only event. Its own field,
 * not a value of `myRsvp`: the wire's `RSVP_STATUSES` is not widened, because
 * an installed app switching on it would meet a value it has no branch for.
 * `myRsvp` is `null` while this is set.
 */
export const MyAttendanceRequestSchema = z
  .object({
    status: z.enum(["pending", "declined"]),
    /** What the viewer wrote with the request. */
    note: z.string().nullable(),
    /** Declined only: the organisers' message, never signed by a person. */
    responseMessage: z.string().nullable(),
    createdAt: timestamp(),
    decidedAt: timestamp().nullable(),
  })
  .meta({ id: "MyAttendanceRequest" });

/**
 * The hosting group an open sign-up may also join (OSO-785). `joinsAsRequest`
 * says whether joining it makes a membership REQUEST (a private or Skjult
 * group, or one that approves members) rather than a membership.
 * `viewerStatus` is the viewer's own row there, if any. `offerJoin` is the
 * one case `PUT /events/{id}/rsvp {joinGroup}` acts on: signed in, no row in
 * this group, and an active member of none of the event's groups.
 */
export const EventSignupGroupSchema = GroupSummarySchema.extend({
  joinsAsRequest: z.boolean(),
  viewerStatus: z.enum(["active", "pending", "invited", "banned", "expelled"]).nullable(),
  offerJoin: z.boolean(),
}).meta({ id: "EventSignupGroup" });

/**
 * AN EVENT'S FAQ (OSO-1227). The cap is a product one, as the group rules'
 * is: a list a reader is expected to scan before signing up. The web form
 * mirrors it to grey out "Tilføj spørgsmål" at the same number.
 */
export const MAX_EVENT_FAQ_ITEMS = 20;

export const EventFaqItemSchema = z
  .object({
    question: z.string(),
    /** Markdown, as `description` is. */
    answer: z.string(),
    /** `answer` rendered like `descriptionHtml`. */
    answerHtml: z.string(),
    /** The same parse as data, like `descriptionBlocks`. */
    answerBlocks: z.array(BodyBlockSchema),
  })
  .meta({ id: "EventFaqItem" });

/** Written whole: present replaces the list, `[]` clears it. The rendering is the server's. */
const EventFaqBodySchema = z
  .array(
    z
      .strictObject({
        question: z
          .string()
          .trim()
          .min(1, { error: () => t(eventMessages).faqQuestionRequired })
          .max(300),
        answer: z
          .string()
          .trim()
          .min(1, { error: () => t(eventMessages).faqAnswerRequired })
          .max(10_000),
      })
      .meta({ id: "EventFaqEntryBody" }),
  )
  .max(MAX_EVENT_FAQ_ITEMS, { error: () => t(eventMessages).faqTooMany(MAX_EVENT_FAQ_ITEMS) });

/**
 * The group that organizes an event (OSO-1228): named on its page, its
 * sign-up page and in the app in place of the people behind it. `imageUrl` is
 * the group's cover at `s512` (171 px tall, so sharp in the app's 36 pt circle
 * at 3x), for the face beside the name.
 */
export const EventHostGroupSchema = GroupSummarySchema.extend({
  imageUrl: z.string().nullable(),
}).meta({ id: "EventHostGroup" });

/**
 * OSO-2360: one dot on the events map (`GET /events/map`), so light that the
 * map draws every event in its window from one request. A series is one dot,
 * at its first date on the map in the window.
 */
export const EventMapPinSchema = z
  .object({
    id: entityId("event"),
    title: z.string(),
    startsAt: timestamp(),
    endsAt: timestamp().nullable(),
    /** The event's own pin, else its host group's, as `Event.mapPoint`. */
    point: PointSchema,
    /** The host group whose pin stands in for the event's own; `null` when the event has its own. */
    groupName: z.string().nullable(),
    /** The series' other dates on the map in this window; 0 for a single event. */
    laterCount: z.number().int().nonnegative(),
  })
  .meta({ id: "EventMapPin" });

/** OSO-2357: `Event.mapPoint`, and where it came from. */
export const EventMapPointSchema = z
  .object({
    lat: z.number(),
    lng: z.number(),
    /** `event`: the event's own pin. `group`: its host group's, standing in for one. */
    source: z.enum(["event", "group"]),
    /** `group`: the host group whose pin placed the event. `null` when `source` is `event`. */
    groupId: entityId("group").nullable(),
    /** That group's name. `null` when `source` is `event`. */
    groupName: z.string().nullable(),
  })
  .meta({ id: "EventMapPoint" });

export const EventSchema = z
  .object({
    id: entityId("event"),
    title: z.string(),
    description: z.string().nullable(),
    /** `description` rendered to sanitized HTML, mentions resolved — mirrors `PostCard.bodyHtml`. */
    descriptionHtml: z.string().nullable(),
    /**
     * The same parse as `descriptionHtml`, as data — the `bodyBlocks` shape of
     * a post (OSO-777), for a client that renders without a parser (OSO-838).
     * `null` wherever `descriptionHtml` is, and on an event written before this
     * field that the backfill has not reached: fall back to `description`.
     */
    descriptionBlocks: z.array(BodyBlockSchema).nullable(),
    /** OSO-1227: questions and answers, in the organizer's order; `[]` for none. */
    faq: z.array(EventFaqItemSchema),
    location: z.string().nullable(),
    locationUrl: z.string().nullable(),
    /** OSO-1343: the pin, and the street address that may stand without one. */
    point: PointSchema.nullable(),
    address: z.string().nullable(),
    /**
     * OSO-2357: where the event stands on a map and in a place search: its own
     * `point`, else the pin of its first host group the caller could see on
     * `/grupper` (never a Skjult group's to an outsider). `null`: neither, and
     * the event is in no place search.
     */
    mapPoint: EventMapPointSchema.nullable(),
    /** OSO-2357: km from the place `GET /events` was asked about, one decimal; `null` anywhere else. */
    distanceKm: z.number().nonnegative().nullable(),
    startsAt: timestamp(),
    endsAt: timestamp().nullable(),
    isPrivate: z.boolean(),
    /**
     * WOULD A LINK TO THIS EVENT WORK IN A STRANGER'S HANDS — `eventVisible`
     * evaluated for the ANONYMOUS viewer, which is what a pasted URL, a
     * link-preview scraper and `GET /events` without a session all resolve
     * against.
     *
     * NOT UNDER `can`, and not a duplicate of `isPrivate`. `can` is the
     * VIEWER's permissions; this is a property of the EVENT and reads the same
     * for everyone served the row. And `isPrivate` is only half the rule: a
     * non-private event hosted solely in a PRIVATE group is visible to its
     * members and to nobody else, so a client that derived "shareable" from
     * the flag would promise a link that 404s — unless the event is PUBLIC
     * (`isPublic`, OSO-785) and one of those groups allows it, which this
     * answers too. There is no other field to
     * derive it from either — `groups` is a `GroupSummary` with no privacy
     * level (deliberately: the array is existence-filtered), and `coverUrl`
     * answers an upload-ACL question, not a visibility one.
     */
    isPubliclyVisible: z.boolean(),
    /**
     * The author made it public (OSO-785): openable by anyone with the link —
     * never listed — although its groups are private, as long as one of them
     * allows public posts. The STORED flag; whether it is in force is
     * `isPubliclyVisible`. Setting it clears `isPrivate`.
     */
    isPublic: z.boolean(),
    /** "Åben tilmelding" (OSO-785): anyone who can open it may sign up, member or not. */
    openSignup: z.boolean(),
    /**
     * "Efter invitation": an RSVP needs the organisers' approval, except for a
     * signed-in, active account whose e-mail is on the event's invite list.
     * Anyone who can open the event may then ask (`can.requestAttendance`).
     */
    inviteOnly: z.boolean(),
    /**
     * OSO-1340: the organizers' one optional question to whoever asks to
     * attend, shown above the request's note field; `null` for none. Stored
     * whatever `inviteOnly` says, so switching it off and on again keeps it,
     * but served only on an invite-only event (the only kind that takes
     * requests) — and always to `can.edit`, whose form holds the kept one.
     */
    requestQuestion: z.string().nullable(),
    /** The viewer's own request, or `null` — also `null` when they hold a real RSVP. */
    myAttendanceRequest: MyAttendanceRequestSchema.nullable(),
    /** Pending requests — for `can.manageAttendance` only; `null` for everyone else. */
    pendingRequestCount: z.number().int().nonnegative().nullable(),
    /** The group a sign-up may also join; `null` = none, or open sign-up is off. */
    signupGroup: EventSignupGroupSchema.nullable(),
    /** `null` means unlimited. When set, v1 enforces it (§2.8 #73). */
    capacity: z.number().int().positive().nullable(),
    /** The upload behind the cover, so the editor can prefill without a lookup. */
    coverUploadId: entityId("upload").nullable(),
    /** The cover image URL, through the media endpoint that checks the viewer. */
    coverUrl: z.string().nullable(),
    /**
     * The cover's square, 96 px and 192 px (OSO-1429): the slice its uploader
     * placed in the cover editor, or the middle. For a small square picture of
     * the event, as the sidebar's.
     */
    coverSquareUrl: z.string().nullable(),
    coverSquareUrl2x: z.string().nullable(),
    createdAt: timestamp(),
    /** `null` when the account that created it is gone. The event stays. */
    createdBy: UserSummarySchema.nullable(),
    /**
     * OSO-1228: the co-editors in force, oldest first — people the creator or
     * a group admin added, who may edit the event while they are active
     * members of one of its groups. Somebody who left is not listed (and is
     * listed again on rejoining). With `createdBy`, "Arrangeret af".
     * Empty on an event a group organizes (`hostGroup`) unless the caller
     * may edit it: the group is named in their place (OSO-2347).
     */
    editors: z.array(UserSummarySchema),
    /**
     * OSO-1228: the group that organizes it, or `null` when the creator does.
     * Set, the pages name this group alone as the organizer. One of `groups`.
     */
    hostGroup: EventHostGroupSchema.nullable(),
    /** OSO-1228: the viewer switched this event's notifications off. `false` signed out. */
    muted: z.boolean(),
    /**
     * The groups hosting it — FILTERED BY THE EXISTENCE RULE. An event that
     * lives in both a public and a SECRET group names only the public one to a
     * stranger: the group listing is the shell rule, not the content rule, and
     * a secret group's NAME is the disclosure.
     */
    groups: z.array(GroupSummarySchema),
    /**
     * Which group the discussion is filed under — the server says, D11's rule.
     * `EventDiscussion.tsx` used to read `groups[0]` and call it "the most
     * permissive hosting group (E5)". It is not: `groups` is ordered by id,
     * and the server orders by PRIVACY first with id only as the tie-break
     * (`data/events.ts#discussionGroupSelect`). On a co-hosted event those are
     * different groups, and the client then named the wrong one for the
     * attachment scope (`422 attachmentNotOwned`) and for the @-mention scope
     * — so the comment could not be written at all (OSO-417).
     *
     * The client CANNOT compute it: `GroupSummary` carries no `privacyLevel`,
     * so the rule is not even expressible there — the shape D11 exists to
     * remove.
     *
     * `null` means "nowhere to file one": every hosting group has been
     * soft-deleted. It is the same condition that makes `can.comment` false,
     * and a client withholds the affordances that must name a group rather
     * than guessing at one.
     *
     * IT IS A PER-VIEWER ANSWER, and never names a group `groups` above
     * withholds. The selection runs under the viewer's own RLS transaction and
     * `groups_select` is the same EXISTENCE rule that filters that array, so a
     * group they may not know exists is not a candidate. On an event hosted by
     * two SECRET groups, two members of different ones are therefore told
     * different discussion groups: the write resolves it the same way, so each
     * is told the group their own comment lands in.
     */
    discussionGroupId: entityId("group").nullable(),
    rsvpSummary: RsvpSummarySchema,
    /** The viewer's own answer, or `null`. Anonymous is always `null`. */
    myRsvp: z.enum(RSVP_STATUSES).nullable(),
    /**
     * The first few people who said they are going, oldest answer first — the
     * avatar row on the card. A FROZEN, bounded array (D9), not a collection:
     * `GET /events/{id}/rsvps` is the paged one.
     *
     * EMPTY FOR AN ANONYMOUS VIEWER (OSO-695), because that paged one is
     * signed-in only and this is its first page. `rsvpSummary` is not: a
     * count is not a person. On an invite-only event, empty too for anybody
     * but its editors and the people going or interested.
     */
    goingAvatars: z.array(UserSummarySchema),
    /**
     * Comments in the discussion this viewer could read — per VIEWER, not per
     * event.
     *
     * Counted over RLS-filtered `posts`, so it is never a number about a group
     * the viewer cannot see, and held rows are admitted by exactly the
     * predicate `GET /events/{id}/posts` admits them by (`heldPostVisible`):
     * a comment held for approval is counted for its AUTHOR and for a
     * MODERATOR of the group it is filed under, because those two are shown
     * it, and for nobody else, because a count that includes a row the reader
     * cannot see announces that a held comment exists.
     *
     * REPLIES ARE INCLUDED. The collection returns root posts as rows and
     * hangs each root's replies under it as `comments`, so a reader counts
     * replies as comments; this is "comments in the discussion", not "rows on
     * page one". A held REPLY is counted for nobody — no reader renders one.
     */
    commentCount: z.number().int().nonnegative(),
    /**
     * The discussion's POSTS alone — `commentCount` without the replies, by the
     * same rules. "Diskussion (N)" on the event page counts these.
     */
    postCount: z.number().int().nonnegative(),
    /** OSO-1283: the series this event is one date of; null for a lone event. */
    series: EventSeriesSchema.nullable(),
    /**
     * OSO-1643: in no group. Open to anybody with its link (signed out too),
     * its discussion read and written by its organizers (author and
     * `editors`) and the people going or interested. `groups` is empty,
     * `discussionGroupId`, `hostGroup` and `signupGroup` are `null`, and it is
     * always `isPublic` with `openSignup`. Fixed at creation.
     */
    groupless: z.boolean(),
    /**
     * OSO-1643 "Vis på Theta": a groupless event listed wherever public events
     * are (the lists, the map, search). `false` is link only: listed to its
     * organizers and the people who answered. Always `false` on a group event.
     */
    listed: z.boolean(),
    /**
     * OSO-1643 (D8): the signed-in viewer was removed from this groupless
     * event by an organizer, and may not answer or sign up again. `false` for
     * a signed-out viewer and on a group event. Read this rather than infer it
     * from `can.rsvp`, which is also `false` on a full event.
     */
    viewerRemoved: z.boolean(),
    can: EventCapabilitiesSchema,
  })
  .meta({ id: "Event" });

export type Event = z.infer<typeof EventSchema>;

/**
 * One row of the attendee sheet (§2.8 #74).
 *
 * `{user, status, createdAt}` — the `{id, username, display_name,
 * avatar_template}` stanza the old `EventAttendee` carried died with §1.11's
 * avatar object and ruling O-21.
 */
/** OSO-1643 (D8): a person the organizers took off a groupless event. */
export const EventRemovalSchema = z
  .object({
    user: UserSummarySchema,
    removedAt: timestamp(),
  })
  .meta({ id: "EventRemoval" });

export const RsvpSchema = z
  .object({
    user: UserSummarySchema,
    status: z.enum(RSVP_STATUSES),
    /** When they answered. The sheet is ordered by it. */
    createdAt: timestamp(),
  })
  .meta({ id: "Rsvp" });

/**
 * What `PUT`/`DELETE /events/{id}/rsvp` answer with (§2.8 #73).
 *
 * AUTHORITATIVE ENOUGH TO SPLICE, which is the same argument §4.2 makes for
 * reactions: a client that recomputes "one more going, one fewer interested"
 * is a second implementation of an aggregate, and the two drift the moment
 * somebody else answers at the same time. The whole summary comes back, and
 * the caller can re-derive the capacity affordance from it and the `capacity`
 * it already holds.
 */
export const RsvpStateSchema = z
  .object({
    rsvpSummary: RsvpSummarySchema,
    myRsvp: z.enum(RSVP_STATUSES).nullable(),
  })
  .meta({ id: "RsvpState" });

/* The writes. */

/** "Link til sted": the shared http(s) rule (src/lib/http-url.ts); a blank one clears the link. */
/** Trimmed, at most 200; empty means none. */
const addressField = z
  .string()
  .trim()
  .max(200)
  .transform((s) => (s === "" ? null : s));

const locationUrlField = z
  .string()
  .trim()
  .refine((url) => url === "" || httpUrl(url) !== null, {
    error: () => t(eventMessages).locationUrlInvalid,
  })
  .transform((url) => (url === "" ? null : httpUrl(url)));

/** Markdown rendered when written, so capped like a post's body (OSO-2331). */
const eventDescription = () =>
  z.string().max(MAX_POST_BODY, { error: () => t(groupMessages).descriptionTooLong(MAX_POST_BODY) });

/**
 * `POST /events` (§2.8 #70). Strict: an unknown field is refused, not dropped.
 *
 * `coverUploadId`, not `cover_image_upload_id` (D2/§1.2). `groupIds` needs at
 * least one group — an event with no group is visible to nobody and has
 * nowhere to put its discussion.
 */
export const CreateEventBodySchema = z
  .strictObject({
    title: z.string().trim().min(1).max(255),
    description: eventDescription().nullish(),
    faq: EventFaqBodySchema.optional(),
    location: z.string().nullish(),
    locationUrl: locationUrlField.nullish(),
    point: PointSchema.nullish(),
    address: addressField.nullish(),
    startsAt: instantField(),
    endsAt: instantField().nullish(),
    coverUploadId: entityId("upload").nullish(),
    capacity: z.number().int().positive().nullish(),
    isPrivate: z.boolean().nullish(),
    /** OSO-785. `true` with `isPrivate: true` is a 422; `true` alone clears it. */
    isPublic: z.boolean().nullish(),
    /** OSO-785. Only on an event that is public (`isPubliclyVisible`): else 422. */
    openSignup: z.boolean().nullish(),
    /** OSO-785. One of `groupIds`, and only with `openSignup`: else 422. */
    signupGroupId: entityId("group").nullish(),
    /** OSO-1228. One of `groupIds` the caller is an active admin of: else 422/403. */
    hostGroupId: entityId("group").nullish(),
    /** "Efter invitation". The list itself is `PUT /events/{id}/invitees`. */
    inviteOnly: z.boolean().nullish(),
    /** OSO-1340. Blank is none. */
    requestQuestion: requestQuestionField.nullish(),
    /** At least one, unless `groupless`; none with `groupless` (422). */
    groupIds: z.array(entityId("group")).max(20).optional(),
    /**
     * OSO-1643: an event in no group (D1). Takes a verified account (403
     * `identityVerificationRequired`). Needs `groupIds` absent or empty,
     * and refuses `isPrivate: true`, `isPublic: false`, `openSignup: false`,
     * `hostGroupId`, `signupGroupId` and `repeat` (422). Stored public with
     * open sign-up.
     */
    groupless: z.boolean().optional(),
    /** OSO-1643 "Vis på Theta". `true` only with `groupless` (422). Default `false`. */
    listed: z.boolean().optional(),
    /**
     * OSO-1283 "Gentag": one event per date, `every` week / 2nd / 3rd week or
     * month (the same weekday position, e.g. 2nd Tuesday) from `startsAt` up to
     * and including the local date `until`, at most a year ahead and 52 dates.
     * At the same Copenhagen wall-clock time. The 201 is the first date.
     */
    repeat: z
      .strictObject({ every: z.enum(SERIES_REPEATS), until: z.iso.date() })
      .nullish(),
  })
  .meta({ id: "CreateEventBody" });

/**
 * OSO-1283: `?scope=following` on `PATCH`, `DELETE` and `PUT …/invitees` of an
 * event in a series applies the same change to it and every later date of its
 * series ("Alle kommende"); a new time moves each date by the same local
 * calendar days. Absent (or `one`) is this event only.
 */
export const SeriesScopeQuery = z.strictObject({
  scope: z.enum(["one", "following"]).optional(),
});

/**
 * §1.7: absent = untouched, present = set, explicit `null` = clear. PUT became
 * PATCH, which is what the composer was always doing anyway.
 *
 * SERVER-OWNED FIELDS ARE DECLARED SO THEY CAN BE REFUSED BY NAME. The legacy
 * schema simply had no arm for `deletedAt`, `cancelledAt`, `remindedAt`,
 * `createdAt` or `authorId`, so a client that sent one got a 200 and no
 * change — the silent drop §1.7 exists to remove.
 */
export const READ_ONLY_EVENT_FIELDS = [
  "id",
  "isPubliclyVisible",
  "createdAt",
  "updatedAt",
  "deletedAt",
  "cancelledAt",
  "remindedAt",
  "authorId",
  "createdBy",
  "rsvpSummary",
  "myRsvp",
  "goingAvatars",
  "commentCount",
  "postCount",
  "coverUrl",
  "descriptionHtml",
  "descriptionBlocks",
  "groups",
  "discussionGroupId",
  "signupGroup",
  "editors",
  "hostGroup",
  "muted",
  "myAttendanceRequest",
  "pendingRequestCount",
  "can",
  "series",
  "groupless",
  "viewerRemoved",
  "mapPoint",
  "distanceKm",
] as const;

export const UpdateEventBodySchema = z
  .strictObject({
    title: z.string().trim().min(1).max(255).optional(),
    description: eventDescription().nullable().optional(),
    faq: EventFaqBodySchema.optional(),
    location: z.string().nullable().optional(),
    locationUrl: locationUrlField.nullable().optional(),
    point: PointSchema.nullable().optional(),
    address: addressField.nullable().optional(),
    startsAt: instantField().optional(),
    endsAt: instantField().nullable().optional(),
    coverUploadId: entityId("upload").nullable().optional(),
    capacity: z.number().int().positive().nullable().optional(),
    isPrivate: z.boolean().optional(),
    /**
     * OSO-785, as on create. An event that stops being public — made private,
     * un-public, or its groups changed so none allows public posts — loses its
     * open sign-up and sign-up group with it rather than refusing the edit;
     * a sign-up group the event leaves is dropped the same way.
     */
    isPublic: z.boolean().optional(),
    openSignup: z.boolean().optional(),
    signupGroupId: entityId("group").nullable().optional(),
    /**
     * OSO-1228: the organizing group, or `null` for the creator. Setting a
     * group needs an active admin of it, and changing it away from a group
     * needs an admin of THAT group (`403`). It must be one of the event's
     * groups (`422`), and a `groupIds` that drops the organizing group is a
     * `422` too unless this changes it in the same request.
     */
    hostGroupId: entityId("group").nullable().optional(),
    /**
     * "Efter invitation". Turning it OFF settles the waiting requests: they
     * become `going` while seats last and `interested` after that; a decline
     * stays a decline.
     */
    inviteOnly: z.boolean().optional(),
    /** OSO-1340. Blank or `null` clears it. */
    requestQuestion: requestQuestionField.nullable().optional(),
    /**
     * PRESENT REPLACES THE SET WHOLESALE, and every named group goes through
     * the same membership check `POST /events` applies. That is quirk E4: the
     * plugin checked membership on create and only EXISTENCE on update, so an
     * event could be moved into any group whose id you could guess — private
     * and secret included.
     *
     * OSO-1228: a CHANGED set needs `can.manageEditors` (`403`); the set the
     * caller was shown, sent back unchanged, is no change and is not
     * re-checked.
     *
     * On a GROUPLESS event it moves the event into these groups, one way:
     * `groupless` and `listed` become false (`listed: true` alongside is a
     * `422`), its discussion is filed under the group and its removals go.
     */
    groupIds: z.array(entityId("group")).min(1).max(20).optional(),
    /**
     * OSO-1643 "Vis på Theta", on a GROUPLESS event. Switching it on takes a
     * verified account (403 `identityVerificationRequired`). On a group event
     * `true` is refused (422) and `false`, the value it has, is a no-op.
     *
     * A groupless event refuses (422) only the values that would break its
     * shape (unless `groupIds` moves it into a group): a non-null
     * `hostGroupId` or `signupGroupId`, `isPrivate: true`, `isPublic: false` and `openSignup: false`. The
     * values it has (`isPublic: true`, `openSignup: true`, `isPrivate: false`,
     * null ids) may be echoed back.
     */
    listed: z.boolean().optional(),

    /** Declared so they can be REFUSED by name (§1.7). Never applied. */
    id: z.unknown().optional(),
    isPubliclyVisible: z.unknown().optional(),
    createdAt: z.unknown().optional(),
    updatedAt: z.unknown().optional(),
    deletedAt: z.unknown().optional(),
    cancelledAt: z.unknown().optional(),
    remindedAt: z.unknown().optional(),
    authorId: z.unknown().optional(),
    createdBy: z.unknown().optional(),
    rsvpSummary: z.unknown().optional(),
    myRsvp: z.unknown().optional(),
    goingAvatars: z.unknown().optional(),
    commentCount: z.unknown().optional(),
    postCount: z.unknown().optional(),
    coverUrl: z.unknown().optional(),
    descriptionHtml: z.unknown().optional(),
    descriptionBlocks: z.unknown().optional(),
    groups: z.unknown().optional(),
    discussionGroupId: z.unknown().optional(),
    signupGroup: z.unknown().optional(),
    editors: z.unknown().optional(),
    hostGroup: z.unknown().optional(),
    muted: z.unknown().optional(),
    myAttendanceRequest: z.unknown().optional(),
    pendingRequestCount: z.unknown().optional(),
    can: z.unknown().optional(),
    series: z.unknown().optional(),
    groupless: z.unknown().optional(),
    viewerRemoved: z.unknown().optional(),
  })
  .meta({ id: "UpdateEventBody" });

/* Invite-only: the requester's side. */

/** `PUT /events/{id}/attendance-request`. */
export const AttendanceRequestBodySchema = z
  .strictObject({
    note: z.string().trim().max(ATTENDANCE_TEXT_MAX).nullish(),
    /**
     * "Bliv også medlem af <gruppe>", as on `PUT /events/{id}/rsvp`: join the
     * event's `signupGroup` — if and when the request is approved, never
     * while it waits. Ignored where there is no sign-up group to offer.
     */
    joinGroup: z.boolean().optional(),
  })
  .meta({ id: "AttendanceRequestBody" });

/**
 * What the requester's two writes answer with: their request, and the RSVP
 * state beside it, whole, as `RsvpState` is.
 */
export const AttendanceRequestStateSchema = z
  .object({
    myAttendanceRequest: MyAttendanceRequestSchema.nullable(),
    rsvpSummary: RsvpSummarySchema,
    myRsvp: z.enum(RSVP_STATUSES).nullable(),
  })
  .meta({ id: "AttendanceRequestState" });

/* Invite-only: the editors' side. */

export const INVITEE_STATUSES = ["attending", "declined", "not_responded"] as const;

/**
 * THE INVITE LIST, with what became of each address. `attending` = an active
 * account with that e-mail is going or interested; `declined` = its request
 * or attendance was declined; anything else — no account at all included — is
 * `not_responded`, so the list never says whether an address has an account.
 */
export const InviteeListSchema = z
  .object({
    invitees: z.array(
      z
        .object({
          email: z.string(),
          status: z.enum(INVITEE_STATUSES),
        })
        .meta({ id: "Invitee" }),
    ),
    counts: z
      .object({
        total: z.number().int().nonnegative(),
        attending: z.number().int().nonnegative(),
        declined: z.number().int().nonnegative(),
        notResponded: z.number().int().nonnegative(),
      })
      .meta({ id: "InviteeCounts" }),
  })
  .meta({ id: "InviteeList" });

/**
 * `PUT /events/{id}/invitees`: the WHOLE list, replacing what is there. Each
 * address is trimmed and lower-cased before it is checked; duplicates are
 * folded; an invalid one is a 422 naming its index.
 */
export const ReplaceInviteesBodySchema = z
  .strictObject({
    emails: z
      .array(
        z
          .string()
          .trim()
          .toLowerCase()
          .max(320)
          .email({ error: () => t(eventMessages).inviteeEmailInvalid }),
      )
      .max(MAX_EVENT_INVITEES, {
        error: () => t(eventMessages).tooManyInvitees(MAX_EVENT_INVITEES),
      }),
  })
  .meta({ id: "ReplaceInviteesBody" });

export const ReplaceInviteesResultSchema = InviteeListSchema.extend({
  added: z.number().int().nonnegative(),
  removed: z.number().int().nonnegative(),
  /** Pending requests of newly listed addresses that this save turned into `going`. */
  autoApproved: z.number().int().nonnegative(),
}).meta({ id: "ReplaceInviteesResult" });

/** At most this many people in one "Inviter personer" send (OSO-2342, D10). */
export const MAX_NAMED_INVITES_PER_SEND = 50;

/**
 * THE PEOPLE INVITED BY NAME (OSO-2342), A-Å, for the organizers only. The
 * e-mail list's three states, read off each person's own answer.
 */
export const NamedInviteeListSchema = z
  .object({
    people: z.array(
      z
        .object({
          user: UserSummarySchema,
          status: z.enum(INVITEE_STATUSES),
          invitedAt: timestamp(),
        })
        .meta({ id: "NamedInvitee" }),
    ),
  })
  .meta({ id: "NamedInviteeList" });

export const InvitePeopleBodySchema = z
  .strictObject({
    userIds: z.array(entityId("user")).min(1).max(MAX_NAMED_INVITES_PER_SEND),
  })
  .meta({ id: "InvitePeopleBody" });

export const InvitePeopleResultSchema = NamedInviteeListSchema.extend({
  /** People new on the list, or back on it after a take-back. Somebody already on it, or not invitable, is not counted. */
  added: z.number().int().nonnegative(),
  /** Their pending requests to attend that this turned into `going` (invite-only). */
  autoApproved: z.number().int().nonnegative(),
}).meta({ id: "InvitePeopleResult" });

/** One row of the editors' "Anmodninger" tab. */
export const AttendanceRequestSchema = z
  .object({
    user: UserSummarySchema,
    status: z.enum(["pending", "declined"]),
    /** What they wrote — their answer to `Event.requestQuestion`, when there is one. */
    note: z.string().nullable(),
    responseMessage: z.string().nullable(),
    createdAt: timestamp(),
    decidedAt: timestamp().nullable(),
    /*
     * WHO IS ASKING (OSO-1340): organizers get requests from people they do
     * not know, so the row carries what the requester's profile already shows
     * any signed-in member, read for the whole page at once.
     */
    /** As `UserProfile.mitIdVerifiedAt`; `null` = not verified. */
    mitIdVerifiedAt: timestamp().nullable(),
    /** As `UserProfile.thetaVerifiedAt` (OSO-1577); `null` = no "Verificeret af Theta". */
    thetaVerifiedAt: timestamp().nullable(),
    /** When the requester's account was made — `UserProfile.createdAt`. */
    memberSince: timestamp(),
    /** The groups the VIEWER shares with the requester, as `UserSearchResult.sharedGroups`; `null` = none. */
    sharedGroups: SharedGroupsPreviewSchema,
    can: z
      .object({
        /** `UserProfile.can.message` for the requester: whether the row offers "Skriv". */
        message: z.boolean(),
      })
      .meta({ id: "AttendanceRequestCapabilities" }),
  })
  .meta({ id: "AttendanceRequest" });

/** `POST /events/{id}/attendance-requests/decisions`. */
export const AttendanceDecisionBodySchema = z
  .strictObject({
    userIds: z.array(entityId("user")).min(1).max(200),
    decision: z.enum(["approve", "decline"]),
    /** Decline only — a 422 with `approve`. Shown as from "arrangørerne". */
    message: z.string().trim().max(ATTENDANCE_TEXT_MAX).nullish(),
  })
  .meta({ id: "AttendanceDecisionBody" });

export const AttendanceDecisionResultSchema = z
  .object({
    /** How many changed state — somebody already where the decision puts them is not counted. */
    approved: z.number().int().nonnegative(),
    declined: z.number().int().nonnegative(),
    rsvpSummary: RsvpSummarySchema,
    pendingRequestCount: z.number().int().nonnegative(),
  })
  .meta({ id: "AttendanceDecisionResult" });

/**
 * `PUT /events/{id}/rsvp` (§2.8 #73).
 *
 * THE `"remove"` PSEUDO-STATUS IS GONE, and so is the empty-string/absent arm
 * the legacy body schema carried (`z.enum([…, "remove", ""]).nullish()`).
 * Retracting is `DELETE` on the same address — a singleton has a delete verb,
 * and a value inside an enum that means "unset the enum" is a state machine
 * hidden in a vocabulary.
 */
export const SetRsvpBodySchema = z
  .strictObject({
    status: z.enum(RSVP_STATUSES),
    /**
     * OSO-785 "Bliv også medlem af <gruppe>": with `going`/`interested` on an
     * event with a `signupGroup` the caller has no row in, join it — or ask
     * to, where it approves members (`signupGroup.joinsAsRequest`), skipping
     * its application questions. Ignored otherwise.
     */
    joinGroup: z.boolean().optional(),
  })
  .meta({ id: "SetRsvpBody" });

/**
 * `POST /events/{id}/posts` (§2.8 #76).
 *
 * NOT `CreatePostBodySchema`: a comment in an event discussion has no `title`
 * (that field is a post's heading, and there is no heading on a comment), and
 * `reply_to_post_number` is gone with post numbering itself (C4). Attachments
 * are upload IDS, verified against ownership AND scope (§1.11), never markdown
 * tokens.
 *
 * THERE IS NO PARENT FIELD, and that is a KNOWN GAP rather than a decision
 * about threading: §2.8 #76's body has no parent, `POST /posts/{id}/comments`
 * refuses a post whose container is an event, and quirk E8 has that logged as
 * REPORTED FOR INTEGRATION. Replies written through the legacy route are still
 * READ — they arrive as the card's `comments` — and `can.comment` on an event
 * post card is FALSE precisely so nothing advertises a reply endpoint that
 * does not exist yet. See routes/v1/events.ts.
 */
export const CreateEventPostBodySchema = z
  .strictObject({
    bodyMarkdown: postBody(),
    /**
     * `z.strictObject` ON THE ITEM, not just on the body around it (§0.2 D:
     * request bodies are strict). It was a plain `z.object`, so `uploadld` or
     * `kinds` inside an attachment was silently dropped and the write answered
     * 201 with no file. `schemas/dms.ts` spells it the same way.
     */
    attachments: z
      .array(
        z.strictObject({
          uploadId: entityId("upload"),
          /**
           * ACCEPTED AND NOT READ — the same rule the post bodies carry: the
           * kind comes from the `uploads` row (`attachmentKindFor`), not from
           * a claim about it (OSO-437). Kept on the wire so a client that
           * still sends it is not answered `400 unknownParameter`.
           */
          kind: z
            .enum(["image", "video", "audio", "file"])
            .optional()
            .describe(
              "Ignored. The server derives the kind from the upload record.",
            ),
          altText: attachmentAltText(),
        }),
      )
      .optional(),
    /** A REQUEST FIELD, not a marker smuggled into the body (C2). */
    isAnonymous: z.boolean().optional(),
  })
  .meta({ id: "CreateEventPostBody" });

/**
 * A row of the discussion (§2.8 #75) — `PostCard`, plus the hold.
 *
 * `GET /events/{id}/posts` serves the same `PostCard` the group feed serves;
 * §2.8 #75's response column says so and this schema is that one extended by
 * exactly one required boolean, so a client typed against `PostCard` reads
 * every row of it unchanged.
 *
 * Why the extra field exists here and not on `PostCard` itself: a card never
 * carries `isHidden` because "a hidden post is never in a feed" — every feed
 * reader hard-filters `hidden_at IS NULL`, so the flag would be a constant
 * `false` on every row (`modules/content/serialize.ts` says exactly that
 * and passes `isHidden: false` into the capabilities). The event DISCUSSION is
 * the one collection where that is not true: a post whose container is an
 * event has no `GET /posts/{id}` — `hydrateFeed` filters
 * `container_type = 'group'` — so the address where a held GROUP post is read
 * back (and where `Post.isHidden` lives) does not exist for this row, and the
 * collection has to do that job as well. See `heldPostVisible` in
 * src/db/visibility.ts for who is admitted; this is what tells them WHY the
 * row is on their page and on nobody else's.
 *
 * IT IS `Post.isHidden`, THE SAME FIELD BY THE SAME NAME AND MEANING — a
 * moderator state — and not a second vocabulary for the same fact.
 */
export const EventPostCardSchema = PostCardSchema.extend({
  /**
   * Held for review (`approval_mode`, or a `hide-post` verdict). TRUE only on
   * a row the viewer is the AUTHOR of or moderates; nobody else is served one.
   */
  isHidden: z.boolean(),
}).meta({ id: "EventPostCard" });
