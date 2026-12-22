-- ===========================================================================
-- A GROUP'S ADMINS AND MODERATORS, WITHOUT READING ITS MEMBERS
-- ===========================================================================
--
-- "Drevet af" on a group card (`runByForGroups`, src/data/organisations.ts)
-- looks up each group's active admins. The only index on (group_id, status)
-- is the roster's, so a large group read every active member to find its one
-- or two admins: on production 2026-12-22, 8,000 rows a group and 2.2 s for a
-- page of 30 groups, 8% of a read replica's time.
--
-- Partial on the roles a lookup like that wants, so it holds about 40,000
-- rows of 740,000, and covering, so the lookup does not touch the table.
--
-- CONCURRENTLY, so joins and leaves carry on while it builds: the `.no-tx`
-- in the file name makes src/db/migrator.ts run it outside a transaction,
-- one chunk at a time. The DROP first because a failed concurrent build
-- leaves an INVALID index behind, which IF NOT EXISTS would keep.

DROP INDEX CONCURRENTLY IF EXISTS "memberships_group_admins_idx";
--> statement-breakpoint
CREATE INDEX CONCURRENTLY "memberships_group_admins_idx"
  ON "memberships" USING btree ("group_id", "role") INCLUDE ("user_id")
  WHERE "status" = 'active' AND "role" IN ('admin', 'moderator');
