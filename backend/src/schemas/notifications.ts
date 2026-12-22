import { z } from "zod";
import { isWebPushEndpoint } from "../lib/webpush-endpoint.ts";
import { entityId, timestamp } from "./common.ts";
import { GroupSummarySchema } from "./groups.ts";
import { UserSummarySchema } from "./user.ts";
import { AppIdentitySchema } from "./app-cards.ts";
import {
  UNKNOWN_WIRE_NAME,
  WIRE_NAMES,
  type PreferenceGroup,
} from "../modules/notifications/types.ts";
import { EMAIL_PREFERENCE_FIELDS } from "../modules/notifications/policy.ts";

/**
 * Notifications and push, on the wire — spec §2.12.
 *
 * Nine operations. The one that decides the shape of the rest is `#114`, the
 * bell, and §1.12 states its contract in one sentence: **notification copy is
 * server-rendered**. Each row carries `text` (Danish), `href` AND
 * `template: {key, params}`.
 *
 * That is not three ways of saying the same thing; it is three consumers.
 * `text` is what the web bell and the lock screen render today with no logic
 * at all. `href` is where tapping it goes, built server-side from the CURRENT
 * group rather than from a slug snapshotted at notification time. `template`
 * is for a client that wants to style the actor's name, or translate — and it
 * is what makes the operation additive: a client that has never heard of
 * `post_pinned` still renders `text`.
 *
 * Between them they delete `next-app/lib/notificationTypes.ts` (Q22), the
 * Danish sentence composer, `formatActorNames`, and `getNotifHref`'s ten
 * branches — about 200 lines of client code whose only job was undoing the
 * API (§5.2).
 */

/**
 * `notificationType`, as a STRING — D15's open enum, and §1.12's "numeric type
 * codes 1001-1017 leave the wire".
 *
 * CLOSED ON THE SERVER, OPEN IN THE DOCUMENT, exactly as `ProblemCode` is and
 * for the same reason (see src/http/problems.ts). Every stored code maps
 * through `WIRE_NAMES`, and a code this deploy does not know maps to
 * `"unknown"` — so no value outside this list can be produced, and response
 * serialization is a real check rather than a rubber stamp. The
 * `x-theta-open-enum` marker tells the generated client to widen it to
 * `NotificationType | (string & {})`: a shipped Expo binary cannot be updated
 * to learn a new notification type, and it does not have to — the sentence and
 * the link arrive with the row.
 */
export const NOTIFICATION_TYPE_VALUES: [string, ...string[]] = [
  UNKNOWN_WIRE_NAME,
  ...Object.values(WIRE_NAMES),
];

export const NotificationTypeSchema = z
  .enum(NOTIFICATION_TYPE_VALUES)
  .meta({ id: "NotificationType", "x-theta-open-enum": true });

/**
 * The client-renderable form of the same sentence.
 *
 * `key` names the TEMPLATE, not the type: `reaction` and `reaction_grouped`
 * are two sentences with two param sets, and a client that renders its own
 * copy needs to know which it is holding. `params` is flat, camelCase (§1.2)
 * and contains ONLY what the named template uses — the raw `notifications.data`
 * blob is never shipped: it is unbounded, snake_case, and full of fields the
 * contract does not name.
 *
 * A param that a template does not use is ABSENT rather than null, and this is
 * the one place in the surface where that is right: `params` is not a resource
 * whose fields a client renders (D14), it is the argument list of one
 * template, and an argument the template does not take is not an argument
 * whose value is unknown.
 */
export const NotificationTemplateSchema = z
  .object({
    key: z.string(),
    params: z.record(
      z.string(),
      z.union([z.string(), z.number(), z.boolean()]),
    ),
  })
  .meta({ id: "NotificationTemplate" });

/**
 * D11. One capability, computed from the same predicate
 * `POST /notifications/read` applies.
 *
 * `markRead` is false exactly when every notification under this row is
 * already read — and the correspondence that D11 demands is per ITEM rather
 * than per REQUEST here, because this is the surface's one bulk operation
 * (§1.8): `can.markRead === false` means the row's ids come back with status
 * `already_read`, never `marked`. It is not a 403, and it must not be — the
 * legacy code says in as many words that marking an already-read, already
 * collapsed notification is normal, and answering an error would surface as a
 * failed mutation that rolls the bell back.
 */
export const NotificationCapabilitiesSchema = z
  .object({
    markRead: z.boolean(),
    /** `POST /notifications/delete` (OSO-822): every bell row is the viewer's own. */
    delete: z.boolean(),
    /**
     * OSO-1640: "Vis mig mindre som dette" may offer something here: the row
     * has a kind it offers, a post, an event or a visible group. It can
     * be `true` where `GET /notifications/{id}/mute-options` then offers
     * nothing (that answer checks visibility); never `false` where it would
     * offer something. OPTIONAL, so clients built before it still match.
     */
    muteOptions: z.boolean().optional(),
  })
  .meta({ id: "NotificationCapabilities" });

