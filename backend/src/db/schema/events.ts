import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import type { Block } from "../../lib/body-blocks.ts";
import type { SeriesRepeat } from "../../lib/series-repeat.ts";
import { createdAtOnly, fk, pk, publicPk, timestamps, ts } from "./_shared.ts";
import { rsvpStatus } from "./enums.ts";
import { groups } from "./groups.ts";
import { uploads } from "./uploads.ts";
import { users } from "./users.ts";

export { SERIES_REPEATS, type SeriesRepeat } from "../../lib/series-repeat.ts";

/** One FAQ entry as stored (OSO-1227): the author's markdown and its rendering, as a description has. */
export type EventFaqItem = { question: string; answer: string; answerHtml: string; answerBlocks: Block[] };

/**
 * An event. Was `theta_events`.
 *
 * `topic_id` is gone: an event's discussion is now just posts with
 * `container_type = 'event'` and `container_id = events.id`. The old column
 * was a UNIQUE nullable FK to a topic whose title was a UUID.
 *
 * An event belongs to one or more groups through `event_groups`, and that set
 * is what makes it visible to anyone (see src/db/visibility.ts). `is_private`
 * narrows it further: a public event is visible to everyone, a private one only
 * to active members of one of its groups.
 */
export const events = pgTable(
  "events",
  {
    id: publicPk("events"),
    authorId: fk().references(() => users.id, { onDelete: "set null" }),
    title: text().notNull(),
    description: text(),
    /** `description` rendered through `renderBody()` at write time, like `posts.bodyHtml`. NULL until the event's description is next saved. */
    descriptionHtml: text(),
    /** The same parse as data (OSO-838, the OSO-777 shape). NULL where `descriptionHtml` is, or until `tools/body-blocks/event-descriptions.ts` reaches the row. */
    descriptionBlocks: jsonb().$type<Block[]>(),
    /** The FAQ (OSO-1227): ordered, answers rendered at write time. Why jsonb and not a table: drizzle/0120. */
    faq: jsonb().$type<EventFaqItem[]>().notNull().default(sql`'[]'::jsonb`),
    location: text(),
    locationUrl: text(),
    /** Optional pin and the address label it was picked from (OSO-1342). drizzle/0133. */
    locationLat: doublePrecision(),
    locationLng: doublePrecision(),
    locationAddress: text(),
    startsAt: ts().notNull(),
    endsAt: ts(),
    coverImageId: fk().references(() => uploads.id, { onDelete: "set null" }),
    capacity: integer(),
    isPrivate: boolean().notNull().default(false),
    /**
     * OSO-785: openable by anyone with the link — never listed — although its
     * groups are private or Skjult, while some hosting group allows public
     * posts (`allow_public_posts` is the kill switch for both). See
     * `eventPublic` in src/db/visibility.ts. NOT the inverse of `isPrivate`:
     * that keeps its meaning (members only) and wins over this.
     */
    isPublic: boolean().notNull().default(false),
    /** OSO-785 "Åben tilmelding": anyone who can open the event may RSVP, member or not. */
    openSignup: boolean().notNull().default(false),
    /**
     * "Efter invitation" (drizzle/0124): an RSVP needs an editor's approval,
     * except for an active account whose e-mail is in `event_invitees`. Being
     * listed also opens the event to its reader (`eventInvited` in
     * src/db/visibility.ts).
     */
    inviteOnly: boolean().notNull().default(false),
    /** OSO-1340: the organizers' one optional question to whoever asks to attend (drizzle/0129). NULL = none. */
    requestQuestion: text(),
    /**
     * OSO-785: the one hosting group an open sign-up may also join (or ask to
     * join). NULL = none. Kept to a current hosting group by the event routes.
     */
    signupGroupId: fk().references(() => groups.id, { onDelete: "set null" }),
    /**
     * OSO-1228: the group that organizes the event, named on its page in place
     * of the creator. NULL = the creator organizes it. Kept to a current
     * hosting group by the event routes.
     */
    hostGroupId: fk().references(() => groups.id, { onDelete: "set null" }),
    /** Set by the reminder job so a reminder fires at most once. */
    remindedAt: ts(),
    cancelledAt: ts(),
    deletedAt: ts(),
    /** OSO-1283: the series' first event's id, shared by every date in it; NULL = a lone event. drizzle/0146. */
    seriesId: bigint({ mode: "number" }),
    /** OSO-1283: how the series repeats; set exactly when `seriesId` is. */
    seriesRepeat: text().$type<SeriesRepeat>(),
    /**
     * OSO-1643: in no group. Open to anybody with the link, its discussion
     * filed under the host group (`groups.system_role`), read by its
     * organizers and attendees. See drizzle/0178 and `eventListed`.
     */
    groupless: boolean().notNull().default(false),
    /** OSO-1643 "Vis på Theta": a groupless event listed where public events are. */
    listed: boolean().notNull().default(false),
    ...timestamps,
  },
  (t) => [
    check("events_listed_groupless", sql`NOT ${t.listed} OR ${t.groupless}`),
    check(
      "events_groupless_shape",
      sql`NOT ${t.groupless} OR (${t.isPublic} AND ${t.openSignup} AND NOT ${t.isPrivate} AND ${t.seriesId} IS NULL AND ${t.hostGroupId} IS NULL AND ${t.signupGroupId} IS NULL)`,
    ),
    index("events_series_idx")
      .on(t.seriesId, t.startsAt)
      .where(sql`${t.seriesId} IS NOT NULL AND ${t.deletedAt} IS NULL`),
    check(
      "events_series_repeat",
      sql`(${t.seriesId} IS NULL) = (${t.seriesRepeat} IS NULL) AND (${t.seriesRepeat} IS NULL OR ${t.seriesRepeat} IN ('weekly', 'biweekly', 'triweekly', 'monthly'))`,
    ),
    index("events_starts_at_idx")
      .on(t.startsAt)
      .where(sql`${t.deletedAt} IS NULL`),
    // Media authorization: an event cover follows eventVisible(). drizzle/0009.
    index("events_cover_image_id_idx")
      .on(t.coverImageId)
      .where(sql`${t.coverImageId} IS NOT NULL`),
    index("events_author_id_idx").on(t.authorId),
    check(
      "events_location_point",
      sql`(${t.locationLat} IS NULL) = (${t.locationLng} IS NULL) AND (${t.locationLat} IS NULL OR (${t.locationLat} BETWEEN 54.4 AND 57.9 AND ${t.locationLng} BETWEEN 7.9 AND 15.3))`,
    ),
    // The reminder sweep: upcoming events that have not been reminded yet.
    index("events_reminder_sweep_idx")
      .on(t.startsAt)
      .where(sql`${t.remindedAt} IS NULL AND ${t.deletedAt} IS NULL`),
  ],
);

