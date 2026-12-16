-- ===========================================================================
-- A SOUND CLIP'S OWN WAVE (2026-11-30, OSO-1339)
-- ===========================================================================
--
-- `uploads.waveform`: a sound clip's loudness in 60 slices, 10–95, measured
-- once by the `theta.audio-wave` sweep (modules/uploads/audioWave.ts), so the
-- players draw the clip's own wave without downloading it. With it the sweep
-- writes `duration_seconds` too, which a sound clip never had.
-- `wave_measured_at`: when it was measured, or tried and could not be.
-- `uploads_wave_pending_idx`: the few clips not yet measured, for the sweep's
-- once-a-minute query.
--
-- Expand-only: two nullable columns and a partial index the previous build
-- never reads. IF NOT EXISTS, so a dev box that has it already is no matter.

ALTER TABLE "uploads" ADD COLUMN IF NOT EXISTS "waveform" smallint[];--> statement-breakpoint
ALTER TABLE "uploads" ADD COLUMN IF NOT EXISTS "wave_measured_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "uploads_wave_pending_idx" ON "uploads" USING btree ("id") WHERE "uploads"."wave_measured_at" IS NULL AND "uploads"."content_type" LIKE 'audio/%';