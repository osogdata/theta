-- ===========================================================================
-- WHERE AN EVENT STANDS ON A MAP, AND WHICH EVENTS A FILTER STARTS FROM,
-- READ PAST RLS (OSO-2357)
-- ===========================================================================
--
-- `GET /events` finds events by place and by Mine. Two costs made that slow
-- for anybody whose own events are not most of the table (measured on 20,000
-- upcoming events: 1.4 s a page for a stranger, 2.3 s for Mine by distance):
--
--  1. `events`' own policy (`app_event_visible`, a definer call) is a
--     security-barrier qual, so it runs on every row the scan reads BEFORE
--     any filter of ours that is not leakproof. A list that filters had every
--     upcoming event pay for it.
--  2. Read inline, the host group pin and the candidate lookups read
--     `event_groups`, whose policy (0102) runs on every row read, the cost
--     0184 removed from the visibility arms.
--
-- So the filters START from a set of ids computed here, past RLS: the scan
-- then reads only those rows, and the visibility predicate (`eventFindable`,
-- unchanged) runs on them alone. The sets are SUPERSETS, ids only: every
-- caller ANDs them with `eventFindable` and the exact test, so they decide
-- which rows are looked at, never which are shown. All are bounded by the
-- list's time window ([p_from, p_to), NULL unbounded), so they do not grow
-- with the history of a group's events.
--
-- WHO MAY ASK WHAT. `app_event_group_pin` and `app_user_mine_event_ids` are
-- per USER, with 0184's guard: as theta_app the user must be the session's
-- own, or NULL. `app_event_ids_near` and `app_event_ids_unplaced` take no
-- user and have no guard, and that is accepted: they answer ids only, never
-- a title, a time or a place, and the one caller is the list's own WHERE
-- clause, which drops every id `eventFindable` does not admit before
-- anything is read from the row. Narrowed anyway where it costs nothing:
-- the group arm of `app_event_ids_near` reads only a group whose pin could
-- place an event for the session's viewer (not Skjult, or one they are an
-- effective member of), and `app_event_ids_unplaced` reads groups only to
-- rule events OUT, through pins everybody sees.
--
-- Expand-only: new functions the previous build never calls. Each is dropped
-- first, so a database that ran an earlier draft of this file during review
-- (a local one: it never reached stage) takes the RETURNS shape that changed
-- in review when the file is applied again by hand.

DROP FUNCTION IF EXISTS app_event_group_pin(bigint, bigint, bigint);--> statement-breakpoint
-- The group, its name and its pin: `Event.mapPoint` names the co-host that
-- placed the event.
CREATE FUNCTION app_event_group_pin(
  p_event_id bigint, p_host_group_id bigint, p_user_id bigint
) RETURNS TABLE (group_id bigint, name text, lat double precision, lng double precision)
  LANGUAGE sql STABLE SECURITY DEFINER PARALLEL SAFE
  SET search_path = public, pg_temp
AS $$
  SELECT g.id, g.name, g.location_lat, g.location_lng
    FROM event_groups eg
    JOIN groups g ON g.id = eg.group_id
   WHERE eg.event_id = p_event_id
     AND coalesce(p_user_id IS NULL
          OR p_user_id = nullif(current_setting('app.user_id', true), '')::bigint
          OR session_user <> 'theta_app', false)
     AND g.location_lat IS NOT NULL
     AND g.deleted_at IS NULL
     AND ((g.privacy_level <> 'secret_group'
           AND (g.parent_id IS NULL OR g.audience = 'open'
                OR (p_user_id IS NOT NULL AND app_user_in_group(g.parent_id, p_user_id))))
          OR (p_user_id IS NOT NULL AND EXISTS (
                SELECT 1 FROM effective_memberships em
                 WHERE em.group_id = g.id AND em.user_id = p_user_id AND em.is_content_visible)))
   ORDER BY (g.id IS NOT DISTINCT FROM p_host_group_id) DESC, g.id
   LIMIT 1
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_event_group_pin(bigint, bigint, bigint) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_event_group_pin(bigint, bigint, bigint) TO theta_app;--> statement-breakpoint

-- Live events starting in the window whose own pin is in the box, or that
-- have no pin and are in a live pinned group inside the box whose pin the
-- session's viewer could be shown: every event a place search could find.
DROP FUNCTION IF EXISTS app_event_ids_near(double precision, double precision, double precision, double precision, timestamptz, timestamptz);--> statement-breakpoint
CREATE FUNCTION app_event_ids_near(
  p_min_lat double precision, p_max_lat double precision,
  p_min_lng double precision, p_max_lng double precision,
  p_from timestamptz, p_to timestamptz
) RETURNS SETOF bigint
  LANGUAGE sql STABLE SECURITY DEFINER PARALLEL SAFE ROWS 200
  SET search_path = public, pg_temp
