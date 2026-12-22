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
-- Not CONCURRENTLY: the migrator runs each file in a transaction. Building
-- it takes seconds and blocks writes to memberships (joins, leaves) for
-- that long.

CREATE INDEX IF NOT EXISTS "memberships_group_admins_idx"
  ON "memberships" USING btree ("group_id", "role") INCLUDE ("user_id")
  WHERE "status" = 'active' AND "role" IN ('admin', 'moderator');
