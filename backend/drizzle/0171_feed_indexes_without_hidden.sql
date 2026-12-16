-- ===========================================================================
-- THE GROUP FEED INDEXES WITHOUT `hidden_at IS NULL` (OSO-808), launch 2026-12-04
--
-- OSO-582 made the feed show a held post to its author and to the group's
-- moderators (`heldPostVisibleSql`: `hidden_at IS NULL OR author_id = $me OR
-- moderates`). Postgres uses a partial index only when it can prove the query
-- implies the index's predicate, and that OR does not imply `hidden_at IS
-- NULL`, so these three indexes from 0007 have served no feed query since.
-- `heldPostVisible`'s header (src/db/visibility.ts) measured it, accepted it
-- for a corpus of ~200 posts, and named this migration as the fix.
--
-- The corpus is no longer tiny. In the 2026-12-02 launch load test the group
-- feed's page query (`groupFeedPage`) was the most expensive statement on the
-- read replicas: 19 % of their time, 7.8 ms a call, because without these it
-- reads every post of the group, comments included (7,334 rows in the
-- busiest test group), filters and sorts them for a page of 20.
--
-- Same names, same columns; the predicate drops `hidden_at IS NULL`. The held
-- rows (a handful) are filtered from the index scan by the query's own
-- predicate, so a page reads about `limit` rows again. `hidden_at` is
-- unchanged in every query; nothing else moves.
--
-- NOT CONCURRENTLY: drizzle's migrator runs inside a transaction. `posts` is
-- ~20k rows, so the write lock lasts well under a second.
--
-- Expand/contract: an older pod's queries could not use the old indexes
-- either (same predicate), so dropping them costs it nothing.
-- ===========================================================================

DROP INDEX IF EXISTS posts_feed_group_created_idx;--> statement-breakpoint
CREATE INDEX posts_feed_group_created_idx
  ON posts (group_id, created_at DESC, id DESC)
  WHERE deleted_at IS NULL
    AND parent_id IS NULL
    AND container_type = 'group';--> statement-breakpoint

DROP INDEX IF EXISTS posts_feed_group_pinned_created_idx;--> statement-breakpoint
CREATE INDEX posts_feed_group_pinned_created_idx
  ON posts (group_id, (pinned_at IS NULL), created_at DESC, id DESC)
  WHERE deleted_at IS NULL
    AND parent_id IS NULL
    AND container_type = 'group';--> statement-breakpoint

DROP INDEX IF EXISTS posts_feed_group_pinned_bumped_idx;--> statement-breakpoint
CREATE INDEX posts_feed_group_pinned_bumped_idx
  ON posts (group_id, (pinned_at IS NULL), bumped_at DESC, id DESC)
  WHERE deleted_at IS NULL
    AND parent_id IS NULL
    AND container_type = 'group';
