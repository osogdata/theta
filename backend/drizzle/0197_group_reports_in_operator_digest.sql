-- ===========================================================================
-- GROUP REPORTS GO IN THE OPERATOR'S MORNING MAIL (OSO-1721, 2026-12-09)
-- ===========================================================================
--
-- A group reported to Theta's team (OSO-1527) reached nobody until a site
-- admin opened /admin/reports. Now every one, whatever the reason, is counted
-- in `theta.operator-digest`, the weekday 08:30 mail that already carries
-- illegal-content reports, feedback and verification requests (drizzle/0181,
-- 0190).
--
-- `operator_alerted_at` means what it means there: NULL until a morning mail
-- has covered the report.
--
-- EVERY EXISTING REPORT IS STAMPED: the staff have them in the queue already,
-- and the first morning mail should be news, not the whole history.
--
-- SAFE TO RUN TWICE, as 0190: the column is added and the rows stamped only
-- when the column is new.

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                 WHERE table_schema = current_schema() AND table_name = 'group_reports' AND column_name = 'operator_alerted_at') THEN
    ALTER TABLE "group_reports" ADD COLUMN "operator_alerted_at" timestamp with time zone;
    UPDATE "group_reports" SET "operator_alerted_at" = now();
  END IF;
END $$;
