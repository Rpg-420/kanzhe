-- Resolver rows stored `/api/v1/discover/yt-search-stream?q=<enc>`; the CDN in
-- front of the player drops query strings for /api/v1/discover/*, so imported
-- Spotify/YouTube rows silently failed (400) through it. Move them to the
-- path-based resolver added in discover.ts (the legacy route stays for old URLs).
UPDATE "Track"
SET "streamUrl" = '/api/v1/discover/yt-search/' || substr("streamUrl", length('/api/v1/discover/yt-search-stream?q=') + 1)
WHERE "streamUrl" LIKE '/api/v1/discover/yt-search-stream?q=%';
