/**
 * THE NOTIFICATION TYPE REGISTRY — defined ONCE, here.
 *
 * The codes 1001-1022 are CONTRACT: `notifications.notification_type` stores
 * them, the frontend switches on the integers (`lib/hooks/useNotifications.ts`
 * `formatNotifText` / `getNotifHref`), and every push payload and email
 * subject is chosen from them. They are not implementation detail and may not
 * be renumbered.
 *
 * They used to exist THREE times: `discourse-plugin/lib/theta/notification_types.rb`
 * (authoritative), `next-app/lib/notificationTypes.ts` (a mirror held in sync
 * by `next-app/lib/__tests__/notificationTypes.test.ts`, which parsed the Ruby
 * source with a regex), and — before that refactor — as bare 10xx literals at
 * eighteen call sites. This file is the one definition after the port. When
 * the plugin dies, `next-app/lib/notificationTypes.ts` and its parse-the-Ruby
 * test are deleted and the frontend imports nothing: the numbers only ever
 * travel over the wire.
 *
 * Everything the old Ruby module classified is classified here, and the same
 * exhaustiveness guarantee applies: every id appears in exactly one of BELL /
 * NON_BELL, and `test/notification-policy.test.ts` asserts it. Adding a type
 * without deciding whether it belongs in the bell used to fail SILENTLY — the
 * notification was created, pushed and emailed, and simply never appeared.
 */

