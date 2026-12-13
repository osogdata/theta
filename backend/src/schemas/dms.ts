import { z } from "zod";
import { bodyBlockFields } from "./body-blocks.ts";
import { entityId, timestamp } from "./common.ts";
import { GroupSummarySchema } from "./groups.ts";
import { AttachmentSchema, ATTACHMENT_KINDS, attachmentAltText, PostCardSchema } from "./posts.ts";
import { AvatarSchema, UserSummarySchema } from "./user.ts";
import { IllegalContentCategorySchema } from "./content-reports.ts";
import { t } from "../lib/i18n.ts";
import conversationMessages from "../messages/conversations.ts";

/**
 * Direct messages on the wire — spec §2.10.
 *
 * `src/schemas/` IS the serializer (§3.1): the Zod compiler strips every key a
 * schema does not name, so nothing below can leak a column the contract never
 * declared. Three fields the old contract had and this one deliberately does
 * not:
 *
 * `messages.seq` IS GONE — §2.14, SQ 3. With it go `post_number`,
 * `highest_post_number`, `last_read_post_number`, `reply_to_post_number` and
 * the `oldest_post_number` / `newest_post_number` paging cursors. Everything
 * that used to be an ordinal is a MESSAGE ID: the read marker, the reply
 * target, the range bounds. An ordinal was never addressable — two clients
 * disagreeing about which post_number a message had is the failure D8 names —
 * and `seq` counted system lines, which is why "Niels forlod samtalen" could
 * read as an unread message.
 *
 * `username` IS GONE — ruling O-21. Every person on this surface is a
 * `UserSummary` built by `userSummary()`, so `name` is never blank and no
 * client needs a fallback.
 *
 * `is_group`, `is_request` AND `is_mine` SURVIVE, as `isGroup` / `isRequest` /
 * `isMine`. They are facts about the row that the client cannot derive without
 * knowing the viewer, and D2 asks for `is`-prefixed booleans, so they stay.
 */

export const CONVERSATION_STATES = ["pending", "accepted", "declined", "left"] as const;

/**
 * WHAT MAY I DO IN THIS CONVERSATION — D11.
 *
 * Produced by `conversationCapabilities()` in
 * src/modules/dms/capabilities.ts, which is the same function the routes
 * enforce with. A `false` here means the route refuses; `test/api-v1-dms.test.ts`
 * asserts that correspondence in both directions, per principal.
 */
export const ConversationCapabilitiesSchema = z
  .object({
    /**
     * TRUE FOR A DECLINED SEAT TOO, and that is a decision rather than an
     * oversight. `acceptIfNotLeft` flips `pending` AND `declined` to
     * `accepted`, so someone who declined a request — or who declined it by
     * blocking the sender — can send a message and thereby un-decline
     * themselves. The route permits it, so the capability says so; the
     * alternative (advertise `false` and then accept the write) is exactly the
     * divergence D11 exists to prevent.
     */
    reply: z.boolean(),
    accept: z.boolean(),
    decline: z.boolean(),
    leave: z.boolean(),
    mute: z.boolean(),
    markRead: z.boolean(),
    /**
     * OSO-520. Any live seat, like `markRead` — `POST /conversations/{id}/
     * unread` is the same kind of idempotent state assertion, and it succeeds
     * on a thread that is already unread and on one nobody else has written a
     * regular message in. Published rather than folded into `markRead` because
     * a client drawing an "ulæst" control from a field named `markRead` is a
     * correspondence nobody can check; these two happen to share a predicate
     * today and are not the same permission.
     */
    markUnread: z.boolean(),
    /**
     * ANY ACCEPTED SEAT, not the creator alone (OSO-1630). Safe because each
     * newcomer is decided by THE ADDER's own prior contact: one without it
     * gets a request from the adder (`addedBy`), so the vouch is never
     * transitive. A GROUP CONVERSATION ONLY: false in a 1:1, which never
     * grows (see `startGroup`). False on a group's own chat, a note to
     * yourself, and once the roster is at `MAX_PARTICIPANTS`, the other ways
     * the route refuses.
     */
    addParticipants: z.boolean(),
    /**
     * May I start a NEW group conversation with the other person in this
     * 1:1 ("Start en gruppe")? An accepted seat in a 1:1 whose other seat is
     * live (not left, not a deleted account). Nothing is added to
     * the 1:1: the client starts a conversation with the other person and
     * whoever is picked through `POST /conversations`, which decides each of
     * them as it always does.
     */
    startGroup: z.boolean(),
    /**
     * OSO-1713. May I show, copy, share, make and revoke this conversation's
     * INVITE LINK (and its QR code)? Whoever may add people, in a GROUP
     * conversation only (`isGroup`, and not a group's own chat): a 1:1 never
     * has a link. False for somebody who may not write to strangers. The
     * `/conversations/{id}/invite-link` routes refuse on the same predicate.
     */
    inviteLink: z.boolean(),
    /**
     * OSO-1713, "Fjern fra samtalen". May I remove somebody else from this
     * conversation? Any ACCEPTED seat of a group conversation that is not a
     * group's own chat; there is no admin role. `DELETE
     * /conversations/{id}/participants/{userId}` refuses on the same
     * predicate.
     */
    removeParticipants: z.boolean(),
    /**
     * May I give this conversation a name, or change the one it has? Group
     * threads (more than two seats) AND any thread that already holds a name,
     * and then ANY live seat rather than the creator alone — a name reaches
     * nobody who is not already in the room, so it carries no request with it.
     *
     * False only on a thread with two seats and NO name: there the label IS
     * the one other person and a name over it would hide who you are talking
     * to. A named group that shrinks to two seats STAYS true, because the two
     * who stayed are still looking at that name and must be able to change or
     * clear it; clearing puts the participant names back and flips this to
     * false. `PATCH /conversations/{id}` refuses on exactly the same
     * predicate.
     */
    rename: z.boolean(),
    report: z.boolean(),
    /**
     * May I start a call here (OSO-1655, experiment `calls`)? My own seat is
     * accepted, this is a DM (not a group's chat, not a note to myself), I
     * have the experiment on, and at least one other accepted person has it
     * on and a device that can ring. False for everyone outside the
     * experiment. The call routes refuse on the same predicate.
     */
    call: z.boolean(),
    /**
     * May I take a seat here? `POST /conversations/{id}/join`. True only on a
     * PREVIEW (`Conversation.preview`): a group's chat read by an active
     * member of the group who has not joined it — and then every other
     * capability is false. False on every seat, which is already in.
     */
    join: z.boolean(),
  })
  .meta({ id: "ConversationCapabilities" });