/**
 * Which groups an event appears in. Was `theta_event_groups`, whose
 * `group_profile_id` pointed at `theta_group_profiles.id` while every other
 * table in the system pointed at `categories.id` — the single most reliable
 * source of confusion in the old schema. There is one group id now.
 */
export const eventGroups = pgTable(
  "event_groups",
  {
    eventId: bigint({ mode: "number" })
      .notNull()
      .references(() => events.id, { onDelete: "cascade" }),
    groupId: bigint({ mode: "number" })
      .notNull()
      .references(() => groups.id, { onDelete: "cascade" }),
    ...createdAtOnly,
  },
  (t) => [
    uniqueIndex("event_groups_event_id_group_id_key").on(t.eventId, t.groupId),
    // "Every event in this group", and the visibility join in both directions.
    index("event_groups_group_id_idx").on(t.groupId, t.eventId),
  ],
);

/** One user's attendance answer. Was `theta_event_rsvps`. */
export const eventRsvps = pgTable(
  "event_rsvps",
  {
    id: pk(),
    eventId: bigint({ mode: "number" })
      .notNull()
      .references(() => events.id, { onDelete: "cascade" }),
    userId: bigint({ mode: "number" })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    status: rsvpStatus().notNull().default("going"),
    /** An attendance request's note, from the requester (drizzle/0124). */
    requestNote: text(),
    /** A decline's message, from "the organisers" — never signed by a person. */
    responseMessage: text(),
    /** The editor who last decided this request. Not on the wire. */
    decidedById: fk().references(() => users.id, { onDelete: "set null" }),
    decidedAt: ts(),
    /** The sign-up group a requester asked to join on approval (OSO-785's box); null = none. */
    joinGroupId: fk().references(() => groups.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("event_rsvps_event_id_user_id_key").on(t.eventId, t.userId),
    // Attendee lists and the per-status counts the event card shows.
    index("event_rsvps_event_id_status_idx").on(t.eventId, t.status),
    index("event_rsvps_user_id_idx").on(t.userId),
  ],
);

/**
 * OSO-1228: a co-editor of an event. In force only while the person is an
 * ACTIVE member of one of the event's groups — `app_event_editor_ids`
 * (drizzle/0121) is the one place that is decided; the row outlives a leave.
 */
export const eventEditors = pgTable(
  "event_editors",
  {
    eventId: bigint({ mode: "number" })
      .notNull()
      .references(() => events.id, { onDelete: "cascade" }),
    userId: bigint({ mode: "number" })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    ...createdAtOnly,
  },
  (t) => [
    uniqueIndex("event_editors_event_id_user_id_key").on(t.eventId, t.userId),
    index("event_editors_user_id_idx").on(t.userId),
  ],
);

/** OSO-1228: this person switched the event's notifications off. */
export const eventMutes = pgTable(
  "event_mutes",
  {
    eventId: bigint({ mode: "number" })
      .notNull()
      .references(() => events.id, { onDelete: "cascade" }),
    userId: bigint({ mode: "number" })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    ...createdAtOnly,
  },
  (t) => [
    uniqueIndex("event_mutes_event_id_user_id_key").on(t.eventId, t.userId),
    index("event_mutes_user_id_idx").on(t.userId),
  ],
);

/**
 * THE INVITE LIST of an invite-only event (drizzle/0124): the e-mails the
 * organisers invited outside Theta, stored trimmed and lower-cased. It
 * mirrors that outside source — approving a request does not add to it — and
 * is purged about 30 days after the event ends. Read by e-mail on every
 * visibility check (`eventInvited`), hence the second index.
 *
 * OSO-2342 (drizzle/0228): or a Theta user invited BY NAME ("Inviter
 * personer"), on any event. Each row is one or the other (`user_id` or
 * `email`). A named row opens an invite-only event exactly as an e-mail row
 * does, is never touched by `PUT …/invitees`, and goes with the account.
 */
export const eventInvitees = pgTable(
  "event_invitees",
  {
    eventId: bigint({ mode: "number" })
      .notNull()
      .references(() => events.id, { onDelete: "cascade" }),
    email: text(),
    userId: fk().references(() => users.id, { onDelete: "cascade" }),
    /** Who invited by name; with `stranger`, what the 30-a-day cap counts. */
    invitedById: fk().references(() => users.id, { onDelete: "set null" }),
    /** Invited by name with no shared group and no contact between the two. */
    stranger: boolean().notNull().default(false),
    /** A named invite the organizers took back (drizzle/0230): kept so the caps and "told once" hold. */
    withdrawnAt: ts(),
    ...createdAtOnly,
  },
  (t) => [
    uniqueIndex("event_invitees_event_id_email_key").on(t.eventId, t.email),
    index("event_invitees_email_idx").on(t.email),
    uniqueIndex("event_invitees_event_id_user_id_key").on(t.eventId, t.userId),
    index("event_invitees_user_id_idx").on(t.userId),
    index("event_invitees_invited_by_id_created_at_idx").on(t.invitedById, t.createdAt),
    check("event_invitees_email_or_user", sql`num_nonnulls(${t.email}, ${t.userId}) = 1`),
  ],
);

/**
 * OSO-1643 (D8): an organizer took this person off a groupless event. Their
 * RSVP went with it; while the row stands they may not answer again or read
 * the discussion. Deleting it is the undo. drizzle/0178.
 */
export const eventRemovals = pgTable(
  "event_removals",
  {
    eventId: bigint({ mode: "number" })
      .notNull()
      .references(() => events.id, { onDelete: "cascade" }),
    userId: bigint({ mode: "number" })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    removedById: fk().references(() => users.id, { onDelete: "set null" }),
    ...createdAtOnly,
  },
  (t) => [
    uniqueIndex("event_removals_event_id_user_id_key").on(t.eventId, t.userId),
    index("event_removals_user_id_idx").on(t.userId),
  ],
);
