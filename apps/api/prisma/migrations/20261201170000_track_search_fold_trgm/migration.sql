-- `searchFold` is queried with `contains` (LIKE '%…%'), which a btree index cannot
-- serve: the index added with the column was dead weight that every INSERT had to
-- maintain. Trigram GIN is the index this predicate actually uses, exactly like
-- "Track_searchText_idx".
DROP INDEX IF EXISTS "Track_searchFold_idx";
CREATE INDEX IF NOT EXISTS "Track_searchFold_trgm_idx" ON "Track" USING GIN ("searchFold" gin_trgm_ops);