/**
 * THE CONVERSATION'S RINGING OR ACTIVE CALL (OSO-1655): what the thread's
 * Join pill and banner are drawn from. `participantCount` is the people in
 * the call now; `joined` is whether the viewer is one of them.
 */
export const ActiveCallSchema = z
  .object({
    id: entityId("call"),
    media: z.enum(["audio", "video"]),
    kind: z.enum(["direct", "group"]),
    participantCount: z.number().int(),
    startedBy: entityId("user").nullable(),
    joined: z.boolean(),
  })
  .meta({ id: "ActiveCall" });

/**
 * THE CALL A CALL ITEM SHOWS (OSO-1655, spec §8.1), read live off the call:
 * a group call's item is written when the call starts and shows it ending.
 * `participantCount` is the people in the call now (0 once it has ended);
 * `joined` is whether the viewer is one of them.
 */
export const MessageCallSchema = z
  .object({
    id: entityId("call"),
    kind: z.enum(["direct", "group"]),
    media: z.enum(["audio", "video"]),
    state: z.enum(["ringing", "active", "ended"]),
    endReason: z
      .enum(["completed", "missed", "declined", "busy", "cancelled", "failed", "unanswered"])
      .nullable(),
    createdBy: entityId("user").nullable(),
    participantCount: z.number().int(),
    joined: z.boolean(),
  })
  .meta({ id: "MessageCall" });

/**
 * One seat in the roster. There is no per-seat `state` here, and its absence
 * is the point.
 *
 * The viewer's OWN state is the flat `state` on `Conversation` and on
 * `Participation`. Publishing everybody else's would hand the sender a DECLINE
 * RECEIPT, which is exactly what `POST /conversations/{id}/decline` exists not
 * to send: "a decline receipt is a probe a spammer could use to find live
 * accounts" (routes/dms.ts:879-886). It is worse than that for blocks — a
 * recipient who has blocked the sender is seated `declined` AT CREATION
 * precisely so the 201 says nothing, and a roster carrying that state would
 * undo the whole design in the response to the very request that was blocked.
 *
 * The legacy serializer published bare participants for the same reason.
 */
export const ConversationParticipantSchema = z
  .object({
    user: UserSummarySchema,
    isSelf: z.boolean(),
  })
  .meta({ id: "ConversationParticipant" });

/**
 * A group both the viewer and at least one other participant are in, with how
 * long those others have been there.
 *
 * This is `/theta/conversations/:id/details`, FOLDED IN (§2.14). The legacy
 * split existed because the thread polls at 1 Hz and tenure changes about once
 * a year; in v1 the 1 Hz poll targets `/messages`, so the split was a cadence
 * choice rather than two resources. `sharedGroupsWithTenureForConversations`
 * batches it so the inbox page does not pay per row.
 */
export const TenuredGroupSchema = z
  .object({
    group: GroupSummarySchema,
    members: z.array(
      z.object({ user: UserSummarySchema, joinedAt: timestamp().nullable() }),
    ),
  })
  .meta({ id: "TenuredGroup" });

/** The inbox row's one-line summary of the newest real message. */
export const ConversationLastMessageSchema = z
  .object({
    id: entityId("message"),
    excerpt: z.string(),
    createdAt: timestamp(),
    author: UserSummarySchema.nullable(),
    isMine: z.boolean(),
    /**
     * The kind of its first attachment, or `null` for none (OSO-708). An
     * attachment-only message has an empty `excerpt`; this is what the inbox
     * row shows instead.
     */
    attachmentKind: z.enum(ATTACHMENT_KINDS).nullable(),
    /**
     * `user_left` or `user_rejoined` when the last thing to happen was someone
     * leaving or coming back (2026-10-21), `call_missed` for a missed call
     * (OSO-1655): `excerpt` is empty and the client writes the sentence, as it
     * does for the line in the thread. `null` for a message.
     */
    actionCode: z.enum(["user_left", "user_rejoined", "call_missed"]).nullable(),
  })
  .meta({ id: "ConversationLastMessage" });

/**
 * THE INBOX LINE'S REACTION (drizzle/0214): set while a reaction is the
 * newest thing in the conversation, newer than `lastMessage`, and the line
 * reads "Mette: ❤️ → Eye of Sauron" instead. `null` otherwise. A custom
 * emoji is its shortcode here; the thread's pills carry its image.
 */
export const ConversationLastReactionSchema = z
  .object({
    emoji: z.string(),
    createdAt: timestamp(),
    author: UserSummarySchema,
    isMine: z.boolean(),
    messageId: entityId("message"),
    /** The reacted message, as `lastMessage.excerpt` would give it. */
    excerpt: z.string(),
    attachmentKind: z.enum(ATTACHMENT_KINDS).nullable(),
  })
  .meta({ id: "ConversationLastReaction" });

