-- THE GROUP'S PICTURE ON A PERSONAL INVITATION'S PAGE.
--
-- With open sign-up the invitation pages look alike: the group's square
-- picture, "Du er blevet inviteret til {gruppe}" and who invited you. The open
-- link already has its picture (0151); this gives a personal invitation the
-- same. Who invited is `invites.invited_by_id`, which 0027's
-- `app_invite_by_token_hash` already returns.
--
-- A NEW FUNCTION, NOT A WIDER 0027 ONE, for 0151's reason: a changed RETURNS
-- shape breaks the rollout window, when the old pods still read the old
-- columns. Token-keyed and SECURITY DEFINER for 0027's: the reader may be
-- signed out, and the group Skjult. It returns nothing once the invitation is
-- accepted or declined, or the group is deleted — the same rows 0027 returns.

CREATE OR REPLACE FUNCTION app_invite_preview_by_token_hash(p_token_hash text)
RETURNS TABLE (
  cover_image_id bigint
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT g.cover_image_id
  FROM invites i
  JOIN groups g ON g.id = i.group_id
  WHERE i.token_hash = p_token_hash
    AND i.accepted_at IS NULL
    AND i.declined_at IS NULL
    AND g.deleted_at IS NULL
$$;--> statement-breakpoint

REVOKE ALL ON FUNCTION app_invite_preview_by_token_hash(text) FROM PUBLIC;--> statement-breakpoint

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'theta_app') THEN
    EXECUTE 'GRANT EXECUTE ON FUNCTION app_invite_preview_by_token_hash(text) TO theta_app';
  END IF;
END $$;
