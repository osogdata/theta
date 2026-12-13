-- EVERY MITID IDENTITY AN ACCOUNT HAS HELD (OSO-2214).
--
-- A staff suspension or deletion bars the person's MitID identity
-- (`banned_identities`, 0187) by copying the hash on the profile. A MitID
-- never moves between accounts by itself (0201), but an account can still
-- hold more than one over its life: support's "Frigiv MitID" frees the
-- identity from the account (which may then verify with another one, while
-- the freed one binds elsewhere), and an account that holds one identity can
-- verify again with a different one. A ban now reaches every MitID identity
-- the account has held, not only the one it holds today.
--
-- 1. `mitid_identity_history`: one row per (account, identity) the account
--    was ever bound to. Written ONLY by 0196's binding trigger on
--    `user_profiles` (`app_track_mitid_binding`, here with one more insert),
--    so the verification routes and any later path are all covered. Kept for
--    as long as the account exists: `ON DELETE CASCADE`, so an account's own
--    deletion keeps nothing here (a staff deletion keeps the hashes in
--    `banned_identities`, which it writes before the account goes).
--    `mitid_bindings` cannot hold this: it has one row per identity, naming
--    its holder, and support's release deletes it. Read only by the two
--    SECURITY DEFINER ban functions; RLS admits platform admins alone.
--
-- 2. `app_ban_identities_of`: 0187's body, plus the history. Same signature.
--
-- 3. `app_lift_identity_bans_of`: lifts what the ban wrote, history included.
--    Same signature.
--
-- An identity may be in several accounts' histories (support freed it from
-- one, and another bound it), and `banned_identities` has one row per
-- identity, so a suspension's row serves every account still suspended that
-- has held it: its `until` is the latest of their ends, and lifting one
-- suspension recomputes it from the others instead of deleting it. Both
-- functions lock the account's row, then take an advisory lock per identity,
-- so two staff actions on accounts that share an identity cannot interleave,
-- and two on one account cannot deadlock.
--
-- "Verificeret af Theta" (`theta_verifications`) is unchanged: a staff grant,
-- with its own audit rows.

-- Locks first, as 0205 does: the FK below needs SHARE ROW EXCLUSIVE on
-- "users", and the backfill must see every binding. The migrator runs the
-- batch as one transaction, so until it commits live verifications still run
-- 0202's trigger body (no history insert); holding "user_profiles" and
-- "mitid_bindings" makes them wait and then run the new one. 5 s at most;
-- past that the batch fails cleanly and the Job can run again.
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
LOCK TABLE "users", "user_profiles", "mitid_bindings" IN SHARE ROW EXCLUSIVE MODE;--> statement-breakpoint

CREATE TABLE "mitid_identity_history" (
	"user_id" bigint NOT NULL,
	"mitid_cpr_hash" text NOT NULL,
	"first_bound_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mitid_identity_history_user_id_mitid_cpr_hash_pk" PRIMARY KEY("user_id","mitid_cpr_hash")
);
--> statement-breakpoint
ALTER TABLE "mitid_identity_history" ADD CONSTRAINT "mitid_identity_history_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "mitid_identity_history_mitid_cpr_hash_idx" ON "mitid_identity_history" USING btree ("mitid_cpr_hash");--> statement-breakpoint

ALTER TABLE mitid_identity_history ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE mitid_identity_history FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY mitid_identity_history_platform_admin ON mitid_identity_history FOR ALL
  USING (app_is_platform_admin())
  WITH CHECK (app_is_platform_admin());--> statement-breakpoint

-- 0202's body, plus the history insert after the binding is recorded.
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
    INSERT INTO mitid_identity_history (user_id, mitid_cpr_hash)
    VALUES (NEW.user_id, NEW.mitid_cpr_hash)
    ON CONFLICT DO NOTHING;
    PERFORM app_apply_carried_exclusions('mitid', NEW.mitid_cpr_hash, NEW.user_id);
  END IF;
  RETURN NULL;
END
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_track_mitid_binding() FROM PUBLIC;--> statement-breakpoint

