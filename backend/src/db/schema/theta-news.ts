import { sql } from "drizzle-orm";
import { bigint, boolean, check, foreignKey, index, pgTable, text } from "drizzle-orm/pg-core";
import { fk, timestamps, ts } from "./_shared.ts";
import { posts } from "./posts.ts";
import { users } from "./users.ts";

/**
 * NYHEDER FRA THETA (OSO-2326, drizzle/0205): what a Nyt post has that a post
 * does not. The post itself is an ordinary `posts` row in the hidden
 * `theta_news` system group; this is its headline, when it is published, and
 * whether the publisher has pushed it. Read under `theta_news_posts_select`:
 * a scheduled row is a site admin's alone.
 */
export const thetaNewsPosts = pgTable(
  "theta_news_posts",
  {
    postId: bigint({ mode: "number" }).primaryKey(),
    /** D3: required, at most 80 characters; the card's heading and the push text. */
    headline: text().notNull(),
    /** Published from this instant (D7). In the future: scheduled. */
    publishAt: ts().notNull(),
    /** Set by the publisher in the transaction that writes the notifications. */
    pushedAt: ts(),
    /** D5: the author closed the comments. */
    commentsClosed: boolean().notNull().default(false),
    createdById: fk(),
    ...timestamps,
  },
  (t) => [
    foreignKey({
      name: "theta_news_posts_post_id_posts_id_fk",
      columns: [t.postId],
      foreignColumns: [posts.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "theta_news_posts_created_by_id_users_id_fk",
      columns: [t.createdById],
      foreignColumns: [users.id],
    }).onDelete("set null"),
    check("theta_news_posts_headline_length", sql`char_length(btrim(${t.headline})) BETWEEN 1 AND 80`),
    // `nullsFirst()`: Postgres's own DESC default, which drizzle-kit records otherwise as NULLS LAST.
    index("theta_news_posts_publish_at_idx").on(t.publishAt.desc().nullsFirst(), t.postId.desc().nullsFirst()),
    index("theta_news_posts_unpushed_idx")
      .on(t.publishAt)
      .where(sql`${t.pushedAt} IS NULL`),
  ],
);

/**
 * One member's feed card state (D8, D9): "Vis i mit feed", and the publish
 * time of the newest card they have seen. A member with no row is in-feed and
 * has seen nothing. The push answer is not here: it is
 * `notification_preferences.push_theta_news`.
 */
export const thetaNewsReaders = pgTable(
  "theta_news_readers",
  {
    userId: bigint({ mode: "number" }).primaryKey(),
    inFeed: boolean().notNull().default(true),
    seenAt: ts(),
    updatedAt: timestamps.updatedAt,
  },
  (t) => [
    foreignKey({
      name: "theta_news_readers_user_id_users_id_fk",
      columns: [t.userId],
      foreignColumns: [users.id],
    }).onDelete("cascade"),
  ],
);
