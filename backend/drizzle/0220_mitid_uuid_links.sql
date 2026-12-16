-- WHICH MITID UUID EACH IDENTITY HASH BELONGS TO.
--
-- Every identity table (`user_profiles.mitid_cpr_hash`, `mitid_bindings`,
-- `mitid_identity_history`, `banned_identities`, the 0202 carried rows) is
-- keyed on an HMAC of the token's `sub`. `sub` is the broker's own pseudonym:
-- another broker gives the same person another one, so those hashes would
-- match nobody. MitID's `uuid` is the same at every broker. This table keeps
-- an HMAC of it beside the HMAC of `sub`, so the hashes can be carried over.
-- The uuid itself is never stored (OSO-1577).
--
-- RECORD ONLY: nothing is refused or looked up by `uuid_hash` yet.
--
-- Both columns are the key: should one `sub` ever come with another uuid, or
-- one uuid with another `sub` (a person issued a new MitID), both rows stay.
--
-- No user id. Written only by `app_link_mitid_uuid`, for the identity on the
-- caller's own profile. The nightly purge deletes a row once no identity
-- table holds its `sub_hash`. RLS admits platform admins alone.
CREATE TABLE "mitid_uuid_links" (
	"sub_hash" text NOT NULL,
	"uuid_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mitid_uuid_links_sub_hash_uuid_hash_pk" PRIMARY KEY("sub_hash","uuid_hash")
);
--> statement-breakpoint
CREATE INDEX "mitid_uuid_links_uuid_hash_idx" ON "mitid_uuid_links" USING btree ("uuid_hash");--> statement-breakpoint

ALTER TABLE mitid_uuid_links ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE mitid_uuid_links FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY mitid_uuid_links_platform_admin ON mitid_uuid_links FOR ALL
  USING (app_is_platform_admin())
  WITH CHECK (app_is_platform_admin());--> statement-breakpoint

CREATE OR REPLACE FUNCTION app_link_mitid_uuid(p_sub_hash text, p_uuid_hash text)
RETURNS void
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  INSERT INTO mitid_uuid_links (sub_hash, uuid_hash)
  SELECT p.mitid_cpr_hash, p_uuid_hash
    FROM user_profiles p
   WHERE p.user_id = app_current_user_id()
     AND p.mitid_cpr_hash = p_sub_hash
  ON CONFLICT DO NOTHING
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_link_mitid_uuid(text, text) FROM PUBLIC;--> statement-breakpoint

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'theta_app') THEN
    EXECUTE 'GRANT EXECUTE ON FUNCTION app_link_mitid_uuid(text, text) TO theta_app';
  END IF;
END $$;
