-- ===========================================================================
-- POSTS RLS, EVALUATED ONCE PER QUERY — OSO-1676 (A)
--
-- `posts_all` called `app_can_see_group_content(group_id)` (or, for an event
-- post, `app_can_see_event(container_id)`) ON EVERY ROW. Both are SECURITY
-- DEFINER, so Postgres cannot inline them: each row ran the function's own
-- subqueries again. The 2026-12-01 launch load test measured about 1 ms per
-- post row on the prod primary, and the comment walk, the group feed and the
-- home feed all read hundreds of rows a page.
--
-- Now the policy asks the same question once per query: the viewer's whole
-- answer is a SET, computed by a function called from an uncorrelated
-- `IN (SELECT …)`. Postgres runs that as a hashed SubPlan — built the first
-- time a row needs it, once per statement, and probed per row by hash.
--
-- GROUPS: THE SAME RULE, RESTATED AS A SET.
--
--   app_viewer_content_group_ids()  ⇔  app_can_see_group_content(g)
--     · the viewer's content-visible effective memberships, plus
--     · every live public group that is top-level, open, or whose parent the
--       viewer is in (0136's sub-group rule: `app_user_in_group` spelled as
--       one membership subquery, not a SECURITY DEFINER call per sub-group,
--       which cost ~10 µs each — review round 2).
--
-- EVENTS: A FAST PATH IN FRONT OF THE OLD FUNCTION, not a restatement.
-- `app_viewer_member_event_ids()` is the events shared in a group the viewer
-- is a content-visible member of — one arm of `app_can_see_event`, so a
-- subset of it, and the common case (an event post in your own group). Any
-- other event post falls through to `app_can_see_event` per row, exactly as
-- before. The whole rule as a set would hold every non-private event in
-- every visible public group, past ones too: review round 1 measured ~35 ms
-- to build it at 2,000 public groups and 40k events, paid by any statement
-- that touches one event post. This set grows with the viewer's own groups.
--
-- `test/rls-viewer-sets.test.ts` pins the group equivalence and the event
-- subset over a matrix of viewers × groups/events; the RLS and ACL suites
-- pass unchanged.
--
-- PL/pgSQL, NOT SQL: a SQL function's body is planned again on every call,
-- which measured ~0.2 ms per set build; PL/pgSQL keeps the plan for the
-- session, ~0.04 ms. Each statement that reads posts builds one set per
-- reference to `posts`, so it adds up over a page.
--
-- PUBLIC GROUPS ARE IN THE SET. They could be many at national scale; the
-- set is hashed, so the per-row cost does not grow with it, and building it
-- is one index scan on `groups_privacy_level_idx` per statement that reads
-- posts in a group.
--
-- USING ONLY. `WITH CHECK` keeps the per-row functions: a write checks one
-- row, and leaving it alone keeps every write exactly where it was.
-- `posts_public_select` (0081) is untouched: its `is_public` column test
-- already short-circuits the function for every non-public row.
--
-- EXPAND-ONLY. Two new functions and a policy body that answers exactly as
-- the old one did; the previous build reads the same rows.
-- ===========================================================================

-- Altering a policy on `posts` / `reactions` takes a lock on the table. Give
-- up after 5s rather than queue every read and write behind a long
-- transaction; the Job fails and can be re-run (as 0073).
SET LOCAL lock_timeout = '5s';--> statement-breakpoint

CREATE OR REPLACE FUNCTION app_viewer_content_group_ids()
  RETURNS SETOF bigint
  LANGUAGE plpgsql STABLE PARALLEL SAFE SECURITY DEFINER
  SET search_path = public, pg_temp
  ROWS 100
AS $$
BEGIN
  RETURN QUERY
  SELECT em.group_id FROM effective_memberships em
   WHERE em.user_id = nullif(current_setting('app.user_id', true), '')::bigint
     AND em.is_content_visible
  UNION
  SELECT g.id FROM groups g
   WHERE g.deleted_at IS NULL
     AND g.privacy_level = 'public_group'
     AND (g.parent_id IS NULL OR g.audience = 'open'
          OR g.parent_id IN (SELECT em.group_id FROM effective_memberships em
                              WHERE em.user_id = nullif(current_setting('app.user_id', true), '')::bigint
                                AND em.is_content_visible));
END
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_viewer_content_group_ids() FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_viewer_content_group_ids() TO theta_app;--> statement-breakpoint

CREATE OR REPLACE FUNCTION app_viewer_member_event_ids()
  RETURNS SETOF bigint
  LANGUAGE plpgsql STABLE PARALLEL SAFE SECURITY DEFINER
  SET search_path = public, pg_temp
  ROWS 100
AS $$
BEGIN
  RETURN QUERY
  SELECT eg.event_id FROM effective_memberships em
    JOIN event_groups eg ON eg.group_id = em.group_id
   WHERE em.user_id = nullif(current_setting('app.user_id', true), '')::bigint
     AND em.is_content_visible;
END
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_viewer_member_event_ids() FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_viewer_member_event_ids() TO theta_app;--> statement-breakpoint

-- The parenthesised `(SELECT …)` is what makes each set a once-per-statement
-- SubPlan instead of a per-row call.
ALTER POLICY posts_all ON posts USING (
  CASE WHEN container_type = 'event'
    THEN container_id IN (SELECT app_viewer_member_event_ids())
         OR app_can_see_event(container_id)
    ELSE group_id IN (SELECT app_viewer_content_group_ids())
  END
);