/**
 * THE VIEWER'S OWN SEAT, at a fixed address (D10b) — the same shape
 * `/membership` and `/rsvp` have.
 *
 * `PATCH /conversations/{id}/participation` answers this, and `Conversation`
 * carries the same facts inline. The overlap is deliberate: the inbox renders
 * the mute flag and the unread count on the row, and a client that had to
 * fetch a sub-resource per row to draw them would be paying D9's price for a
 * region that is not independently paginated.
 *
 * A MUTED CONVERSATION STILL REPORTS ITS TRUE `unreadCount` HERE. Muting
 * excludes it from the header BADGE (`unreadSummary`) and from nothing else;
 * the two numbers answer different questions and must not be unified.
 */
export const ParticipationSchema = z
  .object({
    conversationId: entityId("conversation"),
    /**
     * ALL FOUR STATES, including `left`. Every read 404s a left seat before
     * serialization, but `POST /conversations/{id}/leave` answers 200 with the
     * conversation (§2.10 #93) and by then the viewer's seat IS `left` — the
     * one response whose job is to confirm the act must be able to say so.
     */
    state: z.enum(CONVERSATION_STATES),
    isRequest: z.boolean(),
    muted: z.boolean(),
    /**
     * OSO-1640: when a timed mute ends, and it ends by itself: past it, `muted`
     * reads `false` without anybody writing. `null` when not muted, or muted
     * until turned back on. `muted` is the mute IN FORCE, always. OPTIONAL,
     * so clients built before it still match.
     */
    mutedUntil: timestamp().nullable().optional(),
    /**
     * "Notifikationer om nye opslag" (OSO-1610): whether a post's card in
     * this group chat pushes this member. Off, the card is still unread and
     * still lifts the chat. `null` when there is no such switch here: not a
     * group's chat, the group's bell already tells this member about new posts AND new events,
     * or the member muted the group's notifications.
     */
    postCardPush: z.boolean().nullable(),
    unreadCount: z.number().int().nonnegative(),
    /**
     * SOMETHING HAPPENED HERE THAT WAS NOT A MESSAGE — OSO-549/550.
     *
     * A rename, or a reaction on a message the viewer sent. Neither writes an
     * unread message and neither may: `unreadCount` counts `kind = 'regular'`
     * rows only, so that a system line cannot read as an unread message. This
     * is the SEPARATE signal beside that count — the inbox row draws a marker,
     * and the number goes on meaning "messages I have not read".
     *
     * NOT A NOTIFICATION, deliberately — the reason is written down once, at
     * `signalConversationActivity` (`data/dms.ts`).
     *
     * Cleared by `POST /conversations/{id}/read`, the same call that moves the
     * read marker — there is one act of reading, not two.
     */
    hasUnseenActivity: z.boolean(),
    /** The read marker, as a message id. `null` when nothing has been read. */
    lastReadMessageId: entityId("message").nullable(),
    stateChangedAt: timestamp().nullable(),
    /** Always `null` on a live seat; set only on the `leave` response. */
    leftAt: timestamp().nullable(),
    can: ConversationCapabilitiesSchema,
  })
  .meta({ id: "Participation" });

