-- ===========================================================================
-- THE ADMIN DASHBOARD DRAWS RUNNING TOTALS, ONE CHART PER KIND
-- ===========================================================================
--
-- `/admin` drew one chart of what was new each day. It now draws one chart
-- per kind (people, groups, posts, comments, events, direct messages), each
-- the running total at the end of every day, with the average per day over
-- the last four days beside it. This function gives both: the day's new rows
-- and the total as of that day's end.
--
-- A total counts what exists NOW and was created on or before that day, with
-- the same filters as `app_admin_stat_totals` (0178) and
-- `app_admin_stat_dm_message_count` (0180): no bots, no deleted rows, no host
-- group, no group chat, system line or Messenger import. So the last point of
-- each line is the figure on the card above it, and a deleted post leaves
-- every day it existed rather than leaving a dip on the day it went.
-- A direct message is dated by `published_at`, when the other side could see
-- it.
--
-- A NEW FUNCTION, not new columns on `app_admin_stat_activity`: changing that
-- one's row type breaks the statement the previous build has prepared while
-- the deploy rolls (0180 says the same). The old one stays until a later
-- migration drops it.
-- ===========================================================================

CREATE OR REPLACE FUNCTION app_admin_stat_activity_totals(p_days integer)
  RETURNS TABLE (
    day date,
    user_count bigint,
    group_count bigint,
    post_count bigint,
    comment_count bigint,
    event_count bigint,
    dm_message_count bigint,
    user_total bigint,
    group_total bigint,
    post_total bigint,
    comment_total bigint,
    event_total bigint,
    dm_message_total bigint
  )
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
DECLARE
  first_day date;
BEGIN
  PERFORM app_assert_platform_admin();
  first_day := (now() - make_interval(days => p_days))::date;

  RETURN QUERY
  WITH created AS (
    SELECT 'user'::text AS kind, u.created_at::date AS d
      FROM users u
     WHERE u.deleted_at IS NULL AND NOT u.is_bot
    UNION ALL
    SELECT 'group', g.created_at::date
      FROM groups g
     WHERE g.deleted_at IS NULL AND g.system_role IS NULL
    UNION ALL
    SELECT CASE WHEN p.parent_id IS NULL THEN 'post' ELSE 'comment' END,
           p.created_at::date
      FROM posts p
     WHERE p.deleted_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM users b WHERE b.id = p.author_id AND b.is_bot)
    UNION ALL
    SELECT 'event', e.created_at::date
      FROM events e
    UNION ALL
    SELECT 'dm', m.published_at::date
      FROM messages m
      JOIN conversations c ON c.id = m.conversation_id
     WHERE c.group_id IS NULL
       AND m.kind = 'regular'
       AND m.import_id IS NULL
       AND m.deleted_at IS NULL
       AND m.published_at IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM users b WHERE b.id = m.author_id AND b.is_bot)
  ),
  -- Everything before the window collapses onto the day before it, so the
  -- running sum starts from the right total.
  bucketed AS (
    SELECT kind, GREATEST(d, first_day - 1) AS d, count(*)::bigint AS n
      FROM created
     WHERE d <= current_date
     GROUP BY 1, 2
  ),
  days AS (
    SELECT s.d::date AS d
      FROM generate_series(first_day - 1, current_date, interval '1 day') AS s(d)
  ),
  per_day AS (
    SELECT days.d,
           coalesce(sum(b.n) FILTER (WHERE b.kind = 'user'), 0)::bigint    AS users,
           coalesce(sum(b.n) FILTER (WHERE b.kind = 'group'), 0)::bigint   AS groups_,
           coalesce(sum(b.n) FILTER (WHERE b.kind = 'post'), 0)::bigint    AS posts,
           coalesce(sum(b.n) FILTER (WHERE b.kind = 'comment'), 0)::bigint AS comments,
           coalesce(sum(b.n) FILTER (WHERE b.kind = 'event'), 0)::bigint   AS events,
           coalesce(sum(b.n) FILTER (WHERE b.kind = 'dm'), 0)::bigint      AS dms
      FROM days
      LEFT JOIN bucketed b ON b.d = days.d
     GROUP BY days.d
  ),
  running AS (
    SELECT per_day.*,
           sum(users)    OVER w AS users_total,
           sum(groups_)  OVER w AS groups_total,
           sum(posts)    OVER w AS posts_total,
           sum(comments) OVER w AS comments_total,
           sum(events)   OVER w AS events_total,
           sum(dms)      OVER w AS dms_total
      FROM per_day
    WINDOW w AS (ORDER BY d)
  )
  SELECT r.d, r.users, r.groups_, r.posts, r.comments, r.events, r.dms,
         r.users_total::bigint, r.groups_total::bigint, r.posts_total::bigint,
         r.comments_total::bigint, r.events_total::bigint, r.dms_total::bigint
    FROM running r
   WHERE r.d >= first_day
   ORDER BY r.d;
END
$$;--> statement-breakpoint

REVOKE EXECUTE ON FUNCTION app_admin_stat_activity_totals(integer) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_admin_stat_activity_totals(integer) TO theta_app;