/**
 * ONE ROW OF THE BELL, COLLAPSED.
 *
 * "Ten people reacted to your post" is ONE row, not ten. The collapse key is
 * `(rootPostId, type)` plus the specific post for reactions, and it is applied
 * in SQL so that a page boundary cannot fall inside a group — see
 * `notificationCollapsedPage` in src/data/notifications.ts for why in-memory
 * collapsing and cursor pagination are incompatible (D4).
 */
export const NotificationSchema = z
  .object({
    /** The NEWEST member of the collapsed group — the row this one renders. */
    id: entityId("notification"),
    notificationType: NotificationTypeSchema,
    /** True only when EVERY notification under this row is read. */
    isRead: z.boolean(),
    /** The newest member's timestamp: where the row sorts. */
    createdAt: timestamp(),

    /** Danish (§1.13), rendered by the server, ready to display. */
    text: z.string(),
    /** Relative, `/grupper/{id}/{slug}` addressed, built from the CURRENT group. */
    href: z.string(),
    template: NotificationTemplateSchema,

    /**
     * Who caused it. `null` for a system notification (`postRejected` carries
     * no identity on purpose — which moderator decided is not the author's
     * business) and for a notification whose subject post has since been made
     * ANONYMOUS: `resolveIdentity` strips the actor at READ time, every time,
     * so retro-anonymising a post inside its five-minute window cannot leave a
     * bell row with the author's face on it (F-4).
     */
    actor: UserSummarySchema.nullable(),
    /**
     * The rest of the avatar stack, DISTINCT and newest first, at most two.
     * `AvatarStack` renders these faces and `uniqueActorCount` supplies the
     * "og N andre".
     */
    otherActors: z.array(UserSummarySchema),
    /** Distinct people in this collapsed row, including `actor`. At least 1. */
    uniqueActorCount: z.number().int().positive(),

    /**
     * Every notification collapsed into this row, newest first — what a client
     * hands back to `POST /notifications/read` to clear the whole row.
     *
     * CAPPED, at the same number that endpoint accepts, so a row up to the cap
     * is cleared in exactly one request. `notificationCount` and `unreadCount`
     * are the uncapped truth: a row bigger than the cap keeps the remainder
     * these ids cannot reach, and only `{all: true}` clears it (OSO-536).
     */
    groupedIds: z.array(entityId("notification")),
    notificationCount: z.number().int().positive(),
    /**
     * How many of this row's notifications are still UNREAD.
     *
     * NOT WHAT THE BADGE COUNTS. `Me.badges.unreadNotificationCount` counts
     * ROWS with something unread in them (OSO-586), so this row contributes
     * ONE to it however large this number is: ten unread replies to one post
     * are one row and a badge of one. Rendering this number beside the row
     * would put a 10 next to a badge of 1 and re-open the confusion the count
     * was changed to end — the list draws a mark, not a number.
     *
     * What it IS for: the read-state bookkeeping a client cannot do without.
     * `POST /notifications/read` takes at most `MAX_MARK_READ_IDS` ids, so a
     * bigger row comes back still holding unread members, and this is how the
     * client knows to leave the mark on (OSO-536).
     *
     * Zero when the whole row is read, so it is `> 0` exactly when `isRead`
     * is false — a client may render either, and they cannot contradict.
     */
    unreadCount: z.number().int().nonnegative(),

    /** A short quotation of what happened, when the type carries one. */
    excerpt: z.string().nullable(),
    /**
     * The group, resolved LIVE under the existence rule — `null` when there is
     * none, and also when it has become secret or was deleted. A null group is
     * why `href` can degrade to `/notifikationer`: the row stays readable and
     * stays clearable, and nothing about a group the viewer may not see leaks
     * through the name or the slug.
     */
    group: GroupSummarySchema.nullable(),
    /**
     * That group's cover, `null` with no group or no cover (OSO-1152). A row
     * with no `actor` (a suspension, a rejected post) shows the group's
     * picture in place of a face: the group is who it comes from, and no
     * moderator is named.
     */
    groupCoverImageUrl: z.string().nullable(),
    /** The top-level post the row is about. */
    postId: entityId("post").nullable(),
    /** The specific post — the reply, the reacted-to comment. */
    commentId: entityId("post").nullable(),
    /**
     * OSO-1640: the event the row is about, or whose discussion it happened
     * in; what "Vis mig mindre som dette" offers to mute. `null` otherwise.
     * OPTIONAL, so clients built before it still match.
     */
    eventId: entityId("event").nullable().optional(),

    can: NotificationCapabilitiesSchema,
    /**
     * Contracts §4: the connected app an `app_notification` is from — its
     * name and logo, drawn in place of the actor's face. `null` on every
     * other type; OPTIONAL as well, so clients built before it still match.
     */
    app: AppIdentitySchema.nullable().optional(),
    /**
     * OSO-1590: on a `reaction` row, what was reacted with: the distinct
     * emojis other people hold on the post or comment NOW, newest first, at
     * most three, drawn by the faces. `url` is a custom emoji's picture, as on
     * a reaction count. Read live, so a reaction taken back is not here, and
     * the list may be empty. Absent on every other type; OPTIONAL, so clients
     * built before it still match.
     */
    reactionEmojis: z
      .array(z.object({ emoji: z.string(), url: z.string().nullable() }))
      .optional(),
  })
  .meta({ id: "Notification" });