export const ConversationSchema = z
  .object({
    id: entityId("conversation"),
    /**
     * THE NAME A PARTICIPANT GAVE THIS THREAD, OR `null`.
     *
     * `null` is the normal case and is not a hole to be filled in: the client
     * falls back to the participant list, which is what every conversation has
     * always been labelled with. Only a group thread can be GIVEN one — but a
     * name outlives the group, so a two-seat thread may still hold one it was
     * named under. See `can.rename`.
     *
     * This is the ONE title on this surface a screen may render, and the
     * distinction matters here more than anywhere: the Discourse
     * private-message topic this resource replaced had a title too, and it was
     * a UUID. That one was never displayable; this one is typed by a human and
     * nothing else is served in its place.
     */
    name: z.string().nullable(),
    /**
     * THE CONVERSATION'S FACE, FOR THIS VIEWER — like the title, it depends on
     * who is looking (OSO-949). A 1:1: the other person's avatar. A group:
     * one picture of the first two people the title names, drawn on the
     * server (`/media/group-avatars/…`), which a client shows as is rather
     * than cropping to a circle. A note to yourself: your own. Nobody else
     * left: a `?`.
     * `modules/dms/serialize.ts#conversationAvatar` is the one rule; push
     * notifications use it too.
     */
    avatar: AvatarSchema,
    /**
     * A STORED FACT, not a seat count (OSO-1713): true from the moment a
     * conversation is started with a name or first holds more than two
     * seats, and never false again, however many leave. A group's own chat
     * is one too.
     */
    isGroup: z.boolean(),
    /**
     * A NOTE TO YOURSELF: the viewer is the only seat this conversation has
     * ever had (started with `recipientUserIds` naming only yourself). A
     * client titles it with the viewer's own name and a "(dig)", and `avatar`
     * is the viewer's own. Never a group; `can.addParticipants`, `can.rename`
     * and `can.report` are false.
     */
    isSelfConversation: z.boolean(),
    /**
     * Set when this is a GROUP'S OWN CHAT (OSO-1016): its seats are the active
     * members of the group who joined it (opt-in), and losing the membership
     * takes the seat. `name` and `avatar` are then the group's. A client says
     * "the group's chat" here rather than listing who is in it.
     */
    group: GroupSummarySchema.nullable(),
    createdBy: UserSummarySchema.nullable(),
    /**
     * WHO BROUGHT THE VIEWER IN (OSO-1630): the creator, for a seat made when
     * the conversation was started, or whoever added them later. Any
     * participant may add, and a newcomer's request is decided by the adder's
     * prior contact, so a request is FROM `addedBy`: the name its banner
     * shows and whom its "Rapportér" is about. `null` for the creator's own
     * seat, a group's own chat, and once that account is gone, and then there
     * is nobody to name: never fall back to `createdBy`.
     */
    addedBy: UserSummarySchema.nullable(),
    /** Everyone still seated, INCLUDING the viewer. Ordered by user id. */
    participants: z.array(ConversationParticipantSchema),
    participantCount: z.number().int().nonnegative(),
    /**
     * Everyone who has LEFT, in the same shape. Not a disclosure: every seat
     * here is already named by a "… forlod samtalen" line in the thread. It is
     * what the client titles the conversation with when nobody else is left —
     * without it a 1:1 whose other half walked out had no title at all.
     */
    formerParticipants: z.array(ConversationParticipantSchema),
    /**
     * How many of those who left were accounts since DELETED: such a seat
     * keeps no name or face, so it is counted rather than listed. A 1:1 whose
     * other half deleted their account has no other participant at all and a
     * `1` here — a client calls that person "Slettet bruger", who has left.
     */
    deletedParticipantCount: z.number().int().nonnegative(),
    lastMessageAt: timestamp(),
    lastMessage: ConversationLastMessageSchema.nullable(),
    /** Optional so clients and fixtures built before it still match. */
    lastReaction: ConversationLastReactionSchema.nullable().optional(),
    sharedGroups: z.array(TenuredGroupSchema),
    /**
     * WHO THE STRANGER IS (OSO-1341). Set only on the viewer's own pending
     * 1:1 REQUEST from somebody they share no group with — the case
     * `sharedGroups` is empty and says nothing — and `null` everywhere else,
     * so a client draws today's shared-group chips whenever this is `null`.
     */
    senderContext: z
      .object({
        /** The sender has verified their identity with MitID. */
        mitIdVerified: z.boolean(),
        /** The sender holds "Verificeret af Theta" (OSO-1577). Either counts as verified. */
        thetaVerified: z.boolean(),
        /** When the sender's account was created. */
        memberSince: timestamp(),
        /**
         * The most recent event the two have in common, among those the viewer
         * may open: `organizer` — the sender organizes an event the viewer
         * answered or asked to join; `requester` — the sender answered or
         * asked to join an event the viewer organizes. `null` for none.
         */
        event: z
          .object({
            id: entityId("event"),
            title: z.string(),
            relation: z.enum(["organizer", "requester"]),
          })
          .nullable(),
      })
      .meta({ id: "ConversationSenderContext" })
      .nullable(),

    /* The viewer's own seat, flat: see `ParticipationSchema`. */
    state: z.enum(CONVERSATION_STATES),
    isRequest: z.boolean(),
    muted: z.boolean(),
    /**
     * OSO-1640: when a timed mute ends, and it ends by itself: past it, `muted`
     * reads `false` without anybody writing. `null` when not muted, or muted
     * until turned back on. `muted` is the mute IN FORCE, always. OPTIONAL,
     * so clients built before it still match.
     */
    mutedUntil: timestamp().nullable().optional(),
    /**
     * "Notifikationer om nye opslag" (OSO-1610): whether a post's card in
     * this group chat pushes this member. Off, the card is still unread and
     * still lifts the chat. `null` when there is no such switch here: not a
     * group's chat, the group's bell already tells this member about new posts AND new events,
     * or the member muted the group's notifications.
     */
    postCardPush: z.boolean().nullable(),
    unreadCount: z.number().int().nonnegative(),
    /** See `ParticipationSchema` — the signal beside the count, not part of it. */
    hasUnseenActivity: z.boolean(),
    lastReadMessageId: entityId("message").nullable(),
    /**
     * The ringing or active call here (OSO-1655), or `null`: none, or the
     * viewer does not have the `calls` experiment. The inbox poll moves when
     * it starts, when somebody joins or leaves, and when it ends.
     */
    activeCall: ActiveCallSchema.nullable(),
    /**
     * A PREVIEW: the viewer has NO SEAT and reads this group's chat as an
     * active member of the group. Read-only — `can.join` is the one capability,
     * it is not in the inbox, and nothing here notifies or counts as unread.
     * The seat fields above are then fixed: `state: "left"`, `isRequest` and
     * `muted` false, `postCardPush` null, `unreadCount` 0 — so a client from
     * before this field draws it as a conversation it cannot write in. False
     * on every seat.
     */
    preview: z.boolean(),

    can: ConversationCapabilitiesSchema,
  })
  .meta({ id: "Conversation" });

/**
 * A MESSAGE THAT CONTAINS THE SEARCHED WORDS (OSO-815): where it is, who wrote
 * it, and a cut of its text around the match. The excerpt is made for this
 * answer and stored nowhere.
 */
export const MessageSearchHitSchema = z
  .object({
    messageId: entityId("message"),
    /** The conversation as the inbox row draws it. */
    conversation: ConversationSchema,
    createdAt: timestamp(),
    author: UserSummarySchema.nullable(),
    /** A name from an imported chat history, when `author` is null. */
    importedAuthorName: z.string().nullable(),
    isMine: z.boolean(),
    /** Plain text around the match, with "…" where it was cut. */
    excerpt: z.string(),
    /** Where the match sits in `excerpt`, in UTF-16 code units. */
    matchStart: z.number().int().nonnegative(),
    matchLength: z.number().int().nonnegative(),
  })
  .meta({ id: "MessageSearchHit" });