export const NOTIFICATION_TYPES = {
  reaction: 1001,
  membershipApproved: 1002,
  membershipRequest: 1003,
  groupMention: 1004,
  reply: 1005,
  inviteAccepted: 1006,
  eventCreated: 1007,
  eventReminder: 1008,
  eventUpdated: 1009,
  eventCancelled: 1010,
  eventRsvp: 1011,
  eventFull: 1012,
  contentFlagged: 1013,
  postRejected: 1014,
  /**
   * SOMEBODY ELSE COMMENTED STRAIGHT ONTO A POST YOU HAD COMMENTED STRAIGHT
   * ONTO — a new top-level comment, told to the post's earlier top-level
   * commenters (`notifyCommentCreated`). Replies to comments never produce it:
   * those go to the person answered, and only them.
   *
   * OSO-596 stopped producing it for a while, until OSO-831 brought it back;
   * before that it went to everyone who had commented ANYWHERE in the thread,
   * replies included — the fan-out that signed you up to a busy thread for
   * good. The audience now is the post's conversation, not the whole thread.
   */
  coComment: 1015,
  directMessage: 1016,
  dmReport: 1017,
  /**
   * SOMEBODY POSTED IN A GROUP YOU ARE IN — OSO-395. The first type in this
   * registry whose audience is a whole group rather than a person the event
   * happened TO, and the reason the `posts` preference category exists.
   */
  postCreated: 1018,
  /**
   * SOMEBODY COMMENTED IN A GROUP YOU ARE IN. The group-wide arm of a
   * comment: `reply` goes to the person replied to, and this one to every
   * other member who asked for "alle nye kommentarer" in the group.
   *
   * The opt-in for every comment in the group, including those not
   * addressed to you. It takes precedence over `coComment`: a top-level
   * commenter who opted in gets this row for a new top-level comment, not
   * both. Per group, off by default, revocable.
   */
  groupComment: 1019,
  /**
   * SOMEBODY WITH AN ACCOUNT WAS INVITED TO A GROUP — spec §2.5, OSO-467.
   *
   * The pair to `inviteAccepted` (1006), pointing the other way: 1006 tells
   * the INVITER their invitation was taken up, this tells the INVITEE there is
   * one waiting. §2.5 has always asked for a notification here; there was no
   * type, so the existing-user arm sent the same "join Theta" email a stranger
   * gets — to somebody already signed in to the app it was telling them about.
   */
  inviteReceived: 1020,
  /**
   * YOUR VIDEO COULD NOT BE PROCESSED — OSO-490 §3.
   *
   * The first type in this registry that nobody caused. Its `actor_id` is
   * null, it names no person in `data`, and its recipient is the author of the
   * post it points at — which is why it is absent from
   * `POST_AUTHOR_IDENTITY_TYPES` below: there is no identity in it to scrub,
   * and the only person who reads it already knows whose post it is.
   *
   * It exists because the composer stops waiting. Under the old design the
   * member sat in front of the upload until it succeeded or failed; now they
   * press Slå op and close the window, and a transcode that fails afterwards
   * leaves a post only they can see with no explanation attached to it.
   */
  mediaFailed: 1021,

  /**
   * A POST IS HELD AND CANNOT BE SEEN UNTIL A MODERATOR ACTS.
   *
   * Split out of `contentFlagged` (1013), which used to carry both halves of
   * the moderation queue: a member REPORTING published content, and the
   * platform HOLDING new content before anybody could read it. The two are
   * the same row in the queue and they were the same sentence in the bell —
   * "Indhold markeret til gennemgang" — which told a moderator nothing about
   * which of the two had happened, and they are not equally urgent. A report
   * concerns something the group has already seen; a hold concerns an author
   * waiting, invisible, for a decision that only a moderator can make.
   *
   * The `moderation` preference group and the queue are shared with 1013 on
   * purpose: this is a second SENTENCE for one job, not a second job.
   */
  pendingApproval: 1022,
  /**
   * SOMEBODY NAMED YOU IN AN EVENT'S DESCRIPTION — OSO-728.
   *
   * `groupMention` (1004) is the same event for a POST, and it cannot be
   * reused: it links to a post, and an event's description is not one. This
   * links to the event page, like the other event types, and rides the same
   * `mentions` switch as 1004 because to the person named it is the same
   * thing. It cuts through a muted group for the same reason: being named is
   * addressed to you.
   */
  eventMention: 1023,
  /**
   * SOMEBODY CAME ONTO THETA THROUGH YOUR PERSONAL LINK — OSO-454.
   *
   * Written when the newcomer's account is ACTIVATED (they set a password from
   * the mailed link, `POST /registrations/activate`), never at the signup
   * form's `202`: an address nobody has confirmed is not somebody who came,
   * and a stranger typing names into the form must not be able to ping the
   * link's creator. Links to the newcomer's profile, the one arm that names a
   * person (`/profil/{id}`, see `notificationHref`).
   */
  inviteeJoined: 1024,
  /**
   * A MODERATOR SUSPENDED YOU IN A GROUP — OSO-1105. The member stays a
   * member, so the group page tells them too; this is how they hear about it
   * at the moment it happens, with the end date and the moderator's reason.
   * No actor: which moderator decided is not theirs to know, as for
   * `postRejected`.
   */
  membershipSuspended: 1025,
  /** The suspension ran out or was lifted: you can take part again. */
  membershipSuspensionEnded: 1026,
  /**
   * A CONNECTED APP TOLD YOU SOMETHING — contracts §4, `POST /app/notifications`.
   *
   * The sentence is the APP's (stored in `data.text`, at most 200 characters)
   * with the app's name in front of it, and the link is the app's too: an
   * absolute URL into the app or a path on Theta (`data.href`). The actor is
   * the app's bot account. Governed by `activity` (so it can be switched
   * off), and NEVER MAILED (`pushOnly` at its one producer): the app's link
   * may be an absolute URL, which the mail's `appUrl(href)` would mangle, and
   * an app's message is not something the digest should repeat.
   */
  appNotification: 1027,
  /**
   * SOMEBODY MADE YOU A CO-EDITOR OF AN EVENT — OSO-1228. The creator or an
   * admin of one of its groups added you; you may now edit it. Links to the
   * event, and rides the `events` switch like every other event type. It
   * reaches you through a mute on the event: it is about you, not the event's
   * activity (`MUTE_EXEMPT_TYPE_IDS`).
   */
  eventEditorAdded: 1028,
  /**
   * SOMEBODY ASKED TO ATTEND AN INVITE-ONLY EVENT — "Efter invitation"
   * (theta-internal/plans/superpowers/specs/2026-10-30-invite-only-events.md). Not on the list,
   * so their RSVP waits for an editor: the creator and the co-editors in force
   * hear about it, exactly the audience of `eventRsvp`, and the rows collapse
   * by event the same way. A muted event stays silent, as for any activity.
   */
  eventAttendanceRequested: 1029,
  /**
   * AN EDITOR LET YOU IN: your request is now `going`. NO ACTOR — the decision
   * is the organisers' ("arrangørerne"), never a named editor's, as for
   * `postRejected`. About you, so it reaches you through a mute on the event.
   */
  eventAttendanceApproved: 1030,
  /**
   * AN EDITOR DECLINED YOUR REQUEST (or took you off the guest list). NO ACTOR,
   * like the approval, and `data.message` is the organisers' optional note —
   * plain text, at most 500 characters, escaped by the mail templates.
   */
  eventAttendanceDeclined: 1031,
  /**
   * SOMEBODY CAME INTO YOUR GROUP THROUGH A SUB-GROUP'S INVITATION — OSO-1495.
   * An invitation to a members-only sub-group also makes the invitee a member
   * of the parents it requires, past their approval (spec D9), so the parent's
   * DIRECT admins are told who came in and through which sub-group. BELL ONLY
   * (`bellOnly`): no push, no mail. Collapsed per parent group
   * (GROUPABLE_BY_GROUP_TYPES); the actor is the newcomer, `data.sub_group_*`
   * the sub-group. Links to the parent's admin member list.
   */
  joinedViaSubGroup: 1032,
  /**
   * THETA'S TEAM CLOSED YOUR REPORT OF A GROUP — OSO-1527. The reporter's
   * receipt that somebody looked, handled or dismissed alike, and nothing
   * more: not which of the two, not who, not the team's note; a `reply` written
   * for them, if any. BELL ONLY
   * (`bellOnly`). No actor. The group's admins never hear of a report.
   */
  groupReportResolved: 1033,
  /**
   * A NEW POST IN A GROUPLESS EVENT'S DISCUSSION — OSO-1643 (D9). To its
   * organizers and the people going or interested, not the author. Not
   * `postCreated`, which is a group's opt-in fan-out on the `posts` switch
   * (off by default): this is the event's own news to the people in it, on
   * the `events` switch like the other event types, and an event mute
   * silences it. Links to the post (`/begivenheder/{id}/opslag/{postId}`,
   * the generic post arm with `data.event_id`). Group events keep NP7.
   */
  eventPost: 1034,
  /**
   * THETA'S STAFF REMOVED YOUR POST OR COMMENT (OSO-1595). It was reported to
   * Theta as illegal content and the staff hid or deleted it. To the author:
   * which removal, the category and the staff's note, never who reported.
   * Bell only here; the author's own email is sent beside it, at once
   * (`modules/moderation/staff-removal.ts`). Links to `/afgoerelser/{id}`,
   * like `postRejected`. No actor.
   */
  contentRemovedByTheta: 1035,
  /**
   * THETA'S STAFF REMOVED SOMETHING IN YOUR GROUP (OSO-1595). To the group's
   * admins and moderators (parent-group admins too), so they know a decision
   * was made in their group that they cannot undo. The author's name, the
   * category and the staff's note; NEVER the content and never who reported.
   * Bell only. No actor.
   */
  groupContentRemovedByTheta: 1036,
  /**
   * THETA'S STAFF CLOSED YOUR REPORT OF A POST OR COMMENT (OSO-1595). Removed
   * or not, with the staff's `reply` if they wrote one; never their note. Bell
   * only, like `groupReportResolved`.
   */
  contentReportResolved: 1037,
  /**
   * A MESSAGE FROM THETA: a sentence Theta's staff wrote (at most 200
   * characters) and a path on Theta to open, sent to a list of people from a
   * one-off tool (`tools/theta-message.ts`, `modules/notifications/
   * theta-message.ts`). Shown under Theta's name and logo, as a connected app's
   * message is under the app's. No actor, no group. Bell and push, never
   * mailed, and behind the `activity` switch like `appNotification`.
   */
  thetaMessage: 1038,
  /**
   * YOUR SEAT IN A GROUP'S CHAT WAS TAKEN WHEN IT BECAME OPT-IN — drizzle/0194.
   * Written once, by `app_group_chat_keep_writers` (run by
   * tools/group-chat-opt-in-trim.ts after the deploy), never by `notify()`:
   * one row per group chat a member was seated in by the old rule and never
   * wrote in. BELL ONLY, never pushed or mailed. No actor;
   * `group_id` is the chat's group, `data.conversation_id` the chat. Links to
   * the group's chat tab, where they can join again.
   */
  groupChatOptIn: 1039,
  /**
   * "NYHEDER FRA THETA" (OSO-2326): a post on the team's miniblog came out.
   * Written once per post, at its publish time, by the publisher job
   * (`theta-news-publish.ts`) to every member who said yes to it (D10), and
   * to nobody else. Shown under Theta's name and logo, the headline as its
   * text, linking to `/om/nyheder/{id}` (D11). Push and a bell row, NEVER
   * mailed; no actor, no group, no root post. Its own preference category
   * (`thetaNews`), so the `activity` switch does not govern it.
   */
  thetaNews: 1040,
  /**
   * KONTAKTER (OSO-2339, D6): somebody asked to be your contact ("Tilføj som
   * kontakt"). To the recipient only, once per request (a re-send within 30
   * days of the last does not tell them again). `data.contact_request_id` is
   * what "Accepter"/"Afvis" answer; links to the asker's profile, which
   * answers it too (Kontakter only when rolled up or without an id). Goes
   * when the request is withdrawn. Blocks drop it at the chokepoint like any
   * other.
   */
  contactRequest: 1041,
  /** Your contact request was accepted: to its sender, naming the accepter. Links to their profile. */
  contactAccepted: 1042,
  /**
   * AN ORGANIZER INVITED YOU TO AN EVENT BY NAME — "Inviter personer"
   * (OSO-2342, Kontakter D10): "{navn} har inviteret dig til «{begivenhed}»".
   * Once per person per event, ever: only a NEW row on the event's invite
   * list (`event_invitees.user_id`) is told, so a re-invite says nothing.
   * Not to somebody who blocked the organizer or whom the organizer blocked,
   * nor to whoever already answered yes or was declined. Bell and push,
   * never mailed. About you, so a mute on the event does not hold it back.
   * Links to the event.
   */
  eventInvitation: 1043,
  /**
   * A REPORT LANDED IN THETA'S OWN QUEUE (`/admin/reports`): a post, a comment
   * or somebody's messages reported as illegal, messages where the two share
   * no group, or a group. To every site admin and site moderator but the
   * reporter and the reported (`notifyStaffReport`). `data.subject` says which
   * kind and nothing else does: no names, no content, no actor, no group.
   * Its own switch (`staffReports`, on `/admin/reports`), pushed at most once
   * an hour (PUSH_GROUPED_TYPES), never mailed.
   */
  staffReport: 1044,
} as const satisfies Record<string, number>;

