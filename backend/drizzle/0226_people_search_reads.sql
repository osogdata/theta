-- ===========================================================================
-- A DAILY ALLOWANCE OF PEOPLE FOUND BY SEARCHING (2026-12-22)
-- ===========================================================================
--
-- `GET /search?types=users` and `GET /users?messageableBy=me` answered any
-- two letters (one, for the latter) with everybody whose name contained them,
-- page after page, so a script could read every findable name on Theta.
--
-- `rows` counts people read off member lists (drizzle/0204); `search_rows`
-- counts people found by searching. Two counts, because typing a name spends
-- the second one quickly and must not cost anybody their member lists. Same
-- row, same policy, same one-day life. Additive: the build that is serving
-- while this runs never names the column.

ALTER TABLE "people_list_reads" ADD COLUMN "search_rows" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "people_list_reads" ADD CONSTRAINT "people_list_reads_search_rows_check" CHECK ("people_list_reads"."search_rows" >= 0);