/**
 * A DM reaction pill.
 *
 * NOT `ReactionSummary` from schemas/posts.ts, and the difference is not
 * cosmetic: a post reaction is ONE per user, so that schema carries
 * `mine: string | null` — the single emoji the viewer chose. A DM reaction is
 * N per user (`message_reactions_unique` is on `(message, user, emoji)`), so
 * "mine" is a property of each pill and there is no singleton to report.
 */
export const MessageReactionSchema = z
  .object({
    emoji: z.string(),
    count: z.number().int().positive(),
    mine: z.boolean(),
    /** The custom shortcode's image, snapshotted at reaction time. */
    url: z.string().nullable(),
  })
  .meta({ id: "MessageReaction" });

export const MessageCapabilitiesSchema = z
  .object({
    /** False on a system line and on a deleted message — both are 404s. */
    react: z.boolean(),
    /** May this message be quoted as `replyToMessageId`? */
    quote: z.boolean(),
    /**
     * THE SENDER'S OWN, AND NOBODY ELSE'S (OSO-564).
     *
     * `DELETE /messages/{id}` is the way out of a message that was sent wrong
     * — and the only way out at all of one a failed transcode is holding back,
     * which is never delivered and which the `media_failed` notification
     * otherwise points at as a dead end. There is no moderator arm the way
     * there is on a post: a conversation has no moderators, and the platform's
     * own staff are not participants in it.
     */
    delete: z.boolean(),
    /**
     * MAY I REWRITE THE WORDS — OSO-607, and NARROWER THAN `delete`.
     *
     * The sender's own live message, like `delete`, and one condition more:
     * it has to have been DELIVERED. A message still held back by a transcode
     * is in nobody's thread but its author's, and editing its text does not
     * release it — so `delete` stays the whole recovery story for that state
     * (OSO-490 §4/OSO-564) and this says false there rather than offering an
     * edit that would not help.
     *
     * The text is all this covers. `attachments` are not editable: the file on
     * a message is what was sent, and swapping it out afterwards is a
     * different feature with its own upload-scope question.
     */
    edit: z.boolean(),
  })
  .meta({ id: "MessageCapabilities" });

/** The preview of a quoted message, resolved LIVE against current visibility. */
export const MessageQuoteSchema = z
  .object({
    id: entityId("message"),
    author: UserSummarySchema.nullable(),
    /** With no `author`: the Messenger name the quoted message was imported under (OSO-1016). */
    importedAuthorName: z.string().nullable(),
    excerpt: z.string(),
    /** What the quoted message carries first, for a quote with no words: the preview names its kind. */
    attachmentKind: z.enum(["image", "video", "audio", "file"]).nullable(),
  })
  .meta({ id: "MessageQuote" });

export const MessageSchema = z
  .object({
    id: entityId("message"),
    conversationId: entityId("conversation"),
    /**
     * `system` is a rendered line ("… forlod samtalen"); it was `post_type` 3.
     *
     * `post_card` (OSO-1610) is a post or event shown in its group's chat. It
     * is served ONLY to a client that asked with `?kinds=post_card`: `post`
     * is then the post, live, as the feed serves it, and everything of the
     * message's own is empty (`author` null, no body, no reactions, every
     * `can` false). A client that did not ask gets the same row as a
     * `regular` message whose body is a line of text and the post's link.
     */
    kind: z.enum(["regular", "system", "post_card"]),
    /** The post a `post_card` shows; `null` on every other kind. */
    post: PostCardSchema.nullable(),
    /** Only on a system line: which sentence to render. */
    actionCode: z.string().nullable(),
    /**
     * ON A CALL ITEM (OSO-1655): the call, live. `actionCode` is
     * `call_ended`, `call_missed`, `call_declined` (a 1:1 call, written when
     * it ends) or `call_group` (written when a group call starts). `null` on
     * every other line, and on a call item whose call the viewer may no
     * longer see: the client then draws its generic system line.
     */
    call: MessageCallSchema.nullable(),
    /**
     * THE SENTENCE'S ONE VARIABLE, beyond the subject's name — the new title
     * on `renamed_conversation`, and `null` on every other code.
     *
     * It is frozen on the row rather than resolved when the line is rendered,
     * and that is the whole reason the column exists: a system line records
     * what happened, so reading the title off the conversation would make a
     * second rename silently rewrite the first line as well.
     *
     * `null` ON `renamed_conversation` IS MEANINGFUL: it is the clear (§1.7
     * puts the participant-list fallback back), which the client renders as
     * "<navn> fjernede samtalens navn".
     */
    actionText: z.string().nullable(),
    /**
     * On a SYSTEM line this is the SUBJECT of the action, not the actor —
     * quirk Q20. "<name> blev tilføjet til samtalen" names the newcomer, and
     * the row's author_id is the newcomer's.
     */
    author: UserSummarySchema.nullable(),
    /**
     * WHO PUT A `post_card` IN THE CHAT BY HAND (OSO-1634, "Del i
     * gruppechatten"): the card then says "Peter delte et opslag" rather than
     * "Nyt opslag i gruppen", because the post may be old. `null` on a card
     * the group's switch wrote, on one the post's anonymous author shared
     * (naming them would name the author), and on every other kind.
     */
    sharedBy: UserSummarySchema.nullable(),
    /**
     * THE NAME AN IMPORTED MESSAGE WAS WRITTEN UNDER on Messenger (OSO-1016),
     * and `null` on everything written on Theta. A client renders it as
     * "<name> · fra Messenger" when `author` is `null` — somebody who is not on
     * Theta, or has not claimed the name yet. Once claimed, `author` is the
     * person and this stays as the record of where the message came from.
     */
    importedAuthorName: z.string().nullable(),
    bodyHtml: z.string().nullable(),
    /** OSO-777 — the body as blocks; `null` wherever `bodyHtml` is, and on a row not yet backfilled. */
    ...bodyBlockFields,
    /**
     * THE SOURCE, PRESENT IFF `can.edit` — OSO-607, and the same rule and the
     * same reason `Post` carries it (schemas/posts.ts): an editor's only reason
     * for a second request is to fetch the source of a message it is already
     * showing, and there is no `GET /messages/{id}` for it to ask. `null` — not
     * absent — for everybody else, because §1.2 says an absent optional is
     * `null` and never a missing key.
     */
    bodyMarkdown: z.string().nullable(),
    createdAt: timestamp(),
    /**
     * WHEN IT WAS DELIVERED — OSO-490 §4, the same field a post carries.
     *
     * `null` while a video on it is still encoding, and only its SENDER can
     * read such a row: it is not in the recipient's thread, not their last
     * inbox line and not in their unread count until this is set. The sender's
     * own bubble renders muted off it.
     */
    publishedAt: timestamp().nullable(),
    updatedAt: timestamp(),
    editedAt: timestamp().nullable(),
    /**
     * THE RAW COLUMN, which SURVIVES the target being deleted — the client
     * renders "besked ikke tilgængelig" from it. `replyTo` is the live
     * preview and goes `null` the moment the target stops resolving. Two
     * fields because they answer two questions; the legacy pair was
     * `reply_to_post_number` + `reply_to`, and this is the id-keyed form.
     */
    replyToMessageId: entityId("message").nullable(),
    replyTo: MessageQuoteSchema.nullable(),
    reactions: z.array(MessageReactionSchema),
    attachments: z.array(AttachmentSchema),
    isMine: z.boolean(),
    can: MessageCapabilitiesSchema,
  })
  .meta({ id: "Message" });

