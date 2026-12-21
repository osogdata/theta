-- ===========================================================================
-- GROUP SEARCH FROM AN INDEX
--
-- `?q=` on the group lists and counts (`groupSearchMatch`, src/data/groups.ts)
-- matches `groups.name ILIKE '%term%'`, `groups.name ~* '\mterm'` and
-- `groups.description ~* '\mterm'`, now once per word of the term as well as
-- for the whole of it. No btree serves any of the three, so every search read
-- every group. A trigram GIN index serves ILIKE with a leading wildcard and
-- these regular expressions alike, as `users_name_trgm_idx` (0143) does for
-- people.
--
-- `pg_trgm` exists since 0143; IF NOT EXISTS keeps this migration standing on
-- its own.
--
-- NOT CONCURRENTLY: drizzle's migrator runs the chain inside a transaction.
-- The plain build holds the write lock on `groups` while it reads the table
-- once; groups are written rarely, and the lists keep reading meanwhile.
--
-- Hand-written only, like 0143: drizzle's schema DSL does not model operator
-- classes, so both indexes are in `test/schema-drift.test.ts`'s
-- HAND_WRITTEN_ONLY.
--
-- Expand-only: two indexes; nothing an older pod reads changes.
-- ===========================================================================

CREATE EXTENSION IF NOT EXISTS pg_trgm;--> statement-breakpoint

CREATE INDEX IF NOT EXISTS groups_name_trgm_idx ON groups USING gin (name gin_trgm_ops) WHERE deleted_at IS NULL;--> statement-breakpoint

CREATE INDEX IF NOT EXISTS groups_description_trgm_idx ON groups USING gin (description gin_trgm_ops) WHERE deleted_at IS NULL;