/** The name a `thetaMessage` is shown under, in every language. */
export const THETA_NAME = "Theta";

/** The logo it is shown with: the app icon, a path the web app serves. */
export const THETA_LOGO_PATH = "/icon-192.png";

export type NotificationTypeName = keyof typeof NOTIFICATION_TYPES;
export type NotificationTypeId =
  (typeof NOTIFICATION_TYPES)[NotificationTypeName];

/**
 * The snake_case names the Ruby side used. Kept because they are what every
 * migration, log line and support conversation from before the port says.
 *
 * PARTIAL, and deliberately so: a type this platform invented (`postCreated`,
 * `groupComment`) has no legacy name, and putting an invented `theta_*` string
 * here would be a piece of history nothing ever wrote.
 */
export const LEGACY_NAMES: Partial<Record<NotificationTypeName, string>> = {
  reaction: "theta_reaction",
  membershipApproved: "theta_membership_approved",
  membershipRequest: "theta_membership_request",
  groupMention: "theta_group_mention",
  reply: "theta_reply",
  inviteAccepted: "theta_invite_accepted",
  eventCreated: "theta_event_created",
  eventReminder: "theta_event_reminder",
  eventUpdated: "theta_event_updated",
  eventCancelled: "theta_event_cancelled",
  eventRsvp: "theta_event_rsvp",
  eventFull: "theta_event_full",
  contentFlagged: "theta_content_flagged",
  postRejected: "theta_post_rejected",
  coComment: "theta_co_comment",
  directMessage: "theta_direct_message",
  dmReport: "theta_dm_report",
};

/**
 * THE STRING THE CODES BECOME ON THE /api/v1 WIRE — spec §1.2 / §1.12 / D15
 *
 * `notificationType` is a STRING on the v1 wire, `lower_snake_case` like every
 * other enum value in the surface. The numeric codes 1001-1022 stay in
 * `notifications.notification_type` — they are the stored contract and may not
 * be renumbered — and they stop at this map.
 *
 * WHY THAT MATTERS MORE THAN THE CASING. The codes leaving the wire is what
 * makes the enum OPEN (D15): the server may add a value in any deploy and a
 * client that has never heard of it renders a neutral fallback, because the
 * SENTENCE and the LINK arrive with the row (`text`, `href`,
 * `template:{key, params}`). A client switching on `1021` has nothing to say;
 * a client receiving `{notificationType: "post_pinned", text: "…"}` has the
 * whole row. That is what "ship a new notification type without an App Store
 * release" means, and it is what deletes `next-app/lib/notificationTypes.ts`
 * and the test that parsed the Ruby source to keep it in sync (Q22).
 *
 * NOT `LEGACY_NAMES`. Those carry the `theta_` prefix Discourse needed to
 * namespace its own registry; there is no other registry to collide with here,
 * and a public field spelling out the name of the system we deleted would be
 * exactly the "nothing is named after Discourse" rule (§1.2) broken in the one
 * place a client reads every five seconds.
 *
 * ADDING A TYPE: add it to `NOTIFICATION_TYPES`, add it here, and classify it
 * in BELL / NON_BELL. `test/notification-policy.test.ts` asserts the
 * classification is total; `wireNameFor` below answers `"unknown"` for a code
 * with no entry, which is a value a client can render rather than a crash.
 */