/** What `PUT` / `DELETE /messages/{id}/reactions/{emoji}` answers with. */
export const MessageReactionsSchema = z
  .object({
    messageId: entityId("message"),
    reactions: z.array(MessageReactionSchema),
  })
  .meta({ id: "MessageReactions" });

/* The writes. */

export const MAX_CONVERSATION_NAME_LENGTH = 80;

/**
 * The longest message, in characters (OSO-2331): every one is rendered and
 * sealed when it is sent. A fifth of a post's `MAX_POST_BODY`, and still far
 * beyond any message written by hand.
 */
export const MAX_MESSAGE_BODY = 20_000;
const messageBody = () =>
  z.string().max(MAX_MESSAGE_BODY, { error: () => t(conversationMessages).bodyTooLong(MAX_MESSAGE_BODY) });

export const CreateConversationBodySchema = z
  .strictObject({
    /**
     * IDS, NOT USERNAMES (D8, ruling O-21). The picker already holds the id;
     * resolving a handle server-side was the step that let an admin message an
     * unrelated same-named account (OSO-357).
     */
    recipientUserIds: z.array(entityId("user")),
    /**
     * The first message. May be left out with `startAsGroup`, and with `name`
     * and nobody else (both below); then nothing is written and nobody is
     * pushed.
     */
    bodyMarkdown: messageBody().optional(),
    /**
     * OSO-1713: START A GROUP CONVERSATION, called this. It is a group from
     * the start (`isGroup`), whoever is in it, and it is the one shape that
     * may have NO recipients and NO first message: a chat made for its invite
     * link to fill. Trimmed; blank is as if it were left out.
     */
    name: z.string().max(MAX_CONVERSATION_NAME_LENGTH).optional(),
    /**
     * OSO-1713: START A GROUP CONVERSATION, whoever is in it and whether or
     * not it has a name. `isGroup` from the start, so its invite link works
     * right away; `recipientUserIds` may be empty (a chat made for its link
     * to fill), `name` and `bodyMarkdown` are both optional. Recipients are
     * seated by the usual rule (accepted with prior contact, else a request);
     * WITHOUT a first message a recipient who would get a request is a `403`.
     * With ONE recipient it is a new group next to the pair's 1:1, never that
     * 1:1: "Del et link" from a 1:1 starts one, and the 1:1's history stays
     * the pair's. Absent or false: the rules above, unchanged.
     */
    startAsGroup: z.boolean().optional(),
  })
  .meta({ id: "CreateConversation" });

export const CreateMessageBodySchema = z
  .strictObject({
    bodyMarkdown: messageBody(),
    /**
     * AN UNRESOLVABLE TARGET IS DROPPED, NOT REJECTED. The message is still a
     * message, and the client already renders a missing parent from
     * `replyToMessageId` alone. Carried over from routes/dms.ts:621-624.
     */
    replyToMessageId: entityId("message").nullish(),
    /**
     * NEW IN v1. The legacy body accepts only `{raw, reply_to_post_number}`
     * and nothing in the service has ever written `message_attachments` — the
     * rows exist because the ETL loaded them. Each upload must be owned by the
     * sender AND scoped `{"type":"conversation","id":N}` for THIS conversation
     * (§1.11), or the request is `422 attachmentNotOwned`.
     */
    attachments: z
      .array(
        /**
         * STRICT, LIKE EVERY OTHER BODY IN THE DOMAIN (§1.4). A plain
         * `z.object` STRIPS an unknown key, so a typo'd `kidn: "image"` would
         * be accepted and the attachment would silently fall back to
         * `inferKind(contentType)` — while the same typo at the TOP level of
         * this body is refused.
         */
        z.strictObject({
          uploadId: entityId("upload"),
          /**
           * ACCEPTED AND NOT READ. The kind is derived from the `uploads`
           * row (`attachmentKindFor`), because the record of what a file is
           * outranks a claim about it — and a wrong claim used to make the
           * file vanish from the render rather than fail (OSO-437). It stays
           * on the wire only so a client that still sends it is not answered
           * `400 unknownParameter`.
           */
          kind: z
            .enum(ATTACHMENT_KINDS)
            .optional()
            .describe(
              "Ignored. The server derives the kind from the upload record.",
            ),
          altText: attachmentAltText(),
        }),
      )
      .optional(),
  })
  .meta({ id: "CreateMessage" });

