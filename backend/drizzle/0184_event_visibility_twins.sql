-- Per-event, per-USER twins of two event visibility arms, so that
-- src/db/visibility.ts can stop reading `event_groups` and `event_invitees`
-- inline (2026-12-07, launch evening).
--
-- WHY: read inline, those tables run their RLS policies. The planner hashed
-- the arms, so `event_groups`' policy (`app_can_see_event OR
-- app_event_is_public`, 0102) and `event_invitees`' (`app_can_manage_event`)
-- ran on EVERY row of the table: 1.2 s + 450 ms + 410 ms of a 2.2 s event
-- list. These are definer reads of the same rows, one index probe per event.
-- For a row they find, the policy's own arm already admits it, so no answer
-- changes.
--
-- THE USER IS AN ARGUMENT, not the session's `app.user_id`. The caller's
-- `viewerId` is not always the session's: `publiclyVisibleEvents` asks the
-- anonymous question (NULL) inside a signed-in transaction, and jobs under
-- `withSystemData` (theta_owner, no `app.user_id`) pass a recipient's id.
-- THE GUARD keeps theta_app from asking about anybody else: as theta_app the
-- user must be the session's own, or NULL (which no membership or invitation
-- matches). theta_owner, the jobs' login, reads these tables past RLS anyway.
DROP FUNCTION IF EXISTS app_group_event_ids(bigint);--> statement-breakpoint

-- `groupVisible` over the event's groups (`p_members_only` = false; the
-- `eventListed` "through any group" arm), or `effectiveMembership` over them
-- (`p_members_only` = true; the arm for a private event).
CREATE OR REPLACE FUNCTION app_user_sees_event_groups(
  p_event_id bigint, p_user_id bigint, p_members_only boolean
) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER PARALLEL SAFE
  SET search_path = public, pg_temp
AS $$
  SELECT coalesce(p_user_id IS NULL
          OR p_user_id = nullif(current_setting('app.user_id', true), '')::bigint
          OR session_user <> 'theta_app', false)
     AND EXISTS (
       SELECT 1 FROM event_groups eg
        WHERE eg.event_id = p_event_id
          AND (EXISTS (SELECT 1 FROM effective_memberships em
                        WHERE em.group_id = eg.group_id
                          AND em.user_id = p_user_id
                          AND em.is_content_visible)
               OR (NOT p_members_only
                   AND EXISTS (SELECT 1 FROM groups g
                                WHERE g.id = eg.group_id
                                  AND g.deleted_at IS NULL
                                  AND g.privacy_level = 'public_group'
                                  AND (g.parent_id IS NULL OR g.audience = 'open'
                                       OR app_user_in_group(g.parent_id, p_user_id)))))
     )
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_user_sees_event_groups(bigint, bigint, boolean) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_user_sees_event_groups(bigint, bigint, boolean) TO theta_app;--> statement-breakpoint

-- `app_viewer_is_invited` (0126) for a given user: on an invite-only event's
-- list, by `lower(btrim(email))`, with an active, non-staged, undeleted account.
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
         JOIN event_invitees ei ON ei.event_id = e.id AND ei.email = lower(btrim(u.email))
        WHERE e.id = p_event_id
          AND e.invite_only
          AND u.active
          AND NOT u.staged
          AND u.deleted_at IS NULL
     )
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_user_is_invited(bigint, bigint) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_user_is_invited(bigint, bigint) TO theta_app;
