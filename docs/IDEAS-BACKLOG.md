# Ideas Backlog

Everything proposed so far in one place — the owner has "کلی ایده" of their own
to add; this file is the shared parking lot. Each idea carries a one-line
rationale and, where relevant, the measured evidence that shaped it.

## Product ideas

1. **Archive-first honesty** (core principle) — playback from verified real
   files only; chart/discovery sources feed a download-request pipeline when
   audio is missing. No previews, no dead links, no fabricated data anywhere.
2. **Synced lyrics** — LRC + LRCLIB + (frared) transcription; karaoke highlight,
   romanization for Persian, word-by-word later.
3. **Queue that survives everything** — cross-device queue/position via account;
   "continue on phone where desktop left off".
4. **Playlist porting** — paste a Spotify/YTM/Deezer playlist link; match into
   our archive by ISRC/fuzzy (SongMirror pattern measured: MIT license, clean).
5. **Listen Together** — rooms with shared queue + voice chat optional.
6. **Personal Wrapped** — year-in-music (counts, minutes, top artists) computed
   from real PlayEvents only. ✅ shipped (`GET /api/v1/me/wrapped`, web `/wrapped`)
7. **Family/profiles** — kids profile hides explicit; per-profile insights.
   ✅ shipped (`Profile`/`ProfileLike`/`ProfilePlay` + `/api/v1/profiles*`, active-
   profile picker in the player; 🌙 sharing insights between profiles).
8. **Access-first design** — the fastest Persian music search on the web:
   skeleton normalization + typo-tolerant + artist autocomplete < 50ms.
   ✅ artist autocomplete shipped (`GET /artists?q=` + a search-box section).

## Technical ideas

9. **sourcer plugin ABI** — one interface; community can PR new sources without
   touching core. Run ledger + health endpoints are part of the contract.
10. **Download-task pipeline** — tracks lacking audio become resumable tasks
    (retry, backoff, source rotation), fulfilled by any crawler that later
    finds the file. Admin sees exactly what is missing and why. ✅ shipped
    (attempts/backoff + retry + `sourceTried` view; the watcher auto-fulfils).
    🌙 auto-downloading crawlers.
11. **Multi-bitrate ladder** — store measured 320/128/64 URLs per track when the
    source offers them (measured patterns from RJ/Nex1); player auto-downgrades
    on poor networks. ✅ shipped (`pickVariant` over `navigator.connection`, plus
    the existing quality picker which always wins).
12. **PWA offline** — Cache Storage pinning with an explicit "pinned" metaphor
    (a pin button, not a hidden cache).
13. **Media routing** — direct vs gateway per domain kept as config (the
    DOMESTIC/FILTERED lesson): a source's CDN is a routing decision, not code.
14. **Honest metrics** — every dashboard number traces to a table; absence is a
    state ("bytes not tracked"), never invented.

## Platform/me

15. **Telegram bot** — browse/search/queue from chat where the API key is set.
    ✅ shipped (long-polling; `/search` reads the indexed `searchText` corpus;
    `/link` binds a chat to an account and `/queue` appends to its DeviceSync
    queue).
16. **Smartwatch remote** (**watch** play/pause/skip) 🔮
17. **Car mode** — large targets + steering-friendly controls 🔮
18. **Open data export** — one-click JSON export of the whole library (safety
    net against lock-in beyond our control). ✅ playlist-level M3U/JSON export
    shipped (`GET /playlists/:id/export`) **and** whole-library JSON export
    (`GET /me/export` + a profile-page button).

## Non-goals

- Hosting/rehosting third-party audio on our servers — we store metadata and
  sync logic; files stay at their origin hosts.
- Any fabricated numbers in UI (playcounts/trends must come from real events).


## Batch 3 (second spontaneity pass, 2026-10-15)

### Player & UX
- **Waveform seekbar** — real audio peaks (computed once per track, cached) +
  tap-to-seek; scrollable phone-like bar on web too.
- **Loudness normalization (ReplayGain)** — no more volume jumps between tracks.
  ✅ shipped: `Track.gainDb`/`peak` + admin setter + a Web Audio trim with a
  persisted preference. 🌙 automatic measurement (ffmpeg ebur128) at import.
- **Radio mode** — tap a track → infinite seeded queue from the same mood/artist.
  ✅ shipped (`GET /tracks/:id/radio`, radio buttons everywhere).
- **Timed comments** — reactions/art anchored at a moment of the track.
  ✅ shipped (a `mm:ss` lane on the track page whose chips seek the player).
- **Theme from album art** — accent colors extracted from the cover; OLED variant.
  ✅ shipped (accent + an OLED token palette with a persisted toggle).
- **Lyric quiz game** — "which song is this line from" scored against real catalog.
- **Smart alarm** — wake up with a chosen playlist (mobile).

### Automation & intelligence
- **Voice search (فارسی)** — speak the artist/song; skeleton matching behind it.
  ✅ shipped (`SpeechRecognition`, `fa-IR`, feeds the live search).
- **Shazam-lite** — mic → fuzzy identity against our own archive (not a full
  fingerprint service; matches what WE host).
- **Import dedupe** — duplicated imports flagged by (title, artist, duration).
- **Auto-playlist rule builder** — the admin daily/weekly playlists are behind a
  small rule DSL (source=songs, filter=genre X played Y times, sort=…), so
  curators build new lists without code.
  ✅ shipped (`PlaylistRule` + `/admin/rules`: source/artist/minPlays/days/limit/
  sort, daily-weekly-manual schedules, run-now).
- **Webhooks on ingest** — public API event: POST to subscriber URLs when a
  new song/episode from source X lands (better than polling for bots).
  ✅ shipped (`/api/v1/admin/webhooks`, HMAC-signed; events `ingest.completed`,
  `download.fulfilled`, with delivery log, retry/DLQ and retry sweeps also ✅ shipped;
  self-serve subscriptions remain 🌙).

### Sharing & reach
- **OG share cards** — per track/artist/playlist (the kanzhe round-8 pattern).
  ✅ shipped (track: dynamic OG image; playlist + artist: server metadata).
- **QR handoff** — scan a QR → that track opens on your other device, in phase
  with Resume-on-device.
- **Browser extension** — "send to Kanzhe Radio" for YouTube pages (rides the
  YT bridge when it exists).
- **Last.fm scrobbling** — opt-in.
  ✅ shipped (token→session handshake, `Scrobble` queue with backoff, per-user
  toggle; unconfigured servers report `configured:false`).

### Ops
- **Upload digest** — weekly admin email: what landed, which sources failed, how
  many download-tasks fulfilled (numbers only, from real tables).
- **Rate-limit tremometer in admin** — which source is 429-ing and its backoff
  state, visible before users feel it.
