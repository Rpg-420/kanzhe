-- Maintenance index: pruneExpiredSessions deletes on `expiresAt < now()`. Without
-- an index that was a full-table scan on every scheduler tick. Negligible for a
-- family instance, cheap insurance for a busier one.
CREATE INDEX IF NOT EXISTS "Session_expiresAt_idx" ON "Session"("expiresAt");
