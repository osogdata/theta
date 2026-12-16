-- THETA'S REPLY TO WHOEVER REPORTED, WHEN A REPORT IS DISMISSED.
--
-- The staff's note on a dismissal is internal. `reply` is the other thing: an
-- optional sentence sent to the reporter in the notification they get anyway
-- (1033, 1037), kept on the report so the queue shows what was sent.
--
-- Expand-only: two nullable columns the previous build never reads. The tables'
-- policies cover them (drizzle/0218).
ALTER TABLE "content_reports" ADD COLUMN "reply" text;--> statement-breakpoint
ALTER TABLE "group_reports" ADD COLUMN "reply" text;
