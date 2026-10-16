# Features — set & priorities

> ✅ = v1 (MVP) · 🌙 = v2 · 🔮 = v3/backlog. The full idea-space lives in
> [IDEAS-BACKLOG.md](IDEAS-BACKLOG.md).

## Player core (✅ v1)

- Gapless playback, shuffle, repeat one/all, seek, 15s skip
- Queue: drag-reorder, play-next, add-to-queue, **persists across sessions & devices**
- Full-screen Now Playing with:
  - synced (LRC/timed) lyrics + karaoke line highlight 🔮
  - mini-player, swipe-back, queue panel
- Sleep timer - crossfade 🌙 - 10-band equalizer 🌙
- Offline: pin tracks/playlists (PWA cache on web; app storage on mobile)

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

## Multi-device (✅ v1)

- One account → all devices: playlists, likes, recently-played, resume position
- "Continue on this device" handoff 🌙
- Listen Together (synced rooms) 🔮

## Self-hosting (✅ v1)

- `docker compose up` with one `.env`
- Admin dashboard: source health (live ledgers), users, analytics (honest
  numbers only), download-task queue
- Open API (typed, documented with Scalar/Swagger) + API keys for bots 🔮

## Extras planned

- Podcasts (shows/episodes, playback at 1x-2x, subscriptions) ✅-ish v1
- Widgets (home-screen mini player) 🌙 · CarPlay/Android Auto 🔮
- Reels/short-video music clips 🌙 · Karaoke record 🔮