/**
 * WHAT AN EDIT MAY CHANGE — OSO-607. The words, and nothing else.
 *
 * `bodyMarkdown` is required rather than optional: there is exactly one field,
 * so an "absent means leave it" rule (§1.7, which `UpdatePost` needs because it
 * has five) would make the empty body the only thing this route could express.
 *
 * NO `attachments` and NO `replyToMessageId`. Neither is a rewrite of what was
 * said: the first is the file that was actually sent, and the second is the
 * message this one was an answer to, which does not stop being true because
 * the wording changed.
 */
export const UpdateMessageBodySchema = z
  .strictObject({
    bodyMarkdown: messageBody(),
  })
  .meta({ id: "UpdateMessage" });

export const MarkReadBodySchema = z
  .strictObject({
    /**
     * Absent means "everything". The marker only ever moves FORWARD and never
     * past a message that exists, so naming a deleted or unknown id resolves
     * to the newest real message at or before it rather than failing.
     */
    throughMessageId: entityId("message").nullish(),
  })
  .meta({ id: "MarkRead" });

/**
 * `POST /conversations/{id}/unread` (OSO-1135). Absent or empty means the
 * conversation-level answer OSO-520 gave: the newest message somebody else
 * wrote. `fromMessageId` is "unread from here": that message and everything
 * after it. It must be one `unreadRows` would count, in this conversation:
 * delivered, live, a message or a leave/rejoin line, and not the viewer's own,
 * because those are never unread for them.
 */
export const MarkUnreadBodySchema = z
  .strictObject({ fromMessageId: entityId("message").nullish() })
  .meta({ id: "MarkUnread" });

export const ReadStateSchema = z
  .object({ unreadCount: z.number().int().nonnegative() })
  .meta({ id: "ReadState" });

/** OSO-1640: the longest timed mute; the menu offers 1, 8 and 24 hours. */
export const MAX_MUTE_HOURS = 24 * 7;

export const UpdateParticipationBodySchema = z
  .strictObject({
    /**
     * A REAL BOOLEAN. The legacy route coerced `"true"`/`"1"`/`"on"` because a
     * form post was a legal way to reach it; a v1 body is JSON and strict, so
     * `"false"` is a 400 rather than silently `true`.
     */
    muted: z.boolean().optional(),
    /**
     * OSO-1640: with `muted: true`, when the mute ends by itself — in the
     * future and at most `MAX_MUTE_HOURS` ahead. Absent with `muted: true` is
     * "until I turn it back on" (what apps before it send), and any `muted`
     * write replaces the previous end.
     */
    mutedUntil: timestamp().optional(),
    /** OSO-1610, a group's chat only: see `Participation.postCardPush`. */
    postCardPush: z.boolean().optional(),
  })
  .refine((body) => body.muted !== undefined || body.postCardPush !== undefined, {
    message: "Send `muted`, `postCardPush` or both.",
  })
  .refine((body) => body.mutedUntil === undefined || body.muted === true, {
    message: "`mutedUntil` goes with `muted: true`.",
    path: ["mutedUntil"],
  })
  .meta({ id: "UpdateParticipation" });

export const AddParticipantsBodySchema = z
  .strictObject({ userIds: z.array(entityId("user")).min(1) })
  .meta({ id: "AddParticipants" });

/** The bound the column's CHECK constraint repeats. A header label, not a title. */
export const UpdateConversationBodySchema = z
  .strictObject({
    /**
     * `null` CLEARS IT and returns the thread to its participant names, which
     * is §1.7's rule for a nullable field and the only "remove the name" verb
     * there is — there is no DELETE for a field.
     *
     * The route TRIMS, and a value that trims to empty is stored as `null`
     * rather than as `""`: "unnamed" has exactly one representation, in the
     * schema and in the column, so the client's `name ?? participants` fallback
     * cannot be defeated by a row holding whitespace.
     */
    name: z.string().max(MAX_CONVERSATION_NAME_LENGTH).nullable(),
  })
  .meta({ id: "UpdateConversation" });

/* Reporting. */

export const ReportTargetsCapabilitiesSchema = z
  .object({
    /**
     * False when the case is already filed, or the person wrote nothing in a
     * thread you opened. No longer false for an empty `groups`: that report
     * goes to Theta's staff (`toStaff`, OSO-1341).
     */
    report: z.boolean(),
    /**
     * OSO-1594: the same for a report of illegal content (`category`), which
     * is a report of its own: false once that one is filed, or when the
     * person wrote nothing in a thread you opened.
     */
    reportIllegal: z.boolean(),
  })
  .meta({ id: "ReportTargetsCapabilities" });

