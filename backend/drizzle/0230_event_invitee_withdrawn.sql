-- ===========================================================================
-- TAKING BACK AN INVITE BY NAME (OSO-2342, Kontakter R14 decision 1)
-- ===========================================================================
--
-- An organizer may take a named invite back (`DELETE /events/{id}/people-invites/{userId}`),
-- as an e-mail address can be taken off the list: the person is no longer on
-- it, so on an invite-only event the invite no longer lets them in. Nobody is
-- told, no RSVP is touched, and the `event_invitation` they got stays.
--
--   THE ROW     stays, stamped `withdrawn_at`. Deleting it would refund the
--               organizer's daily caps (counted from these rows by
--               `invited_by_id` + `created_at`) and let a re-invite tell the
--               person a second time (the unique `(event_id, user_id)` key is
--               what makes "one notification per event, ever"). A re-invite
--               clears the stamp on the same row: no new cap row, no message.
--
--   THE ARM     `app_viewer_is_invited`, `app_user_is_invited` and Mine's set
--               `app_user_mine_event_ids` (each redefined from its latest
--               version, in 0228_event_invitees_by_name) read the named row
--               only while it is not withdrawn. Same signatures, same
--               RETURNS; only narrower. The e-mail arm is untouched.
--
-- SAFE TO RUN TWICE (stage re-runs it: it was 0228 and 0229 before the base's renumbers):
-- ADD COLUMN IF NOT EXISTS and CREATE OR REPLACE throughout.
--
--   UNCHANGED   `app_event_invitable` (reads no invite row), the e-mail list's
--               replace (touches no named row), the cap count (keeps counting
--               withdrawn rows), the nightly purge and the account cascade
--               (take both alike).
--
-- EXPAND-ONLY. The previous build never withdraws, so while it still serves it
-- only lists a row a new pod withdrew in those minutes; access already follows
-- the functions below.

SET LOCAL lock_timeout = '5s';--> statement-breakpoint

ALTER TABLE event_invitees ADD COLUMN IF NOT EXISTS withdrawn_at timestamp with time zone;--> statement-breakpoint

CREATE OR REPLACE FUNCTION app_viewer_is_invited(p_event_id bigint) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER PARALLEL SAFE
  SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM events e
      JOIN users u ON u.id = nullif(current_setting('app.user_id', true), '')::bigint
     WHERE e.id = p_event_id
       AND e.invite_only
       AND u.active
       AND NOT u.staged
       AND u.deleted_at IS NULL
       AND (EXISTS (SELECT 1 FROM event_invitees ei
                     WHERE ei.event_id = e.id AND ei.email = lower(btrim(u.email)))
            OR EXISTS (SELECT 1 FROM event_invitees ei
                        WHERE ei.event_id = e.id AND ei.user_id = u.id AND ei.withdrawn_at IS NULL))
  )
$$;--> statement-breakpoint

CREATE OR REPLACE FUNCTION app_user_is_invited(p_event_id bigint, p_user_id bigint)
  RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER PARALLEL SAFE
  SET search_path = public, pg_temp
AS $$
  SELECT coalesce(p_user_id = nullif(current_setting('app.user_id', true), '')::bigint
          OR session_user <> 'theta_app', false)
     AND EXISTS (
       SELECT 1 FROM events e
         JOIN users u ON u.id = p_user_id
        WHERE e.id = p_event_id
          AND e.invite_only
          AND u.active
          AND NOT u.staged
          AND u.deleted_at IS NULL
          AND (EXISTS (SELECT 1 FROM event_invitees ei
                        WHERE ei.event_id = e.id AND ei.email = lower(btrim(u.email)))
               OR EXISTS (SELECT 1 FROM event_invitees ei
                           WHERE ei.event_id = e.id AND ei.user_id = u.id AND ei.withdrawn_at IS NULL))
     )
$$;--> statement-breakpoint

CREATE OR REPLACE FUNCTION app_user_mine_event_ids(p_user_id bigint, p_from timestamptz, p_to timestamptz)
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
        WHERE u.id = p_user_id
       UNION ALL
       SELECT ein.event_id FROM event_invitees ein
        WHERE ein.user_id = p_user_id AND ein.withdrawn_at IS NULL)
$$;