-- Every identity bound today (`verified_at` is the best "first bound" known),
-- and every one a binding row still names for an account that no longer
-- holds it (unbound before 0201, or replaced by another identity; until the
-- nightly purge forgets the row).
INSERT INTO mitid_identity_history (user_id, mitid_cpr_hash, first_bound_at)
SELECT p.user_id, p.mitid_cpr_hash, coalesce(p.verified_at, now())
  FROM user_profiles p
 WHERE p.mitid_cpr_hash IS NOT NULL
ON CONFLICT DO NOTHING;--> statement-breakpoint
INSERT INTO mitid_identity_history (user_id, mitid_cpr_hash)
SELECT b.user_id, b.cpr_hash
  FROM mitid_bindings b
 WHERE b.user_id IS NOT NULL
ON CONFLICT DO NOTHING;--> statement-breakpoint

-- The latest end among the accounts OTHER than `p_except` that are suspended
-- now and have held this MitID identity: 'infinity' for "until lifted"
-- (`users.suspended_till` 9999-12-31, `SUSPENDED_UNTIL_LIFTED`), NULL if
-- there are none. Only the two functions below call it.
CREATE OR REPLACE FUNCTION app_mitid_suspended_till(p_hash text, p_except bigint)
RETURNS timestamptz
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT max(CASE WHEN u.suspended_till >= timestamptz '9999-12-31 00:00:00+00'
                  THEN timestamptz 'infinity' ELSE u.suspended_till END)
    FROM users u
   WHERE u.id <> p_except
     AND u.suspended_till > now()
     AND u.id IN (SELECT m.user_id FROM mitid_identity_history m WHERE m.mitid_cpr_hash = p_hash
                  UNION
                  SELECT p.user_id FROM user_profiles p WHERE p.mitid_cpr_hash = p_hash)
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_mitid_suspended_till(text, bigint) FROM PUBLIC;--> statement-breakpoint

-- 0187's body, one identity at a time: the MitID arm also takes every
-- identity in the history, and a suspension's `until` is the latest of this
-- suspension's and every other live one on the same identity.
CREATE OR REPLACE FUNCTION app_ban_identities_of(p_user_id bigint, p_action text, p_until timestamptz)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  r record;
  v_until timestamptz;
BEGIN
  IF NOT app_is_platform_admin() THEN
    RAISE EXCEPTION 'app_ban_identities_of: platform admins only' USING ERRCODE = '42501';
  END IF;
  -- The account's row first, then the identities: the order the suspend route
  -- already takes them in (it writes `suspended_till` before it bans), so two
  -- staff acting on one account at once wait instead of deadlocking. NO KEY
  -- UPDATE, the lock that UPDATE itself takes: a plain FOR UPDATE would also
  -- wait on the member's own FK inserts (KEY SHARE) and could deadlock with them.
  PERFORM 1 FROM users WHERE id = p_user_id FOR NO KEY UPDATE;
  FOR r IN
    SELECT h.kind, h.hash
      FROM (
        SELECT 'mitid' AS kind, p.mitid_cpr_hash AS hash
          FROM user_profiles p
         WHERE p.user_id = p_user_id AND p.mitid_cpr_hash IS NOT NULL
        UNION
        SELECT 'mitid', m.mitid_cpr_hash
          FROM mitid_identity_history m
         WHERE m.user_id = p_user_id
        UNION
        SELECT 'cpr', v.cpr_hash
          FROM theta_verifications v
         WHERE v.user_id = p_user_id AND v.revoked_at IS NULL AND v.cpr_hash IS NOT NULL
      ) h
     ORDER BY h.kind, h.hash
  LOOP
    PERFORM pg_advisory_xact_lock(hashtextextended('banned_identity:' || r.kind || ':' || r.hash, 0));
    v_until := p_until;
    IF p_action = 'suspended' AND r.kind = 'mitid' THEN
      v_until := nullif(greatest(coalesce(p_until, timestamptz 'infinity'),
                                 app_mitid_suspended_till(r.hash, p_user_id)),
                        timestamptz 'infinity');
    END IF;
    INSERT INTO banned_identities AS b (kind, hash, until, action, created_by_id)
    VALUES (r.kind, r.hash, v_until, p_action, app_current_user_id())
    ON CONFLICT (kind, hash) DO UPDATE
       SET until = EXCLUDED.until,
           action = EXCLUDED.action,
           created_by_id = EXCLUDED.created_by_id,
           created_at = now()
     WHERE b.action <> 'deleted' OR EXCLUDED.action = 'deleted';
  END LOOP;
