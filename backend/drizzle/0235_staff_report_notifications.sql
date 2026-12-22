-- "Giv mig besked om nye anmeldelser" on /admin/reports: whether a site admin or
-- site moderator is told (bell and push) when a report lands in Theta's queue.
-- On by default. The column is read for nobody else: only the staff are ever
-- sent a `staffReport` (1044).
--
-- Expand-only: a constant default is catalogue-only, so no table rewrite, and
-- the previous build neither reads nor writes the column. Safe to run twice.

SET LOCAL lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE notification_preferences
  ADD COLUMN IF NOT EXISTS staff_reports boolean NOT NULL DEFAULT true;