export const WIRE_NAMES: Record<NotificationTypeName, string> = {
  reaction: "reaction",
  membershipApproved: "membership_approved",
  membershipRequest: "membership_request",
  groupMention: "group_mention",
  reply: "reply",
  inviteAccepted: "invite_accepted",
  eventCreated: "event_created",
  eventReminder: "event_reminder",
  eventUpdated: "event_updated",
  eventCancelled: "event_cancelled",
  eventRsvp: "event_rsvp",
  eventFull: "event_full",
  contentFlagged: "content_flagged",
  postRejected: "post_rejected",
  coComment: "co_comment",
  directMessage: "direct_message",
  dmReport: "dm_report",
  postCreated: "post_created",
  groupComment: "group_comment",
  inviteReceived: "invite_received",
  mediaFailed: "media_failed",
  pendingApproval: "pending_approval",
  eventMention: "event_mention",
  inviteeJoined: "invitee_joined",
  membershipSuspended: "membership_suspended",
  membershipSuspensionEnded: "membership_suspension_ended",
  appNotification: "app_notification",
  eventEditorAdded: "event_editor_added",
  eventAttendanceRequested: "event_attendance_requested",
  eventAttendanceApproved: "event_attendance_approved",
  eventAttendanceDeclined: "event_attendance_declined",
  joinedViaSubGroup: "joined_via_sub_group",
  groupReportResolved: "group_report_resolved",
  eventPost: "event_post",
  contentRemovedByTheta: "content_removed_by_theta",
  groupContentRemovedByTheta: "group_content_removed_by_theta",
  contentReportResolved: "content_report_resolved",
  thetaMessage: "theta_message",
  groupChatOptIn: "group_chat_opt_in",
  thetaNews: "theta_news",
  contactRequest: "contact_request",
  contactAccepted: "contact_accepted",
  eventInvitation: "event_invitation",
  staffReport: "staff_report",
};

/**
 * The value a client that has never seen this code renders neutrally. It is a
 * real member of the open enum rather than `null`, so `notificationType` is
 * never nullable and no client needs a null branch for a case that means
 * "newer server".
 */
export const UNKNOWN_WIRE_NAME = "unknown";

const NAME_BY_ID = new Map<number, NotificationTypeName>(
  (Object.entries(NOTIFICATION_TYPES) as [NotificationTypeName, number][]).map(
    ([name, id]) => [id, name],
  ),
);

/** The type's name, or `null` for a code we do not know. */
export function notificationTypeName(id: number): NotificationTypeName | null {
  return NAME_BY_ID.get(id) ?? null;
}

/** The wire string for a stored code. `"unknown"` for a code we do not know. */
export function wireNameFor(id: number): string {
  const name = NAME_BY_ID.get(id);
  return name ? WIRE_NAMES[name] : UNKNOWN_WIRE_NAME;
}

export function idsOf(names: readonly NotificationTypeName[]): number[] {
  return names.map((n) => NOTIFICATION_TYPES[n]);
}

/**
 * The event types that follow an RSVP: news about an event the member already
 * engaged with. In the bell since OSO-991; still MAILED after a visit, unlike
 * the rest of the bell (`SEEN_ON_PLATFORM_TYPE_IDS` in ./jobs.ts) — a visit
 * does not mean the member took in that their event was cancelled or moved.
 */
export const RSVP_FOLLOWING_EVENT_TYPES = [
  "eventReminder",
  "eventUpdated",
  "eventCancelled",
  "eventRsvp",
  "eventFull",
] as const satisfies readonly NotificationTypeName[];

/**
 * Types the BELL lists. `directMessage` is deliberately absent: DMs have their
 * own inbox and listing them twice double-counts every conversation.
 *
 * EVERYTHING ELSE THAT CAN PUSH IS HERE (OSO-991). The five event types that
 * follow an RSVP used to be left to the event page, as news about an event the
 * member already engaged with — but a push is gone from the phone once it is
 * swiped away, and "somebody signed up" pushed and then appeared nowhere.
 *
 * `eventCreated` IS LISTED, AND THAT IS LOAD-BEARING (OSO-391). It is the one
 * event type with no instant channel: `INSTANT_OPT_IN_TYPES` below makes it
 * opt-in on push and e-mail alike, so the bell is the only surface that shows
 * a member an event was created in their group at the moment it happens. Take
 * it out of this list and `notify()` writes a row nothing renders — the read
 * side of `GET /api/v1/notifications` filters on `BELL_TYPE_IDS` and there is
 * no second source.
 */
export const BELL_TYPES: readonly NotificationTypeName[] = [
  "reaction",
  "membershipApproved",
  "membershipRequest",
  "groupMention",
  "reply",
  "inviteAccepted",
  "eventCreated",
  "eventMention",
  "contentFlagged",
  /**
   * IN THE BELL for the same reason `contentFlagged` is: the queue badge is
   * the always-on surface, and this is the pager. A held post is invisible
   * until somebody acts, so the one type in the registry whose delay has a
   * person waiting at the other end of it is not a type to leave write-only.
   */
  "pendingApproval",
  "postRejected",
  "coComment",
  "dmReport",
  "postCreated",
  "groupComment",
  /**
   * IN THE BELL, and it has to be: an invitation is the one notification whose
   * whole purpose is an action the recipient has not taken yet. If it were
   * NON_BELL there would be no in-app surface for it at all — there is no
   * "my invitations" page, only the token address `notificationHref` builds.
   */
  "inviteReceived",
  /**
   * IN THE BELL, for the same reason `inviteReceived` is: it is about
   * something the recipient has to DO — remove the video, or accept that the
   * post stays unpublished — and the post it links to is invisible to
   * everybody else, so there is no other surface it could be found from. A
   * push may arrive while the app is closed and a push is not a place to come
   * back to.
   */
  "mediaFailed",
  // The inviter's only surface for it besides the push: there is no list of
  // "people I brought in" anywhere but the native "Inviter til Theta" count.
  "inviteeJoined",
  // OSO-1105: a decision about the member, like `postRejected`.
  "membershipSuspended",
  "membershipSuspensionEnded",
  // Contracts §4: a connected app's own sentence. The bell is where it lives.
  "appNotification",
  // Theta's own message, like a connected app's.
  "thetaMessage",
  // OSO-1228: a grant to you, like `membershipApproved`.
  "eventEditorAdded",
  // OSO-2342: an invitation addressed to you; the push is gone once read.
  "eventInvitation",
  // Invite-only events: a request is something an editor has to act on, and
  // the answer is a decision about you — neither has another surface.
  "eventAttendanceRequested",
  "eventAttendanceApproved",
  "eventAttendanceDeclined",
  // OSO-1495: bell only, so the bell is its one surface.
  "joinedViaSubGroup",
  // OSO-1527: bell only, the reporter's one surface for it.
  "groupReportResolved",
  // OSO-1643: the news of a groupless event's discussion.
  "eventPost",
  // OSO-1595: Theta's decisions about reported content, bell only.
  "contentRemovedByTheta",
  "groupContentRemovedByTheta",
  "contentReportResolved",
  // drizzle/0194: written only by the one-time trim, never pushed: the bell is its one surface.
  "groupChatOptIn",
  // OSO-2326 (D11): the bell row that pairs with the push.
  "thetaNews",
  // OSO-2339: a request waiting on you, and the answer to yours.
  "contactRequest",
  "contactAccepted",
  // Theta's staff: a report in their queue.
  "staffReport",
  // OSO-991: pushed, so findable again. Sign-ups collapse by event
  // (GROUPABLE_BY_EVENT_TYPES).
  ...RSVP_FOLLOWING_EVENT_TYPES,
];