export const ReportTargetsSchema = z
  .object({
    user: UserSummarySchema,
    /**
     * The shared groups this report may be routed to. Empty when you share no
     * group with the person, and then `toStaff` is true.
     */
    groups: z.array(GroupSummarySchema),
    /**
     * You share no group with the person, so the report goes to Theta's staff
     * (the site /admin queue) instead of a group's admins: file it without a
     * `groupId` (OSO-1341). Before OSO-1341 an empty `groups` meant the report
     * could not be filed at all (§2.10 #96).
     */
    toStaff: z.boolean(),
    /** A report WITHOUT a category is filed: to a shared group's admins, or as spam to Theta. */
    alreadyReported: z.boolean(),
    /** A report of illegal content is filed (OSO-1594). The other may still be. */
    alreadyReportedIllegal: z.boolean(),
    can: ReportTargetsCapabilitiesSchema,
  })
  .meta({ id: "ReportTargets" });

export const CreateReportBodySchema = z
  .strictObject({
    userId: entityId("user"),
    /**
     * RE-VALIDATED as shared, server side, every time. Never trusted. Absent
     * or null sends the report to Theta's staff, which is accepted only when
     * you share no group with the person (`ReportTargets.toStaff`, OSO-1341).
     */
    groupId: entityId("group").nullish(),
    reason: z.string().nullish(),
    /**
     * "Ulovligt indhold" (OSO-1594): the report goes to Theta's staff and
     * never to a group's admins, whatever groups you share, so it is sent
     * WITHOUT a `groupId` (with one it is 422). `other` needs a `reason`.
     * Absent or null is the report as it was before: a shared group's admins,
     * or Theta when there is no shared group. The web and the app now always
     * send one in that last case (OSO-1615); it stays accepted without, for
     * the app builds already installed.
     */
    category: IllegalContentCategorySchema.nullish(),
    /**
     * Also block the reported person. The block itself is written by the USERS
     * domain (`usersRepo.putBlock`), which is the single writer of `dm_blocks`
     * — ruling R3.
     */
    block: z.boolean().optional(),
  })
  .meta({ id: "CreateDmReport" });

export const ReportResultSchema = z
  .object({ blocked: z.boolean(), declined: z.boolean() })
  .meta({ id: "DmReportResult" });

/**
 * `GET /conversations/with` — the viewer's conversation with exactly these
 * people: the one they are in, and the one they left.
 */
export const ConversationsWithSchema = z
  .object({
    conversationId: entityId("conversation").nullable(),
    leftConversationId: entityId("conversation").nullable(),
  })
  .meta({ id: "ConversationsWith" });

export const DmReportCapabilitiesSchema = z
  .object({ resolve: z.boolean() })
  .meta({ id: "DmReportCapabilities" });

export const DmReportSchema = z
  .object({
    id: entityId("dmReport"),
    status: z.enum(["pending", "handled", "dismissed"]),
    createdAt: timestamp(),
    reason: z.string().nullable(),
    /** Each is `null` once that account is deleted: the report stays (OSO-1614). */
    reportedUser: UserSummarySchema.nullable(),
    reportedBy: UserSummarySchema.nullable(),
    /**
     * THE FROZEN SNAPSHOT, AND THE ONLY CONVERSATION CONTENT THIS RESOURCE
     * CARRIES (§2.10 #104, quirk D7/Q11). Taken at report time, the reported
     * user's own messages only, at most ten, each truncated to 1000 characters.
     *
     * DELIBERATELY ABSENT AND NEVER TO BE ADDED: the conversation id, message
     * ids, HTML, the reporter's own messages, any other participant, or any
     * link into the thread. The handler never touches `messages`, so the
     * guarantee is structural rather than a policy a later refactor widens.
     */
    messages: z.array(
      z.object({
        createdAt: timestamp(),
        text: z.string(),
        /**
         * The message's pictures' descriptions, frozen with its text
         * (OSO-1339): what the sender said each picture shows, so a moderator
         * reads them as they read the words. The pictures themselves are not
         * in the snapshot, as before. `[]` for none, and for every report
         * filed before descriptions existed.
         */
        pictureDescriptions: z.array(z.string()),
      }),
    ),
    messageCount: z.number().int().nonnegative(),
    handledBy: UserSummarySchema.nullable(),
    handledAt: timestamp().nullable(),
    note: z.string().nullable(),
    can: DmReportCapabilitiesSchema,
  })
  .meta({ id: "DmReport" });

/**
 * A report in Theta's staff queue (site /admin, OSO-1341): the group queue's
 * report, plus the state of the staff's switch on the reported person.
 */
export const AdminDmReportSchema = DmReportSchema.extend({
  /** "Må ikke skrive til fremmede" is on for the reported person. */
  reportedUserStrangersRevoked: z.boolean(),
  /** What kind, when it was reported as illegal content (OSO-1594); else null. */
  category: IllegalContentCategorySchema.nullable(),
}).meta({ id: "AdminDmReport" });

export const ResolveDmReportBodySchema = z
  .strictObject({
    /**
     * `pending` IS NOT AN ACCEPTED VALUE (§2.10 #105). There is deliberately
     * no way back and no destructive verb: a group admin cannot hide or delete
     * a private message, because that would erase the victim's own copy of the
     * evidence.
     */
    status: z.enum(["handled", "dismissed"]),
    note: z.string().max(500).nullish(),
  })
  .meta({ id: "ResolveDmReport" });

export type Conversation = z.infer<typeof ConversationSchema>;
export type Participation = z.infer<typeof ParticipationSchema>;
export type Message = z.infer<typeof MessageSchema>;
export type MessageReaction = z.infer<typeof MessageReactionSchema>;
export type DmReport = z.infer<typeof DmReportSchema>;
export type AdminDmReport = z.infer<typeof AdminDmReportSchema>;
export type ConversationCapabilities = z.infer<typeof ConversationCapabilitiesSchema>;