AS $$
  SELECT e.id
    FROM events e
   WHERE e.deleted_at IS NULL
     AND (p_from IS NULL OR e.starts_at >= p_from)
     AND (p_to IS NULL OR e.starts_at < p_to)
     AND e.location_lat BETWEEN p_min_lat AND p_max_lat
     AND e.location_lng BETWEEN p_min_lng AND p_max_lng
  UNION
  SELECT e.id
    FROM groups g
    JOIN event_groups eg ON eg.group_id = g.id
    JOIN events e ON e.id = eg.event_id
   WHERE g.location_lat BETWEEN p_min_lat AND p_max_lat
     AND g.location_lng BETWEEN p_min_lng AND p_max_lng
     AND g.deleted_at IS NULL
     AND (g.privacy_level <> 'secret_group'
          OR EXISTS (SELECT 1 FROM effective_memberships em
                      WHERE em.group_id = g.id
                        AND em.user_id = nullif(current_setting('app.user_id', true), '')::bigint
                        AND em.is_content_visible))
     AND e.deleted_at IS NULL
     AND e.location_lat IS NULL
     AND (p_from IS NULL OR e.starts_at >= p_from)
     AND (p_to IS NULL OR e.starts_at < p_to)
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_event_ids_near(double precision, double precision, double precision, double precision, timestamptz, timestamptz) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_event_ids_near(double precision, double precision, double precision, double precision, timestamptz, timestamptz) TO theta_app;--> statement-breakpoint

-- Live events starting in the window with no pin of their own and no live
-- pinned group whose pin EVERYBODY sees on /grupper (not Skjult, top-level or
-- open: `groupListed`'s viewer-free arm). An event in such a group has a map
-- point for every viewer, so this is every event that can be "uden sted".
DROP FUNCTION IF EXISTS app_event_ids_unplaced(timestamptz, timestamptz);--> statement-breakpoint
CREATE FUNCTION app_event_ids_unplaced(p_from timestamptz, p_to timestamptz)
  RETURNS SETOF bigint
  LANGUAGE sql STABLE SECURITY DEFINER PARALLEL SAFE ROWS 2000
  SET search_path = public, pg_temp
AS $$
  SELECT e.id
    FROM events e
   WHERE e.deleted_at IS NULL
     AND e.location_lat IS NULL
     AND (p_from IS NULL OR e.starts_at >= p_from)
     AND (p_to IS NULL OR e.starts_at < p_to)
     AND NOT EXISTS (
       SELECT 1 FROM event_groups eg
         JOIN groups g ON g.id = eg.group_id
        WHERE eg.event_id = e.id
          AND g.location_lat IS NOT NULL
          AND g.deleted_at IS NULL
          AND g.privacy_level <> 'secret_group'
          AND (g.parent_id IS NULL OR g.audience = 'open'))
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_event_ids_unplaced(timestamptz, timestamptz) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_event_ids_unplaced(timestamptz, timestamptz) TO theta_app;--> statement-breakpoint

-- `whose=mine`'s arms (src/data/events.ts#mineBy) as a set: live events in
-- the window the user created, answered going or interested to, co-organizes,
-- is invited to, or that are in a group they are an effective member of.
DROP FUNCTION IF EXISTS app_user_mine_event_ids(bigint, timestamptz, timestamptz);--> statement-breakpoint
CREATE FUNCTION app_user_mine_event_ids(p_user_id bigint, p_from timestamptz, p_to timestamptz)
  RETURNS SETOF bigint
  LANGUAGE sql STABLE SECURITY DEFINER PARALLEL SAFE ROWS 200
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
        WHERE r.user_id = p_user_id AND r.status IN ('going', 'interested')
       UNION ALL
       SELECT ee.event_id FROM event_editors ee WHERE ee.user_id = p_user_id
       UNION ALL
       SELECT eg.event_id FROM effective_memberships em
         JOIN event_groups eg ON eg.group_id = em.group_id
        WHERE em.user_id = p_user_id AND em.is_content_visible
       UNION ALL
       SELECT ei.event_id FROM users u
         JOIN event_invitees ei ON ei.email = lower(btrim(u.email))
        WHERE u.id = p_user_id)
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_user_mine_event_ids(bigint, timestamptz, timestamptz) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_user_mine_event_ids(bigint, timestamptz, timestamptz) TO theta_app;
