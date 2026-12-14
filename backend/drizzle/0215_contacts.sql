-- ===========================================================================
-- KONTAKTER: PRIVATE, MUTUAL CONTACTS (OSO-2339, 2026-12-13)
-- ===========================================================================
--
-- `contacts`: one row per pair, the lower id first, so "are these two
-- contacts" is one primary-key probe and removing it removes it for both.
-- Made by accepting a request, by accepting somebody's personal link while
-- signed in, or by activating an account made through one.
--
-- `contact_requests`: "Tilføj som kontakt". One row per DIRECTED pair,
-- rewritten rather than appended to, its state in two stamps: pending,
-- declined (silent: the sender keeps seeing it as sent) or withdrawn. The
-- unique pair key serves the 30-day cooldown lookup and the sender's
-- 50-outstanding count; the `to_user_id` index serves the recipient's list
-- and the cascade.
--
-- RLS: only the two people in a row can see or change it. A request is
-- written by its sender alone. Both tables cascade with either account, so
-- `app_delete_account` needs no change and nothing is carried across a
-- re-signup (unlike blocks).
--
-- Additive only: the previous build never reads either table.

CREATE TABLE "contact_requests" (
	"id" bigint PRIMARY KEY DEFAULT gen_public_id('contact_requests'::regclass) NOT NULL,
	"from_user_id" bigint NOT NULL,
	"to_user_id" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"declined_at" timestamp with time zone,
	"withdrawn_at" timestamp with time zone,
	CONSTRAINT "contact_requests_not_self" CHECK ("contact_requests"."from_user_id" <> "contact_requests"."to_user_id")
);
--> statement-breakpoint
CREATE TABLE "contacts" (
	"user_a_id" bigint NOT NULL,
	"user_b_id" bigint NOT NULL,
	"source" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "contacts_pkey" PRIMARY KEY("user_a_id","user_b_id"),
	CONSTRAINT "contacts_ordered" CHECK ("contacts"."user_a_id" < "contacts"."user_b_id"),
	CONSTRAINT "contacts_source_known" CHECK ("contacts"."source" IN ('link', 'request'))
);
--> statement-breakpoint
ALTER TABLE "contact_requests" ADD CONSTRAINT "contact_requests_from_user_id_users_id_fk" FOREIGN KEY ("from_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contact_requests" ADD CONSTRAINT "contact_requests_to_user_id_users_id_fk" FOREIGN KEY ("to_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contacts" ADD CONSTRAINT "contacts_user_a_id_users_id_fk" FOREIGN KEY ("user_a_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contacts" ADD CONSTRAINT "contacts_user_b_id_users_id_fk" FOREIGN KEY ("user_b_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "contact_requests_from_user_id_to_user_id_key" ON "contact_requests" USING btree ("from_user_id","to_user_id");--> statement-breakpoint
CREATE INDEX "contact_requests_to_user_id_idx" ON "contact_requests" USING btree ("to_user_id");--> statement-breakpoint
CREATE INDEX "contacts_user_b_id_idx" ON "contacts" USING btree ("user_b_id");
--> statement-breakpoint

ALTER TABLE contacts ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE contacts FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY contacts_own ON contacts FOR ALL
  USING (app_current_user_id() IN (user_a_id, user_b_id))
  WITH CHECK (app_current_user_id() IN (user_a_id, user_b_id));--> statement-breakpoint

ALTER TABLE contact_requests ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE contact_requests FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY contact_requests_select ON contact_requests FOR SELECT
  USING (app_current_user_id() IN (from_user_id, to_user_id));--> statement-breakpoint
CREATE POLICY contact_requests_insert ON contact_requests FOR INSERT
  WITH CHECK (from_user_id = app_current_user_id());--> statement-breakpoint
CREATE POLICY contact_requests_update ON contact_requests FOR UPDATE
  USING (app_current_user_id() IN (from_user_id, to_user_id))
  WITH CHECK (app_current_user_id() IN (from_user_id, to_user_id));--> statement-breakpoint
CREATE POLICY contact_requests_delete ON contact_requests FOR DELETE
  USING (app_current_user_id() IN (from_user_id, to_user_id));--> statement-breakpoint

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'theta_app') THEN
    EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON contacts TO theta_app';
    EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON contact_requests TO theta_app';
  END IF;
END $$;
--> statement-breakpoint

-- ── a revoked link makes nobody a contact ─────────────────────────────────
-- Activation (`tellInviterOfActivation`) runs as the NEWCOMER, who cannot see
-- the creator's link row (`personal_invite_links_own`, 0087). Same shape as
-- `app_own_invite_link_notifies` (0127): one boolean, for the caller only.
-- TRUE when the personal link they came in by is still live, FALSE when it was
-- revoked since, NULL for another user or no personal link.
CREATE OR REPLACE FUNCTION app_own_invite_link_live(p_user_id bigint)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT l.revoked_at IS NULL
  FROM users u
  JOIN personal_invite_links l ON l.id = u.invite_link_id
  WHERE u.id = p_user_id
    AND p_user_id = app_current_user_id()
$$;--> statement-breakpoint

COMMENT ON FUNCTION app_own_invite_link_live(bigint) IS
  'Whether the personal invitation link the CALLER came in through is still '
  'live, i.e. not revoked (OSO-2339). NULL for any other user or no link.';--> statement-breakpoint

REVOKE ALL ON FUNCTION app_own_invite_link_live(bigint) FROM PUBLIC;--> statement-breakpoint

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'theta_app') THEN
    EXECUTE 'GRANT EXECUTE ON FUNCTION app_own_invite_link_live(bigint) TO theta_app';
  END IF;
END $$;
