# RadioJavan API2 & archive operations (development notes)

## Direct app API (verified 2026-12-22)

The HTML site `play.radiojavan.com` is still behind a Cloudflare challenge, but the
desktop/mobile app API is reachable **directly from the Iranian server** with the
desktop-client headers:

- Base: `https://rj-deskcloud.com/api2/`
- Headers: `x-rj-user-agent: Radio Javan/5.2.0 (Desktop) com.radioJavan.rj.desktop`, `Accept: application/json`
- Useful endpoints: `/search?query=`, `/artist?query=`, `/mp3?id=`, `/mp3_playlist_with_items?id=`,
  `/mp3s?url=mp3s&type=trending|popular|featured|albums&page=`
- `/mp3?id=` returns duration, album, release year, lyrics + `lyric_synced`, CloudFront cover,
  256k MP3 (`link`), AAC 256/128 (`.m4a`), HLS, LUFS, BPM/key, related tracks.
- Media mirrors: `host1/host2.rjmda-ircontent.app` work from Iran; old `rjmedia-content.app`
  still works for most rows but some paths are gone.

Helpers live in `apps/api/src/lib/radiojavan.ts` and are unit-tested.

## What was wired

- `searchRadioJavanTrack` in `apps/api/src/discover.ts` tries API2 search first (direct)
  and falls back to the legacy web API through the edge worker only if needed.
- `apps/api/scripts/enrich-radiojavan.ts` fills missing lyrics/album/releaseYear/cover/duration
  for existing RadioJavan tracks from `/mp3?id=`. Use `--search-fallback` for old rows whose
  stream URL has no numeric id; `--dry-run` previews; only empty/incorrect fields are written.
- `apps/api/scripts/import-radiojavan-api.ts` imports tracks from trending/popular/featured,
  an artist or a search query through the probe-gated `persist()` path (`--dry-run` available).
- `/admin/storage` shows archive progress, storage routing (CDN), replicas, failed replicas and
  runs the existing doctor/sync actions (`GET /api/v1/admin/storage/overview`).

## Bandwidth lesson (2026-12-22)

The bulk archive downloads each source file **into the Iran server** and uploads it to the Hot
FTP host. On that hosting plan outbound upload is free but **inbound download is metered**; archiving
~20.3k tracks transferred ~163GB inbound (plus 163GB outbound) and exhausted the monthly inbound
quota. Never run an open-ended bulk download on the Iran server without a byte budget.

`archive-direct.ts --max-bytes N` stops scheduling new tracks after N downloaded bytes. Current
pilot run was approved for the remaining ~15GB only. Remaining direct tracks: ~1.9k after the
2026-12-22 run.