export type Notification = z.infer<typeof NotificationSchema>;

/**
 * The one bulk operation in the surface — §1.8 / §2.12 #115 + #116.
 *
 * Two survey endpoints ("mark one", "mark all") become one request. There is
 * no generic batch endpoint, no PATCH over a filter and no bulk DELETE — §1.8
 * is explicit that "an operation whose blast radius is defined by a query
 * cannot be reviewed in a log". This one is bounded: a list of ids, or the
 * viewer's own unread bell.
 *
 * It replaces `useMarkNotificationRead`'s `Promise.all(one PUT per grouped
 * id)`, which fired up to a hundred requests to clear one collapsed row.
 *
 * DELIBERATELY THE SAME NUMBER as `NOTIFICATION_GROUP_MEMBER_LIMIT`, which
 * caps the `groupedIds` a row arrives with — neither moves without the other.
 * See it for what happens to a row bigger than the cap, and why (OSO-536).
 */
export const MAX_MARK_READ_IDS = 104;

export const MarkNotificationsReadBodySchema = z
  .union([
    z.strictObject({
      ids: z.array(entityId("notification")).min(1).max(MAX_MARK_READ_IDS),
    }),
    z.strictObject({
      /**
       * BELL-SCOPED, not literally every unread row. The screen that sends
       * this lists bell types only, and `GET /me`'s badge counts the same set;
       * marking a set the list cannot show would leave a badge the user has no
       * way to clear. See `unreadNotificationCount`.
       */
      all: z.literal(true),
    }),
    /**
     * OSO-1051: the post page was opened. Every unread notification about it
     * — its reactions, comments and replies, collapsed into however many bell
     * rows — except a moderation notice, which is read by opening it.
     */
    z.strictObject({ postId: entityId("post") }),
    /** The same for an event page: the rows about the event itself. */
    z.strictObject({ eventId: entityId("event") }),
  ])
  .meta({ id: "MarkNotificationsReadBody" });

export const MARK_READ_STATUSES = ["marked", "already_read", "not_found"] as const;

/**
 * `not_found` COVERS BOTH "no such notification" AND "not yours" — D7, one
 * answer for two cases, so the endpoint cannot be walked to discover which ids
 * exist.
 *
 * None of the three is an error. §2.12 is explicit that an unknown, foreign or
 * already-read id is a per-item result and NEVER a 404: a collapsed row is
 * marked as a batch, the batches overlap between five-second polls, and a
 * status code would turn the normal case into a failed mutation.
 */
export const MarkReadResultSchema = z
  .object({
    id: entityId("notification"),
    status: z.enum(MARK_READ_STATUSES),
  })
  .meta({ id: "MarkReadResult" });

export const MarkNotificationsReadResultSchema = z
  .object({
    results: z.array(MarkReadResultSchema),
    okCount: z.number().int().nonnegative(),
    failedCount: z.number().int().nonnegative(),
  })
  .meta({ id: "MarkNotificationsReadResult" });

/**
 * And back again — `POST /notifications/unread`, OSO-519.
 *
 * The same ids, the same bound, the same per-item shape, and NO `{all: true}`
 * branch. That asymmetry is the point: `{all: true}` exists so a member can
 * discharge a bell they have stopped reading, and there is no matching wish to
 * fill one back up. It is also the one body here whose blast radius §1.8 would
 * not let us bound — "every notification you ever read" is defined by a query,
 * not by a list.
 *
 * Why a route of its own rather than `read: false` on the body above: the
 * existing endpoint's whole published contract — the `already_read` status, the
 * bell-scoped `{all: true}`, "an already-read id is never a 404" — is written
 * about reading, and a flag that inverts all three would leave every sentence
 * in it conditional on a field the reader has to find first.
 */
export const MarkNotificationsUnreadBodySchema = z
  .strictObject({
    ids: z.array(entityId("notification")).min(1).max(MAX_MARK_READ_IDS),
  })
  .meta({ id: "MarkNotificationsUnreadBody" });

