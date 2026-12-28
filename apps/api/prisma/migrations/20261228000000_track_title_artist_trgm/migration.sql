-- The ranked /tracks search filters on lower(title) / lower(artistName) with
-- LIKE '%…%' (contains). Only searchText had a trigram GIN index, so those two
-- predicates were full sequential scans of the 580k-row table (~1.3-2 s/query).
-- Expression trigram indexes let the same predicate do a bitmap index scan.
-- On production the indexes were built with CREATE INDEX CONCURRENTLY first;
-- this plain IF NOT EXISTS version is a no-op there and covers fresh installs.
CREATE INDEX IF NOT EXISTS "Track_title_lower_trgm_idx" ON "Track" USING GIN (lower(title) gin_trgm_ops);
CREATE INDEX IF NOT EXISTS "Track_artistName_lower_trgm_idx" ON "Track" USING GIN (lower("artistName") gin_trgm_ops);
