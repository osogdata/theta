-- ===========================================================================
-- SOMEBODY ELSE'S MITID ERHVERV for an organisation account
-- ===========================================================================
--
-- The person who will run an organisation's account is often not the one
-- with MitID Erhverv. The would-be owner makes a link; whoever holds MitID
-- Erhverv opens it, logs in and gives that person access to create and run
-- the organisation's account. See src/db/schema/organisations.ts.
--
-- Expand-only: a new table the previous build never reads.

CREATE TABLE "organisation_erhverv_requests" (
	"id" bigint PRIMARY KEY DEFAULT gen_public_id('organisation_erhverv_requests'::regclass) NOT NULL,
	"requester_id" bigint NOT NULL,
	"token_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"confirmed_at" timestamp with time zone,
	"cvr" text,
	"official_name" text,
	"erhverv_role" text,
	"erhverv_subject_hash" text,
	"used_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "organisation_erhverv_requests_confirmed_check" CHECK (("organisation_erhverv_requests"."confirmed_at" IS NULL) = ("organisation_erhverv_requests"."cvr" IS NULL) AND ("organisation_erhverv_requests"."confirmed_at" IS NULL) = ("organisation_erhverv_requests"."erhverv_role" IS NULL)),
	CONSTRAINT "organisation_erhverv_requests_role_check" CHECK ("organisation_erhverv_requests"."erhverv_role" IS NULL OR "organisation_erhverv_requests"."erhverv_role" IN ('employee', 'signatory')),
	CONSTRAINT "organisation_erhverv_requests_cvr_shape" CHECK ("organisation_erhverv_requests"."cvr" IS NULL OR "organisation_erhverv_requests"."cvr" ~ '^[0-9]{8}$')
);
--> statement-breakpoint
ALTER TABLE "organisation_erhverv_requests" ADD CONSTRAINT "organisation_erhverv_requests_requester_id_users_id_fk" FOREIGN KEY ("requester_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "organisation_erhverv_requests_token_hash_key" ON "organisation_erhverv_requests" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "organisation_erhverv_requests_requester_idx" ON "organisation_erhverv_requests" USING btree ("requester_id","created_at" DESC NULLS LAST);--> statement-breakpoint

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'theta_app') THEN
    EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON organisation_erhverv_requests TO theta_app';
  END IF;
END $$;