/**
 * `marked` KEEPS ITS NAME rather than becoming `marked_unread`: it means "the
 * operation you asked for happened to this id" on both endpoints, and the
 * operation is named by the URL. `already_unread` is the mirror of
 * `already_read` and is just as normal an answer — a partially-read collapsed
 * row sends every member and gets a mix back.
 *
 * `not_found` covers a third case here that it does not cover on the read side:
 * an id the viewer owns whose type the bell does not list. See
 * `markNotificationsUnread` for why that is refused rather than honoured, and
 * why it is not a status of its own.
 */
export const MARK_UNREAD_STATUSES = ["marked", "already_unread", "not_found"] as const;

export const MarkUnreadResultSchema = z
  .object({
    id: entityId("notification"),
    status: z.enum(MARK_UNREAD_STATUSES),
  })
  .meta({ id: "MarkUnreadResult" });

export const MarkNotificationsUnreadResultSchema = z
  .object({
    results: z.array(MarkUnreadResultSchema),
    okCount: z.number().int().nonnegative(),
    failedCount: z.number().int().nonnegative(),
  })
  .meta({ id: "MarkNotificationsUnreadResult" });

/**
 * `POST /notifications/delete` (OSO-822) — the unread endpoint's shape, for
 * the same reason: a collapsed row goes by its `groupedIds`. Bell types only,
 * and `not_found` for anything else, as on the unread side.
 */
export const DeleteNotificationsBodySchema = z
  .strictObject({
    ids: z.array(entityId("notification")).min(1).max(MAX_MARK_READ_IDS),
  })
  .meta({ id: "DeleteNotificationsBody" });

export const DELETE_NOTIFICATION_STATUSES = ["deleted", "not_found"] as const;

export const DeleteNotificationResultSchema = z
  .object({
    id: entityId("notification"),
    status: z.enum(DELETE_NOTIFICATION_STATUSES),
  })
  .meta({ id: "DeleteNotificationResult" });

export const DeleteNotificationsResultSchema = z
  .object({
    results: z.array(DeleteNotificationResultSchema),
    okCount: z.number().int().nonnegative(),
    failedCount: z.number().int().nonnegative(),
  })
  .meta({ id: "DeleteNotificationsResult" });

/**
 * "VIS MIG MINDRE SOM DETTE" — OSO-1640. What one notification can be quieted
 * by, and how each of those stands NOW, so both clients draw the same
 * checkboxes from one answer: `GET/PATCH /notifications/{id}/mute-options`.
 * Each key is `null` when it does not apply to this notification; a client
 * shows the dialog only when one is not.
 */
const NOTIFICATION_CATEGORIES = [
  "activity",
  "reactions",
  "mentions",
  "groups",
  "events",
  "messages",
  "posts",
  "invites",
] as const satisfies readonly Exclude<PreferenceGroup, "moderation">[];

export const NotificationMuteOptionsSchema = z
  .object({
    /**
     * The notification's kind, account-wide: the `push*`/`inApp*`/`email*`
     * switches of `NotificationPreferences` for `key`. `inApp` is `null` for
     * `messages`, which has no bell. `null` for a moderation notice and for a
     * request waiting on the recipient (to join a group, to attend an event),
     * which are never offered (`muteCategoryFor`).
     */
    category: z
      .object({
        key: z
          .enum(NOTIFICATION_CATEGORIES)
          .meta({ id: "NotificationCategory", "x-theta-open-enum": true }),
        push: z.boolean(),
        inApp: z.boolean().nullable(),
        email: z.boolean(),
      })
      .nullable(),
    /**
     * The post the notification is about (the thread's root, also for a
     * reaction to a comment), while the viewer can see it. `excerpt` is its
     * text, never a title; `null` when it has none. `muted` is
     * `PostCard.notificationsMuted`.
     */
    post: z
      .object({ id: entityId("post"), excerpt: z.string().nullable(), muted: z.boolean() })
      .nullable(),
    /** The event, while the viewer can see it. `muted` is `Event.muted`. */
    event: z
      .object({ id: entityId("event"), title: z.string(), muted: z.boolean() })
      .nullable(),
    /**
     * The group, while the viewer is an active member. `muted` is the group's
     * "Lydløs" (`GroupNotificationOverride.muted`); the group chat is apart.
     */
    group: z
      .object({ id: entityId("group"), name: z.string(), muted: z.boolean() })
      .nullable(),
  })
  .meta({ id: "NotificationMuteOptions" });

export type NotificationMuteOptions = z.infer<typeof NotificationMuteOptionsSchema>;

