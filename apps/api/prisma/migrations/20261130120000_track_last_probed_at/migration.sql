-- Stream-health patrol bookkeeping.
--
-- The patrol walks unmeasured tracks; without a "last probed" stamp it re-probed
-- the same newest rows on every pass, and a row that will never probe clean again
-- was retried forever while older rows were never reached.

ALTER TABLE "Track" ADD COLUMN IF NOT EXISTS "lastProbedAt" TIMESTAMP(3);

CREATE INDEX IF NOT EXISTS "Track_hasMeasuredStream_lastProbedAt_idx"
  ON "Track" ("hasMeasuredStream", "lastProbedAt");
