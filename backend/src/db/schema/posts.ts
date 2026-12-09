import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  smallint,
  text,
  uniqueIndex,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import type { Block } from "../../lib/body-blocks.ts";
import { createdAtOnly, fk, pk, publicPk, timestamps, ts } from "./_shared.ts";
import { attachmentKind, postContainer } from "./enums.ts";
import { groups } from "./groups.ts";
import { uploads } from "./uploads.ts";
import { users } from "./users.ts";
import { broadcasts } from "./broadcasts.ts";
import { connectedApps } from "./interop.ts";
import { events } from "./events.ts";

/**
 * A post or a comment. There is no distinction: a comment is a post with a
 * `parent_id`, a reply-to-a-comment is a post whose parent has a parent.
 *
 * THERE ARE NO TITLES ON THE CONTENT MODEL.
 * Discourse required every post to hang off a `topics` row, and a topic
 * requires a title, so Theta generated a UUID for every single one and then
 * spent the rest of the codebase making sure no UI ever showed it (plus a
 * `theta_display_title` custom field for the rare post that really did have a
 * user-supplied heading). The topic is gone. `title` here is the optional,
 * genuinely user-provided heading; it is NULL for the overwhelming majority
 * of posts and is never generated.
 *
 * CONTAINER. A post hangs off exactly one container: a group, or an event's
 * discussion. `container_id` is polymorphic and therefore has no foreign key —
 * that is the one referential-integrity concession in the schema, and it is
 * why `group_id` exists as a real FK alongside it. (A third container,
 * `conversation`, was declared and never written; DMs are the `messages`
 * table. Dropped by drizzle/0011 — spec §6.1 ruling 9.)
 *
 * GROUP_ID IS DENORMALISED ON PURPOSE. It is copied onto every post, including
 * posts inside an event, so that "may this viewer see this post" is ONE
 * predicate against ONE column and never a join through the container. That is
 * what makes the row-level-security policy on this table cheap enough to leave
 * switched on. It is NOT NULL (spec §6.1 ruling 10): it was nullable only for
 * the conversation posts that never existed, so the visibility predicate's
 * spine is no longer nullable.
 */
