-- ===========================================================================
-- THE OPERATOR'S MORNING MAIL (2026-12-06)
-- ===========================================================================
--
-- Feedback and requests for the verification meeting used to mail the
-- operator (THETA_FEEDBACK_NOTIFY_TO) one message each, the moment they were
-- sent. Now `theta.operator-digest` sends one mail every weekday at 08:30
-- (THETA_LOCAL_TIME_ZONE) with everything since the last one.
--
-- `operator_alerted_at` is what "since the last one" means: NULL until a
-- morning mail has covered the row. A row that is left out of the mail (staff
-- feedback, feedback already closed, a request already closed) is stamped
-- too, so it is never considered again.
--
-- EVERY EXISTING ROW IS STAMPED: each was mailed on its own when it arrived.
-- A row the previous build writes during the rolling deploy is not, and the
-- next morning mail repeats it; one repeat, once.
--
-- SAFE TO RUN TWICE (a preview database, then the renumbered branch): the
-- column is added and the rows stamped only when the column is new, so a
-- rerun never marks a day's real feedback as already mailed.

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                 WHERE table_schema = current_schema() AND table_name = 'feedbacks' AND column_name = 'operator_alerted_at') THEN
    ALTER TABLE "feedbacks" ADD COLUMN "operator_alerted_at" timestamp with time zone;
    UPDATE "feedbacks" SET "operator_alerted_at" = now();
  END IF;
END $$;--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                 WHERE table_schema = current_schema() AND table_name = 'verification_requests' AND column_name = 'operator_alerted_at') THEN
    ALTER TABLE "verification_requests" ADD COLUMN "operator_alerted_at" timestamp with time zone;
    UPDATE "verification_requests" SET "operator_alerted_at" = now();
  END IF;
END $$;
