-- ===========================================================================
-- THE DAILY DIGEST IS OPT-IN (2026-12-09)
-- ===========================================================================
--
-- The daily digest was on for every member unless they turned it off (the
-- column default, `DEFAULT_PREFERENCES`, and the hourly sweep's implicit
-- population: members with no preferences row). Too much mail nobody asked
-- for. From now on it is off unless the member switches it on.
--
-- EVERY EXISTING ROW IS SWITCHED OFF, not only new members': nothing tells a
-- member who chose it from one who never looked, and the ask is to stop it.
-- Members with no row need nothing here: the new build's default is off.
--
-- SAFE TO RUN TWICE: the rows are switched off only while the column default
-- is still true, so a re-run cannot undo an opt-in made after the first run.
-- During the rolling deploy the previous build may still mail the implicit
-- population once more; one digest, once.

DO $$ BEGIN
  IF (SELECT column_default FROM information_schema.columns
       WHERE table_schema = current_schema()
         AND table_name = 'notification_preferences'
         AND column_name = 'daily_digest') = 'true' THEN
    ALTER TABLE "notification_preferences" ALTER COLUMN "daily_digest" SET DEFAULT false;
    UPDATE "notification_preferences" SET "daily_digest" = false WHERE "daily_digest";
  END IF;
END $$;