export const posts = pgTable(
  "posts",
  {
    id: publicPk("posts"),

    containerType: postContainer().notNull(),
    /** groups.id, events.id or conversations.id, per `container_type`. */
    containerId: bigint({ mode: "number" }).notNull(),

    /** Denormalised. Every post has a group; see the header. */
    groupId: fk()
      .notNull()
      .references(() => groups.id, { onDelete: "cascade" }),

    /** NULL for a top-level post; set for a comment or a reply to a comment. */
    parentId: fk().references((): AnyPgColumn => posts.id, {
      onDelete: "cascade",
    }),

    authorId: fk().references(() => users.id, { onDelete: "set null" }),

    bodyRaw: text().notNull(),
    bodyHtml: text().notNull(),
    /**
     * The same parse as `body_html`, as data (OSO-777, src/lib/body-blocks.ts).
     * NULL until written or backfilled (tools/body-blocks); the API says `null`.
     */
    bodyBlocks: jsonb().$type<Block[]>(),

    /**
     * A real column. The old system smuggled this as an HTML comment inside the
     * post body and kept a side table (`theta_anonymous_posts`) that only ever
     * held the post id — so "is this anonymous" was two different answers in
     * two places, and the body had to be rewritten to change it.
     */
    isAnonymous: boolean().notNull().default(false),

    /** Optional user-provided heading. NULL means the post has no title. */
    title: text(),

    /**
     * THE LINK WHOSE PREVIEW CARD THE AUTHOR CLOSED IN THE COMPOSER — OSO-568.
     *
     * A real column, for the same reason `is_anonymous` is one: the old system
     * smuggled an authoring decision into the body as a marker and the port
     * does not. The card under a published post is DERIVED at read time from
     * the first link in `body_html` (`BodyLinkPreview`), so without a record of
     * the author's intent the dismiss button in the composer was decorative —
     * the card came back the moment the post was saved.
     *
     * THE URL, NOT A BOOLEAN, and that is what makes the edit case behave. The
     * composer's dismissal has always been per-link ("closing the card
     * suppresses THAT url; pasting a different one previews again"), and the
     * post editor has no preview UI at all — so a boolean would silently
     * suppress the NEXT link too, with nothing anywhere to switch it back on.
     * A url stops matching as soon as the author edits the post to point
     * somewhere else, and the new link previews normally.
     *
     * NULL means "nothing was dismissed". Compared, never rendered: the client
     * matches it against the link it is about to preview and shows no card on a
     * match. Nothing resolves it, nothing links to it.
     */
    dismissedLinkPreviewUrl: text(),

    /** Set when this post was produced by a parent group's mass-post fan-out. */
    broadcastId: fk().references(() => broadcasts.id, { onDelete: "set null" }),

    /**
     * The connected app a PERSON posted through (drizzle/0113): the App API's
     * `author.type = "user"`, shown as "via <app>". NULL for every post written
     * in Theta itself — and for a post written AS the app, whose author is
     * already the app's bot account.
     */
    viaAppId: fk().references(() => connectedApps.id, { onDelete: "set null" }),

    /**
     * THE EVENT THIS POST ANNOUNCES (OSO-1209, drizzle/0119): one per host
     * group, written by `app_sync_event_cards` (drizzle/0119) and by nothing
     * else. The feed draws it as the event's card; it takes no
     * comments, reactions or edits of its own (`postCapabilities`). NULL for
     * every ordinary post.
     */
    eventId: fk().references((): AnyPgColumn => events.id, { onDelete: "cascade" }),

    /** Feed ordering: creation time, bumped by a new reply. Top-level only. */
    bumpedAt: ts()
      .notNull()
      .default(sql`now()`),
    /** Denormalised count of non-deleted descendants. */
    replyCount: integer().notNull().default(0),

    /**
     * When the row became visible to anyone but its author (OSO-490).
     *
     * NULL means at least one attachment's upload is `processing` or `failed`:
     * the author sees the post muted, nobody else sees it at all. On publish
     * this, `created_at` and `bumped_at` are all set to the same instant, so
     * "newest" means the moment it appeared rather than the moment it was
     * typed. Orthogonal to `hiddenAt` — see drizzle/0033.
     */
    publishedAt: ts(),

    pinnedAt: ts(),
    editedAt: ts(),

    /**
     * OSO-931: the AUTHOR made this top-level post readable by anyone with the
     * link, although its group is private or Skjult. It widens exactly one
     * read — the post at its own address (`publicPost` in src/db/visibility.ts)
     * — and only while the group still allows it (`groups.allow_public_posts`).
     * Never set on a comment; never a reason to list the post anywhere.
     */
    isPublic: boolean().notNull().default(false),

    hiddenAt: ts(),
    hiddenReason: text(),
    /**
     * The moderator who hid it (drizzle/0185), shown in the group's "Skjult"
     * tab. NULL for an approval-mode hold, a hide by Theta's staff, and a
     * direct hide from before the column existed.
     */
    hiddenById: fk().references(() => users.id, { onDelete: "set null" }),
    /**
     * A HIDE BY THETA'S STAFF (OSO-1595, drizzle/0182). Set beside `hiddenAt`,
     * never instead of it: every reader that withholds a hidden post withholds
     * this one. It only narrows who still reads it: the author and the staff,
     * not the group's moderators, and only the staff undo it.
     */
    staffHiddenAt: ts(),

    deletedAt: ts(),
    deletedById: fk().references(() => users.id, { onDelete: "set null" }),

    ...timestamps,
  },
  (t) => [
    // REQUIRED by the visibility predicate: the group timeline.
    index("posts_group_id_created_at_idx")
      .on(t.groupId, t.createdAt.desc())
      .where(sql`${t.deletedAt} IS NULL`),
    // The group feed proper: top-level, visible, newest activity first.
    index("posts_group_feed_idx")
      .on(t.groupId, t.bumpedAt.desc())
      .where(
        sql`${t.deletedAt} IS NULL AND ${t.parentId} IS NULL AND ${t.hiddenAt} IS NULL`,
      ),
    // The home feed: same rows, ordered across every group the viewer can see.
    index("posts_feed_bumped_at_idx")
      .on(t.bumpedAt.desc())
      .where(
        sql`${t.deletedAt} IS NULL AND ${t.parentId} IS NULL AND ${t.hiddenAt} IS NULL`,
      ),
    // The group's "Skjult" tab (`GET /groups/{ref}/hidden-posts`), newest
    // hide first. Partial: only the few hidden rows (drizzle/0185).
    index("posts_group_hidden_idx")
      .on(t.groupId, t.hiddenAt.desc(), t.id.desc())
      .where(sql`${t.hiddenAt} IS NOT NULL AND ${t.deletedAt} IS NULL`),
    // A thread: every comment under one root, in order.
    index("posts_parent_id_created_at_idx")
      .on(t.parentId, t.createdAt)
      .where(sql`${t.deletedAt} IS NULL`),
    // The comment walks (`WITH RECURSIVE thread`): previews, the post page,
    // fingerprints, counts. They walk THROUGH deleted comments (OSO-583), so
    // they cannot use the partial index above, and without this one each walk
    // read all of `posts` and ran RLS on every row (load test 2026-12-01:
    // 1.3 s per feed page at 3k posts).
    index("posts_parent_id_idx").on(t.parentId),
    // Everything in one container (an event's discussion, a conversation).
    index("posts_container_idx")
      .on(t.containerType, t.containerId, t.createdAt)
      .where(sql`${t.deletedAt} IS NULL`),
    // A user's own posts (profile page, GDPR export, spam sweep).
    index("posts_author_id_created_at_idx")
      .on(t.authorId, t.createdAt.desc())
      .where(sql`${t.deletedAt} IS NULL`),
    // THE POLL'S COMMENT MARKS — `commentRowSql` in src/data/content.ts, which
    // both fingerprints hash three times: `max(hidden_at)`, the count of
    // hidden rows, and `max(deleted_at)`. Those three watch a comment LEAVING
    // the page, so they are the one selection here that must NOT carry
    // `deleted_at IS NULL` — and every other index above does, which left them
    // with nothing to read. Measured on stage before this index: a Seq Scan of
    // `posts` per group the viewer belongs to, 177 ms for a viewer in six of
    // them; after it, an index-only scan at 0.9 ms. That cost was paid on
    // every `?ifChanged=` tick — every 10 s on the home feed, every 1 s on a
    // group page — which is the read this index exists for rather than any
    // page's own query.
    index("posts_comment_marks_idx")
      .on(t.groupId, t.hiddenAt, t.deletedAt)
      .where(
        sql`${t.parentId} IS NOT NULL AND ${t.containerType} = 'group'`,
      ),
    // The repair arm (`unpublishedWithNothingPendingForJob`) and every read's
    // `published_at IS NULL` branch. Nearly every row is published, so this
    // is tiny (OSO-490 slice 3, drizzle/0035).
    index("posts_unpublished_idx")
      .on(t.id)
      .where(sql`${t.publishedAt} IS NULL`),
    // The mass-post fan-out's own listing. UNIQUE reproduces the old
    // theta_broadcast_topics(broadcast_id, category_id) constraint: a broadcast
    // lands in each target group exactly once.
    uniqueIndex("posts_broadcast_id_group_id_key")
      .on(t.broadcastId, t.groupId)
      .where(sql`${t.broadcastId} IS NOT NULL`),
    // The posts that came in through a connected app (drizzle/0113): what the
    // FK's ON DELETE SET NULL looks up when an app is removed. Partial, so it
    // holds only those few.
    index("posts_via_app_id_idx")
      .on(t.viaAppId)
      .where(sql`${t.viaAppId} IS NOT NULL`),
    // An event is announced in each of its groups at most once (OSO-1209).
    // Live rows only, so a group taken off the event and put back gets a new
    // announcement rather than colliding with the soft-deleted one.
    uniqueIndex("posts_event_id_group_id_key")
      .on(t.eventId, t.groupId)
      .where(sql`${t.eventId} IS NOT NULL AND ${t.deletedAt} IS NULL`),
    // …and every card, live or not: the sync's "has any card" probe and the
    // FK cascade (drizzle/0119).
    index("posts_event_id_idx")
      .on(t.eventId)
      .where(sql`${t.eventId} IS NOT NULL`),

    // The denormalisation invariant used to be a biconditional against
    // `container_type = 'conversation'`. With that label gone and `group_id`
    // NOT NULL, the column itself states it (drizzle/0011).
    // A group-contained post's container IS its group.
    check(
      "posts_group_container_matches",
      sql`${t.containerType} <> 'group' OR ${t.containerId} = ${t.groupId}`,
    ),
    check("posts_parent_not_self", sql`${t.parentId} IS DISTINCT FROM ${t.id}`),
  ],
);

