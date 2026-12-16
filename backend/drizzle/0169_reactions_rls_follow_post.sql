-- ===========================================================================
-- REACTIONS RLS FOLLOWS THE POST, BY REFERENCE — OSO-1676 (B)
--
-- `reactions_public_select` called `app_is_public_post(post_id)` and
-- `reactions_all` called `app_can_see_post(post_id)` ON EVERY REACTION ROW,
-- public arm first. Each is SECURITY DEFINER and looks the post up again, and
-- `app_can_see_post` then calls `app_can_see_group_content`. A feed page's
-- `reactionCountsFor` reads every reaction on 20 posts and their preview
-- comments — hundreds of rows, each paying both chains before the GROUP BY.
-- The home feed's state query runs the same filter over every reaction in
-- the viewer's groups (seconds, locally, at load-test scale).
--
-- Now a reaction is readable when its post is: one EXISTS on the post, a
-- primary-key probe that runs under `posts`' own policies — and `posts_all`
-- compares against 0168's once-per-statement sets. The per-row work is one
-- index lookup, the same order as reading the reaction itself.
--
-- WHY NOT COPY THE POST'S COLUMNS ONTO REACTIONS (the issue's option 1) OR
-- PRE-AGGREGATE (option 2). Both remove the probe, and both buy it with
-- state that must be kept in step with `posts` by triggers: a reaction's
-- visibility depends on the post's group, container AND `deleted_at`, so a
-- copy needs a sync trigger on every post move, event attach and soft
-- delete, plus a backfill; an aggregate needs a counter row whose
-- `min(created_at)` and `max(custom_emoji_url)` cannot be maintained
-- incrementally on delete without a recount that races, and it still needs a
-- per-row policy of its own. Following the post by reference has nothing to
-- keep in step and measured inside the budget (see the PR). It is also the
-- shape `post_attachments_all` has had since 0001.
--
-- THE SAME ANSWER:
--
--   READ   was app_can_see_post(post_id) OR app_is_public_post(post_id)
--          = the post is not deleted and `posts`' SELECT policies admit it
--          (posts_all is app_can_see_post's group/event test,
--          posts_public_select is app_is_public_post). `reactions_all` now
--          says exactly that, so `reactions_public_select` is redundant and
--          is dropped: it was a second per-row probe for nothing.
--
--   WRITE  stays app_can_see_post(post_id). `reactions_all` is FOR ALL and
--          its USING now admits a public post's reactions too, which 0081
--          is explicit must widen reads, never writes. The RESTRICTIVE
--          UPDATE and DELETE policies below put writes back on the old rule,
--          the way 0081 did for attachments and polls; INSERT already has
--          it as `reactions_all`'s WITH CHECK. (Spelling `posts_all`'s
--          condition inside the EXISTS instead built each viewer set twice
--          per statement, once there and once in `posts`' policy — review
--          round 1.)
--
-- `test/rls-viewer-sets.test.ts` checks reads and deletes over a viewer ×
-- reaction matrix.
--
-- `OFFSET 0` KEEPS THE PROBE A PROBE. Without it the planner may turn a
-- correlated EXISTS into a hashed `post_id = ANY (SELECT p.id FROM posts …)`
-- when it expects many reactions — a scan of every visible post in the
-- database, built per statement. Measured: on 220 posts' reactions it chose
-- exactly that and took 18 ms, at a cost that grows with `posts`, not with the
-- page. An OFFSET makes the subquery ineligible for that rewrite (and for
-- pull-up), so it stays an index probe per reaction row.
--
-- EXPAND-ONLY: the same rows readable and writable as before; the previous
-- build sees no difference.
-- ===========================================================================

-- Altering a policy on `posts` / `reactions` takes a lock on the table. Give
-- up after 5s rather than queue every read and write behind a long
-- transaction; the Job fails and can be re-run (as 0073).
SET LOCAL lock_timeout = '5s';--> statement-breakpoint

ALTER POLICY reactions_all ON reactions USING (
  EXISTS (
    SELECT 1 FROM posts p
     WHERE p.id = reactions.post_id
       AND p.deleted_at IS NULL
    OFFSET 0
  )
);--> statement-breakpoint
DROP POLICY IF EXISTS reactions_public_select ON reactions;--> statement-breakpoint
DROP POLICY IF EXISTS reactions_update_members ON reactions;--> statement-breakpoint
CREATE POLICY reactions_update_members ON reactions AS RESTRICTIVE FOR UPDATE
  USING (app_can_see_post(post_id)) WITH CHECK (app_can_see_post(post_id));--> statement-breakpoint
DROP POLICY IF EXISTS reactions_delete_members ON reactions;--> statement-breakpoint
CREATE POLICY reactions_delete_members ON reactions AS RESTRICTIVE FOR DELETE
  USING (app_can_see_post(post_id));
