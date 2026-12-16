-- ===========================================================================
-- WHO MAY INVITE TO A GROUP (2026-12-03)
-- ===========================================================================
--
-- Until now only a group's admins could invite somebody or make the open
-- invitation link. Now:
--
--   * a PUBLIC group: every active member may invite. Anybody can join a
--     public group anyway; an invitation only brings somebody to the door.
--   * a PRIVATE or HIDDEN group: the group chooses, on Administration ›
--     Invitationer — all members, moderators and admins, or admins only.
--
-- An invitation lets the person in without an application, so for a private
-- group this is a real widening. THE DEFAULT IS THE STRICT ONE: every group,
-- old and new, starts at `admins` and keeps today's rule until an admin
-- chooses otherwise.
--
-- `access.ts#canInvite` is the service-layer rule and `app_can_invite` below
-- is the same rule for the policies, so the route and the database cannot
-- disagree (the `canUploadDocument` pattern, drizzle/0056).

CREATE TYPE "public"."group_invite_policy" AS ENUM('members', 'moderators', 'admins');--> statement-breakpoint
ALTER TABLE "groups" ADD COLUMN "who_can_invite" "group_invite_policy" DEFAULT 'admins' NOT NULL;--> statement-breakpoint

-- Admins always. Otherwise an ACTIVE membership row (inheritance is the
-- admin arm), in a public group or one set to `members`; or a moderator in a
-- group set to `moderators`. Never a members-only sub-group's non-admins. Suspension is the service layer's (as for
-- posting: drizzle/0107 keeps it out of the policies).
CREATE OR REPLACE FUNCTION app_can_invite(p_group_id bigint) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER PARALLEL SAFE
  SET search_path = public, pg_temp
AS $$
  SELECT app_is_group_admin(p_group_id)
      OR EXISTS (
           SELECT 1 FROM groups g
            WHERE g.id = p_group_id
              AND g.deleted_at IS NULL
              -- A members-only sub-group stays with its admins: accepting
              -- its invitation also joins the parents (drizzle/0147).
              AND NOT (g.parent_id IS NOT NULL AND g.audience = 'members_only')
              AND (
                    ((g.privacy_level = 'public_group' OR g.who_can_invite = 'members')
                      AND app_is_active_member(p_group_id))
                 OR (g.who_can_invite = 'moderators' AND app_is_group_moderator(p_group_id))
              )
         )
$$;--> statement-breakpoint

COMMENT ON FUNCTION app_can_invite(bigint) IS
  'True when the viewer may invite to this group: an admin (inherited too); '
  'an active member of a public group or of one whose who_can_invite is '
  'members; a moderator where it is moderators; in a members-only sub-group '
  'only an admin. access.ts#canInvite is the '
  'same rule in the service layer.';--> statement-breakpoint

REVOKE ALL ON FUNCTION app_can_invite(bigint) FROM PUBLIC;--> statement-breakpoint

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'theta_app') THEN
    EXECUTE 'GRANT EXECUTE ON FUNCTION app_can_invite(bigint) TO theta_app';
  END IF;
END $$;--> statement-breakpoint

-- --- invites ----------------------------------------------------------------
-- 0006's policy, plus ONE narrow arm: an inviter who is not an admin reads and
-- writes the invitations THEY sent. Not the group's whole list: that would
-- hand every member who may invite the other invitations (and, through the
-- token read, a spent invitation's group). The list and deleting stay
-- admin-only in the routes too.
DROP POLICY IF EXISTS invites_all ON invites;--> statement-breakpoint
CREATE POLICY invites_all ON invites FOR ALL
  USING (
    app_current_user_id() IS NULL
    OR user_id = app_current_user_id()
    OR app_is_invited_address(email)
    OR app_is_group_admin(group_id)
    OR (invited_by_id = app_current_user_id() AND app_can_invite(group_id))
    OR app_is_staff()
  )
  WITH CHECK (
    app_current_user_id() IS NULL
    OR user_id = app_current_user_id()
    OR app_is_invited_address(email)
    OR app_is_group_admin(group_id)
    OR (invited_by_id = app_current_user_id() AND app_can_invite(group_id))
    OR app_is_staff()
  );--> statement-breakpoint

-- "Der er allerede sendt en invitation til denne e-mail." needs to know about
-- somebody ELSE's invitation, which the arm above hides. One boolean, for an
-- inviter only, keyed on the group and the address they typed.
CREATE OR REPLACE FUNCTION app_pending_invite_exists(p_group_id bigint, p_email text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER PARALLEL SAFE
  SET search_path = public, pg_temp
AS $$
  SELECT app_can_invite(p_group_id)
     AND EXISTS (
           SELECT 1 FROM invites i
            WHERE i.group_id = p_group_id
              AND lower(i.email) = lower(p_email)
              AND i.accepted_at IS NULL
              AND i.declined_at IS NULL
         )
$$;--> statement-breakpoint

REVOKE ALL ON FUNCTION app_pending_invite_exists(bigint, text) FROM PUBLIC;--> statement-breakpoint

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'theta_app') THEN
    EXECUTE 'GRANT EXECUTE ON FUNCTION app_pending_invite_exists(bigint, text) TO theta_app';
  END IF;
END $$;--> statement-breakpoint

-- --- group_invite_links -----------------------------------------------------
-- An inviter makes the group's one open link, or copies the live one.
-- Deleting it stays admin-only in the route.
DROP POLICY IF EXISTS group_invite_links_all ON group_invite_links;--> statement-breakpoint
CREATE POLICY group_invite_links_all ON group_invite_links FOR ALL
  USING (
    app_current_user_id() IS NULL
    OR app_can_invite(group_id)
    OR app_is_staff()
  )
  WITH CHECK (
    app_current_user_id() IS NULL
    OR app_can_invite(group_id)
    OR app_is_staff()
  );--> statement-breakpoint

-- --- memberships: the `invited` placeholder ---------------------------------
-- Inviting somebody who has an account writes their membership as `invited`,
-- which grants nothing until they accept. An inviter may write exactly that
-- row and nothing else; the admin arms of 0006/0017 are unchanged. Re-inviting
-- an EXPELLED person (an UPDATE) stays with admins: the route refuses anybody
-- else, so a member cannot undo a moderator's decision.
DROP POLICY IF EXISTS memberships_insert_invited ON memberships;--> statement-breakpoint
CREATE POLICY memberships_insert_invited ON memberships FOR INSERT
  WITH CHECK (
    status = 'invited'
    AND role = 'member'
    AND app_can_invite(group_id)
  );
