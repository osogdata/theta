-- ===========================================================================
-- SOMEBODY WHO STOPS GOING TAKES THEIR "DELTAGER" NOTIFICATION WITH THEM
--
-- "Ada, Bo og 50 andre deltager i «Sommerfest»" is one bell row per (event,
-- type): it collapses every `eventRsvp` (1011) row an organiser has for the
-- event. Nothing removed a row when the person later answered "deltager
-- ikke", retracted their answer, was declined or was taken off the event, so
-- the row kept naming and counting people who no longer come. Now the row
-- goes when its actor is no longer going — the 0142 arrangement for
-- attendance requests, applied to sign-ups.
--
-- The same wall as 0139 and 0142: the rows belong to the ORGANISERS,
-- `notifications` is owner-only (drizzle/0004), and the write that settles it
-- is the attendee's or another organiser's. So a SECURITY DEFINER function,
-- as narrow as the case: type 1011 only, this event only, the given actors
-- only, and only where that actor holds NO `going` answer on the event any
-- more. That check is the function's own, so whatever a caller passes, it can
-- never remove the notification of somebody who is still going.
--
-- Returns the organisers who lost an UNREAD row: their badge moved, and the
-- caller syncs it after commit (`badge-sync.ts`). Read rows go too.
--
-- Expand-only: a new function, nothing an older pod calls is changed.
-- ===========================================================================

CREATE OR REPLACE FUNCTION app_withdraw_event_rsvp_notifications(
  p_event_id bigint,
  p_actor_ids bigint[]
)
RETURNS SETOF bigint
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  WITH organisers AS (
    SELECT e.author_id AS user_id FROM events e
     WHERE e.id = p_event_id AND e.author_id IS NOT NULL
    UNION
    SELECT ee.user_id FROM event_editors ee WHERE ee.event_id = p_event_id
  ), gone AS (
    DELETE FROM notifications n
     WHERE n.user_id IN (SELECT o.user_id FROM organisers o)
       AND n.notification_type = 1011
       AND n.data->>'event_id' = p_event_id::text
       AND n.actor_id = ANY (p_actor_ids)
       AND NOT EXISTS (
         SELECT 1 FROM event_rsvps r
          WHERE r.event_id = p_event_id
            AND r.user_id = n.actor_id
            AND r.status = 'going')
    RETURNING n.user_id, n.read
  )
  SELECT DISTINCT g.user_id FROM gone g WHERE NOT g.read;
$$;--> statement-breakpoint

COMMENT ON FUNCTION app_withdraw_event_rsvp_notifications(bigint, bigint[]) IS
  'Delete the organisers'' "deltager" notifications (1011) for this event from these actors, '
  'where the actor is no longer going (a no-op for one who is). SECURITY DEFINER because notifications '
  'are owner-only and the rows belong to the organisers. Returns who lost an unread row.';--> statement-breakpoint

REVOKE ALL ON FUNCTION app_withdraw_event_rsvp_notifications(bigint, bigint[]) FROM PUBLIC;--> statement-breakpoint

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'theta_app') THEN
    EXECUTE 'GRANT EXECUTE ON FUNCTION app_withdraw_event_rsvp_notifications(bigint, bigint[]) TO theta_app';
  END IF;
END $$;