/** Everything reachable only through its own surface. BELL's complement. */
export const NON_BELL_TYPES: readonly NotificationTypeName[] = (
  Object.keys(NOTIFICATION_TYPES) as NotificationTypeName[]
).filter((n) => !BELL_TYPES.includes(n));

/**
 * Collapsed in the bell by (root post, type), so ten replies to one post are
 * one row rather than ten.
 */
export const GROUPABLE_TYPES: readonly NotificationTypeName[] = [
  "reaction",
  "groupMention",
  "reply",
  "coComment",
  // Ten people commenting in one thread you are merely a member of is the
  // loudest thing this type can do; collapsing it by root post is what keeps
  // "al aktivitet" usable at all.
  "groupComment",
];

/**
 * Within GROUPABLE, the types whose SPECIFIC post must also match before two
 * rows collapse.
 *
 * For reply/groupMention/coComment the specific post is the NEWLY CREATED one —
 * unique per event by construction — so grouping by root post is what actually
 * collapses "ten replies in this thread" into one row; adding the post would
 * mean they never grouped at all.
 *
 * A reaction is different: the specific post is the PRE-EXISTING one being
 * reacted to, so many reactions legitimately share it. Grouping those by root
 * post alone collapsed reactions to three different comments into a single row
 * showing only the most recent (OSO-382).
 */
export const GROUPABLE_BY_POST_TYPES: readonly NotificationTypeName[] = [
  "reaction",
];

/**
 * Collapsed in the bell by (event, type) — they have no root post, so
 * GROUPABLE_TYPES cannot catch them (OSO-991). Thirty sign-ups for one event
 * are one row, "Ada, Bo og 28 andre deltager i …". The event is the row's
 * `data.event_id`; a row without one stays on its own.
 *
 * Sign-ups only: a collapsed row is a list of PEOPLE, and an edit or a "fuldt
 * booket" names nobody (`eventFull` has no actor) — collapsed, its other rows
 * would read as extra people and give it a `_grouped` key for no one.
 */
export const GROUPABLE_BY_EVENT_TYPES: readonly NotificationTypeName[] = [
  "eventRsvp",
  // A list of people too: "Ada, Bo og 3 andre anmoder om at deltage i …".
  "eventAttendanceRequested",
];

/**
 * Collapsed in the bell by type alone (OSO-1271). Everyone who joins through
 * your personal link is one row, "Ada, Bo og 3 andre kom på Theta via dine
 * invitationer": no root post and no event ties them together, and they are
 * the same news. A single newcomer keeps their own `/profil` link.
 */
export const GROUPABLE_BY_TYPE_TYPES: readonly NotificationTypeName[] = [
  "inviteeJoined",
  // OSO-2339 (spec R17): waiting contact requests, "Ada, Bo og 3 andre vil gerne
  // være din kontakt", linking to Kontakter. An answered one is read, so it
  // leaves the unread row (read is in the key); a withdrawn one is deleted.
  "contactRequest",
];

/**
 * Collapsed in the bell by the row's GROUP (OSO-1495): everyone who came into
 * one parent through its sub-groups is one row, "Ada, Bo og 3 andre kom ind i
 * Horne Land via undergrupper". Two parents stay two rows.
 */
export const GROUPABLE_BY_GROUP_TYPES: readonly NotificationTypeName[] = ["joinedViaSubGroup"];

/**
 * Pushed once, then held for the hour (OSO-1271 §3): a signup is news, thirty
 * signups in an afternoon are one piece of news, and a phone that buzzes thirty
 * times teaches its owner to switch the kind off. The first push goes at once;
 * the rest within `PUSH_SUMMARY_WINDOW_MINUTES` wait for one summary push
 * (`push-hold.ts`). An event's are held per event, so a busy event does not
 * silence a quiet one.
 */
export const PUSH_GROUPED_TYPES: readonly NotificationTypeName[] = [
  "inviteeJoined",
  "eventRsvp",
  "eventAttendanceRequested",
  // OSO-2339 (R17): a wave of contact requests at launch buzzes once, then once more.
  "contactRequest",
  // Many people report the same thing at once; the staff need one buzz, not thirty.
  "staffReport",
];

