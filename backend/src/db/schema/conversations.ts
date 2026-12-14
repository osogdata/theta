import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgSequence,
  pgTable,
  primaryKey,
  smallint,
  text,
  uniqueIndex,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import type { Block } from "../../lib/body-blocks.ts";
import { createdAtOnly, fk, pk, publicPk, timeOrderedPk, timestamps, ts } from "./_shared.ts";
import {
  attachmentKind,
  conversationState,
  dmReportStatus,
  messageKind,
} from "./enums.ts";
import { calls } from "./calls.ts";
import { groups } from "./groups.ts";
import { posts } from "./posts.ts";
import { uploads } from "./uploads.ts";
import { messengerImports } from "./messenger-import.ts";
import type { ILLEGAL_CONTENT_CATEGORIES } from "./moderation.ts";
import { users } from "./users.ts";

/**
 * A direct-message thread, one-to-one or group.
 *
 * The old system used Discourse private-message topics, which meant every
 * conversation carried a UUID title nothing could ever display, its unread
 * state lived in core's `topic_users`, and its participant list in
 * `topic_allowed_users` — none of which had a free column, which is why the
 * accept/decline decision needed a table of its own.
 */
/**
 * The last two digits of a `timeOrderedPk`: a sequence that cycles 0..99, so
 * two messages in one millisecond still come out in the order they were
 * written and two concurrent ones cannot collide (drizzle/0076).
 */
export const messagesIdTick = pgSequence("messages_id_tick", {
  startWith: 0,
  minValue: 0,
  maxValue: 99,
  cycle: true,
});

