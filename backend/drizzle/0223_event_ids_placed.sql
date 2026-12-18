-- ===========================================================================
-- THE EVENTS THAT CAN STAND ON THE MAP, READ PAST RLS (OSO-2360)
-- ===========================================================================
--
-- `GET /events/map` draws every event in a window that has a map point: its
-- own pin, or a host group's pin the viewer could see (0220,
-- `app_event_group_pin`). Most events have neither, and every row the scan of
-- `events` read paid for `events`' own policy (a security-barrier qual, run
-- before any filter of ours) and for `eventFindable` before the map-point
-- join dropped it: 2.6 s at 10 % pinned in review.
--
-- So the map STARTS from this set, as the list's filters start from 0220's:
-- live events starting in the window [p_from, p_to) (NULL unbounded) with a
-- pin of their own, or with none and in a live pinned group whose pin the
-- session's viewer could be shown (not Skjult, or one they are an effective
-- member of). Pinned groups are few, so that arm starts from them. Only the
-- first `p_limit` in the map's order (`starts_at`, then id; newest first when
-- `p_past`), so the map reads a bounded prefix of time however many events
-- are pinned, and knows from a full set that it may have stopped early.
--
-- It is a SUPERSET of that prefix, ids only: the caller ANDs it with
-- `eventFindable` and the exact map-point join, so it decides which rows are
-- looked at, never which are shown or where. It takes no user and has no
-- guard, as 0220's `app_event_ids_near`, for the same reason: it returns no
-- title, time or place, and its one caller drops every id `eventFindable`
-- does not admit.
--
-- Expand-only: a new function the previous build never calls.

CREATE FUNCTION app_event_ids_placed(
  p_from timestamptz, p_to timestamptz, p_past boolean, p_limit integer
) RETURNS SETOF bigint
  LANGUAGE sql STABLE SECURITY DEFINER PARALLEL SAFE ROWS 4000
  SET search_path = public, pg_temp
AS $$
  SELECT placed.id FROM (
    SELECT e.id, e.starts_at
      FROM events e
     WHERE e.deleted_at IS NULL
       AND e.location_lat IS NOT NULL
       AND (p_from IS NULL OR e.starts_at >= p_from)
       AND (p_to IS NULL OR e.starts_at < p_to)
    UNION
    SELECT e.id, e.starts_at
      FROM groups g
      JOIN event_groups eg ON eg.group_id = g.id
      JOIN events e ON e.id = eg.event_id
     WHERE g.location_lat IS NOT NULL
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
  ) placed
   ORDER BY CASE WHEN p_past THEN NULL ELSE placed.starts_at END,
            CASE WHEN p_past THEN placed.starts_at END DESC,
            CASE WHEN p_past THEN NULL ELSE placed.id END,
            CASE WHEN p_past THEN placed.id END DESC
   LIMIT p_limit
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_event_ids_placed(timestamptz, timestamptz, boolean, integer) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_event_ids_placed(timestamptz, timestamptz, boolean, integer) TO theta_app;