/**
 * TYPES WHOSE IDENTITY IS THE AUTHOR OF `post_id` — the anonymity rule
 *
 * For these four, the person named by `actor_id` and by `data.display_name`
 * IS the author of the post the notification points at.
 * That is what makes them scrubbable: `src/data/notifications.ts` re-checks
 * `posts.is_anonymous` on every read and strips the identity when the post is
 * anonymous NOW, so retro-anonymising a post inside the five-minute window
 * cannot leave a notification naming its author (F-4).
 *
 * The list is short because the alternatives really are different:
 *
 *  - `reaction` names the REACTOR, who is not the post's author and has not
 *    asked to be hidden. Including it here would anonymise the wrong person.
 *  - `postRejected` carries no identity at all (`actor_id` is null on purpose
 *    — which moderator decided is not the author's business).
 *  - `contentFlagged` IS here even though its `actor_id` is always null: it
 *    copies the flagged post's author into `data.display_name`, which is
 *    exactly the leak, only through `data` rather than through the join.
 *  - everything else (`membership*`, `invite*`, `event*`, `dm*`) is about a
 *    person or a thing that is not a post author.
 *
 * ADDING A TYPE THAT NAMES A POST'S AUTHOR AND NOT ADDING IT HERE IS A LEAK.
 * `test/notification-producers.test.ts` drives every one of these over HTTP
 * and asserts nothing of the author survives anonymisation.
 */
export const POST_AUTHOR_IDENTITY_TYPES: readonly NotificationTypeName[] = [
  "reply",
  "coComment",
  "groupMention",
  "contentFlagged",
  // Same leak, same shape: `pendingApproval` copies the held post's author
  // into `data.display_name` through the identical code path, so it needs the
  // identical re-check. A held ANONYMOUS post whose author the queue refuses
  // to name must not be named by the notification about it either.
  "pendingApproval",
  // Both new types name the author of `post_id` — the post itself, and the
  // comment. Leaving either out is the leak this list exists to prevent.
  "postCreated",
  "groupComment",
];

/** Anything that links to an event rather than a post. */
export const EVENT_TYPES: readonly NotificationTypeName[] = [
  "eventCreated",
  "eventReminder",
  "eventUpdated",
  "eventCancelled",
  "eventRsvp",
  "eventFull",
  "eventMention",
  "eventEditorAdded",
  "eventAttendanceRequested",
  "eventAttendanceApproved",
  "eventAttendanceDeclined",
  "eventInvitation",
];

/**
 * TYPES NO PER-GROUP SETTING SILENCES (OSO-1527). The row still names its
 * group (`notifications.group_id`), but `notify()` decides delivery as if it
 * had none: Theta's answer to your report of a group is not news FROM that
 * group, and somebody who muted the group they reported is exactly who the
 * promised receipt must still reach. Only `notify()` (and `notifyMany`, which calls it) honours it:
 * `notifyBatch` and `pushAllowedNow` do not (the one exempt type uses neither).
 */
export const GROUP_OVERRIDE_EXEMPT_TYPES: readonly NotificationTypeName[] = [
  "groupReportResolved",
  // OSO-1595: Theta's decision about your content, and its answer to your report.
  "contentRemovedByTheta",
  "contentReportResolved",
];

export const BELL_TYPE_IDS = idsOf(BELL_TYPES);
export const GROUP_OVERRIDE_EXEMPT_TYPE_IDS = new Set(idsOf(GROUP_OVERRIDE_EXEMPT_TYPES));
export const GROUPABLE_TYPE_IDS = new Set(idsOf(GROUPABLE_TYPES));
export const GROUPABLE_BY_POST_TYPE_IDS = new Set(idsOf(GROUPABLE_BY_POST_TYPES));
export const GROUPABLE_BY_EVENT_TYPE_IDS = new Set(idsOf(GROUPABLE_BY_EVENT_TYPES));
export const GROUPABLE_BY_TYPE_TYPE_IDS = new Set(idsOf(GROUPABLE_BY_TYPE_TYPES));
export const GROUPABLE_BY_GROUP_TYPE_IDS = new Set(idsOf(GROUPABLE_BY_GROUP_TYPES));
export const PUSH_GROUPED_TYPE_IDS = new Set(idsOf(PUSH_GROUPED_TYPES));
export const RSVP_FOLLOWING_EVENT_TYPE_IDS = new Set(idsOf(RSVP_FOLLOWING_EVENT_TYPES));
export const EVENT_TYPE_IDS = new Set(idsOf(EVENT_TYPES));
export const POST_AUTHOR_IDENTITY_TYPE_IDS = new Set(
  idsOf(POST_AUTHOR_IDENTITY_TYPES),
);

/**
 * Which preference switch governs each type. The eight groups are the eight
 * `push_*` / `email_*` column pairs on `notification_preferences`.
 *
 * `posts` IS NOT `groups` AND IT IS NOT `activity`, and that is the whole
 * reason it exists (OSO-395). `groups` means MEMBERSHIP events — approved,
 * requested, invitation accepted — and `activity` means somebody touched
 * content of YOURS. Hanging "somebody posted in a group you are in" off either
 * of them would have turned a switch a member left on for one meaning into
 * consent for a much louder one, without them touching anything. `posts`
 * defaults OFF for the same reason — which leaves the DAILY DIGEST as the
 * surface a new post or comment reaches most members through, the same
 * arrangement `INSTANT_OPT_IN_TYPES` below makes for `eventCreated`. The
 * digest clusters those comments under their post (OSO-451) and is silenced
 * per group by `digestOverride`, not by this switch.
 *
 * A type with NO entry is always delivered — that is the old
 * `should_send_push?` fallthrough, and it is deliberate rather than an
 * oversight: every type currently HAS an entry, and the fallthrough exists so
 * that a new type is delivered (loudly) rather than dropped (silently) if
 * somebody forgets this table.
 */
export type PreferenceGroup =
  | "activity"
  | "reactions"
  | "mentions"
  | "groups"
  | "events"
  | "moderation"
  | "messages"
  | "posts"
  /** "<name> kom på Theta via dit link" (OSO-454): the spec asks for its own switch. */
  | "invites"
  /**
   * "Nyheder fra Theta" (OSO-2326): opt-in, push and bell on one answer, never
   * mailed. Its own so `activity` does not govern it (D10/D11).
   */
  | "thetaNews"
  /**
   * Reports to Theta's staff: push and bell on one answer, never mailed. Not
   * `moderation`, so silencing Theta's queue does not silence the staff
   * member's own groups.
   */
  | "staffReports";

export const PREFERENCE_GROUP: Partial<
  Record<NotificationTypeName, PreferenceGroup>