/**
 * Any subset; an absent key is left as it is. `category` carries the
 * switches' NEW values (`false` is off), only the channels named; `post`,
 * `event` and `group` are the mute itself (`true` mutes, `false` unmutes). A
 * key whose option is `null` on the GET is a 422, and so is `category.inApp`
 * for `messages`.
 */
export const UpdateNotificationMuteOptionsBodySchema = z
  .strictObject({
    category: z
      .strictObject({
        push: z.boolean().optional(),
        inApp: z.boolean().optional(),
        email: z.boolean().optional(),
      })
      .optional(),
    post: z.boolean().optional(),
    event: z.boolean().optional(),
    group: z.boolean().optional(),
  })
  .meta({ id: "UpdateNotificationMuteOptions" });

/** Preferences — §2.12 #117 / #118. */

/**
 * D11 on an override. `update` is the PUT's own predicate: only an ACTIVE
 * member may set one, so a group the viewer has left reports `false` and the
 * PUT answers 403.
 *
 * `remove` is unconditionally true and that is the point of it being here:
 * `DELETE` on the same path is deliberately NOT group-scoped, so an override
 * on a group that has since become secret can still be cleared. A capability
 * that is always true still has to be published, because the client renders
 * the button from it.
 */
export const GroupOverrideCapabilitiesSchema = z
  .object({ update: z.boolean(), remove: z.boolean() })
  .meta({ id: "GroupOverrideCapabilities" });

export const GroupNotificationOverrideSchema = z
  .object({
    /**
     * The group id is ALWAYS present — it is the override's own key, and it is
     * what `DELETE /me/notification-preferences/groups/{ref}` addresses.
     * `group` is the summary and is `null` when the group has become secret or
     * was deleted: the override keeps being listed precisely so it can still
     * be removed, which is behaviour `listGroupOverrides` has always had.
     */
    groupId: entityId("group"),
    group: GroupSummarySchema.nullable(),
    /**
     * "Lydløs": nothing from this group, ever, through any channel — and out
     * of the daily digest too, whatever `digestOverride` says. It is the one
     * field here that overrules the others rather than sitting beside them.
     */
    muted: z.boolean(),
    /** `null` = inherit the account-wide switch. */
    pushOverride: z.boolean().nullable(),
    emailOverride: z.boolean().nullable(),
    /**
     * THE FOUR TRI-STATES THE GROUP HEADER'S BELL WRITES — `null` = inherit,
     * same rule as the two channel overrides above, and MORE SPECIFIC than
     * they are: an explicit value answers for push AND email, because "hold
     * mig opdateret om nye opslag i denne gruppe" is not a statement about a
     * transport. See policy.ts for the full precedence.
     *
     * `postsOverride` new top-level posts; `commentsOverride` comments by
     * other people ("al aktivitet" is the two together); `eventsOverride` NEW
     * events only — not reminders or cancellations for events you are already
     * going to; `digestOverride` whether this group appears in the daily
     * summary, which is independent of the other three but still loses to
     * `muted`.
     */
    postsOverride: z.boolean().nullable(),
    commentsOverride: z.boolean().nullable(),
    eventsOverride: z.boolean().nullable(),
    digestOverride: z.boolean().nullable(),
    /**
     * "Når det angår mig": replies, mentions and reactions from this group.
     * `null` = inherit; `false` silences them on both channels, and `true`
     * changes nothing — it never overrules the account-wide switches.
     */
    aboutMeOverride: z.boolean().nullable(),
    can: GroupOverrideCapabilitiesSchema,
  })
  .meta({ id: "GroupNotificationOverride" });

export type GroupNotificationOverride = z.infer<
  typeof GroupNotificationOverrideSchema
>;

export const NotificationPreferencesCapabilitiesSchema = z
  .object({ update: z.boolean() })
  .meta({ id: "NotificationPreferencesCapabilities" });

/**
 * The whole settings screen in one document.
 *
 * `groupOverrides` is EMBEDDED rather than being its own collection, and D4's
 * "every collection is cursor-paged, no exceptions" does not bite: it is a
 * FROZEN array (D9) bounded by the number of groups the viewer belongs to. The
 * spec says so — "#117 → NotificationPreferences (with groupOverrides)".
 *
 * THERE IS NO "UNSET" STATE FOR ANY TOGGLE. A user who has never opened the
 * settings page has no row at all, and this answers `DEFAULT_PREFERENCES` for
 * them (src/modules/notifications/policy.ts) rather than nulls — the read does
 * not create the row (§1.6: no GET has side effects), the first PATCH does.
 */
