-- ===========================================================================
-- "GEMTE OPSLAG": BOOKMARKS ARE THE OWNER'S ALONE (2026-12-12)
-- ===========================================================================
--
-- `bookmarks` came over from Discourse without row-level security, which was
-- harmless while no route wrote or listed them. `PUT /posts/{id}/bookmark`
-- and `GET /me/bookmarks` now do, so the table gets the backstop `post_reads`
-- (0049) has, for the same reason: no path ever touches another person's
-- bookmark, and a saved post is private. Owner-only on all four verbs.
--
-- Every reader already asks for the viewer's own rows (`viewerBookmarked`,
-- the feed marks, the DM post-card mark). The data export runs on the
-- BYPASSRLS system connection, and the FKs' cascades are not subject to RLS.
--
-- Safe during the rolling deploy: the previous build only reads the viewer's
-- own rows, which the policy admits.

ALTER TABLE bookmarks ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE bookmarks FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DROP POLICY IF EXISTS bookmarks_all ON bookmarks;--> statement-breakpoint
CREATE POLICY bookmarks_all ON bookmarks FOR ALL
  USING (user_id = app_current_user_id())
  WITH CHECK (user_id = app_current_user_id());
