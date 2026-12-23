-- Measured redundant indexes on a restored copy (same leading column set as an
-- existing unique/partial index, no query plan chose them independently):
--   Profile_userId_idx is a prefix of Profile_userId_name_key
--   DownloadTask_source_externalId_notNull_key duplicates DownloadTask_source_externalId_key
--     (Postgres already allows multiple NULLs in a non-partial unique index)
--   PodcastEpisode_showId_externalId_notNull_key duplicates PodcastEpisode_showId_externalId_key
DROP INDEX IF EXISTS "Profile_userId_idx";
DROP INDEX IF EXISTS "DownloadTask_source_externalId_notNull_key";
DROP INDEX IF EXISTS "PodcastEpisode_showId_externalId_notNull_key";
