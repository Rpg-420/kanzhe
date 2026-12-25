# Features — set & priorities

> ✅ = v1 (MVP) · 🌙 = v2 · 🔮 = v3/backlog. The full idea-space lives in
> [IDEAS-BACKLOG.md](IDEAS-BACKLOG.md).

## Player core

- ✅ v1: play/pause, prev/next, seek, shuffle, repeat one/all, MediaSession
  (lockscreen) controls, next-track preload
- ✅ sleep timer, 15s skip (buttons, headset `seekbackward/forward`, arrow/`J`/`K`/`L` keys)
- ✅ playback speed 0.75×–2× (`preservesPitch`, safe on every source)
- ✅ smart shuffle: recently heard tracks move to the tail of the next shuffled
  pass instead of turning up immediately again
- ✅ waveform-aware crossfade: a track that fades into silence uses a shorter
  overlap; measured loudness is normalised through the Web Audio trim
- ✅ crossfade (0/2/4/6/8/12s, two decks) + a **3-band** equaliser (±12 dB on
  low/mid/high, with flat/bass/vocal/bright presets) — both run the element through
  Web Audio (`MediaElementSource`), so they engage only behind the same-origin media
  proxy or CORS-enabled sources (otherwise: silence, and the panel says so);
  ✅ opt-in sample-accurate Web Audio gapless (Sound panel toggle, crossfade off)
  sharing the same filter/trim graph as the equaliser for newly scheduled
  buffers (a voice started before the graph engages keeps its old route; the
  decode cache is a soft cap on buffer count, not on bytes)
- ✅ queue panel (jump, reorder via ↑/↓ **and drag**, remove, play-next, add-to-queue)
- Lyrics: ✅ synced (LRCLIB, LRC/timed) + word-level karaoke highlight and
  microphone take recording at `/karaoke` with a timing-only score and saved
  takes (local files, no quota/GC; score is timing, not pitch)
- ✅ full-screen Now Playing (big cover, transport, live lyric line) + mini-player; 🌙 swipe-back
- ✅ Offline on web and mobile: pin tracks into the PWA cache / app filesystem
  (the service worker and the native player serve ranged/local playback). Full
  airplane-mode browsing beyond pinned tracks is still 🌙.
- ✅ Mobile offline conflicts can be retried, resolved in favour of the server,
  or kept queued as deferred (excluded from automatic replay until released
  manually). Lock-screen controls use expo-av as the native source of truth with
  a defensive native event bridge and a web MediaSession fallback; that bridge
  is not device-tested and its event names depend on the installed expo-av build.

## Library & discovery (✅ v1)

- Source plugins: Persian music sites (RadioJavan pattern, Nex1, Mifa,
  TehranMusic, ir-music); **local folder import** (drag a directory of MP3s)
- Discovery → download queue: Deezer charts + iTunes podcast search feed a
  `DownloadTask` ledger; a task becomes a playable track only after a real
  stream is attached and probed (`/api/v1/discover/*`, admin `/downloads/*`);
  a post-run watcher auto-closes tasks the archive can now satisfy
- The only wired discovery sources are those two (Deezer chart + iTunes
  podcasts). YouTube, SoundCloud and Piped are **exploratory research only** —
  documented in `SOURCE-EXTRACTION-PLAYBOOK.md`, not wired as discovery sources
  (see `docs/ARCHITECTURE.md` §3)
- Charts & editorial rails (Just Released, Weekly Top, playlists)
- Artist pages (bio, top tracks, albums), search with Persian skeleton matching
  (ki→ک، ئ→ی، omissions of ZWNJ — proven algorithms carried over)
- Playlist porting: import from Spotify/YouTube Music/Deezer links; ✅ exact
  ISRC matching plus Persian fuzzy fallback (SongMirror pattern)

## Multi-device

- ✅ One account → all devices: playlists, likes, recently-played
- ✅ Resume position / cross-device handoff (`DeviceSync`, `GET/PUT /api/v1/sync`)
- ✅ Listen Together (synced rooms — REST + WebSocket hub; room mutations and
  mute/kick fan out across replicas through Postgres LISTEN/NOTIFY)
- ✅ Personal recommendations (`/me/recommendations`, `/tracks/:id/similar`)
  built only from real co-play events, never fabricated trending rows
