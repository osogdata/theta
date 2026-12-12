-- ===========================================================================
-- TOTRINSBEKRÆFTELSE: THE SETUP WIZARD AND THE OFFER AFTER SIGN-IN
-- ===========================================================================
--
-- 1. `two_step_factors.setup_session_id`: the FIRST factor is stored waiting
--    (the setup's last step, "Slå totrinsbekræftelse til", turns it on), set
--    to the session that made it. NULL = active, every row before this one
--    included. Only `POST /me/two-step/activate` from THAT session clears it;
--    a waiting factor never signs in, passes a step or makes a session
--    pending. ON DELETE CASCADE: when its session goes, a waiting factor goes
--    with it (it is never turned on by losing its session).
--
-- 2. `app_has_two_step` counts only active factors, and so does
--    `app_admin_reset_two_step` (same signatures and RETURNS; bodies from
--    0206 and 0207 otherwise unchanged).
--
-- 3. `sessions.setup_proven_at`: when this session last gave the account's
--    proof (password or mailed code) on a setup route. The setup asks no
--    proof again within 15 minutes of it or of the session's sign-in, so the
--    wizard's several calls do not each spend a mailed code. Written only by
--    an accepted proof.
--
-- 4. `users.two_step_offer_dismissals` / `two_step_offer_dismissed_at`: how
--    often, and when last, the person pressed "Ikke nu" on the offer after
--    sign-in (`Me.twoStepOffer`): shown again 30 days later, never after two.
--
-- Expand-only: the previous build inserts factors without the new column
-- (NULL, active, which is what it means by a factor) and never reads it.

SET LOCAL lock_timeout = '5s';--> statement-breakpoint

ALTER TABLE "two_step_factors" ADD COLUMN IF NOT EXISTS "setup_session_id" bigint;--> statement-breakpoint
ALTER TABLE "two_step_factors" DROP CONSTRAINT IF EXISTS "two_step_factors_setup_session_id_sessions_id_fk";--> statement-breakpoint
ALTER TABLE "two_step_factors" ADD CONSTRAINT "two_step_factors_setup_session_id_sessions_id_fk" FOREIGN KEY ("setup_session_id") REFERENCES "public"."sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "two_step_factors_setup_session_id_idx" ON "two_step_factors" USING btree ("setup_session_id") WHERE "two_step_factors"."setup_session_id" IS NOT NULL;--> statement-breakpoint

ALTER TABLE "sessions" ADD COLUMN IF NOT EXISTS "setup_proven_at" timestamp with time zone;--> statement-breakpoint

ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "two_step_offer_dismissals" smallint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "two_step_offer_dismissed_at" timestamp with time zone;--> statement-breakpoint

CREATE OR REPLACE FUNCTION app_has_two_step(p_user_id bigint) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER PARALLEL SAFE
  SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (SELECT 1 FROM two_step_factors f
                  WHERE f.user_id = p_user_id AND f.setup_session_id IS NULL)
$$;--> statement-breakpoint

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
  SELECT count(*) INTO n FROM two_step_factors WHERE user_id = p_user_id AND setup_session_id IS NULL;
  IF n = 0 THEN
    RETURN 0;
  END IF;
  DELETE FROM two_step_recovery_codes WHERE user_id = p_user_id;
  DELETE FROM two_step_factors WHERE user_id = p_user_id;
  RETURN n;
END
$$;