/**
 * An attachment on a post. Was: markdown tokens (`![](upload://…)`) embedded in
 * the body, which the serializer then had to strip back out with seven
 * successive regexes over the cooked HTML before it could send `image_urls`.
 * Attachments are rows now; rendering does not parse.
 */
export const postAttachments = pgTable(
  "post_attachments",
  {
    id: publicPk("post_attachments"),
    postId: bigint({ mode: "number" })
      .notNull()
      .references(() => posts.id, { onDelete: "cascade" }),
    uploadId: bigint({ mode: "number" })
      .notNull()
      .references(() => uploads.id, { onDelete: "restrict" }),
    /** Display order within the post, 0-based. */
    position: smallint().notNull().default(0),
    kind: attachmentKind().notNull().default("image"),
    /**
     * WHAT THE PICTURE SHOWS, IN WORDS — drizzle/0149, OSO-1339 (WCAG 1.1.1).
     * The author's description, read out by screen readers instead of a bare
     * "Billede". On THIS row, not the upload: the same file in two posts keeps
     * two descriptions, and every delete and scrub of a post (which deletes
     * these rows) takes the words with it. NULL is none; always NULL for
     * anything that is not an image.
     */
    altText: text(),
    ...createdAtOnly,
  },
  (t) => [
    uniqueIndex("post_attachments_post_id_position_key").on(
      t.postId,
      t.position,
    ),
    index("post_attachments_upload_id_idx").on(t.uploadId),
  ],
);

