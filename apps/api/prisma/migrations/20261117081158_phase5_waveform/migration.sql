-- Phase 5 — cached waveforms. Guarded so a db-pushed baseline is a no-op.
ALTER TABLE "Track" ADD COLUMN IF NOT EXISTS "waveform" JSONB;