export const NotificationPreferencesSchema = z
  .object({
    pushActivity: z.boolean(),
    /** Reactions to your posts. Split from `activity` (drizzle/0065). */
    pushReactions: z.boolean(),
    pushMentions: z.boolean(),
    pushGroups: z.boolean(),
    pushEvents: z.boolean(),
    pushModeration: z.boolean(),
    pushMessages: z.boolean(),
    /**
     * NEW POSTS AND COMMENTS IN YOUR GROUPS — its own category, and the only
     * pair here that DEFAULTS TO FALSE. `groups` means membership events and
     * `activity` means somebody touched your own content; hanging a ping per
     * post off either would have read an old switch as consent for something
     * much louder. The per-group bell is the opt-in.
     */
    pushPosts: z.boolean(),
    pushInvites: z.boolean(),

    /**
     * "I APPEN" — the bell and its badge (OSO-1298). Off, the category's
     * notifications still go by push or e-mail if those are on, but are not
     * listed or counted. Defaults as push: on, posts off. Messages have none:
     * a direct message has its own inbox.
     */
    inAppActivity: z.boolean(),
    inAppReactions: z.boolean(),
    inAppMentions: z.boolean(),
    inAppGroups: z.boolean(),
    inAppEvents: z.boolean(),
    inAppModeration: z.boolean(),
    inAppPosts: z.boolean(),
    inAppInvites: z.boolean(),

    emailActivity: z.boolean(),
    /** DEFAULTS TO FALSE, like `emailPosts` — a reaction is not worth a mail unless asked for. */
    emailReactions: z.boolean(),
    emailMentions: z.boolean(),
    emailGroups: z.boolean(),
    emailEvents: z.boolean(),
    emailModeration: z.boolean(),
    emailMessages: z.boolean(),
    emailPosts: z.boolean(),
    emailInvites: z.boolean(),
    /**
     * "Nyheder om Theta på e-mail": mail about new versions and changes to the
     * project, not about anything in it. Consent, so `false` until the member
     * ticks it; stored as the time they did.
     */
    emailNews: z.boolean(),

    /**
     * Site admins and site moderators: a push and a bell row when a report
     * lands in Theta's queue. ON unless turned off, and without effect for
     * anybody else.
     */
    staffReports: z.boolean(),

    dailyDigest: z.boolean(),
    /** 0-23, in `timezone`. The settings page renders exactly those. */
    digestHour: z.number().int().min(0).max(23),
    /** Both `null` means quiet hours are off. They wrap around midnight. */
    quietHoursStart: z.number().int().min(0).max(23).nullable(),
    quietHoursEnd: z.number().int().min(0).max(23).nullable(),
    /**
     * §1.13 / QN3. An IANA name; `Europe/Copenhagen` by default. `digestHour`
     * and the quiet hours are interpreted in it — before this column they were
     * interpreted in the PLATFORM's zone, so a member abroad had their quiet
     * hours shifted by an hour or two, every night, invisibly.
     */
    timezone: z.string(),

    groupOverrides: z.array(GroupNotificationOverrideSchema),
    can: NotificationPreferencesCapabilitiesSchema,
  })
  .meta({ id: "NotificationPreferences" });

export type NotificationPreferences = z.infer<typeof NotificationPreferencesSchema>;

/**
 * What the signed link in a notification mail may read and change (OSO-924):
 * the email switches and the digest, and NOTHING else about the member.
 */
export const EmailPreferencesSchema = NotificationPreferencesSchema.pick(
  Object.fromEntries(EMAIL_PREFERENCE_FIELDS.map((f) => [f, true])) as Record<
    (typeof EMAIL_PREFERENCE_FIELDS)[number],
    true
  >,
).meta({ id: "EmailPreferences" });

/**
 * `emailNews` is consent, and the link in a mail can be forwarded: whoever
 * holds it may take the member OFF the news list, never put them on it.
 * Opting in takes a signed-in session.
 */
export const UpdateEmailPreferencesBodySchema = z
  .strictObject({
    ...EmailPreferencesSchema.partial().shape,
    emailNews: z.literal(false).optional(),
  })
  .meta({ id: "UpdateEmailPreferencesBody" });

const hour = z.number().int().min(0).max(23);

/**
 * §1.7 PATCH semantics: absent = untouched, present = set, `null` = clear.
 *
 * The settings page sends ONE field per toggle, so "absent means untouched" is
 * the whole contract for it. Only the two quiet-hour fields are nullable —
 * "quiet hours off" sends both as `null` — and `timezone` is not, because the
 * column is NOT NULL with a real default and "no timezone" is not a state that
 * exists.
 *
 * SERVER-OWNED FIELDS ARE NAMED HERE ON PURPOSE. `lastDigestAt`, `userId` and
 * `id` are declared and rejected with `400 readOnlyField` (§1.7) rather than
 * being silently dropped by `strictObject`'s unknown-key error — a settings
 * form that echoes back the document it was given deserves to be told WHICH
 * field it may not set, not just that something was wrong.
 */
export const READ_ONLY_PREFERENCE_FIELDS = ["id", "userId", "lastDigestAt"] as const;