END
$$;--> statement-breakpoint

-- Lifting a suspension, one identity at a time, history included. A
-- deletion's row is never touched. A suspension's row goes when no other
-- account still suspended has held the identity; otherwise it keeps the
-- latest of their ends. (The route lifts before it clears the person's own
-- `suspended_till`, hence `p_except`.) Support cannot release a barred
-- identity, but a suspended account can delete itself
-- (`app_delete_account`). Its history then cascades away, so a later lift of
-- another account that held the same identity may end the bar before the
-- deleted account's suspension would have. Accepted as a rare edge.
CREATE OR REPLACE FUNCTION app_lift_identity_bans_of(p_user_id bigint)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  r record;
  v_until timestamptz;
BEGIN
  IF NOT app_is_platform_admin() THEN
    RAISE EXCEPTION 'app_lift_identity_bans_of: platform admins only' USING ERRCODE = '42501';
  END IF;
  -- The account's row first, then the identities: the order the suspend route
  -- already takes them in (it writes `suspended_till` before it bans), so two
  -- staff acting on one account at once wait instead of deadlocking. NO KEY
  -- UPDATE, the lock that UPDATE itself takes: a plain FOR UPDATE would also
  -- wait on the member's own FK inserts (KEY SHARE) and could deadlock with them.
  PERFORM 1 FROM users WHERE id = p_user_id FOR NO KEY UPDATE;
  FOR r IN
    SELECT h.kind, h.hash
      FROM (
        SELECT 'mitid' AS kind, p.mitid_cpr_hash AS hash
          FROM user_profiles p
         WHERE p.user_id = p_user_id AND p.mitid_cpr_hash IS NOT NULL
        UNION
        SELECT 'mitid', m.mitid_cpr_hash
          FROM mitid_identity_history m
         WHERE m.user_id = p_user_id
        UNION
        SELECT 'cpr', v.cpr_hash
          FROM theta_verifications v
         WHERE v.user_id = p_user_id AND v.revoked_at IS NULL AND v.cpr_hash IS NOT NULL
      ) h
     ORDER BY h.kind, h.hash
  LOOP
    PERFORM pg_advisory_xact_lock(hashtextextended('banned_identity:' || r.kind || ':' || r.hash, 0));
    -- A CPR row goes directly: a CPR hash has one live grant and no history.
    -- If CPR ever gets a history, it needs the same recompute as MitID.
    v_until := CASE WHEN r.kind = 'mitid' THEN app_mitid_suspended_till(r.hash, p_user_id) END;
    IF v_until IS NULL THEN
      DELETE FROM banned_identities b
       WHERE b.kind = r.kind AND b.hash = r.hash AND b.action = 'suspended';
    ELSE
      UPDATE banned_identities b
         SET until = nullif(v_until, timestamptz 'infinity')
       WHERE b.kind = r.kind AND b.hash = r.hash AND b.action = 'suspended';
    END IF;
  END LOOP;
END
$$;
--> statement-breakpoint

-- A suspension live as this runs barred only the identity on the profile.
-- Bar the rest of each such account's history too, until the latest live
-- end among the accounts that have held it (-1: no account excepted).
INSERT INTO banned_identities AS b (kind, hash, until, action, created_by_id)
SELECT 'mitid', h.hash, nullif(app_mitid_suspended_till(h.hash, -1), timestamptz 'infinity'), 'suspended', NULL
  FROM (SELECT DISTINCT m.mitid_cpr_hash AS hash
          FROM mitid_identity_history m
          JOIN users u ON u.id = m.user_id
         WHERE u.suspended_till > now()) h
ON CONFLICT (kind, hash) DO UPDATE
   SET until = EXCLUDED.until
 WHERE b.action = 'suspended';
