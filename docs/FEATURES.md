# Features — set & priorities

> ✅ = v1 (MVP) · 🌙 = v2 · 🔮 = v3/backlog. The full idea-space lives in
> [IDEAS-BACKLOG.md](IDEAS-BACKLOG.md).

## Player core

- ✅ v1: play/pause, prev/next, seek, shuffle, repeat one/all, MediaSession
  (lockscreen) controls, next-track preload
- 🌙 gapless (sample-accurate), crossfade, 10-band equalizer, sleep timer, 15s skip
- ✅ v1 queue (next/prev over the catalogue); 🌙 drag-reorder / play-next / add-to-queue
- Lyrics: ✅ synced (LRCLIB, LRC/timed) in the player pane; 🔮 karaoke highlight
- 🌙 full-screen Now Playing, mini-player, swipe-back, queue panel
- ✅ Offline: pin tracks/playlists (PWA cache on web; app storage on mobile)

## Library & discovery (✅ v1)

- Source plugins: Persian music sites (RadioJavan pattern, Nex1, Mifa,
  TehranMusic, ir-music); **local folder import** (drag a directory of MP3s)
- Discovery → download queue: Deezer charts + iTunes podcast search feed a
  `DownloadTask` ledger; a task becomes a playable track only after a real
  stream is attached and probed (`/api/v1/discover/*`, admin `/downloads/*`)
- Charts & editorial rails (Just Released, Weekly Top, playlists)
- Artist pages (bio, top tracks, albums), search with Persian skeleton matching
  (ki→ک، ئ→ی، omissions of ZWNJ — proven algorithms carried over)
- Playlist porting: import from Spotify/YouTube Music/Deezer links via
  ISRC/fuzzy matching (SongMirror pattern) 🌙

## Multi-device

- ✅ One account → all devices: playlists, likes, recently-played
- ✅ Resume position / cross-device handoff (`DeviceSync`, `GET/PUT /api/v1/sync`)
- ✅ Listen Together (synced rooms — REST + WebSocket hub)

## Self-hosting (✅ v1)

- `docker compose up` with one `.env`
- Admin dashboard: source health (live ledgers), users, analytics (honest
  numbers only), download-task queue
- Open API (typed; live Swagger UI at `/docs`) + API keys for bots 🔮

## Extras planned

- Podcasts: ✅ discovery via iTunes (lands in the download queue);
  🌙 show/episode playback, 1x–2x speed, subscriptions
- Widgets (home-screen mini player) 🌙 · CarPlay/Android Auto 🔮
- Reels/short-video music clips 🌙 · Karaoke record 🔮