export const UpdateNotificationPreferencesBodySchema = z
  .strictObject({
    pushActivity: z.boolean().optional(),
    pushReactions: z.boolean().optional(),
    pushMentions: z.boolean().optional(),
    pushGroups: z.boolean().optional(),
    pushEvents: z.boolean().optional(),
    pushModeration: z.boolean().optional(),
    pushMessages: z.boolean().optional(),
    pushPosts: z.boolean().optional(),
    pushInvites: z.boolean().optional(),
    inAppActivity: z.boolean().optional(),
    inAppReactions: z.boolean().optional(),
    inAppMentions: z.boolean().optional(),
    inAppGroups: z.boolean().optional(),
    inAppEvents: z.boolean().optional(),
    inAppModeration: z.boolean().optional(),
    inAppPosts: z.boolean().optional(),
    inAppInvites: z.boolean().optional(),

    emailActivity: z.boolean().optional(),
    emailReactions: z.boolean().optional(),
    emailMentions: z.boolean().optional(),
    emailGroups: z.boolean().optional(),
    emailEvents: z.boolean().optional(),
    emailModeration: z.boolean().optional(),
    emailMessages: z.boolean().optional(),
    emailPosts: z.boolean().optional(),
    emailInvites: z.boolean().optional(),
    emailNews: z.boolean().optional(),

    staffReports: z.boolean().optional(),
    dailyDigest: z.boolean().optional(),
    digestHour: hour.optional(),
    quietHoursStart: hour.nullable().optional(),
    quietHoursEnd: hour.nullable().optional(),
    /** Validated as a real IANA zone by the handler — 422 otherwise. */
    timezone: z.string().min(1).max(64).optional(),

    /** Declared so they can be REFUSED by name. Never applied. */
    id: z.unknown().optional(),
    userId: z.unknown().optional(),
    lastDigestAt: z.unknown().optional(),
  })
  .meta({ id: "UpdateNotificationPreferencesBody" });

/**
 * PUT is a whole-row upsert, and the absence of a key *clears* it. Read that
 * again before adding a caller: every field here is `.optional()`, which in a
 * PATCH body would mean "leave it alone" — here it means the opposite.
 * `{muted: true}` on a row that had `postsOverride: true` and
 * `emailOverride: false` leaves a row that is muted and NOTHING ELSE: all six
 * other fields are now `null`/`false`.
 *
 * That is the legacy POST's behaviour and both surfaces depend on it.
 * "Lydløs" sends `{muted: true}` alone and must wipe the custom choices it is
 * replacing — a preset that silently kept half of what it replaced is the bug
 * this rule exists to prevent. The legacy PUT's merge-only-what-was-sent
 * semantics are deliberately dropped: it had no caller, and two verbs on one
 * path with two different merge rules is how a dialog silently keeps a setting
 * somebody thought they had replaced. It is also why this is a PUT and not a
 * PATCH: §1.7 gives PATCH "absent = untouched".
 *
 * So a client sends the complete row, every time, and it can:
 * `GET /me/notification-preferences` carries every override embedded, which is
 * the document both the settings page and the group header's bell already
 * fetch before they can draw anything.
 */
export const SetGroupOverrideBodySchema = z
  .strictObject({
    muted: z.boolean().optional(),
    pushOverride: z.boolean().nullable().optional(),
    emailOverride: z.boolean().nullable().optional(),
    postsOverride: z.boolean().nullable().optional(),
    commentsOverride: z.boolean().nullable().optional(),
    eventsOverride: z.boolean().nullable().optional(),
    digestOverride: z.boolean().nullable().optional(),
    aboutMeOverride: z.boolean().nullable().optional(),
  })
  .meta({ id: "SetGroupOverrideBody" });

/**
 * Push subscriptions — §2.12 #119.
 *
 * ONE collection over three tables, discriminated by `kind`: `voip` is an
 * iPhone's PushKit token in `apns_voip_tokens` (OSO-1655, experiment `calls`),
 * listed and deleted like an Expo row. The VAPID key is NOT here: it is `GET /meta.pushPublicKey`, already implemented, and this
 * domain adds no route for it (`GET /theta/push-subscriptions/vapid-public-key`
 * is merged away).
 */
export const PUSH_KINDS = ["web", "expo", "voip"] as const;