> = {
  /**
   * `reactions`, NOT `activity` (drizzle/0065): the product call (2026-09-28)
   * is that a reaction is not worth an email unless the member asks for one,
   * and a reply still is. One switch cannot say both, so reactions got their
   * own pair — email defaulting OFF, push staying on.
   */
  reaction: "reactions",
  reply: "activity",
  coComment: "activity",
  groupMention: "mentions",
  eventMention: "mentions",
  membershipApproved: "groups",
  membershipRequest: "groups",
  inviteAccepted: "groups",
  joinedViaSubGroup: "groups",
  groupChatOptIn: "groups",
  eventCreated: "events",
  eventReminder: "events",
  eventUpdated: "events",
  eventCancelled: "events",
  eventRsvp: "events",
  eventFull: "events",
  eventEditorAdded: "events",
  eventInvitation: "events",
  eventAttendanceRequested: "events",
  eventAttendanceApproved: "events",
  eventAttendanceDeclined: "events",
  eventPost: "events",
  contentFlagged: "moderation",
  // ONE switch for both halves of the queue. Somebody who wants to hear about
  // reports wants to hear about holds; splitting the preference would offer a
  // combination — "tell me about reports but not about the people waiting" —
  // that nobody has ever asked for.
  pendingApproval: "moderation",
  postRejected: "moderation",
  dmReport: "moderation",
  // OSO-1105: a moderation decision about YOU, the same switch as a decision
  // about your post ("Indrapporteringer og afviste opslag").
  membershipSuspended: "moderation",
  membershipSuspensionEnded: "moderation",
  groupReportResolved: "moderation",
  contentRemovedByTheta: "moderation",
  groupContentRemovedByTheta: "moderation",
  contentReportResolved: "moderation",
  directMessage: "messages",
  // ONE category for BOTH new types, account-wide. The posts-versus-comments
  // split is a per-group distinction (see GROUP_OVERRIDE_FIELD) and nobody
  // makes it once, for every group they are in, on a settings page.
  postCreated: "posts",
  groupComment: "posts",
  // `groups` is MEMBERSHIP events — approved, requested, invitation accepted.
  // Being invited is the same kind of fact about the same relationship, and it
  // is the switch somebody who wants fewer group emails would expect to govern
  // it.
  inviteReceived: "groups",
  /**
   * `activity` — "Aktivitet på dine opslag" on the settings page, which is
   * where a member would look for it: this is the platform reporting on a post
   * of THEIRS, the same subject the other types in that category share.
   *
   * NOT A NEW CATEGORY. Another `push_*`/`email_*` column pair would be a
   * switch with one rare type behind it, and a member who wants fewer
   * interruptions about their own posts has already set this one. NOT
   * `moderation` either: that switch is labelled "Indrapporteringer og afviste
   * opslag", and a transcode that failed is neither.
   */
  mediaFailed: "activity",
  inviteeJoined: "invites",
  // OSO-2339: the same people-onto-your-list news as `inviteeJoined`, on its switch.
  contactRequest: "invites",
  contactAccepted: "invites",
  appNotification: "activity",
  thetaMessage: "activity",
  thetaNews: "thetaNews",
  staffReport: "staffReports",
};

/**
 * WHICH PER-GROUP TRI-STATE ANSWERS FOR A TYPE — OSO-395
 *
 * `group_notification_overrides` carries four nullable booleans the group
 * header's bell writes, and they are FINER than `PREFERENCE_GROUP`: two types
 * share the account-wide `posts` category but take separate per-group answers,
 * because "nye opslag" and "al aktivitet" are the two things members actually
 * ask for and the difference between them is per-group by nature.
 *
 * A type with no entry has no tri-state and falls through to the channel
 * overrides and the account-wide switch, exactly as before.
 *
 * `eventsOverride` names ONLY `eventCreated`. The toggle says "nye
 * begivenheder"; a reminder for an event you are attending, or a notice that
 * it was cancelled, is not a new event, and silencing those from a setting
 * labelled that way would be a surprise.
 */
export type GroupOverrideField =
  | "postsOverride"
  | "commentsOverride"
  | "eventsOverride";

export const GROUP_OVERRIDE_FIELD: Partial<
  Record<NotificationTypeName, GroupOverrideField>
> = {
  postCreated: "postsOverride",
  groupComment: "commentsOverride",
  eventCreated: "eventsOverride",
};

const GROUP_OVERRIDE_FIELD_BY_ID: ReadonlyMap<number, GroupOverrideField> =
  new Map(
    (
      Object.entries(GROUP_OVERRIDE_FIELD) as [
        NotificationTypeName,
        GroupOverrideField,
      ][]
    ).map(([name, field]) => [NOTIFICATION_TYPES[name], field]),
  );

export function groupOverrideFieldFor(
  notificationType: number,
): GroupOverrideField | null {
  return GROUP_OVERRIDE_FIELD_BY_ID.get(notificationType) ?? null;
}

