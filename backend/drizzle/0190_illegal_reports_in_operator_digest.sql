-- ===========================================================================
-- ILLEGAL-CONTENT REPORTS GO IN THE OPERATOR'S MORNING MAIL (2026-12-08)
-- ===========================================================================
--
-- A report filed under "Ulovligt indhold" (OSO-1594) used to mail the
-- operator (THETA_FEEDBACK_NOTIFY_TO) the moment it was filed. Now it is
-- listed in `theta.operator-digest`, the weekday 08:30 mail that already
-- carries feedback and verification requests (drizzle/0181).
--
-- `operator_alerted_at` means what it means there: NULL until a morning mail
-- has covered the report. On `dm_reports` only an illegal-content report
-- (`category IS NOT NULL`) is ever stamped; a report to a group's admins or a
-- plain one to the staff is not the morning mail's, and stays NULL.
--
-- EVERY EXISTING REPORT IS STAMPED: each was mailed on its own when it was
-- filed. One the previous build files during the rolling deploy is mailed at
-- once AND appears in the next morning mail; one repeat, once.
--
-- SAFE TO RUN TWICE, as 0181: the column is added and the rows stamped only
-- when the column is new.

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                 WHERE table_schema = current_schema() AND table_name = 'content_reports' AND column_name = 'operator_alerted_at') THEN
    ALTER TABLE "content_reports" ADD COLUMN "operator_alerted_at" timestamp with time zone;
    UPDATE "content_reports" SET "operator_alerted_at" = now();
  END IF;
END $$;--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                 WHERE table_schema = current_schema() AND table_name = 'dm_reports' AND column_name = 'operator_alerted_at') THEN
    ALTER TABLE "dm_reports" ADD COLUMN "operator_alerted_at" timestamp with time zone;
    UPDATE "dm_reports" SET "operator_alerted_at" = now() WHERE "category" IS NOT NULL;
  END IF;
END $$;
