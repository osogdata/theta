-- ===========================================================================
-- CALL FEEDBACK AND THE ADMIN'S CALL LIST (experiment `calls`, 1.0.14)
--
-- 1. `call_participants.feedback` / `feedback_at`: "Hvordan var opkaldet?",
--    one answer per seat, the last one wins (`POST /calls/{id}/feedback`).
--    Nullable, no default, no backfill: an older pod never reads them.
--
-- 2. A site admin may READ every call and every seat (`GET /admin/calls`,
--    `/admin/opkald`), to diagnose a failed call afterwards from its stats,
--    log and feedback. `app_is_platform_admin()` is `users.admin` only, as
--    `group_reports` (0152) and `illegal_content_reports` (0155). SELECT
--    only: the participant policies from 0167 still decide every write.
--    Permissive, so OR'd with those; every route read of a call either asks
--    for the viewer's own seat (`seatedIn`, `incomingCallFor`, the busy
--    check) or starts from conversations the viewer is in, so an admin's
--    own calls screens see what they saw before.
--
-- Expand only: nothing is dropped or renamed.
-- ===========================================================================

ALTER TABLE "call_participants" ADD COLUMN IF NOT EXISTS "feedback" jsonb;--> statement-breakpoint
ALTER TABLE "call_participants" ADD COLUMN IF NOT EXISTS "feedback_at" timestamp with time zone;--> statement-breakpoint

DROP POLICY IF EXISTS calls_platform_admin_read ON calls;--> statement-breakpoint
CREATE POLICY calls_platform_admin_read ON calls FOR SELECT
  USING (app_is_platform_admin());--> statement-breakpoint

DROP POLICY IF EXISTS call_participants_platform_admin_read ON call_participants;--> statement-breakpoint
CREATE POLICY call_participants_platform_admin_read ON call_participants FOR SELECT
  USING (app_is_platform_admin());
