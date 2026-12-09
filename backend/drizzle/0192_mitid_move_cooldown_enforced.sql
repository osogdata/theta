-- THE 30-DAY MITID MOVE WAIT IS THE DATABASE'S TO KEEP (review of #198).
-- 0191's trigger only recorded moves; the routes asked
-- app_mitid_move_available_at first and then wrote. Two flows finishing at
-- the same moment could both read "no recent move" and both write. The
-- trigger now locks the identity's row and refuses a second move inside 30
-- days itself, raising a check violation named `mitid_move_cooldown`, which
-- the data layer maps to the same 409 the routes' own pre-check gives.
CREATE OR REPLACE FUNCTION app_track_mitid_binding()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  prev record;
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.mitid_cpr_hash IS NOT NULL
     AND OLD.mitid_cpr_hash IS DISTINCT FROM NEW.mitid_cpr_hash THEN
    UPDATE mitid_bindings
       SET unbound_at = now()
     WHERE cpr_hash = OLD.mitid_cpr_hash AND user_id = OLD.user_id;
  END IF;
  IF NEW.mitid_cpr_hash IS NOT NULL
     AND (TG_OP = 'INSERT' OR OLD.mitid_cpr_hash IS DISTINCT FROM NEW.mitid_cpr_hash) THEN
    SELECT b.user_id, b.moved_at INTO prev
      FROM mitid_bindings b
     WHERE b.cpr_hash = NEW.mitid_cpr_hash
       FOR UPDATE;
    IF FOUND AND prev.user_id <> NEW.user_id
       AND prev.moved_at > now() - interval '30 days' THEN
      RAISE EXCEPTION 'this MitID moved to another account less than 30 days ago'
        USING ERRCODE = '23514', CONSTRAINT = 'mitid_move_cooldown';
    END IF;
    INSERT INTO mitid_bindings AS b (cpr_hash, user_id)
    VALUES (NEW.mitid_cpr_hash, NEW.user_id)
    ON CONFLICT (cpr_hash) DO UPDATE
       SET moved_at = CASE WHEN b.user_id <> EXCLUDED.user_id THEN now() ELSE b.moved_at END,
           user_id = EXCLUDED.user_id,
           unbound_at = NULL;
  END IF;
  RETURN NULL;
END
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_track_mitid_binding() FROM PUBLIC;