/**
 * A resolved @mention. Was: a regex over the RENDERED HTML, re-run on every
 * serialization, which is why mention notifications and mention rendering
 * could disagree. Resolved once, at write time.
 */
export const postMentions = pgTable(
  "post_mentions",
  {
    postId: bigint({ mode: "number" })
      .notNull()
      .references(() => posts.id, { onDelete: "cascade" }),
    userId: bigint({ mode: "number" })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    ...createdAtOnly,
  },
  (t) => [
    uniqueIndex("post_mentions_post_id_user_id_key").on(t.postId, t.userId),
    index("post_mentions_user_id_idx").on(t.userId, t.createdAt.desc()),
  ],
);

/**
 * One user's emoji reaction to one post. One row per (user, post): picking a
 * different emoji REPLACES the row, it never accumulates.
 *
 * `custom_emoji_url` is a SNAPSHOT taken at reaction time so display never has
 * to re-resolve shortcode -> group -> upload, and so the reaction survives the
 * emoji being deleted from the group.
 *
 * AND IT IS NOT WHAT THE PORT DECIDED. OSO-469 HOLDS THAT DECISION.
 * The quirk register recorded (Q13) that a reaction would store `emoji` plus a
 * nullable `custom_emoji_id -> custom_emojis.id`, with `custom_emojis` rows
 * SOFT-deleted, so the image is resolved at read time and "survives deletion"
 * costs one FK instead of a copy per reaction. That is not what shipped and
 * the divergence was never written down; the register is now retired
 * (OSO-470), so this comment is where it lives.
 *
 * THREE COPIES, NOT TWO — and OSO-469's own text says two. The same snapshot
 * is on `message_reactions.custom_emoji_url` (db/schema/conversations.ts) and
 * `user_emoji_frequencies.custom_emoji_url` (db/schema/users.ts). A FOURTH is
 * not a column at all: `lib/markdown.ts` expands `:shortcode:` at WRITE time
 * into `<img class="theta-emoji" src="/theta/media/<upload id>">` inside
 * `posts.body_html`, which no FK can replace — so implementing Q13 would
 * remove the staleness from three of the four places, not from the class.
 *
 * WHAT IT COSTS TODAY: re-uploading or renaming a group's emoji does not
 * change anything already reacted with it. Nobody has reported it, and on the
 * database this was checked against every pre-cutover reaction has
 * `custom_emoji_url IS NULL`.
 *
 * WHAT WOULD MAKE IT A DEFECT: a reaper, and there is one now (OSO-701, in
 * `runPurgeExpiredDataJob`). "Orphaned" there means "no reference in
 * `referencedSql`" (src/data/uploads.ts), and a text column cannot be one —
 * so deleting a custom emoji would orphan an upload live reactions are still
 * displaying. The special case is remembered in the schema instead: an upload
 * that is or ever was a custom emoji carries `reap_after = 'infinity'`, set by
 * a trigger on `custom_emojis` and backfilled (drizzle/0060), and the reaper
 * never takes it. That, not the absence of a sweep, is what keeps the
 * snapshot safe.
 *
 * There is deliberately no `reaction_counts` table. The old system had one:
 * a denormalised cache of a GROUP BY over an indexed column, kept in sync by
 * application code. The only thing it added was drift.
 */
