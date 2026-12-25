# Source Extraction Playbook

> The measured matrix for attaching music/audio sources. Each row was probed
> live before being trusted — this file exists so we never re-learn these the
> hard way. Adapted from the Kanzhe platform's internal encyclopedia.

## ✅ Working patterns (verified by live probe)

| Source | What | Pattern | Verified |
|---|---|---|---|
| RadioJavan (play) | 320 kbps MP3s, metadata | page → og:title `<Song> - Single by <Artist>`; audio: `https://host2.rjmedia-content.app/media/mp3/{slug}/mp3_320.mp3` (Range → 206) | 2026-10 |
| RadioJavan | playlists/artists | `play.radiojavan.com/playlist/mp3/{id}` & `/artist/{name}` pages; player itself is Turnstile-gated, pages are not | 2026-10 |
| Nex1Music | metadata + MP3s (320/128/64) | post pages: `dl.nex1music.com/{y}/{m}/{d}/{Artist}-{Title}.mp3` (+ `[128]`/`[64]` variants) | 2026-10 |
| Mifa Music | metadata + MP3s (128; posts also 320) | homepage/mp3 links; `/page/{n}/` archive (3,661 pages deep) | 2026-10 |
| TehranMusic | metadata + MP3s (128) | homepage ships ~38 direct MP3 links (`dl.mytehranmusic.com`) | 2026-10 |
| ir-music.ir | metadata + MP3s (128+full) | category `/download/{g}/` → posts `/{id}/{slug}/` → `dl.ir-music.ir/music/...` | 2026-10 |
| Deezer API | metadata/charts (NO audio) | `api.deezer.com/chart`, `/search` — open, no key; previews are 30s teasers and were explicitly dropped | 2026-10 |
| iTunes / Apple | podcasts + charts | `itunes.apple.com/search?entity=podcast`, RSS `enclosure` = real full MP3s (206 verified); topsongs RSS for charts | 2026-10 |
| YouTube (metadata) | search/IDs | innerTube `/youtubei/v1/search` (public WEB key) → 200 | 2026-10 |

## ❌ Dead / gated (do not fake these)

| Target | Measured verdict | Note |
|---|---|---|
| `rj-api.com/api2` | HTTP 000 from all vantages | the old Kanzhe RJ scraper source; replaced by the play-site pattern |
| YouTube player (innerTube) | ANDROID 400 · WEB `UNPLAYABLE` · TV-embedded `ERROR` from datacenter IPs | PO-token attestation. Workaround paths: PO-token generator (bgutils family), yt-dlp bridge on residential box, or device-side extraction (SimpMusic/SmartTube approach — Android) |
| Piped public mesh | `pipedapi.kavin.rocks` 502; mesh dead since 2024 | |
| SoundCloud API v2 | 401 without `client_id`; ids rotate | scrape-from-assets approach exists but is brittle |
| `api.radiojavan.com` (mobile API) | TCP-unreachable from THIS datacenter host | may work from Iran-relay; verify before use in prod |

## Rules the scrapers must follow

1. **Probe before store** — a stream URL enters the DB only after a live
   `Range: bytes=0-255` request returns 200/206. No exceptions.
2. Metadata-only sources (charts) feed a DownloadTask pipeline, never the
   playable catalogue.
3. Per-source: timeout (≤20s), rate limit, exponential backoff, 429-aware cache,
   and a run-ledger row with honest counts (seen/saved, misses sampled).
4. Quality variants are grouped by normalized (title,artist) key; best bitrate
   wins; duplicates never enter the catalogue (UNIQUE constraints + identity-first
   upsert that *adopts* legacy rows instead of colliding).
5. HTTP encoding pitfalls: Persian titles via curl must be percent-encoded; a
   `??` in logs is usually the caller's terminal, not the server.
6. Blocked-from-our-IP ≠ dead: TCP-reset/ENOTFOUND from a datacenter often means
   geo/ASN filtering (ir-ccloud CDNs, rjmusicmedia). Test from the target
   audience's vantage or via the relay before deleting anything.
