import { sql } from "drizzle-orm";
import { bigint, foreignKey, index, pgTable, text, uniqueIndex } from "drizzle-orm/pg-core";
import { createdAtOnly, publicPk, timestamps, ts } from "./_shared.ts";
import { users } from "./users.ts";

/**
 * NYHEDSFEED — one row per article we have ingested from a media RSS feed.
 *
 * WHAT THIS TABLE IS FOR. The home feed of a platform with fifty users and two
 * hundred posts is quiet, and a quiet feed gives nobody a reason to write
 * anything. This is a bootstrap: a stream of Danish news, mixed in beneath the
 * viewer's own groups, whose ONLY job is to be shared into a group and start a
 * thread. Success is measured in shares, not in views — and a share is an
 * ORDINARY POST containing the article's URL, which is why nothing here
 * references `posts` and nothing in `posts` references this.
 *
 * IT IS NOT PER-VIEWER. Every row is the same for everybody: there is no
 * subscription table, no per-user join, and no read state. Which sources a
 * person wants and when they last looked are decided in the browser
 * (`next-app/experiments/news/prefs.ts`) and never travel to the server. That is a
 * deliberate limit on an experimental feature — it costs a migration to undo,
 * and until somebody uses it there is nothing worth persisting.
 *
 * WHY NOT the fediverse tables this resembles. `theta_fediverse_items` (in the
 * deleted Discourse plugin, in the private pre-release history) was per-user
 * subscriptions to remote accounts, and ruling O-23 removed it along with the
 * union it interleaved into the feed. This is deliberately the OTHER shape: no
 * subscriptions, and no interleave in SQL. `GET /feed` still returns one
 * stream, on one id space, with the bare sort key as its cursor. The mixing
 * happens in `next-app` over two independent queries, so O-23 stands and this
 * table can be dropped without touching the feed at all.
 */
export const newsItems = pgTable(
  "news_items",
  {
    id: publicPk("news_items"),

    /**
     * WHICH FEED THIS CAME FROM — an id from `experiments/news/sources.ts`, not a
     * foreign key, because the source list is a CONST IN THE REPO and not a
     * table. Changing which media we poll is a code change, reviewed and
     * revertible in git, which for a feature two people are testing is worth
     * more than an admin screen nobody will open.
     *
     * The consequence, stated so nobody is surprised by it: retiring a source
     * from the const leaves its rows here, orphaned but harmless. They age out
     * of eligibility on their own (`published_at`), and the client never asks
     * for a source it does not know about.
     */
    sourceId: text().notNull(),

    /**
     * THE FEED'S OWN IDENTITY FOR THE ARTICLE — `<guid>` in RSS, `<id>` in
     * Atom, and the link when a feed gives neither. It is what makes ingest
     * idempotent: the job runs hourly against a feed that mostly has not
     * changed, and re-inserting the same twenty articles every hour is the
     * failure mode this column exists to prevent.
     *
     * NOT the URL, even though it usually is one. A publisher that appends a
     * campaign parameter to the link between two polls would otherwise produce
     * a second row for the same article; a guid is the field they promise to
     * keep stable.
     */
    guid: text().notNull(),

    /** Where the article lives. This is what gets shared, and all we publish. */
    url: text().notNull(),

    title: text().notNull(),

    /**
     * The deck — RSS `<description>`, or the article's `og:description` when
     * the feed gives nothing. Nullable because plenty of feeds give neither.
     */
    summary: text(),

    /**
     * THE PUBLISHER'S OWN IMAGE URL, NEVER COPIED. We store the address; the
     * API hands readers `/api/v1/news/{id}/image`, which fetches it through
     * our image proxy (`modules/link-previews/image-proxy.ts`), so the reader's device never
     * contacts the publisher and the bytes are held only in the proxy's
     * memory cache (`newsImages`). Nothing lands in `uploads`.
     *
     * So a publisher who takes an image down takes it out of Theta within the
     * hour (50 minutes there, ten in the reader's cache), which is the correct behaviour and not a bug to fix with a longer
     * cache. A CDN that refuses our fetch renders as a card with no image, and
     * the card is built to look deliberate without one.
     */
    imageUrl: text(),

    /**
     * WHEN THE PUBLISHER SAYS IT WAS PUBLISHED, which is the sort key and the
     * eligibility clock both. Falls back to ingest time for a feed that dates
     * nothing — a wrong-but-monotonic instant orders correctly, where NULL
     * would sort the article out of the feed entirely.
     */
    publishedAt: ts().notNull(),

    /**
     * A POLICE CASE THAT HAS BEEN UPDATED (OSO-1076): when its first message
     * came. Politi Update publishes each update to a case as an item of its
     * own; the ingest folds them into one row, moves `published_at` up to the
     * latest and keeps the first here. Null on every row never updated.
     */
    firstPublishedAt: ts(),

    // Append-only: an article is ingested once and never edited. A correction
    // published by the media house arrives as a new guid or not at all. (The
    // exception is the police case above, whose updates are its own.)
    ...createdAtOnly,
  },
  (t) => [
    /**
     * IDEMPOTENT INGEST, ENFORCED HERE. The job inserts with ON CONFLICT DO
     * NOTHING against this index rather than reading first: two workers on the
     * same tick (or a retried job) then race into the index instead of into a
     * duplicate row.
     */
    uniqueIndex("news_items_source_id_guid_key").on(t.sourceId, t.guid),

    /**
     * The one query this table serves: newest first, keyset-paged on
     * `(published_at, id)` — the same shape and the same direction as the
     * cursor's predicate, so a page is an index scan.
     */
    index("news_items_published_at_idx").on(t.publishedAt.desc(), t.id.desc()),
  ],
);

/**
 * A READER'S NEWS SETTINGS (OSO-1077): the kommuner they follow and the outlets
 * they have muted. One row per person, made on their first opt-in (prefilled
 * from `base_location`) and replaced whole by `PUT /news/prefs`. Tokens and
 * ids are free text against the consts in `experiments/news/`, filtered to
 * known ones on write, so retiring a source leaves a harmless stale id here.
 * RLS (drizzle/0106): a person reads and writes their own row, nobody else's.
 */
export const newsPrefs = pgTable(
  "news_prefs",
  {
    userId: bigint({ mode: "number" }).primaryKey(),
    kommuner: text().array().notNull().default(sql`'{}'`),
    mutedSourceIds: text().array().notNull().default(sql`'{}'`),
    ...timestamps,
  },
  (t) => [
    foreignKey({
      name: "news_prefs_user_id_fkey",
      columns: [t.userId],
      foreignColumns: [users.id],
    }).onDelete("cascade"),
  ],
);