export const reactions = pgTable(
  "reactions",
  {
    id: pk(),
    postId: bigint({ mode: "number" })
      .notNull()
      .references(() => posts.id, { onDelete: "cascade" }),
    userId: bigint({ mode: "number" })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** A literal unicode emoji, or a custom shortcode from the post's group. */
    emoji: text().notNull(),
    customEmojiUrl: text(),
    ...createdAtOnly,
  },
  (t) => [
    uniqueIndex("reactions_user_id_post_id_emoji_key").on(t.userId, t.postId, t.emoji),
    index("reactions_post_id_emoji_idx").on(t.postId, t.emoji),
  ],
);

/** A saved post. Was Discourse core's polymorphic `bookmarks`. */
export const bookmarks = pgTable(
  "bookmarks",
  {
    id: pk(),
    userId: bigint({ mode: "number" })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    postId: bigint({ mode: "number" })
      .notNull()
      .references(() => posts.id, { onDelete: "cascade" }),
    ...createdAtOnly,
  },
  (t) => [
    uniqueIndex("bookmarks_user_id_post_id_key").on(t.userId, t.postId),
    index("bookmarks_user_id_created_at_idx").on(t.userId, t.createdAt.desc()),
  ],
);

/**
 * OSO-1640: this person switched a post's notifications off — `event_mutes`
 * for a post. Always a ROOT post: the bell keys on the thread, so its
 * comments are covered. Read by the notification chokepoint for every
 * recipient (`withoutMuted`), hence SELECT open like `event_mutes`'.
 */
export const postMutes = pgTable(
  "post_mutes",
  {
    postId: bigint({ mode: "number" })
      .notNull()
      .references(() => posts.id, { onDelete: "cascade" }),
    userId: bigint({ mode: "number" })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    ...createdAtOnly,
  },
  (t) => [
    uniqueIndex("post_mutes_post_id_user_id_key").on(t.postId, t.userId),
    index("post_mutes_user_id_idx").on(t.userId),
  ],
);

/**
 * THE VIEWER'S HIGH-WATER MARK ON A THREAD (OSO-622) — the same shape of
 * table as `bookmarks` above, and the same neighborhood as
 * `conversation_participants.lastReadMessageId` (./conversations.ts), keyed
 * by timestamp rather than message id because a thread's unit of newness is
 * "a comment after this instant", not a seat's position in a sequence.
 *
 * `post_id` always names a ROOT post (`parent_id IS NULL`): the mark is
 * per-card, never per-comment — the client derives each comment's newness
 * from `createdAt > mark` on its own.
 *
 * Two load-bearing semantics, both relied on by the read side:
 *
 *   NO ROW = EVERYTHING SEEN. A cold start (55k existing posts, zero rows)
 *   renders every card quiet instead of drowning the feed in highlights;
 *   the first dwell on a card arms it by writing the first row.
 *
 *   THE MARK ONLY EVER MOVES FORWARD — `GREATEST` in every writer — so a
 *   late flush from a card that scrolled by cannot un-read anything, which
 *   is what makes `POST /posts/read` idempotent by construction (D10b).
 *
 * No standalone `post_id` index, following the `bookmarks` precedent: the
 * feed's read side probes `(user_id, post_id)` per card, which the unique
 * pair covers, and the corpus is tiny.
 */
