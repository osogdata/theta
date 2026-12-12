-- ===========================================================================
-- A DAILY ALLOWANCE OF PEOPLE READ OFF MEMBER LISTS (2026-12-12)
-- ===========================================================================
--
-- On 2026-12-11 one account read 90,504 memberships of 15 large groups
-- through `GET /api/v1/groups/{ref}/members`: names, often MitID-confirmed,
-- and when each person joined. Which groups a person is in can say their
-- politics, health or faith.
--
-- One row per account per Copenhagen day: how many member-list rows it has
-- been served from groups it does not moderate. The route refuses with 429
-- past its allowance. Prod runs many backend pods, so the count lives here
-- and not in a process. Only today's row is kept: the writer deletes the
-- account's older rows as it goes, so the table never holds a history of
-- who looked at member lists when.
--
-- RLS: an account reads and writes its own rows; platform admins all.

CREATE TABLE "people_list_reads" (
	"user_id" bigint NOT NULL,
	"day" date NOT NULL,
	"rows" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "people_list_reads_pkey" PRIMARY KEY("user_id","day"),
	CONSTRAINT "people_list_reads_rows_check" CHECK ("people_list_reads"."rows" >= 0)
);
--> statement-breakpoint
ALTER TABLE "people_list_reads" ADD CONSTRAINT "people_list_reads_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint

ALTER TABLE people_list_reads ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE people_list_reads FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY people_list_reads_own ON people_list_reads FOR ALL
  USING (user_id = app_current_user_id() OR app_is_platform_admin())
  WITH CHECK (user_id = app_current_user_id() OR app_is_platform_admin());
--> statement-breakpoint

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'theta_app') THEN
    EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON people_list_reads TO theta_app';
  END IF;
END $$;
