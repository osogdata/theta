-- ===========================================================================
-- `?attending=me` STARTS FROM THE VIEWER'S OWN EVENTS, READ PAST RLS
-- ===========================================================================
--
-- `GET /events?attending=me` (the side menu) is the viewer's answered and
-- created events. 0220 gave Mine, place and unplaced a set of ids to start
-- from; this list had none, so the scan read every upcoming event, each paid
-- for `events`' policy and the visibility test, and each date of a series
-- tested the earlier dates of its series as well. Measured on production
-- 2026-12-22: 1.6 s a call over 6,666 upcoming events, for a list that holds
-- a handful.
--
-- The set is `attendedBy`'s arms (src/data/events.ts): events the user
-- answered going or interested to, and events they created. A SUPERSET, ids
-- only, like 0220's: the caller ANDs it with `eventFindable` and
-- `attendedBy` itself, so a creator who has since declined is dropped there,
-- and the set decides which rows are looked at, never which are shown.
-- Bounded by the list's window ([p_from, p_to), NULL unbounded).
--
-- WHO MAY ASK: 0184's guard, as in `app_user_mine_event_ids`: as theta_app
-- the user must be the session's own.
--
-- Expand-only: a new function the previous build never calls.

DROP FUNCTION IF EXISTS app_user_attending_event_ids(bigint, timestamptz, timestamptz);--> statement-breakpoint
CREATE FUNCTION app_user_attending_event_ids(p_user_id bigint, p_from timestamptz, p_to timestamptz)
  RETURNS SETOF bigint
  LANGUAGE sql STABLE SECURITY DEFINER PARALLEL SAFE ROWS 50
  SET search_path = public, pg_temp
AS $$
  SELECT e.id
    FROM events e
   WHERE coalesce(p_user_id = nullif(current_setting('app.user_id', true), '')::bigint
          OR session_user <> 'theta_app', false)
     AND e.deleted_at IS NULL
     AND (p_from IS NULL OR e.starts_at >= p_from)
     AND (p_to IS NULL OR e.starts_at < p_to)
     AND e.id IN (
       SELECT ea.id FROM events ea WHERE ea.author_id = p_user_id
       UNION ALL
       SELECT r.event_id FROM event_rsvps r
        WHERE r.user_id = p_user_id AND r.status IN ('going', 'interested'))
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_user_attending_event_ids(bigint, timestamptz, timestamptz) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_user_attending_event_ids(bigint, timestamptz, timestamptz) TO theta_app;
