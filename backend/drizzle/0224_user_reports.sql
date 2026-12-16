-- ===========================================================================
-- A PERSON CAN BE REPORTED TO THETA'S OWN TEAM FROM THEIR PROFILE (OSO-1961;
-- written as 0199 on 2026-12-09, renumbered to 0224 on 2026-12-16)
-- ===========================================================================
--
-- `user_reports`: somebody signed in reports another person, from that
-- person's profile, to Theta's site admins. Never to a group's admins, and
-- the person reported is never told who reported them. One fixed reason (a
-- group report's four) and an optional text. The site admins close it
-- handled or dismissed with a note (`/admin/reports`, beside the reported
-- groups), one card per person; a verdict closes the open reports on the
-- person that the card showed, and a newer one makes a new card.
--
-- One OPEN report per reporter per person: a partial unique index on the
-- pending rows, so once a report is closed the same person may report again.
--
-- THE REPORT OUTLIVES WHAT IT IS ABOUT, as `content_reports`' address does:
-- `reported_user_id` is a plain number with NO foreign key (a public id,
-- never reused), so when the account is deleted, by staff or by its owner,
-- its reports keep their person and stay one case on the staff's card. The
-- reporter is `ON DELETE SET NULL`; a NULL is distinct in the unique index
-- and passes the not-self CHECK.
--
-- `operator_alerted_at`, as on `content_reports` (drizzle/0190): NULL until
-- the operator's weekday morning mail has counted the report.
--
-- RLS as `group_reports` (drizzle/0152): the reporter files and reads their
-- own rows (no update or delete), a site admin does anything. Nobody else, so
-- never the person reported. Jobs use the BYPASSRLS connection. Unlike
-- `group_reports` since 0218, a site moderator is not let in: this queue
-- stays a site admin's.
--
-- Expand-only: a new table the previous build never reads.

CREATE TABLE IF NOT EXISTS "user_reports" (
	"id" bigint PRIMARY KEY DEFAULT gen_public_id('user_reports'::regclass) NOT NULL,
	"reported_user_id" bigint NOT NULL,
	"reported_by_id" bigint,
	"reason" text NOT NULL,
	"body" text,
	"status" "dm_report_status" DEFAULT 'pending' NOT NULL,
	"handled_by_id" bigint,
	"handled_at" timestamp with time zone,
	"note" text,
	"operator_alerted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_reports_reason_check" CHECK ("user_reports"."reason" IN ('spam', 'hateful', 'impersonation', 'other')),
	CONSTRAINT "user_reports_not_self" CHECK ("user_reports"."reported_user_id" <> "user_reports"."reported_by_id")
);
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'user_reports_reported_by_id_users_id_fk') THEN
    ALTER TABLE "user_reports" ADD CONSTRAINT "user_reports_reported_by_id_users_id_fk" FOREIGN KEY ("reported_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'user_reports_handled_by_id_users_id_fk') THEN
    ALTER TABLE "user_reports" ADD CONSTRAINT "user_reports_handled_by_id_users_id_fk" FOREIGN KEY ("handled_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "user_reports_one_open" ON "user_reports" USING btree ("reported_user_id","reported_by_id") WHERE "user_reports"."status" = 'pending';--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "user_reports_status_created_at_idx" ON "user_reports" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "user_reports_reported_by_id_created_at_idx" ON "user_reports" USING btree ("reported_by_id","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "user_reports_reported_user_id_created_at_idx" ON "user_reports" USING btree ("reported_user_id","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "user_reports_created_at_id_idx" ON "user_reports" USING btree ("created_at","id");--> statement-breakpoint

ALTER TABLE user_reports ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE user_reports FORCE ROW LEVEL SECURITY;--> statement-breakpoint
-- The reporter may file and read back their own rows, and nothing else: a
-- report is the team's to close, so no UPDATE or DELETE for its author. A
-- platform admin may do anything.
DROP POLICY IF EXISTS user_reports_reporter_select ON user_reports;--> statement-breakpoint
CREATE POLICY user_reports_reporter_select ON user_reports FOR SELECT
  USING (reported_by_id = app_current_user_id());--> statement-breakpoint
DROP POLICY IF EXISTS user_reports_reporter_insert ON user_reports;--> statement-breakpoint
CREATE POLICY user_reports_reporter_insert ON user_reports FOR INSERT
  WITH CHECK (reported_by_id = app_current_user_id());--> statement-breakpoint
DROP POLICY IF EXISTS user_reports_admin ON user_reports;--> statement-breakpoint
CREATE POLICY user_reports_admin ON user_reports FOR ALL
  USING (app_is_platform_admin())
  WITH CHECK (app_is_platform_admin());--> statement-breakpoint

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'theta_app') THEN
    EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON user_reports TO theta_app';
  END IF;
END $$;