- ✅ Zero-hit search log + admin view, so source priorities come from what
  listeners actually looked for
- ✅ Reactions on public playlists (❤🔥⭐👏, one per listener, changeable);
  reactions are included in backups
- ✅ Personal search correction ("did you mean") from normalised edit distance
  and exact ISRC matching when porting a playlist from an export
- ✅ Podcast shows/episodes with real-track attachment (no fabricated streams)
  and an admin editor
- ✅ Sourcer circuit breaker wired into real source runs with an admin state/reset
  panel + fixture contract tests (no live network in CI)
- ✅ MusicBrainz enrichment preview/apply for empty release year and cover fields
- ✅ Monthly recap builder and automatic Telegram push (`monthlyRecapEnabled`,
  once per UTC month, idempotent via Config)
- ✅ Listen-together room presence dots, merged across replicas via NOTIFY and
  backed by a TTL on `RoomMember.lastSeenAt` (survives a full restart)
- ✅ Two-person approvals for destructive admin work (wired into bulk delete
  and duplicate merge behind `requireApprovalForDestructive`), with exact
  server-side `offset`/`total` pagination and confirmation on approve/reject;
  configurable data
  retention with dry-run and a scheduled sweep; bulk track edit/delete/CSV and
  saved filters including genre/year
- ✅ Desktop native folder picker → existing local-library import pipeline
- ✅ Mobile queues likes/plays/add-to-playlist while offline and replays them
  with backoff when the device reconnects; explicit offline-first mode, visible
  pending queue and dismissed-only conflicts
- ✅ Personal Wrapped — a year of real play events (`/api/v1/me/wrapped`, web `/wrapped`)
- ✅ Family profiles — up to 6 profiles per account (`/api/v1/profiles*`), each with
  its own likes + play history; the player and profile page switch the active
  profile. Recording a profile play also writes the shared play event, so
  platform-wide rails/Wrapped keep counting every play exactly once.

## Self-hosting (✅ v1)

- `docker compose up` with one `.env`; `docker-compose.remote.yml` + Caddy
  (auto-TLS, single origin) for a public host
- Admin dashboard: source health (live ledgers), users, analytics (honest
  numbers only), download-task queue with attempts/backoff + retry
- Open API (typed; Swagger UI at `/docs` in dev — production serves it only with
  `KANZHE_ENABLE_DOCS=1`, and Caddy never proxies it) ✅ + API keys for bots ✅
  (hashed, revocable, `x-api-key`, reduced `bot` role) + ingest webhooks ✅
  with a delivery log, retry/DLQ and a background retry sweep
- Runtime config flags (e.g. registration on/off) changeable without redeploy ✅
- ✅ Per-module ACL (roles × modules × read/write) ✅ · admin audit log + CSV export + retention ✅
- ✅ Optional TOTP 2FA (`/me/totp/*`) with a `/profile/security` setup page and
  an admin warning for privileged accounts without enrolment, and an opt-in
  `require2FAForAdmin` flag that hard-gates the admin API for them; self-service
  account export and session list/revoke (`/me/account/export`, `/me/sessions`)
  and confirmed self-delete (`DELETE /me/account`); optional GitHub OAuth when
  `GITHUB_CLIENT_ID`/`GITHUB_CLIENT_SECRET` are set ✅
- ✅ Request correlation ids, structured access logs and an admin metrics
  dashboard with 14-day charts and real DB counts (`/admin/metrics`)
- Scheduled jobs (source runs, backups, auto-playlists) with run-now/toggle ✅ · JSON backups
  (create/list/download, gated by the `backup:read` permission) ✅
- Auto-curated playlists — Weekly/Monthly Top built from real plays, editable,
  shown on the home page ✅
- Duplicate merge approval queue ✅ · playlist porting (paste a list, fuzzy-match) ✅
- Quality ladder — multiple probe-gated stream tiers per track with a player picker ✅

## Extras planned

- Podcasts: ✅ iTunes discovery, Show/Episode catalogue, subscriptions, real-track
  playback and 1x–2x speed, and offline manifests feeding the existing PWA pin
  pipeline; 🌙 automatic background download of new episodes
- Widgets (home-screen mini player) 🌙 · CarPlay/Android Auto 🔮
- Reels/short-video music clips 🌙 (see docs/PLATFORM-ROADMAP.md)