/**
 * BOTH CHANNELS ARE OPT-IN FOR THESE, NOT OPT-OUT — OSO-391
 *
 * "Someone creating an event in one of your groups sends an instant email
 * notification? New events should not trigger notifications by default." The
 * product owner has since confirmed that "notifications" meant BOTH instant
 * channels — approved on the premise that the event would still REACH the
 * member, just not interrupt them. See "WHERE IT DOES SHOW UP" below: that
 * premise was not true when this list was first written, and making it true
 * is part of the same change.
 *
 * `eventCreated` is the one event type that is an ANNOUNCEMENT rather than
 * news about something the recipient already engaged with. It goes to every
 * active member of every group the event appears in — nobody asked for it, and
 * on a parent group with sub-groups that is one e-mail AND one push per member
 * per event anybody creates.
 *
 * The other five stay opt-OUT and must: `eventReminder`, `eventUpdated`,
 * `eventCancelled` and `eventFull` only ever reach people who said they are
 * GOING or INTERESTED, and `eventRsvp` goes to the organiser of their own
 * event. Turning the whole `events` preference group off would have silenced
 * "the event you are going to tomorrow was cancelled", which is the one piece
 * of event notification nobody would want to lose.
 *
 * OPT-IN, NOT OFF. A member who has set this group's notification override to
 * `push: true` or `email: true` still gets it — see `shouldSendPush` and
 * `shouldSendEmail`, where an explicit override is read BEFORE this list.
 *
 * THE FIRST OF ITS TWO LIMITS IS GONE; THE SECOND IS NOT.
 *
 *  · PER GROUP BUT NOT PER TYPE — FIXED by OSO-395. `eventsOverride` above is
 *    exactly the per-group, per-type switch this paragraph asked for: the
 *    group header's bell writes "nye begivenheder" for one group without
 *    turning every other notification from it back on. `shouldSendPush` reads
 *    the tri-state before this list, so it is a real opt-in.
 *  · STILL UNREACHABLE FOR SOME RECIPIENTS OF A MULTI-GROUP EVENT.
 *    `eventNotificationContext` pins the notification's group to
 *    `MIN(event_groups.group_id)` while `eventAudienceIds` fans out to the
 *    members of ALL the event's groups — so a member reached through a
 *    different group has no override on the pinned one to set, and may not
 *    even be in it. It is exactly the parent/sub-group shape, and it is not
 *    something a per-type switch can fix.
 *
 * SINCE drizzle/0095 THE BELL LIST SHOWS ONLY WHAT IS PUSHED, so a new
 * event is in the list only for a member who asked for it ("Ved alle nye
 * begivenheder"); everybody else meets it in the daily digest. The paragraph
 * below is the history of how the bell came to carry it at all.
 *
 * WHERE IT DOES SHOW UP — TWO SURFACES, BOTH OF WHICH HAD TO BE MADE REAL
 *
 * Silencing both instant channels is only acceptable because the event still
 * arrives somewhere. It did not, and neither surface was "untouched":
 *
 *  · THE BELL. `notify` always writes the row — nothing here decides that —
 *    but a row is not a surface. `GET /api/v1/notifications` filters on
 *    `BELL_TYPE_IDS` and there is no second source, so while `eventCreated`
 *    sat in `NON_BELL_TYPES` the row was write-only: no push, no e-mail, and
 *    nothing on /notifikationer either. `eventCreated` is in `BELL_TYPES`
 *    now, and it is the only one of the six event types that is — the other
 *    five keep their instant channels and are read on the event itself.
 *  · THE DAILY DIGEST. It does read events out of the database rather than
 *    off this list, but it read only the UPCOMING bucket, bounded to 14 days,
 *    and asked for the `created` bucket with `since = now` — a window from
 *    now to now, always empty, and discarded anyway because the mail had no
 *    section for it. An event three weeks out reached nobody. The digest now
 *    passes the real `since` and renders a "Nye begivenheder" section
 *    (`runDigestForUser` in `./jobs.ts`).
 *
 * NOT THE FEED. `routes/v1/feed.ts` carries posts only; there is no event
 * content in it at all. Do not repeat the claim that a new event is "in the
 * feed" — it is in the bell and in tomorrow's digest, and that is the list.
 *
 * What is gone is the interruption, not the event.
 */
export const INSTANT_OPT_IN_TYPES: readonly NotificationTypeName[] = ["eventCreated"];

export const INSTANT_OPT_IN_TYPE_IDS = new Set(idsOf(INSTANT_OPT_IN_TYPES));

/**
 * "NÅR DET ANGÅR MIG" — the types the group bell's fourth switch names
 * (`aboutMeOverride`, drizzle/0094): somebody answered you, named you, or
 * reacted to something you wrote. A comment on a post you commented on is one
 * of them; a group-wide comment you asked for is not (`groupComment`).
 *
 * `groupMention` includes @alle, which is also what the switch says: being one
 * of everyone named is still being named.
 */
export const ABOUT_ME_TYPES: readonly NotificationTypeName[] = [
  "reply",
  "coComment",
  "reaction",
  "groupMention",
  "eventMention",
];

export const ABOUT_ME_TYPE_IDS = new Set(idsOf(ABOUT_ME_TYPES));

/** Same mapping keyed by code, for a notification read back from the database. */
export const PREFERENCE_GROUP_BY_ID: ReadonlyMap<number, PreferenceGroup> =
  new Map(
    (
      Object.entries(PREFERENCE_GROUP) as [
        NotificationTypeName,
        PreferenceGroup,
      ][]
    ).map(([name, group]) => [NOTIFICATION_TYPES[name], group]),
  );

/**
 * The moderation notices — a report, a hold, a decision on your post (OSO-1051).
 * Opening the post they name does not read them; only opening the notice does,
 * because "dit opslag blev skjult" is not something the post page says.
 */
export const MODERATION_TYPE_IDS: readonly number[] = [...PREFERENCE_GROUP_BY_ID]
  .filter(([, group]) => group === "moderation")
  .map(([id]) => id);

export function preferenceGroupFor(
  notificationType: number,
): PreferenceGroup | null {
  return PREFERENCE_GROUP_BY_ID.get(notificationType) ?? null;
}

/**
 * THE KIND "VIS MIG MINDRE SOM DETTE" MAY SWITCH OFF (OSO-1640), or `null`:
 * never a moderation notice, and never a REQUEST waiting on the recipient
 * (to join a group, to attend an event). Those are a duty to somebody else,
 * filed under `groups`/`events` for the settings page, and one tap on a
 * single row must not stop the next person's request reaching an admin.
 */
const MUTE_CATEGORY_WITHHELD: ReadonlySet<number> = new Set([
  NOTIFICATION_TYPES.membershipRequest,
  NOTIFICATION_TYPES.eventAttendanceRequested,
]);

/**
 * NOR "Nyheder fra Theta" (OSO-2326): its one switch is `/me/theta-news`, with
 * no e-mail column for the menu's three channels to write. Nor a report to
 * Theta's staff, for the same reason: its switch is on `/admin/reports`.
 */
export function muteCategoryFor(
  notificationType: number,
): Exclude<PreferenceGroup, "moderation" | "thetaNews" | "staffReports"> | null {
  const group = preferenceGroupFor(notificationType);
  return group == null || group === "moderation" || group === "thetaNews" || group === "staffReports" || MUTE_CATEGORY_WITHHELD.has(notificationType)
    ? null
    : group;
}
