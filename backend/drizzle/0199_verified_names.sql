-- ===========================================================================
-- "NAVN BEKRÆFTET": A NAME CHECKED AGAINST MITID OR AN ID (2026-12-09)
-- ===========================================================================
--
-- A verified person may turn on a confirmed name. Their legal name comes from
-- MitID's `name` claim, or a Theta staff member types it from the ID shown in
-- the verification meeting. They then show one of its words as their first
-- name and a later word as their last name. Everyone signed in sees a blue
-- badge by the name, and the full legal name on their profile and hover card.
--
-- 1. `verified_names`: the legal name, ONLY WHILE THE CONFIRMED NAME IS ON.
--    Turning it off deletes the row; so do unbinding the MitID (or its moving
--    to another account) and the revoking of a Theta grant, by trigger, so no
--    code path can leave a legal name behind its source.
-- 2. `users.name_verified`: the badge's flag, kept by trigger from (1). Every
--    reader that names a person already selects from `users`; a column there
--    is one more field in each, where a subquery would be one more join.

ALTER TABLE "users" ADD COLUMN "name_verified" boolean DEFAULT false NOT NULL;--> statement-breakpoint

CREATE TABLE "verified_names" (
	"user_id" bigint PRIMARY KEY NOT NULL,
	"legal_name" text NOT NULL,
	"source" text NOT NULL,
	"set_by_id" bigint,
	"confirmed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "verified_names_source_check" CHECK ("verified_names"."source" IN ('mitid', 'theta')),
	CONSTRAINT "verified_names_legal_name_check" CHECK (btrim("verified_names"."legal_name") <> '' AND length("verified_names"."legal_name") <= 300)
);
--> statement-breakpoint
ALTER TABLE "verified_names" ADD CONSTRAINT "verified_names_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "verified_names" ADD CONSTRAINT "verified_names_set_by_id_users_id_fk" FOREIGN KEY ("set_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint

-- Read: anyone (the profile shows it, as `user_profiles` is read). Write: the
-- person themself, or a platform admin (the Theta path).
ALTER TABLE verified_names ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE verified_names FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY verified_names_select ON verified_names FOR SELECT USING (true);--> statement-breakpoint
CREATE POLICY verified_names_write ON verified_names FOR ALL
  USING (user_id = app_current_user_id() OR app_is_platform_admin())
  WITH CHECK (user_id = app_current_user_id() OR app_is_platform_admin());--> statement-breakpoint

-- The flag follows the row.
CREATE OR REPLACE FUNCTION app_sync_name_verified()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    -- `updated_at` too: an open chat thread notices a person changing by it.
    UPDATE users SET name_verified = false, updated_at = now() WHERE id = OLD.user_id AND name_verified;
  ELSE
    UPDATE users SET name_verified = true, updated_at = now() WHERE id = NEW.user_id AND NOT name_verified;
  END IF;
  RETURN NULL;
END
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_sync_name_verified() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER verified_names_sync_flag
  AFTER INSERT OR DELETE ON verified_names
  FOR EACH ROW EXECUTE FUNCTION app_sync_name_verified();--> statement-breakpoint

-- A MitID-sourced name goes with the MitID: unbound, moved to another account
-- (the takeover clears the old holder first), or the profile deleted.
CREATE OR REPLACE FUNCTION app_drop_mitid_verified_name()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF OLD.mitid_cpr_hash IS NOT NULL
     AND (TG_OP = 'DELETE' OR OLD.mitid_cpr_hash IS DISTINCT FROM NEW.mitid_cpr_hash) THEN
    DELETE FROM verified_names WHERE user_id = OLD.user_id AND source = 'mitid';
  END IF;
  RETURN NULL;
END
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_drop_mitid_verified_name() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER user_profiles_drop_mitid_verified_name
  AFTER UPDATE OF mitid_cpr_hash OR DELETE ON user_profiles
  FOR EACH ROW EXECUTE FUNCTION app_drop_mitid_verified_name();--> statement-breakpoint

-- A Theta-typed name goes with the Theta grant.
CREATE OR REPLACE FUNCTION app_drop_theta_verified_name()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF OLD.revoked_at IS NULL AND NEW.revoked_at IS NOT NULL THEN
    DELETE FROM verified_names WHERE user_id = NEW.user_id AND source = 'theta';
  END IF;
  RETURN NULL;
END
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_drop_theta_verified_name() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER theta_verifications_drop_verified_name
  AFTER UPDATE OF revoked_at ON theta_verifications
  FOR EACH ROW EXECUTE FUNCTION app_drop_theta_verified_name();--> statement-breakpoint

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'theta_app') THEN
    EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON verified_names TO theta_app';
  END IF;
END $$;