export const conversations = pgTable(
  "conversations",
  {
    id: publicPk("conversations"),
    createdById: fk().references(() => users.id, { onDelete: "set null" }),
    /**
     * AN OPTIONAL, HUMAN NAME FOR A GROUP THREAD — and the ONLY title anything
     * in this schema has ever had that a screen may render.
     *
     * The Discourse private-message topic this table replaced carried a title
     * too, but it was a generated UUID: unreadable, never shown, and the
     * reason next-app renders a conversation as its participant list instead.
     * This column is the opposite of that one. It is NULL by default — the
     * participant names stay the fallback and no naming step is imposed on
     * anyone — and when it is set it was typed by a participant.
     *
     * NULL rather than '' for "unnamed": the check constraint forbids a blank
     * string outright, so there is exactly one representation of the empty
     * case and `name ?? participantNames(...)` cannot be defeated by a row
     * holding whitespace.
     */
    name: text(),
    /** Denormalised so the inbox can order without touching `messages`. */
    lastMessageAt: ts()
      .notNull()
      .default(sql`now()`),
    /** Per-conversation message counter; `messages.seq` is drawn from it. */
    messageCount: integer().notNull().default(0),
    /**
     * THE GROUP WHOSE OWN CHAT THIS IS (OSO-1016), or NULL for an ordinary DM.
     * Its seats are the members who joined it (opt-in since drizzle/0193:
     * `POST /conversations/{id}/join` and `/leave`), plus the group's bot; a
     * trigger on `memberships` (drizzle/0097) takes the seat when a
     * membership ends. The participant routes never add anyone to it.
     */
    groupId: fk().references(() => groups.id, { onDelete: "cascade" }),
    /**
     * A GROUP CONVERSATION, AS A STORED FACT (OSO-1713, drizzle/0179), not a
     * seat count: true from the start for one made with a name and nobody in
     * it yet, and from the moment a DM first holds more than two seats (the
     * trigger `conversation_participants_is_group_trg`, so no writer can
     * forget). Never unset: a group does not turn into a 1:1 or a note to
     * yourself when people leave or the name is cleared. About DMs only; a
     * group's own chat (`group_id`) is a group conversation by being one.
     */
    isGroup: boolean().notNull().default(false),
    /**
     * The conversation's data key, WRAPPED by OpenBao transit key `theta-dm`
     * (DM_LOCAL_KEK on stage/dev) — drizzle/0092. Read and written only by
     * src/data/dm-keys.ts. NULL: no key yet, or crypto-shredded.
     */
    dekWrapped: text(),
    /**
     * THE NEWEST REACTION HERE, for the inbox line (drizzle/0214): "Mette: ❤️
     * → Eye of Sauron" while it is newer than the last message. Written by
     * the reaction route, cleared by its withdrawal (so `updated_at` moves for
     * the inbox fingerprint); NULL by a cascade otherwise.
     */
    lastReactionId: fk().references((): AnyPgColumn => messageReactions.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [
    index("conversations_last_message_at_idx").on(t.lastMessageAt.desc()),
    index("conversations_last_reaction_id_idx")
      .on(t.lastReactionId)
      .where(sql`${t.lastReactionId} IS NOT NULL`),
    uniqueIndex("conversations_group_id_key")
      .on(t.groupId)
      .where(sql`${t.groupId} IS NOT NULL`),
    /**
     * Sealed or absent (drizzle/0096). The route trims, folds blank to NULL
     * and caps at 80 before sealing; the database can no longer see the
     * words to check them (until 0096 it did, for plaintext names).
     */
    check("conversations_name_shape", sql`${t.name} IS NULL OR ${t.name} LIKE 'dm1.%'`),
  ],
);

/**
 * One person's seat in a conversation.
 *
 * `state` IS THE HEADLINE CHANGE. The old system stored only accepted/declined
 * (`theta_dm_decisions`) and derived "pending" in SQL on every inbox render —
 * "has this pair ever exchanged a message before" — while "left" was inferred
 * from the presence of a core system post. Three of the four states were
 * recomputed per request and none of them could be indexed, so the inbox could
 * not answer "show me my requests" without a correlated subquery. All four are
 * a real, indexed column here.
 *
 * A participant row is ALSO the authority for seeing anything in the
 * conversation — see src/db/visibility.ts and the RLS policy on `messages`.
 */
export const conversationParticipants = pgTable(
  "conversation_participants",
  {
    id: pk(),
    conversationId: bigint({ mode: "number" })
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    /**
     * NULL: A DELETED ACCOUNT'S SEAT IN A 1:1 (drizzle/0108) — kept, nameless
     * and `left`, so the person still here talks to "Slettet bruger", who has
     * left, rather than to themselves. Any other seat of a deleted account
     * cascades away with it.
     */
    userId: bigint({ mode: "number" }).references(() => users.id, { onDelete: "cascade" }),

    state: conversationState().notNull().default("pending"),
    stateChangedAt: ts(),
    /**
     * THIS SEAT HAS BEEN ACCEPTED AT SOME POINT IN THIS SEATING (drizzle/0213).
     * Set by a trigger whenever `state` becomes `accepted`, never unset by a
     * decline or a block, cleared when somebody is seated again. It is what
     * prior contact reads (`usersWithPriorContact`): a 1:1 the person once
     * said yes to stays contact when they later decline or block, so neither
     * is ever told to the sender.
     */
    everAccepted: boolean().notNull().default(false),

    lastReadMessageId: fk().references((): AnyPgColumn => messages.id, {
      onDelete: "set null",
    }),
    muted: boolean().notNull().default(false),
    /**
     * A TIMED MUTE ENDS HERE (OSO-1640, drizzle/0164); NULL is "until I turn
     * it back on". Read, never swept: the mute is in force while `muted AND
     * (muted_until IS NULL OR muted_until > now())`, so an expiry needs no
     * job and says nothing. See `mutedNow` in src/db/seat-mute.ts.
     */
    mutedUntil: ts(),
    /**
     * "Notifikationer om nye opslag" in a group chat's own menu (OSO-1610,
     * drizzle/0156): off, a post's card is still unread here and still lifts
     * the chat, and sends no push.
     */
    postCardPush: boolean().notNull().default(true),

    /**
     * SOMETHING HAPPENED IN THIS CONVERSATION THAT WAS NOT A MESSAGE, and this
     * seat has not looked since — OSO-549/550. See drizzle/0037.
     *
     * A rename and a reaction are both invisible to `unread_count`, which
     * counts `kind = 'regular'` rows only and must keep doing so ("Niels
     * forlod samtalen" is not an unread message). This is the separate signal
     * beside that count, not a second unread counter: raised by
     * `signalConversationActivity`, lowered by `markReadThrough` — the same
     * call that moves `last_read_message_id`, so reading a thread clears both.
     */
    hasUnseenActivity: boolean().notNull().default(false),

    /**
     * WHO BROUGHT THIS SEAT IN (OSO-1630, drizzle/0160): the creator for a
     * seat made when the conversation was started, the adder for one added
     * later. NULL for the creator's own seat, a group's own chat, and once
     * that account is gone. Since any participant may add, this is who a
     * request is FROM, and whom its "Rapportér" is about.
     */
    addedById: fk().references(() => users.id, { onDelete: "set null" }),

    /** Kept after leaving so the thread history stays attributable. */
    leftAt: ts(),
    /**
     * THIS SEAT WAS ENDED BY SOMEBODY ELSE (OSO-1713, "Fjern fra samtalen"):
     * `left` like any other, but not theirs to walk back into. The invite
     * link and `rejoin` refuse it; being added by hand clears it.
     */
    removedAt: ts(),

    ...timestamps,
  },
  (t) => [
    uniqueIndex("conversation_participants_conversation_id_user_id_key").on(
      t.conversationId,
      t.userId,
    ),
    // The inbox: my conversations, by state, newest first. This is the query
    // the old system could not index at all.
    index("conversation_participants_user_id_state_idx").on(t.userId, t.state),
    // The visibility lookup, and "who else is in here".
    index("conversation_participants_conversation_id_idx").on(t.conversationId),
    // An account deletion nulls the seats it brought in (drizzle/0160).
    index("conversation_participants_added_by_id_idx")
      .on(t.addedById)
      .where(sql`${t.addedById} IS NOT NULL`),
    check(
      "conversation_participants_nameless_left",
      sql`${t.userId} IS NOT NULL OR ${t.state} = 'left'`,
    ),
  ],
);

/**
 * One message. Titleless, like everything else.
 *
 * `seq` is a per-conversation monotonic counter, drawn from
 * `conversations.message_count`. It exists because the DM contract the frontend
 * already speaks is expressed in `post_number` — `highest_post_number`,
 * `last_read_post_number`, `reply_to_post_number`, and the paging cursors
 * `oldest_post_number` / `newest_post_number` all appear in
 * next-app/lib/api/messages.ts. `seq` is what those serialize from.
 *
 * `kind = 'system'` is a rendered line ("… forlod samtalen") with no author
 * body; `action_code` says which. That is the contract's `post_type` 3.
 */
export const messages = pgTable(
  "messages",
  {
    id: timeOrderedPk("messages"),
    conversationId: bigint({ mode: "number" })
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    /** 1-based position within the conversation. Serialized as post_number. */
    seq: integer().notNull(),
    authorId: fk().references(() => users.id, { onDelete: "set null" }),

    kind: messageKind().notNull().default("regular"),
    /** Only for kind='system': which system line to render. */
    actionCode: text(),
    /**
     * The ONE variable a system line carries, frozen at write time.
     *
     * `action_code` is a key into a table of Danish sentences on the client and
     * every builder in it takes one argument — the subject's name. "Niels
     * ændrede samtalens navn til 'X'" needs a second, and X must NOT be read
     * off the conversation at render time: a later rename would silently
     * rewrite every earlier line. NULL is meaningful on
     * `renamed_conversation` — it is the clear, "… fjernede samtalens navn".
     */
    actionText: text(),

    bodyRaw: text(),
    bodyHtml: text(),
    /**
     * As `posts.body_blocks` (OSO-777); NULL on a system line. Sealed as
     * `{"enc": "dm1.…"}` (DM encryption); `[]` after a scrub.
     */
    bodyBlocks: jsonb().$type<Block[] | { enc: string }>(),

    replyToMessageId: fk().references((): AnyPgColumn => messages.id, {
      onDelete: "set null",
    }),

    /**
     * When the message became visible to the other participants (OSO-490).
     * NULL while an attachment is still `processing` or has `failed`; the
     * author sees it muted. See drizzle/0033.
     */
    publishedAt: ts(),

    editedAt: ts(),
    deletedAt: ts(),

    /**
     * THE MESSENGER IMPORT THIS CAME FROM (OSO-1016) — what undo deletes — and
     * the display name it was written under in the export. The name is read when
     * `author_id` is NULL (somebody not on Theta, or not yet claimed); it is on
     * the row rather than joined because every participant renders it and the
     * import's own tables are its admins' alone.
     */
    importId: fk().references((): AnyPgColumn => messengerImports.id, {
      onDelete: "set null",
    }),
    importedAuthorName: text(),

    /**
     * THE POST A CARD SHOWS (OSO-1610, drizzle/0156). A CARD IS `post_id IS
     * NOT NULL`: the row is `kind = 'system'` with no action code, no author
     * and no text, so a build from before cards serves it as a bare system
     * line. Nothing of the post is copied here, its author least of all (the
     * post may be anonymous).
     */
    postId: fk().references((): AnyPgColumn => posts.id, { onDelete: "cascade" }),

    /**
     * WHO SHARED THE POST BY HAND (OSO-1634, "Del i gruppechatten"): the card
     * then says "Peter delte et opslag" and pushes in their name. NULL on a
     * card the group's switch wrote, and on one the post's own anonymous
     * author shared (naming them would name the author). Not `author_id`: a
     * card has none, and that column means "who wrote it" to every reader.
     */
    sharedById: fk().references((): AnyPgColumn => users.id, { onDelete: "set null" }),

    /**
     * THE CALL A CALL ITEM SHOWS (OSO-1655, experiment `calls`, drizzle/0167).
     * A `kind = 'system'` row with no sealed text: the item renders from the
     * call (media, end reason, caller, times).
     */
    callId: fk().references((): AnyPgColumn => calls.id, { onDelete: "set null" }),

    ...timestamps,
  },
  (t) => [
    uniqueIndex("messages_conversation_id_seq_key").on(t.conversationId, t.seq),
    // One card per post per chat, and "the cards of this chat".
    uniqueIndex("messages_conversation_id_post_id_key")
      .on(t.conversationId, t.postId)
      .where(sql`${t.postId} IS NOT NULL`),
    index("messages_post_id_idx")
      .on(t.postId)
      .where(sql`${t.postId} IS NOT NULL`),
    check(
      "messages_post_card_shape",
      sql`${t.postId} IS NULL OR (${t.kind} = 'system' AND ${t.actionCode} IS NULL AND ${t.authorId} IS NULL)`,
    ),
    check("messages_call_is_system", sql`${t.callId} IS NULL OR ${t.kind} = 'system'`),
    // One item per call, found again when the call ends (a group call's is
    // written when it starts and updated in place).
    uniqueIndex("messages_call_id_key")
      .on(t.callId)
      .where(sql`${t.callId} IS NOT NULL`),
    index("messages_shared_by_id_idx")
      .on(t.sharedById)
      .where(sql`${t.sharedById} IS NOT NULL`),
    index("messages_import_id_idx")
      .on(t.importId, t.importedAuthorName)
      .where(sql`${t.importId} IS NOT NULL`),
    // Thread paging, both directions, skipping deleted rows.
    index("messages_conversation_id_id_idx")
      .on(t.conversationId, t.id.desc())
      .where(sql`${t.deletedAt} IS NULL`),
    index("messages_author_id_idx").on(t.authorId),
    // Same predicate as `posts_unpublished_idx`, for DMs (OSO-490 slice 3,
    // drizzle/0035).
    index("messages_unpublished_idx")
      .on(t.id)
      .where(sql`${t.publishedAt} IS NULL`),
    check(
      "messages_body_presence",
      sql`(${t.kind} = 'system') OR (${t.bodyRaw} IS NOT NULL AND ${t.bodyHtml} IS NOT NULL)`,
    ),
    // A regular message's words live in `body_raw`/`body_html`. A second place
    // for a message to carry text is how the two start disagreeing.
    check(
      "messages_action_text_is_systems",
      sql`${t.actionText} IS NULL OR ${t.kind} = 'system'`,
    ),
    // DM text is sealed at rest (drizzle/0096); '' is what delete and scrub write.
    check(
      "messages_text_sealed",
      sql`(${t.bodyRaw} IS NULL OR ${t.bodyRaw} = '' OR ${t.bodyRaw} LIKE 'dm1.%') AND (${t.bodyHtml} IS NULL OR ${t.bodyHtml} = '' OR ${t.bodyHtml} LIKE 'dm1.%') AND (${t.actionText} IS NULL OR ${t.actionText} = '' OR ${t.actionText} LIKE 'dm1.%') AND (${t.bodyBlocks} IS NULL OR ${t.bodyBlocks} = '[]'::jsonb OR ${t.bodyBlocks} ? 'enc')`,
    ),
  ],
);

/** Images and files on a DM. Mirrors post_attachments. */
export const messageAttachments = pgTable(
  "message_attachments",
  {
    id: publicPk("message_attachments"),
    messageId: bigint({ mode: "number" })
      .notNull()
      .references(() => messages.id, { onDelete: "cascade" }),
    uploadId: bigint({ mode: "number" })
      .notNull()
      .references(() => uploads.id, { onDelete: "restrict" }),
    position: smallint().notNull().default(0),
    kind: attachmentKind().notNull().default("image"),
    /**
     * A picture's description — drizzle/0149, OSO-1339. DM TEXT, so SEALED
     * like the message's body (`attachmentAltRef`, src/modules/dms/sealed.ts):
     * `post_attachments.alt_text`'s twin, which is plain text. NULL is none.
     */
    altText: text(),
    ...createdAtOnly,
  },
  (t) => [
    uniqueIndex("message_attachments_message_id_position_key").on(
      t.messageId,
      t.position,
    ),
    index("message_attachments_upload_id_idx").on(t.uploadId),
    // drizzle/0096's rule for every DM text column: sealed or absent.
    check(
      "message_attachments_alt_text_sealed",
      sql`${t.altText} IS NULL OR ${t.altText} LIKE 'dm1.%'`,
    ),
  ],
);

/**
 * An emoji reaction on a DM. Was `theta_dm_message_reactions`, and it stays a
 * separate table from `reactions` for the reason the original migration gives:
 * a post's custom emoji come from its own group, a DM's from groups the
 * participants share, and that scoping must stay separate. Unlike post
 * reactions, a DM reaction is NOT one-per-user — one user may add several
 * different emoji to the same message.
 */
export const messageReactions = pgTable(
  "message_reactions",
  {
    id: pk(),
    messageId: bigint({ mode: "number" })
      .notNull()
      .references(() => messages.id, { onDelete: "cascade" }),
    userId: bigint({ mode: "number" })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    emoji: text().notNull(),
    /**
     * Snapshot of a custom emoji's image, taken when the reaction was made.
     * The second of the three copies the port decided against — see
     * `reactions` in db/schema/posts.ts, which carries the record, and OSO-469,
     * which holds the open decision.
     */
    customEmojiUrl: text(),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("message_reactions_unique").on(t.messageId, t.userId, t.emoji),
    index("message_reactions_message_id_idx").on(t.messageId),
  ],
);

/**
 * "Do not let this person reach me again." Was `theta_dm_blocks`.
 * Person-scoped, not conversation-scoped: its whole job is to neutralise the
 * NEXT conversation the same account starts. Blocks are silent — a blocked
 * sender still gets a 201 and the message simply lands nowhere, because a 403
 * would confirm to a spammer that the target is real and active.
 */
export const dmBlocks = pgTable(
  "dm_blocks",
  {
    id: pk(),
    userId: bigint({ mode: "number" })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    blockedUserId: bigint({ mode: "number" })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("dm_blocks_user_id_blocked_user_id_key").on(
      t.userId,
      t.blockedUserId,
    ),
    index("dm_blocks_blocked_user_id_idx").on(t.blockedUserId),
    check("dm_blocks_not_self", sql`${t.userId} <> ${t.blockedUserId}`),
  ],
);

/**
 * A spam report filed from a private conversation to the admins of ONE group
 * the reporter and the reported user both belong to, or, when they share none,
 * to Theta's staff (`group_id` NULL, OSO-1341). Was `theta_dm_reports`.
 *
 * `messages_snapshot` is a FROZEN copy of the reported user's own messages,
 * taken at report time; each line's `text` is sealed (`dm1.…`) under the
 * conversation's key (DM encryption spec §2). That is what makes the privacy guarantee
 * structural rather than policy-based: the admin endpoint never touches the
 * messages table at all, so no later refactor can widen it. It is jsonb here
 * rather than a JSON string in a text column.
 */
export const dmReports = pgTable(
  "dm_reports",
  {
    id: publicPk("dm_reports"),
    /** Dedupe + audit only. NEVER serialized. */
    conversationId: bigint({ mode: "number" })
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    /**
     * Both NULL once that account is deleted (OSO-1614, drizzle/0157): the
     * report stays, as a `content_reports` row does.
     */
    reportedUserId: bigint({ mode: "number" }).references(() => users.id, { onDelete: "set null" }),
    reportedById: bigint({ mode: "number" }).references(() => users.id, { onDelete: "set null" }),
    /**
     * The shared group the reporter routed the report to. NULL is Theta's
     * staff (OSO-1341, drizzle/0131): the two share no group, so the report
     * goes to the site /admin queue instead of a group's admins.
     */
    groupId: bigint({ mode: "number" }).references(() => groups.id, { onDelete: "cascade" }),
    reason: text(),
    /**
     * Set when the report says the messages are ILLEGAL (OSO-1594,
     * drizzle/0155): what kind. Such a report is Theta's whatever groups the
     * two share, so `group_id` is NULL with it (`dm_reports_category_check`).
     */
    category: text().$type<(typeof ILLEGAL_CONTENT_CATEGORIES)[number]>(),
    messagesSnapshot: jsonb()
      /** `pictures`: the line's pictures' descriptions, sealed like `text` (OSO-1339, drizzle/0149). */
      .$type<{ created_at: string; text: string; pictures?: string[] }[]>()
      .notNull()
      .default([]),
    status: dmReportStatus().notNull().default("pending"),
    handledById: fk().references(() => users.id, { onDelete: "set null" }),
    handledAt: ts(),
    note: text(),
    /**
     * When the operator's morning mail covered this illegal-content report
     * (drizzle/0190). Only a row with a `category` is ever stamped.
     */
    operatorAlertedAt: ts(),
    ...timestamps,
  },
  (t) => [
    /**
     * ONE REPORT PER ROUTE (OSO-1594, drizzle/0155): one to a group's admins
     * or as plain spam, and one to Theta as illegal content. Somebody who
     * reported a person to a group's admins can still report them to Theta.
     */
    uniqueIndex("dm_reports_unique")
      .on(t.conversationId, t.reportedById, t.reportedUserId)
      .where(sql`${t.category} IS NULL`),
    uniqueIndex("dm_reports_illegal_unique")
      .on(t.conversationId, t.reportedById, t.reportedUserId)
      .where(sql`${t.category} IS NOT NULL`),
    // The group admins' queue.
    index("dm_reports_group_id_status_idx").on(t.groupId, t.status),
    index("dm_reports_reported_user_id_idx").on(t.reportedUserId),
    // "Is there already an open case?" — person-scoped, no conversation id.
    index("dm_reports_reporter_pair_idx").on(
      t.reportedById,
      t.reportedUserId,
      t.groupId,
      t.status,
    ),
    // Every snapshot line's text is sealed (drizzle/0096).
    check(
      "dm_reports_snapshot_sealed",
      sql`NOT jsonb_path_exists(${t.messagesSnapshot}, '$[*] ? (@.text != "" && !(@.text starts with "dm1."))')`,
    ),
    // An illegal-content report is never in a group's queue (drizzle/0155).
    check(
      "dm_reports_category_check",
      sql`${t.category} IS NULL OR (${t.groupId} IS NULL AND ${t.category} IN ('threats', 'hate_speech', 'child_sexual_material', 'intimate_images', 'fraud', 'other'))`,
    ),
    // ...and so is every picture description on a line (drizzle/0149).
    check(
      "dm_reports_snapshot_pictures_sealed",
      sql`NOT jsonb_path_exists(${t.messagesSnapshot}, '$[*].pictures[*] ? (!(@ starts with "dm1."))')`,
    ),
  ],
);

/**
 * A GROUP CONVERSATION'S INVITE LINK (OSO-1713): one URL, and its QR code,
 * that anybody holding may follow into the chat. `group_invite_links`' shape
 * (drizzle/0027) for a conversation: a token derived from the row id and
 * hashed here, `revokedAt` rather than a delete, and at most one live link
 * per conversation.
 *
 * THE LINK CARRIES ITS CREATOR'S STANDING. It resolves only while
 * `createdById` holds an accepted seat and may write to strangers; every
 * token read goes through `app_conversation_invite_link_resolve`
 * (drizzle/0179), which is where that is decided.
 */
export const conversationInviteLinks = pgTable(
  "conversation_invite_links",
  {
    id: pk(),
    conversationId: bigint({ mode: "number" })
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    createdById: fk().references(() => users.id, { onDelete: "set null" }),
    tokenHash: text().notNull(),
    revokedAt: ts(),
    revokedById: fk().references(() => users.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("conversation_invite_links_token_hash_key").on(t.tokenHash),
    uniqueIndex("conversation_invite_links_one_live_idx")
      .on(t.conversationId)
      .where(sql`${t.revokedAt} IS NULL`),
  ],
);

/** One person one link seated. Written by `app_join_conversation_through_link` alone. */
export const conversationInviteLinkJoins = pgTable(
  "conversation_invite_link_joins",
  {
    linkId: bigint({ mode: "number" })
      .notNull()
      .references(() => conversationInviteLinks.id, { onDelete: "cascade" }),
    userId: bigint({ mode: "number" })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    ...createdAtOnly,
  },
  (t) => [
    primaryKey({ columns: [t.linkId, t.userId] }),
    index("conversation_invite_link_joins_user_id_idx").on(t.userId),
  ],
);