export const postReads = pgTable(
  "post_reads",
  {
    id: pk(),
    userId: bigint({ mode: "number" }).notNull(),
    postId: bigint({ mode: "number" }).notNull(),
    lastSeenAt: ts().notNull(),
    ...timestamps,
  },
  // The foreign keys carry Postgres' default names because drizzle/0049
  // wrote them by hand — the `group_bots` pattern; see README,
  // "Migrations are hand-written" (test/schema-drift.test.ts compares names).
  (t) => [
    foreignKey({
      name: "post_reads_user_id_fkey",
      columns: [t.userId],
      foreignColumns: [users.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "post_reads_post_id_fkey",
      columns: [t.postId],
      foreignColumns: [posts.id],
    }).onDelete("cascade"),
    uniqueIndex("post_reads_user_id_post_id_key").on(t.userId, t.postId),
  ],
);

/**
 * A poll attached to a post. Ported from the discourse-poll plugin, which the
 * feed contract exposes directly (`FeedItem.polls`, `PUT /polls/vote`).
 * The plugin stored the poll definition twice — once as markdown inside the
 * post body, once in these tables — and re-parsed the body on every edit; here
 * the rows are the only copy.
 */
export const polls = pgTable(
  "polls",
  {
    id: publicPk("polls"),
    postId: bigint({ mode: "number" })
      .notNull()
      .references(() => posts.id, { onDelete: "cascade" }),
    name: text().notNull().default("poll"),
    /** "regular" | "multiple" | "number" | "ranked_choice". */
    type: text().notNull().default("regular"),
    status: text().notNull().default("open"),
    /** "always" | "on_vote" | "on_close" | "staff_only". */
    results: text().notNull().default("always"),
    /** True when the poll was created as "ikke anonym" — voters are visible. */
    votersVisible: boolean().notNull().default(false),
    chartType: text().notNull().default("bar"),
    min: integer(),
    max: integer(),
    closeAt: ts(),
    ...timestamps,
  },
  (t) => [uniqueIndex("polls_post_id_name_key").on(t.postId, t.name)],
);

export const pollOptions = pgTable(
  "poll_options",
  {
    id: pk(),
    pollId: bigint({ mode: "number" })
      .notNull()
      .references(() => polls.id, { onDelete: "cascade" }),
    /** Stable public identifier for the option; what the client votes with. */
    digest: text().notNull(),
    html: text().notNull(),
    position: smallint().notNull().default(0),
    ...createdAtOnly,
  },
  (t) => [
    uniqueIndex("poll_options_poll_id_digest_key").on(t.pollId, t.digest),
    index("poll_options_poll_id_position_idx").on(t.pollId, t.position),
  ],
);

export const pollVotes = pgTable(
  "poll_votes",
  {
    pollId: bigint({ mode: "number" })
      .notNull()
      .references(() => polls.id, { onDelete: "cascade" }),
    pollOptionId: bigint({ mode: "number" })
      .notNull()
      .references(() => pollOptions.id, { onDelete: "cascade" }),
    userId: bigint({ mode: "number" })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    ...createdAtOnly,
  },
  (t) => [
    uniqueIndex("poll_votes_option_user_key").on(t.pollOptionId, t.userId),
    index("poll_votes_poll_id_user_id_idx").on(t.pollId, t.userId),
  ],
);

/**
 * ONE COUNTER PER GROUP FEED — OSO-1668 step 1.
 *
 * The group feed's `?ifChanged=` token used to come from
 * `groupFeedFingerprint`, ~25 aggregates over the group's posts, comments,
 * reactions, polls, bookmarks, attachments and RSVPs, each through RLS. It
 * ran on EVERY poll, changed or not, and the 2026-12-01 load test saturated
 * the Postgres primary at ~50 polling members on it alone.
 *
 * Now triggers (migration 0166, `app_bump_group_feed_version`) bump `version`
 * at commit for every write to a table that fingerprint read — a superset, so
 * the token moves whenever the fingerprint would have, plus a few times it
 * would not (one extra full read, harmless). The poll answers from one
 * primary-key read.
 *
 * `poll_closes` is the one input no write moves: a poll crossing `close_at`
 * flips `status`/`can.vote` on its card with nothing written. The token counts
 * the deadlines in this array that have passed (`groupFeedVersion`).
 *
 * No FK to `groups`: the triggers fire at commit, after a cascade has already
 * removed the group, and a leftover row for a deleted group is harmless.
 * Written only by the SECURITY DEFINER trigger function; `theta_app` may only
 * read, and only a group whose content it may see (the version is an activity
 * signal, so a secret group's must not be readable from outside it).
 */
export const groupFeedVersions = pgTable("group_feed_versions", {
  groupId: bigint({ mode: "number" }).primaryKey(),
  version: bigint({ mode: "number" }).notNull().default(0),
  pollCloses: ts().array().notNull().default(sql`'{}'`),
});
