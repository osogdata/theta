-- A SELF-DELETED ACCOUNT NO LONGER RESETS THE MITID MOVE WAIT (2026-12-09).
-- With ON DELETE CASCADE an account's own deletion took its identity's row
-- along, and the next account to bind that identity counted as its first:
-- one MitID could hop between throwaway accounts with no wait at all. Now the
-- row outlives the account with no account attached (user_id NULL), keeps
-- when the identity last moved, and is forgotten 30 days later by the
-- nightly purge, which reads `unbound_at` (set here when the profile goes).
-- A holder that is gone counts as another account: binding the identity
-- again is a move, refused within 30 days of the last one.
ALTER TABLE "mitid_bindings" ALTER COLUMN "user_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "mitid_bindings" DROP CONSTRAINT "mitid_bindings_user_id_users_id_fk";--> statement-breakpoint
ALTER TABLE "mitid_bindings" ADD CONSTRAINT "mitid_bindings_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint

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
    SELECT b.user_id, b.moved_at INTO prev
      FROM mitid_bindings b
     WHERE b.cpr_hash = NEW.mitid_cpr_hash
       FOR UPDATE;
    IF FOUND AND prev.user_id IS DISTINCT FROM NEW.user_id
       AND prev.moved_at > now() - interval '30 days' THEN
      RAISE EXCEPTION 'this MitID moved to another account less than 30 days ago'
        USING ERRCODE = '23514', CONSTRAINT = 'mitid_move_cooldown';
    END IF;
    INSERT INTO mitid_bindings AS b (cpr_hash, user_id)
    VALUES (NEW.mitid_cpr_hash, NEW.user_id)
    ON CONFLICT (cpr_hash) DO UPDATE
       SET moved_at = CASE WHEN b.user_id IS DISTINCT FROM EXCLUDED.user_id THEN now() ELSE b.moved_at END,
           user_id = EXCLUDED.user_id,
           unbound_at = NULL;
  END IF;
  RETURN NULL;
END
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_track_mitid_binding() FROM PUBLIC;--> statement-breakpoint

DROP TRIGGER user_profiles_track_mitid_binding ON user_profiles;--> statement-breakpoint
CREATE TRIGGER user_profiles_track_mitid_binding
  AFTER INSERT OR UPDATE OF mitid_cpr_hash OR DELETE ON user_profiles
  FOR EACH ROW EXECUTE FUNCTION app_track_mitid_binding();--> statement-breakpoint

CREATE OR REPLACE FUNCTION app_mitid_move_available_at(p_hash text, p_user_id bigint)
RETURNS timestamptz
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT b.moved_at + interval '30 days'
    FROM mitid_bindings b
   WHERE b.cpr_hash = p_hash
     AND b.user_id IS DISTINCT FROM p_user_id
     AND b.moved_at > now() - interval '30 days'
$$;
