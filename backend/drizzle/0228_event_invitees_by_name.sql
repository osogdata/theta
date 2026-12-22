-- ===========================================================================
-- EVENT INVITES BY NAME — "Inviter personer" (OSO-2342, Kontakter D10)
-- ===========================================================================
--
-- An event's organizers may invite named Theta users, on any event. The
-- invitation is a row on the EXISTING invite list, `event_invitees`, with a
-- `user_id` instead of an `email`: on an invite-only event it opens the event
-- exactly as an e-mail row does, through the same two functions, and on any
-- other event it opens nothing (as an e-mail row on an event that is not
-- invite-only opens nothing). One row per person per event is also what makes
-- "one notification per event, ever" a unique key rather than a lookup.
--
--   THE ROW     `email` OR `user_id`, never both, never neither. The named
--               row cascades with the account (no change to
--               `app_delete_account`); the nightly purge of a past event's
--               list takes both kinds. `invited_by_id` and `stranger` (the
--               person shared no group and was no contact of the organizer)
--               are what the 30-a-day cap on invites to strangers counts.
--
--   THE ARM     `app_viewer_is_invited` (0126) and its per-user twin
--               `app_user_is_invited` (0184) gain one EXISTS on
--               `(event_id, user_id)`. Same signatures, same RETURNS boolean;
--               only wider. So does Mine's set, `app_user_mine_event_ids`
--               (0220): a named invite is one of the person's own events.
--
--   THE GATE    `app_event_invitable(event, user)`: may the session's user,
--               an organizer, invite this person? Anybody, to a groupless
--               event or to one a stranger could open through its groups
--               (not members-only, or invite-only, which the invite opens).
--               Otherwise only an active member of one of its live groups
--               that the ORGANIZER is an active member of too: an invitation
--               never pierces a closed group or a members-only event, and
--               never tells an organizer who is in a co-host group they are
--               not in. SECURITY DEFINER because those groups and their
--               members are not all the organizer's to read; it answers only
--               an organizer (`app_can_manage_event`).
--
-- EXPAND-ONLY, with one window: `email` becomes nullable while the previous
-- build is still serving. That build never writes a named row, but during the
-- rolling deploy it may READ one a new pod wrote: its `GET …/invitees` would
-- then list a null address (a 500 for that organizer), and its
-- `PUT …/invitees` with an EMPTY list would delete the named rows too. Both
-- need a named invite made within the minutes the old pods still serve, and
-- both are right again once they are gone (0126 accepted the same kind of
-- window).

SET LOCAL lock_timeout = '5s';--> statement-breakpoint

ALTER TABLE event_invitees ALTER COLUMN email DROP NOT NULL;--> statement-breakpoint
ALTER TABLE event_invitees ADD COLUMN IF NOT EXISTS user_id bigint;--> statement-breakpoint
ALTER TABLE event_invitees DROP CONSTRAINT IF EXISTS event_invitees_user_id_users_id_fk;--> statement-breakpoint
ALTER TABLE event_invitees ADD CONSTRAINT event_invitees_user_id_users_id_fk
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE NOT VALID;--> statement-breakpoint
ALTER TABLE event_invitees VALIDATE CONSTRAINT event_invitees_user_id_users_id_fk;--> statement-breakpoint
ALTER TABLE event_invitees DROP CONSTRAINT IF EXISTS event_invitees_email_or_user;--> statement-breakpoint
ALTER TABLE event_invitees ADD CONSTRAINT event_invitees_email_or_user
  CHECK (num_nonnulls(email, user_id) = 1) NOT VALID;--> statement-breakpoint
ALTER TABLE event_invitees VALIDATE CONSTRAINT event_invitees_email_or_user;--> statement-breakpoint
ALTER TABLE event_invitees ADD COLUMN IF NOT EXISTS invited_by_id bigint;--> statement-breakpoint
ALTER TABLE event_invitees DROP CONSTRAINT IF EXISTS event_invitees_invited_by_id_users_id_fk;--> statement-breakpoint
ALTER TABLE event_invitees ADD CONSTRAINT event_invitees_invited_by_id_users_id_fk
  FOREIGN KEY (invited_by_id) REFERENCES users(id) ON DELETE SET NULL NOT VALID;--> statement-breakpoint
ALTER TABLE event_invitees VALIDATE CONSTRAINT event_invitees_invited_by_id_users_id_fk;--> statement-breakpoint
ALTER TABLE event_invitees ADD COLUMN IF NOT EXISTS stranger boolean NOT NULL DEFAULT false;--> statement-breakpoint
-- The organizer's invites of the last day, for the cap (and the SET NULL).
CREATE INDEX IF NOT EXISTS event_invitees_invited_by_id_created_at_idx ON event_invitees (invited_by_id, created_at);--> statement-breakpoint
-- One row per person per event: the re-invite that tells nobody again.
CREATE UNIQUE INDEX IF NOT EXISTS event_invitees_event_id_user_id_key ON event_invitees (event_id, user_id);--> statement-breakpoint
-- The account cascade.
CREATE INDEX IF NOT EXISTS event_invitees_user_id_idx ON event_invitees (user_id);--> statement-breakpoint

-- ── the listed arm: 0126's, plus the named row ──────────────────────────────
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
                        WHERE ei.event_id = e.id AND ei.user_id = u.id))
  )
$$;--> statement-breakpoint

-- 0184's per-user twin, the same arm added.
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
                           WHERE ei.event_id = e.id AND ei.user_id = u.id))
     )
$$;--> statement-breakpoint

-- ── the gate: never through a closed group ──────────────────────────────────
CREATE OR REPLACE FUNCTION app_event_invitable(p_event_id bigint, p_user_id bigint)
  RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER PARALLEL SAFE
  SET search_path = public, pg_temp
AS $$
  SELECT app_can_manage_event(p_event_id)
     AND EXISTS (
       SELECT 1 FROM events e
        WHERE e.id = p_event_id
          AND (
            e.groupless
            -- What a stranger could open through the event's groups, or what the invite opens.
            OR ((NOT e.is_private OR e.invite_only) AND app_user_sees_event_groups(e.id, NULL, false))
            -- Otherwise a fellow member, in a live group of the event both are in.
            OR EXISTS (SELECT 1 FROM event_groups eg
                         JOIN groups g ON g.id = eg.group_id AND g.deleted_at IS NULL
                         JOIN memberships theirs ON theirs.group_id = eg.group_id
                         JOIN memberships mine ON mine.group_id = eg.group_id
                        WHERE eg.event_id = e.id
                          AND theirs.user_id = p_user_id AND theirs.status = 'active'
                          AND mine.user_id = app_current_user_id() AND mine.status = 'active')
          )
     )
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_event_invitable(bigint, bigint) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_event_invitable(bigint, bigint) TO theta_app;--> statement-breakpoint

-- ── Mine's set (0220): the named invite as well as the e-mail one ───────────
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
       SELECT ein.event_id FROM event_invitees ein WHERE ein.user_id = p_user_id)
$$;
