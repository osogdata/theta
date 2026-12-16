-- ===========================================================================
-- STATS: LIVE COUNTS FOR THE SLACK BOT, AND LOAD TESTS LEFT OUT (2026-12-02)
-- ===========================================================================
--
-- 1. `stats.live_counts()`: the numbers as of NOW, for the bot's "Lige nu"
--    line. `daily_stats` (0159) is a row per finished Copenhagen day, written
--    at 00:05, so the bot was always up to a day behind on "how many members
--    do we have". The period comparison keeps reading `daily_stats`: it needs
--    whole days.
--
--    SECURITY DEFINER, because the bot's role (`theta_stats_reader`) may read
--    `stats.daily_stats` and nothing else, and must keep it that way: this
--    returns four counts, never a row of `users`. EXECUTE is revoked from
--    PUBLIC and granted to the reader only, so `theta_app` cannot call it
--    either. In schema `stats`, the only schema the reader has USAGE on.
--
-- 2. `app_snapshot_daily_stats` leaves the launch load test's accounts and
--    groups out. The 2026-12-01 snapshot ran while 3,000 of them existed
--    (users_total 3,827 against 820 the day before) and the bot reported them
--    for days; that row was recomputed by hand after the cleanup. Accounts are
--    recognised by address (`@resend.dev`, Resend's test sink, as in
--    `theta_active_users{kind="synthetic"}`), groups by their "[loadtest]"
--    name. The rest of the function is unchanged.
--
-- Expand-only: a new function, and a replaced one with the same signature.

CREATE OR REPLACE FUNCTION app_snapshot_daily_stats(p_day date, p_with_actives boolean)
  RETURNS void
  LANGUAGE sql
  SET search_path = public, pg_temp
  -- Days are Copenhagen days whatever the session's zone: prod's cluster is
  -- set to it, but a test database or another install may well be UTC.
  SET timezone = 'Europe/Copenhagen'
AS $$
  WITH humans AS (
    SELECT id, created_at, last_seen_at FROM users
     WHERE deleted_at IS NULL AND NOT is_bot AND NOT review_account
       -- Load-test accounts (theta-internal loadtest: delivered+lt…@resend.dev,
       -- Resend's test sink, which no member can receive mail at). 0173.
       AND lower(email) NOT LIKE '%@resend.dev'
  ),
  -- The end of p_day, as an instant. "Active in 7 days" is measured back
  -- from here, not from when the job happens to run. `last_seen_at` is read
  -- NOW, so somebody seen yesterday and again today still counts; somebody who
  -- only signed up after p_day ended does not (`created_at < day_end`), or a
  -- late run would report more active users than users.
  bounds AS (SELECT (p_day + 1)::timestamptz AS day_end),
  content AS (
    SELECT p.parent_id IS NULL AS is_post
      FROM posts p
     WHERE p.deleted_at IS NULL
       AND p.created_at::date = p_day
       AND EXISTS (SELECT 1 FROM humans h WHERE h.id = p.author_id)
  )
  INSERT INTO stats.daily_stats (day, users_total, active_7d, active_30d, active_90d,
                           signups, posts, comments, events, groups_total, groups_new,
                           captured_at)
  SELECT
    p_day,
    (SELECT count(*) FROM humans WHERE created_at::date <= p_day),
    CASE WHEN p_with_actives THEN (SELECT count(*) FROM humans, bounds
      WHERE created_at < day_end AND last_seen_at > day_end - interval '7 days') END,
    CASE WHEN p_with_actives THEN (SELECT count(*) FROM humans, bounds
      WHERE created_at < day_end AND last_seen_at > day_end - interval '30 days') END,
    CASE WHEN p_with_actives THEN (SELECT count(*) FROM humans, bounds
      WHERE created_at < day_end AND last_seen_at > day_end - interval '90 days') END,
    (SELECT count(*) FROM humans WHERE created_at::date = p_day),
    (SELECT count(*) FROM content WHERE is_post),
    (SELECT count(*) FROM content WHERE NOT is_post),
    (SELECT count(*) FROM events e
      WHERE e.deleted_at IS NULL AND e.created_at::date = p_day
        AND NOT EXISTS (SELECT 1 FROM users b
                         WHERE b.id = e.author_id
                           AND (b.is_bot OR b.review_account OR lower(b.email) LIKE '%@resend.dev'))),
    -- The load test's groups are named "[loadtest] Gruppe N" (seed.ts). 0173.
    (SELECT count(*) FROM groups WHERE deleted_at IS NULL AND created_at::date <= p_day
       AND name NOT LIKE '[loadtest]%'),
    (SELECT count(*) FROM groups WHERE deleted_at IS NULL AND created_at::date = p_day
       AND name NOT LIKE '[loadtest]%'),
    now()
  ON CONFLICT (day) DO UPDATE SET
    users_total = EXCLUDED.users_total,
    -- A re-run without actives (a backfill) never erases a real count.
    active_7d = COALESCE(EXCLUDED.active_7d, stats.daily_stats.active_7d),
    active_30d = COALESCE(EXCLUDED.active_30d, stats.daily_stats.active_30d),
    active_90d = COALESCE(EXCLUDED.active_90d, stats.daily_stats.active_90d),
    signups = EXCLUDED.signups,
    posts = EXCLUDED.posts,
    comments = EXCLUDED.comments,
    events = EXCLUDED.events,
    groups_total = EXCLUDED.groups_total,
    groups_new = EXCLUDED.groups_new,
    captured_at = EXCLUDED.captured_at;
$$;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION stats.live_counts()
  RETURNS TABLE (
    captured_at   timestamptz,
    users_total   integer,
    signups_today integer,
    active_today  integer,
    active_now    integer
  )
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = public, pg_temp
  SET timezone = 'Europe/Copenhagen'
AS $$
  -- Who counts: as app_snapshot_daily_stats counts (no bots, no app-review
  -- accounts, no deleted accounts, no load-test accounts).
  WITH humans AS (
    SELECT created_at, last_seen_at FROM users
     WHERE deleted_at IS NULL AND NOT is_bot AND NOT review_account
       AND lower(email) NOT LIKE '%@resend.dev'
  ),
  -- Today's Copenhagen midnight, as an instant (the zone is pinned above).
  bounds AS (SELECT current_date::timestamptz AS midnight)
  SELECT
    now(),
    (SELECT count(*) FROM humans)::int,
    (SELECT count(*) FROM humans, bounds WHERE created_at >= midnight)::int,
    -- `last_seen_at` is stamped at most once a minute on any authenticated
    -- request (src/auth/session.ts), so "today" and "the last 2 minutes" are
    -- exact to the minute.
    (SELECT count(*) FROM humans, bounds WHERE last_seen_at >= midnight)::int,
    (SELECT count(*) FROM humans WHERE last_seen_at > now() - interval '2 minutes')::int
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION stats.live_counts() FROM PUBLIC;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'theta_stats_reader') THEN
    EXECUTE 'GRANT EXECUTE ON FUNCTION stats.live_counts() TO theta_stats_reader';
  END IF;
END $$;
