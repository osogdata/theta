-- ===========================================================================
-- OSO-2224: A SITE ADMIN RESETS A MEMBER'S TWO-STEP (spec D7.3)
-- ===========================================================================
--
-- After a video meeting with photo ID, an admin presses "Nulstil
-- totrinsbekræftelse" on the member in /admin: every factor and recovery code
-- goes. The rows' policies (0200) let only the account itself delete them,
-- and the delete must commit together with the security event, whose policy
-- wants the ADMIN as its actor. So one SECURITY DEFINER that checks the caller
-- itself: `app_is_platform_admin()`, which already answers false for a staff
-- session without recent two-step (the mask in 0200). Never the admin's own
-- account (their settings do that, with their own proof). Answers how many
-- factors were deleted; an account with none is left exactly as it was.
--
-- Expand-only: a new function the previous build never calls.

CREATE OR REPLACE FUNCTION app_admin_reset_two_step(p_user_id bigint) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
DECLARE
  n integer;
BEGIN
  IF NOT app_is_platform_admin() THEN
    RAISE EXCEPTION 'app_admin_reset_two_step: not a site admin' USING ERRCODE = '42501';
  END IF;
  IF p_user_id = app_current_user_id() THEN
    RAISE EXCEPTION 'app_admin_reset_two_step: not on one''s own account' USING ERRCODE = '42501';
  END IF;
  SELECT count(*) INTO n FROM two_step_factors WHERE user_id = p_user_id;
  IF n = 0 THEN
    RETURN 0;
  END IF;
  DELETE FROM two_step_recovery_codes WHERE user_id = p_user_id;
  DELETE FROM two_step_factors WHERE user_id = p_user_id;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END
$$;--> statement-breakpoint

REVOKE ALL ON FUNCTION app_admin_reset_two_step(bigint) FROM PUBLIC;--> statement-breakpoint

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'theta_app') THEN
    EXECUTE 'GRANT EXECUTE ON FUNCTION app_admin_reset_two_step(bigint) TO theta_app';
  END IF;
END $$;
