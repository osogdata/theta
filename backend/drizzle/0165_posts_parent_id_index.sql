-- ===========================================================================
-- A PLAIN INDEX ON posts.parent_id — launch load test, 2026-12-01
--
-- Every comment walk (`WITH RECURSIVE thread` in src/data/content.ts: the
-- feed's comment previews, the post page, thread fingerprints and counts)
-- starts with `parent_id IN (...)` and recurses on `parent_id = t.id`. The
-- only index on the column, `posts_parent_id_created_at_idx`, is partial
-- (`deleted_at IS NULL`), and the walks go THROUGH deleted comments
-- (OSO-583), so they could not use it: each walk read all of `posts` and ran
-- the RLS policy on every row. On prod with 3k posts that was 1.3 s per group
-- feed page and the Postgres primary at 3 of 4 cores under 50 users; with
-- this index the same query takes ~110 ms.
--
-- NOT CONCURRENTLY: drizzle's migrator runs inside a transaction. `posts` is
-- a few thousand rows, so the write lock lasts milliseconds.
--
-- Expand-only: an index; nothing an older pod reads changes.
-- ===========================================================================

CREATE INDEX "posts_parent_id_idx" ON "posts" USING btree ("parent_id");