/**
 * A prefixed string id — a deliberate, documented deviation from §1.2 / D8.
 *
 * Every other id in this surface is a positive integer carrying
 * `x-theta-entity` so the generated client can brand it. This one is
 * `"web_12"` / `"expo_7"`, and the reason is structural rather than stylistic:
 * `push_subscriptions` and `expo_push_subscriptions` have SEPARATE SEQUENCES,
 * so `12` names two different devices and one path segment has to address
 * both. `entityId()` is a branded positive integer and cannot express that.
 *
 * THE ALTERNATIVES, AND WHY THEY LOSE. Two routes
 * (`/me/push-subscriptions/web/{id}`) publishes the storage layout as a path
 * and makes "unsubscribe this device" two client methods. A shared sequence is
 * a migration that renumbers rows a shipped Expo binary is holding. A
 * composite `?kind=&id=` on a DELETE is a filter, and §1.8's rule against
 * operations whose blast radius is a query applies.
 *
 * The id is MINTED by the GET and the POST and only ever echoed back.
 */
export const PUSH_SUBSCRIPTION_ID = /^(web|expo|voip)_[1-9][0-9]*$/;

export const PushSubscriptionCapabilitiesSchema = z
  .object({ delete: z.boolean() })
  .meta({ id: "PushSubscriptionCapabilities" });

export const PushSubscriptionSchema = z
  .object({
    /** `web_12` / `expo_7` / `voip_3`. See above — not a number, on purpose. */
    id: z.string().meta({ pattern: PUSH_SUBSCRIPTION_ID.source }),
    kind: z.enum(PUSH_KINDS),
    /**
     * The browser push endpoint (`kind: "web"`), echoed back so the client can
     * recognise ITS OWN device: a browser knows its endpoint and nothing else
     * about the row. `null` for an Expo subscription.
     */
    endpoint: z.string().nullable(),
    /** The Expo device token or the iPhone's VoIP token, echoed back for the same reason. */
    deviceToken: z.string().nullable(),
    /** Web only; what the browser called itself when it subscribed. */
    userAgent: z.string().nullable(),
    /**
     * Expo: `null` when the shell reported a platform we do not store. VoIP:
     * always `ios`.
     */
    platform: z.enum(["ios", "android"]).nullable(),
    /**
     * Consecutive delivery failures on this device (web only; always 0 for
     * Expo, which has no per-device counter). A subscription is pruned after
     * ten failures spanning at least a day.
     */
    errorCount: z.number().int().nonnegative(),
    createdAt: timestamp(),
    updatedAt: timestamp(),
    can: PushSubscriptionCapabilitiesSchema,
  })
  .meta({ id: "PushSubscription" });

export type PushSubscription = z.infer<typeof PushSubscriptionSchema>;

/**
 * A STRICT DISCRIMINATED UNION ON `kind`.
 *
 * The legacy endpoint told the two transports apart by which field happened to
 * be present — `expo_token` meant the React Native shell, `endpoint` + `keys`
 * meant a browser — and hand-rolled a `400 "endpoint og keys er påkrævet"` for
 * everything else. Here the shape IS the discriminator, the 422 is a schema
 * failure with a field path, and a body carrying both is refused rather than
 * silently resolved in favour of whichever branch was checked first.
 */
export const CreatePushSubscriptionBodySchema = z
  .discriminatedUnion("kind", [
    z.strictObject({
      kind: z.literal("web"),
      endpoint: z
        .string()
        .min(1)
        .max(2048)
        .refine(isWebPushEndpoint, { error: "endpoint is not a known web push service" }),
      keys: z.strictObject({
        p256dh: z.string().min(1).max(255),
        auth: z.string().min(1).max(255),
      }),
    }),
    z.strictObject({
      kind: z.literal("expo"),
      deviceToken: z.string().min(1).max(255),
      /**
       * QN2: `Platform.OS` can be `"web"` inside the shell, and an unknown
       * value is stored as NULL rather than refused. A rejection here means
       * the install silently never registers for push — the shell swallows the
       * error — which is strictly worse than a descriptive column being empty.
       * The column is descriptive; Expo routes by token.
       */
      platform: z.string().max(32).optional(),
      /**
       * What this build can draw beyond a plain push (OSO-1028):
       * `activity-push` = a face or a cover on an Android notification. Free
       * strings, never a 422 (QN2's reason, as `platform`): the handler drops
       * an empty or over-long word and keeps the first 16
       * (`expoCapabilities`). Absent = nothing, every build from before it said.
       */
      capabilities: z.array(z.string()).optional(),
    }),
    /**
     * An iPhone's PushKit token (OSO-1655, experiment `calls`): it rings
     * through CallKit. `env` is the APNs environment the build talks to and
     * `bundleId` the app that registered it, whose VoIP topic is
     * `<bundleId>.voip` (the dev build and the store build differ).
     */
    z.strictObject({
      kind: z.literal("voip"),
      deviceToken: z.string().regex(/^[0-9a-f]{64,200}$/i),
      env: z.enum(["sandbox", "production"]),
      bundleId: z.string().regex(/^[A-Za-z0-9.-]{1,155}$/).optional(),
    }),
  ])
  .meta({ id: "CreatePushSubscriptionBody" });
