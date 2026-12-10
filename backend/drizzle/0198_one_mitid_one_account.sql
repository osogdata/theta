-- ===========================================================================
-- A MITID NEVER MOVES BETWEEN ACCOUNTS; ONE FREE NAME CHANGE (2026-12-10)
-- ===========================================================================
--
-- Replaces the two 30-day waits of 0193-0195.
--
-- 1. A MitID identity stays with the account it was first bound to. Binding
--    an identity whose `mitid_bindings` row names ANOTHER holder, or a holder
--    that deleted itself (user_id NULL, until the nightly purge forgets the
--    row 30 days later), is refused by the trigger, always: no wait runs out.
--    Only Theta's support frees an identity, by deleting its row ("Frigiv
--    MitID" on /admin) after clearing it from the account. The trigger's
--    refusal is a check violation named `mitid_bound_elsewhere`, which the
--    data layer maps to the same `409 cprAlreadyBound` the routes' pre-check
--    (`app_mitid_bound_elsewhere`) gives. `moved_at` is no longer written.
--
-- 2. `users.name_changes_left`: each account may change a name it already has
--    once, for free. Naming an unnamed account, turning a confirmed name on or
--    off, and the pick after MitID shows a new legal name are free; support
--    gives an extra change on /admin. Everyone starts with one.
--
-- 3. `email_tokens.prev_name_changes_left`: a name change's undo link (0197)
--    gives the change back, never beyond what the account had before it.
--
-- 4. `cooldown_resets` becomes the log of support's two actions: kind 'name'
--    (an extra name change given) and the new 'mitid_release'. Its note is
--    optional now: a release is confirmed in a dialog, not explained in a form.
--
-- Expand only: `users.name_changed_at`, `mitid_bindings.moved_at` and
-- `app_mitid_move_available_at` stay for the build still serving during the
-- deploy, and go in a later migration.

ALTER TABLE "users" ADD COLUMN "name_changes_left" smallint DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_name_changes_left_check" CHECK ("users"."name_changes_left" >= 0);--> statement-breakpoint
ALTER TABLE "email_tokens" ADD COLUMN "prev_name_changes_left" smallint;--> statement-breakpoint

ALTER TABLE "cooldown_resets" ALTER COLUMN "note" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "cooldown_resets" DROP CONSTRAINT "cooldown_resets_kind_check";--> statement-breakpoint
ALTER TABLE "cooldown_resets" ADD CONSTRAINT "cooldown_resets_kind_check" CHECK ("cooldown_resets"."kind" IN ('name', 'mitid_move', 'mitid_release'));--> statement-breakpoint

CREATE OR REPLACE FUNCTION app_track_mitid_binding()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  prev record;
BEGIN
  -- Unbound, or the profile deleted with its account: the clock for
  -- forgetting the identity starts. The account's own row, or one the
  -- account's deletion has already detached (cascades run in no set order).
  IF TG_OP IN ('UPDATE', 'DELETE') AND OLD.mitid_cpr_hash IS NOT NULL
     AND (TG_OP = 'DELETE' OR OLD.mitid_cpr_hash IS DISTINCT FROM NEW.mitid_cpr_hash) THEN
    UPDATE mitid_bindings
       SET unbound_at = now()
     WHERE cpr_hash = OLD.mitid_cpr_hash
       AND (user_id = OLD.user_id OR user_id IS NULL);
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN NULL;
  END IF;
  IF NEW.mitid_cpr_hash IS NOT NULL
     AND (TG_OP = 'INSERT' OR OLD.mitid_cpr_hash IS DISTINCT FROM NEW.mitid_cpr_hash) THEN
    SELECT b.user_id INTO prev
      FROM mitid_bindings b
     WHERE b.cpr_hash = NEW.mitid_cpr_hash
       FOR UPDATE;
    IF FOUND AND prev.user_id IS DISTINCT FROM NEW.user_id THEN
      RAISE EXCEPTION 'this MitID is bound to another account'
        USING ERRCODE = '23514', CONSTRAINT = 'mitid_bound_elsewhere';
    END IF;
    INSERT INTO mitid_bindings AS b (cpr_hash, user_id)
    VALUES (NEW.mitid_cpr_hash, NEW.user_id)
    ON CONFLICT (cpr_hash) DO UPDATE
       SET unbound_at = NULL;
  END IF;
  RETURN NULL;
END
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_track_mitid_binding() FROM PUBLIC;--> statement-breakpoint

-- Is this identity bound to an account other than `p_user_id`, or kept for
-- one that deleted itself? Says nothing but yes or no. The live holder is
-- also on `user_profiles`, which the routes read themselves.
CREATE OR REPLACE FUNCTION app_mitid_bound_elsewhere(p_hash text, p_user_id bigint)
RETURNS boolean
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM mitid_bindings b
     WHERE b.cpr_hash = p_hash
       AND b.user_id IS DISTINCT FROM p_user_id
  )
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_mitid_bound_elsewhere(text, bigint) FROM PUBLIC;--> statement-breakpoint

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'theta_app') THEN
    EXECUTE 'GRANT EXECUTE ON FUNCTION app_mitid_bound_elsewhere(text, bigint) TO theta_app';
  END IF;
END $$;
