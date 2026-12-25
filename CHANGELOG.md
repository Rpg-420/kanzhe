# Changelog

All notable changes to Radio Kanzhe are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/); the project adheres to
semantic versioning and this file tracks work against `main` (unreleased).

## [Unreleased]

### Security audit remediation (2026-11-23) — BREAKING for bot keys

**Changed**
- Personal-data **mutations** now require the `personal:write` scope. A key with
  only `personal:read` can still read likes, playlists, history, sync and
  profiles, but can no longer create/alter them, change integrations, disable
  2FA or erase an account. Interactive sessions are unaffected.
- `DELETE /me/totp` and `DELETE /me/account` additionally require step-up
  (current password or a valid 6-digit code) for interactive sessions.
- Telegram link tokens are single-use via a database row, so a replay after an
  API restart can no longer bind a chat to a second account.
- Destructive approvals are consumed atomically and cannot be replayed.
- GitHub OAuth no longer accepts an unverified profile email as identity.

**Fixed**
- Public waveform generation is rate-limited and single-flight per track.
- Bulk audit writes are batched; metrics/retention read paths are bounded and
  cached; request status/latency counters were added.
- RTL mini-dock anchoring, accessibility contrast, mobile RTL styles and the
  native desktop transport fallback were corrected; the design-system tokens
  are now actually consumed by the web surfaces.

**Migration note (BREAKING):** regenerate any `x-api-key` used for writes with
the `personal:write` scope. See `examples/README.md`.

### Desktop close-to-tray + developer API examples (2026-11-20)

**Added**
- Desktop shell: the window's ✕ now hides to the system tray
  (`WindowEvent::CloseRequested` → `prevent_close()` + `hide()`), the new
  «نمایش پنجره» item calls `show()`/`set_focus()` on the main window, and
  «خروج» remains the real `app.exit(0)`.
- `examples/` — runnable public-API clients (curl, Node `fetch`, Python
  `urllib`) using the `x-api-key` header: track search, track detail and
  playlist creation (playlist writes need a key scoped `personal:read`).
  Linked from `README.md`.

### Phase 7 — adaptive bitrate, OLED, queue from chat (2026-11-17)

**Added**
- **Adaptive bitrate** — `pickVariant(variants, { effectiveType, saveData })` in
  `packages/core` (pure, total order, never throws) and a player that, when the
  listener has not pinned a quality, fetches a track's variants once (module
  cache), picks a rung from `navigator.connection` (`slow-2g`/`2g` → lowest,
  `3g` → middle, `4g`/absent → highest, `saveData` → lowest), re-picks on the
  connection's `change` event, and keeps the position by reusing the existing
  same-track tier switch. A pinned tier always wins; no variants or a failed read
  plays the default URL exactly as before.
- **OLED theme** — a `theme: 'default' | 'oled'` preference (sanitized like the
  rest of `AudioPrefs`), applied as `data-theme="oled"` on `<html>` and restored
  by a pre-paint script so there is no flash; the token block is pure black
  (`--bg #000`, `--card #080808`, dimmed borders, same accent) and the toggle
  sits next to the normalise switch.
- **Queue from chat (Telegram)** — `apps/api/src/telegram.ts` with a pure
  `parseCommand` (handles `/cmd@botname`, case, multi-word args), `/link <kanzhe_…>`
  (resolved by hash, masked in logs, refuses unknown/revoked/expired),
  `/unlink`, and `/queue <query>` which appends the best archive match to that
  account's DeviceSync queue (bounded 100, duplicates reported instead of
  re-added). The same three operations are mirrored under session-authed
  `/api/v1/me/telegram`. Search folding was extracted to one shared
  `trackSearchArms` used by the API search, the playlist import and the bot.
- `TelegramLink` is deliberately excluded from backups: it is derived from a bot
  API key (itself excluded), and one `/link` rebuilds it.

**Fixed**
- The backup dry-run test compared a global `track.count()`, which races the
  other test files running in parallel against the same database (it flaked once
  in five runs). It now owns a marker row and asserts that row is untouched.

**Verified (live)**: typecheck and lint clean; **371 tests** (core 131,
sourcer 19, ui 3, api 218) with a real Postgres, the API suite three consecutive
times with zero failures. Headless Chromium: with the connection emulated as
`3g` the deck requested the middle variant, `4g` the highest, `saveData` the
lowest, no `connection` API the highest, and a pinned tier beat all of it; a
`change` event re-picked live; the OLED toggle set `data-theme` on `<html>`,
computed `--bg` to `#000000`, survived a reload pre-paint, and moved no element
(12 rects identical). Not exercised: position preservation across a downgrade
with real audio (the seeded variants were not playable streams; the path is the
unchanged same-track switch), and the bot's Persian replies (the script long-polls
Telegram and cannot be imported into a test — covered by typecheck, lint and a
no-token launch).

### Phase 6 — timed comments and rule-built playlists (2026-11-17)

**Added**
- **Timed comments** — `TrackComment` (id, track, user, `atSeconds`, body) with
  `GET /tracks/:id/comments` (public, windowed by `from`/`to`, 100 by default,
  200 hard cap, timeline order), `POST` (session, ≤300 chars, `atSeconds` clamped
  to the track's duration, 10/min per user) and `DELETE` (author, or a holder of
  `tracks:write`). The track page renders the timeline with `mm:ss` chips that
  seek the shared player, and a composer prefilled from the current position.
- **Auto-playlist rule builder** — `PlaylistRule` with a strictly validated rule
  (`source`, `artistName`, `minPlays`, `days`, `limit`, `sort`; an unknown key or
  a rule with no filter and no explicit sort is a 400). `runRule` rewrites ONE
  public `isAuto` playlist in a transaction (stable id, `autoKind: rule:<id>`),
  and an empty match keeps an explained empty playlist instead of crashing or
  deleting it. Admin CRUD + run-now under `/admin/playlist-rules`, audited, with
  a `/admin/rules` panel; the in-process scheduler re-runs `daily` rules after
  20 h and `weekly` after 6 days, 5 per tick.
- Both new models joined the backup snapshot (the repo's model-coverage test
  demanded an explicit decision, so they are included rather than silently
  dropped).

**Verified (live)**: typecheck, lint and `next build` clean; `npm test` =
**330 tests** (core 118, sourcer 19, ui 3, api 190) with a real Postgres, the API
suite twice with zero failures. Headless Chromium on the track page: the seeded
`0:42` comment rendered, clicking its chip moved the shared player's position to
42 and a second comment at `1:40` moved it to 100; posting appended a row and
cleared the composer; signed out showed the explained empty state. On
`/admin/rules`: an empty rule was refused client-side, creating printed the
success line, a duplicate surfaced the server's 409 text, run-now reported the
count and linked the playlist, edit and delete worked, and the English pass
rendered every new string. Not exercised: deleting a comment through the UI
(the API path is covered by tests), and the per-user 429 path (it would need 11
posts in a minute and make the DB tests flaky).

### Phase 5 — waveform, dedupe by duration, media routing, rate-limit board (2026-11-17)

**Added**
- **Waveform seek bar** — `GET /api/v1/tracks/:id/waveform` returns 200 bins
  (0–100) computed once with ffmpeg (`-ac 1 -ar 8000 -f s16le` → pure
  `peaksFromPcm`) and cached on `Track.waveform`; the home transport and the dock
  draw it behind the existing accessible range input, fall back to the plain bar
  when the server has no measurable source, and never show a stale shape.
- **Duplicate clusters respect duration** — same consonant skeleton is no longer
  enough: two tracks share a cluster only when both durations are known and
  within `max(6s, 4% of the shorter)`. Anchoring each sub-cluster on its shortest
  member stops 200/206/212/218 s drifting into a single group; an unknown
  duration keeps the old behaviour (it is not evidence of a different take).
- **Media routing as data** — `Config.mediaRouting = { mode: 'proxy'|'direct',
  hosts: [...] }`, `PATCH /api/v1/admin/config/media-routing` (validated bare
  hostnames, audited), and the public `/config` payload the player reads.
  **`proxy` is the default and keeps every stream on `/stream/:id`** — the
  pre-routing behaviour, and the only mode that works against a CDN with no
  `Access-Control-Allow-Origin` (the Web Audio graph needs CORS). In `direct`
  mode a track that fails to load from its CDN is retried once through the
  gateway and remembered, so a non-CORS host degrades instead of dying.
- **Source rate-limit board** — `GET /api/v1/admin/source-health` derives
  per-source last run, 24 h runs/failures/throttles (429 / rate-limit / throttle
  in the ledger message) and the last throttle time from `IngestJob` only; a
  source that never ran reports `—`, never a zero that looks like a measurement.

**Fixed**
- `GET /api/v1/config` published `flags.mediaRouting = false` (and would have
  done the same for any numeric setting) because every `Config` row was coerced
  to a boolean. Only declared flags are flags now.

**Verified (live)**: typecheck, lint and `next build` clean; **160 API tests**
(159 + the new flags regression) green three times consecutively with a real
Postgres and ffmpeg. Against a running API: the waveform for a real 4 s tone came
back as 200 bins, the second request served from the row in 0.06 s (first 0.68 s
to compute), `CDN.Example.com` and `https://x/y` were rejected with `400` while
`cdn.example.com` persisted and appeared in `/config`. In headless Chromium:
**proxy mode played a CDN-hosted track through `/api/v1/stream/<id>` with no
error**, `direct` mode failed on that CDN's missing CORS headers and the new
automatic fallback then played it through the gateway (`err: null`, time
advancing). Not exercised: `prefers-reduced-motion`, the waveform 404 path in a
browser, and the admin board against a source that has actually been throttled.

### Phase 4 — radio, portability, loudness and scrobbling (2026-11-17)

**Added — API**
- **Radio mode** — `GET /api/v1/tracks/:id/radio?limit=20` builds "more like this"
  from what the row can actually prove: the same artist (`artistId`, or
  `artistName` when — as for most imports — no `Artist` row is linked), an
  identical folded corpus, or an overlapping consonant skeleton. Same `source`
  only breaks ties; it is never a signal on its own, because every local import
  is `LOCAL` and a source-only match would fill the queue with unrelated tracks.
  Bounded read (300 candidates), shuffled *within* relevance tiers, capped at 50.
- **Whole-library export** — `GET /api/v1/me/export` returns one JSON document
  (account, profiles, playlists with items, likes, the newest 5000 plays) as a
  download attachment. No hashes, tokens, invite codes or stream/source URLs.
- **Loudness** — `Track.gainDb`/`peak` (ReplayGain) now travel in the public
  track payload, `PATCH /api/v1/admin/tracks/:id/gain` sets them (audited,
  validated −30…30 dB / (0,4]) and `lib/loudness.ts` derives the safe linear
  factor (clamped so `peak × factor ≤ 0.99`).
- **Last.fm scrobbling** (opt-in, degrades cleanly) — `GET|PATCH|DELETE
  /api/v1/me/lastfm`, `POST /me/lastfm/start` + `/complete` for the
  token→session handshake. A real play enqueues a `Scrobble` row
  fire-and-forget; `flushScrobbles()` drains it from the scheduler through the
  same lease + exponential-backoff pattern as webhooks, `api_sig`-signed with
  md5. An `ignored` scrobble is dead-lettered on the first attempt instead of
  burning five identical API calls. The session key is never returned by any
  route and is excluded from backups.

**Added — web**
- Radio button on every archive row, playlist row, dock and now-playing bar
  (queues `[seed, …similar]`, one request in flight, honest empty state).
- Profile: "export my library" (authenticated blob download,
  `kanzhe-export-YYYY-MM-DD.json`) and a Last.fm card that walks
  not-configured → not-linked → linked (counts, on/off, disconnect).
- Persian voice search (`fa-IR`, single utterance, hidden when the browser has
  no `SpeechRecognition`) and a mic-safe state reset on end/error/abort.
- Accent colour extracted from the playing cover (pure 4-bit histogram,
  WCAG-AA contrast check, silent fallback for tainted/unreadable covers) applied
  as a scoped `--jm-cover-accent`.
- Volume normalisation in the player's Web Audio chain, driven by the track's
  gain/peak, with a persisted "نرمالسازی صدا" preference (default on).

**Added — tooling**
- `npm run status` → `scripts/status.mjs` regenerates `docs/STATUS.md` from the
  tree (workspaces, test inventory, every API route, migrations, env vars, i18n
  parity). Idempotent, no dependencies, so the doc cannot drift silently — and
  CI now fails when the committed copy is stale.
- `POST /api/v1/admin/tracks/:id/measure-loudness` measures a track with ffmpeg's
  EBU R128 filter and stores the resulting gain/peak. ffmpeg is optional: the
  route answers `503` when the binary is missing instead of inventing a number,
  and it only reads a file inside `KANZHE_IMPORT_DIR` or a public http(s) URL that
  passes the SSRF guard. `lib/loudness-scan.ts` parses the summary block (not the
  running per-frame value, which starts at −70 LUFS) and is tested both on real
  ffmpeg output and end-to-end against a generated 1 kHz tone.

**Verified (live)**: 235 tests green with a real Postgres (core 95, sourcer 19,
ui 3, api 118 — four consecutive API runs, since the radio test is the one that
would expose flakiness); typecheck, lint and `next build` clean. The loudness
scanner ran end to end against a 1 kHz tone produced by ffmpeg itself
(−21.3 LUFS in, +3.3 dB out). Against a
running API: radio returned the two same-artist siblings with `gainDb`/`peak`
and no `sourceUrl`; `/me/export` answered `200` + attachment and `401` signed
out; `/me/lastfm` reported `configured:true` and `/start` surfaced Last.fm's
rejection as a clean `502` (real outbound call, bogus key). In headless
Chromium: clicking "رادیوی «Probe A»" queued B and C, the cover accent resolved
to `#1e88e5` from the track's own cover, and the profile rendered both new
cards. Not exercised: an audible loudness check (the catalogue's rows have null
gain), the Last.fm linked state (needs a real API key) and a tainted-cover
fallback.

### Audit round 6 — what the API could do but the UI could not (2026-11-16)

**Added**
- **The admin panel is no longer one 1200-line page.** `/admin` is an overview
  (needs-attention rollup, five reads) and each module is its own route —
  `users`, `sources`, `downloads`, `keys`, `webhooks`, `audit`, `jobs`, `backups`,
  `config`, `analytics`, `tracks`, `duplicates` — reading only its own endpoints,
  with the shared token/ACL/busy/status plumbing in `admin-context.tsx` and every
  destructive action behind a confirmation.
- **Share cards for playlists and artists** (`opengraph-image.tsx` beside each
  route): 1200×630, module-scope font memo, `Cache-Control`, a generic card for
  unknown ids, and a private playlist never renders its contents (its card is
  byte-identical to a bogus id's). `metadataBase` is set, and the playlist/artist
  `twitter.card` flipped to `summary_large_image`.
- **A real end-to-end test** (`e2e/live.spec.ts`): register → create a playlist →
  add a track → open the share URL → bogus id is a clean 404 → sign out, with no
  `page.route` stubs. It skips itself with a readable reason when the stack is
  down, so the default `npx playwright test` stays fast and green.
- `insertNext()` / `enqueue()` on `PlayerEngine`, with two buttons per archive row
  ("play next", "add to queue") and a confirmation notice. Both are no-ops for a
  track already queued, because the queue UI addresses rows by id.
- Playlist page finally has the owner screen: rename/description/public toggle,
  add a collaborator by email, change their role, remove them, and delete the
  playlist (with a confirmation).
- `POST /admin/backups/:name/restore` — `dryRun` by default, `merge` (insert
  missing rows) or `replace` (empty + refill in dependency order, one
  transaction), superadmin-only, and the file name must be repeated in `confirm`.
  A snapshot taken without `KANZHE_BACKUP_KEY` has no password hashes, so those
  users come back with an unusable hash and are listed in `usersNeedingReset`.
  The panel runs the dry-run first and shows the row count before asking.
- `JmioClient.patch()` and a body on `del()` (account erasure needs one).

**Changed**
- Typed bodies (Fastify schema) on the mutations that used to take `unknown`:
  playlist create/update, password change, account deletion, webhook create,
  source-config toggle and job toggle. AJV now coerces `"false"` to `false` at the
  edge instead of a handler remembering `asBool`.

**Fixed**
- The backup download is served with `Cache-Control: no-store` (a snapshot can be
  an encrypted credential dump).
- **CORS defaults now include `127.0.0.1` as well as `localhost`.** They are
  different origins to a browser, so opening the web app at
  `http://127.0.0.1:3100` made every API call fail with an opaque CORS error and
  the login form just said "خطا". Found by running the live E2E on `:3110`.
- The desktop shell's menu called `App::set_menu`, which does not exist in Tauri
  v2 (`App` only has the `menu()` getter) — it now goes through
  `app.handle().set_menu(...)`, and the menu event matches
  `event.id().0.as_str()` to dodge the ambiguous `AsRef` impls. Signatures were
  checked against docs.rs for tauri 2.12; the crate still needs a Rust toolchain
  to compile.

### Audit round 5 — web performance, shells, CI and docs (2026-11-16)

**Performance**
- The player no longer re-renders the whole tree on every `timeupdate`. The React
  context now carries transport state only (`Omit<PlayerState,'position'>`), and
  the playhead lives in a throttled (250 ms) `useSyncExternalStore` store read by
  `usePlayerPosition()` — progress bars, timestamps and lyric highlighting only.
  `PlayerEngine.move`/`removeAt` also copy-on-write the queue so identity-based
  memoisation works.
- `Intl.NumberFormat`/`DateTimeFormat` instances are cached (they were rebuilt per
  call, i.e. hundreds of times per rendered list).
- The queue panel renders up to 500 rows and its header counts what is rendered
  (it used to say "queue (50)" while showing 30 and making the rest unmanageable).

**Added**
- App-level `error.tsx` / `global-error.tsx` / `not-found.tsx` plus a per-route
  `error.tsx` for artist, u, playlist, track, room, feed, wrapped and admin, with
  a shared `useResource()` hook: 401/403/404/error/empty each render a distinct
  translated state with a retry button instead of a permanent "loading…".
- `/profile` "Account security": change password + "sign out everywhere".
- "Join with a code" form (the API had it, no screen did).
- Admin: "Rotate secret" for webhooks (endpoint existed, unused).
- Mobile: `tsconfig.json` (now typechecked in CI), `PlayerEngine`-driven playback,
  catalog-based `t()`, real `POST /auth/logout`, filled-in `app.json`.
- Desktop: `package.json` (workspace member — lockfile updated), a Tauri v2 native
  menu with "Change server address", `capabilities/default.json`, and a working
  `beforeDevCommand`.
- `docs/STATUS`-style corrections across ARCHITECTURE/FEATURES/UI-UX/ADMIN/ROADMAP
  and the README/CONTRIBUTING quick-start (`prisma generate`, no port 4001 clash).

**Fixed**
- The download button now uses `?download=1` + `Content-Disposition` instead of a
  cross-origin `download` attribute browsers ignore.
- Switching family profile notifies the rest of the app (`jm-profile-changed`).
- The service worker's API cache is capped at 60 entries (it grew without bound,
  one entry per search URL); `VERSION` bumped so stale caches purge on activate.
- Queue rows keep a stable identity after `move`/`remove`, so drag/reorder no
  longer re-renders or re-keys the whole list.
- Dialog a11y: Escape closes, focus is trapped and restored; the global spacebar
  shortcut no longer double-activates a focused button.
- `smoke-live.ts` reads the backup format version from the API instead of
  hardcoding 1, and skips (with a printed reason) the webhook/variant probes that
  the SSRF guard rightly rejects on localhost — the script can be green again.

### Audit round 4 — lifecycle, auth and the media relay (2026-11-16)

**Added**
- `POST /auth/password` — rotates the password and revokes every *other* session
  (the point of changing a leaked password). There was no way to change a
  password at all before.
- `POST /auth/logout-all` — sign out on every device.
- `DELETE /auth/account` — self-service erasure (`{password, confirm:"DELETE"}`),
  refusing to delete the last superadmin.
- `buildApp()` / `start()` split in `server.ts`: the app factory can be
  `inject()`ed without a port or the scheduler (`KANZHE_NO_LISTEN=1`, and the node
  test runner is detected automatically).
- The first HTTP-level tests: `apps/api/src/http.test.ts` drives real routes with
  `app.inject()` against a live DB (skipped without `DATABASE_URL`) and covers the
  invite-code leak, `isPublic:"false"`, the Prisma-stack 500, `sourceUrl`
  exposure and password rotation.

**Security**
- API keys are revoked when an admin **demotes** a user or forces a logout. A key
  authenticates as `bot` with its own scopes, so a superadmin's `backup:read` key
  outlived the demotion that was supposed to remove that access.
- Webhook signatures now cover `<timestamp>.<body>` and send
  `X-Kanzhe-Timestamp`; the old HMAC-signed body alone could be replayed forever.
- The relay no longer forwards the upstream `Content-Type` blindly — a
  `text/html` response is refused instead of being served from our origin.
- `probeStream` requires audio magic bytes: `audio/*` alone was accepted without
  ever looking at the body, so an HTML page could enter the archive.
- The stream proxy gained a per-IP ceiling (`KANZHE_MAX_STREAMS_PER_IP`, default 8)
  and no longer answers HEAD with a full upstream fetch.

**Fixed**
- The media relay now closes the HTTP response on a fatal error (idle timeout,
  size cap, upstream reset) — it used to leak an open socket per stalled stream —
  and stops relaying a `Content-Length` the guard can invalidate, which left
  clients waiting for bytes that never came.
- `KANZHE_MAX_STREAMS=abc` no longer disables the ceiling (`NaN` comparisons are
  always false).
- Download-task fulfilment honours `nextAttemptAt` and claims the row atomically,
  so two watchers cannot fulfil the same task twice (and fire two webhooks).
- Webhook delivery counts attempts atomically, refuses to re-send a SUCCESS row,
  leases due rows so the scheduler and the panel cannot double-send, and re-queues
  rows left `PENDING` by a crash (they were never retried).
- `PATCH /admin/webhooks/:id` now actually updates `url` and `secret` (they were
  silently ignored) and validates the URL through the SSRF guard.
- Scheduled jobs advance `nextRunAt` **before** running: a failed write used to
  leave the job due and re-fire it every tick. A manual "run now" no longer
  shifts the schedule, and toggling a missing job answers 404.
- The scheduler no longer holds a 10-minute advisory-lock transaction around the
  sweeps (a due source run blocked webhook retries cluster-wide); the lock now
  only decides which replica sweeps, and each sweep claims its own rows.
- A failed audit prune retries in 5 minutes instead of running three heavy sweeps
  on every tick; an ingest that saves less than it saw is recorded as `PARTIAL`
  instead of `COMPLETED`, and a failed ledger write no longer strands a `RUNNING`
  row.
- Zero-byte local files answer 200 (empty) instead of 416.

### Audit round 3 — critical fixes (2026-11-16)

**Security**
- `GET /playlists/discover` no longer leaks `inviteCode`/`inviteRole`. The route
  returned the raw playlist row, so an anonymous visitor could take the code,
  `POST /playlists/join` and become an **editor** of any public playlist
  (verified live end-to-end). It now selects explicitly and caps the item list.
- Public track payloads go through one `publicTrack`/`publicTracks` helper:
  `sourceUrl` (an absolute filesystem path for locally imported tracks),
  `searchText`, `sourceId` and `syncedLyrics` no longer leave the API from
  `/tracks/:id`, `/rails`, `/artists/*`, `/likes`, `/recent`, `/me/wrapped`,
  playlist detail/list or profile likes/history.
- One `setErrorHandler` for the whole API: Prisma errors map to their real
  status (P2002→409, P2003→409, P2025→404, P2028/P2034/P1001→503) and any
  unexpected error answers a generic 500 — previously the default handler echoed
  the Prisma message, which embeds the failing call **and the server's absolute
  source path** (`D:\...\apps\api\src/routes.ts:722`) to the client.
- Baseline response headers on every API reply: `nosniff`, `no-referrer`,
  `X-Frame-Options: DENY`.

**Fixed**
- `Boolean('false')` published private playlists: `isPublic`, source `enabled`,
  profile `kidMode` and device-sync flags now go through `asBool`, so the string
  `"false"` no longer means *true*.
- `POST /playlists/:id/items` validates `trackId` (non-string → 400, unknown →
  404) instead of letting Prisma raise P2003 → 500.
- Playlist and room-queue positions use `max(position)+1` instead of `count()`,
  which reused a position after a delete and made the rendered order
  non-deterministic (live: two rows sat at position 2).
- `PlayerEngine.removeAt` keeps the current track when an earlier entry is
  removed — `pos` indexes the play order, so the old clamp advanced to the
  neighbour from four tracks on (hidden under shuffle too). Two regression tests
  added.
- `GET /admin/users` honours `limit`/`offset` (1..200, default 50) and returns
  `total`; it used to return the whole user table on every panel load.
- Local imports without artwork used `/kanzhe-logo.png`, a file that does not
  exist — now `/icon.svg`.
- An empty `application/json` body is treated as `{}` instead of 400 (Fastify
  rejected every body-less DELETE/POST from clients that always set the header).
- Admin audit-retention field: a blank value parsed as `0`, which the server
  reads as "keep forever" — clearing the input silently disabled the purge. The
  UI now refuses anything below 1 day.

### Audit round 2 — full working-tree review (2026-11-12)

**Added**
- **Backup v3**: the snapshot now covers all 23 persistent tables (profiles,
  collaborators, follows, variants, webhooks, audit and ingest ledgers were
  silently lost before). `BACKUP_TABLES` is the single source of truth shared by
  snapshot and restore, and a new offline DMMF test fails the moment a Prisma
  model is neither snapshotted nor deliberately excluded.
- **Playlist item management**: `POST /playlists/:id/reorder` (validated full
  permutation, applied in one transaction) plus inline move-up/move-down/remove
  controls for owners and editors, reusing the existing i18n keys.
- **Jalali helpers in core** (`jalaliYearOfTehran`, `jalaliYearStartUtc`) with
  tests pinned to verified Nowruz instants and round-trip properties.
- **Room WS**: queue adds carry a per-socket budget (20 per 10s) like chat, and
  the documented `skip` alias for `next` is now implemented.
- **Local import** accepts every container the media streamer serves
  (flac/m4a/aac/ogg/oga/opus/wav/weba), not only mp3.
- **Portable WS scripts**: `ws-sanity`/`ws-test` log in via env vars
  (`KANZHE_API`, `KANZHE_EMAIL`, `KANZHE_PASSWORD`), authenticate with the
  first-message protocol and no longer read a machine-local token file.

**Fixed**
- **Wrapped** aggregates the Jalali year (Nowruz-to-Nowruz, Tehran midnight)
  instead of a Gregorian Jan 1 window; the UI defaults to the current Jalali
  year and the API validates the `year` parameter.
- `artists/by-slug` no longer double-decodes the path parameter (a literal `%`
  in a name crashed the lookup with a URIError).
- **Sourcer**: `safeDecode` replaces every raw `decodeURIComponent` over
  filenames, and variant parsing moved inside the per-item guard so one
  malformed URL cannot abort an ingest batch.
- The jobs **run** endpoint enforces the same superadmin-only gate for backup
  jobs as creation (a pre-existing job was an escape hatch).
- Telegram `/now` preserves the groupBy play ranking instead of DB return order.
- Auto-playlist regeneration swaps items in a single transaction (a crash mid
  swap no longer leaves the chart empty).
- **api-client** keeps its never-throw contract when the body stream dies
  mid-response: resolves to `status: 0` like any network failure.
- **Admin panel**: the ingest `Form` is hoisted to module scope (no remount /
  focus loss on panel updates), `runSource` survives network and non-JSON
  failures, and the backup job type is only offered to superadmins.
- **Room page**: the 5s poll and the POST helper survive network blips without
  unhandled rejections, keeping the last good snapshot.

**Security**
- **Service worker v4**: authenticated API requests are never cached nor served
  from cache — `/rails` answers a personalised dailyMix, and the shared
  URL-keyed cache could hand one account's mix to the next. The API cache is
  now versioned so pre-existing snapshots are purged on activate.
- Backup exports strip webhook signing secrets; rotate hooks after a restore.

### Development ideas shipped (2026-11-12)

**Added**
- **Playlist export** — `GET /playlists/:id/export?format=m3u|json` with the same
  visibility rules as reading the list; relative media URLs become absolute so
  the file plays in any player. The playlist page gets ⬇ M3U / ⬇ JSON buttons;
  the M3U builder lives in core with newline-injection tests.
- **Artist autocomplete** — `GET /artists?q=` folds Persian variants like track
  search; the search box now offers artists above tracks with one keyboard
  cursor over both sections.
- **Artist share cards** — `/artist/[slug]` gets server-side OG/Twitter metadata
  (name, track count, absolute avatar URL), completing the track/playlist cards.

**Verified**
- Backup v3 → restore exercised end-to-end on a disposable Postgres: all 23
  tables restored with exact counts, webhook secrets stripped, password hashes,
  arrays and JSON columns preserved.

### Offline Persian fonts (2026-11-12)

**Changed**
- Web font loading moved from `next/font/google` to
  [`next-persian-fonts`](https://github.com/amiryxe/next-persian-fonts)
  (Vazirmatn variable, bundled woff2): the build no longer downloads fonts from
  Google, so Docker/CI builds work on restricted networks. Same self-hosted
  preload + `font-display: swap` behaviour, one 111 KB file for all weights;
  the CSS variable is now `--font-vazirmatn-variable`. The OG-image TTF in
  `public/fonts` is unchanged (satori still needs it).

Codebase audit follow-up (2026-11-09 → 2026-11-10). Everything below was
verified with `typecheck` (clean), the test suite, and — where it mattered —
against a throwaway live Postgres.

### Added
- **ESLint** across the monorepo: a pragmatic flat config (`eslint.config.mjs`)
  running the non-type-checked recommended set plus `react-hooks` (the rule class
  behind stale-closure/dependency-array bugs in the player and page effects).
  `npm run lint` is now a real gate (`eslint . --max-warnings 10`) instead of a
  typecheck alias.
- **DB-gated integration tests** (`apps/api/src/backup.integration.test.ts`):
  an encrypted backup → decrypt round-trip that asserts table-count equality and
  restore idempotency, plus a check that the `Session_expiresAt` index exists.
  They self-skip without a `DATABASE_URL` and run in CI's `migrations` job.
- **`Session.expiresAt` index** + migration `20261109000000_session_expiry_index`
  so `pruneExpiredSessions()` deletes by `expiresAt` without a full scan.
- **`CHANGELOG.md`** (this file).
- **SSRF + scraper testability** — `safeLookup` now takes an injectable address
  resolver (defaulting to `dns.lookup`), so DNS-rebinding answers are tested
  deterministically offline; the ingest scraper's redirect-following fetch was
  extracted into `apps/api/src/sourcer/fetch-html.ts` (`fetchHtml`) with an
  injectable fetcher. New offline tests cover: a name resolving to a mixed
  public+private set is refused, family/all/ENOTFOUND handling, a redirect hop
  re-guarded, a guard-rejected hop returning `null` (not crashing the run), and
  redirect-ceiling exit.
- **API readiness + stream load** — `/api/v1/health` now reports live
  `streams: { active, max }` (via a new `streamStats()`), and a new
  `/api/v1/readyz` does a bounded `SELECT 1` DB round-trip (503 when not ready),
  separating liveness from readiness for orchestrators.

### Fixed
- **CI**: the `migrations` job had `runs-on` and `services` collapsed onto a
  single line (`.github/workflows/ci.yml`) — malformed YAML that silently broke
  the Postgres service container. Split and wired the integration-test step in.
- **Moderator admin lockout**: `GET /admin/acl` gated on `sources:read`, so a
  moderator (no sources access) got an empty panel. Gated on the new
  `hasAnyAdmin(role, scopes)` instead.
- **Listen-together drift**: the room view now re-seeks a client that has drifted
  >4s from the shared front-item clock.
- **Service worker**: correct handling of suffix byte ranges (`bytes=-N`) and a
  media-cache trim after pinning an opaque response.
- **Play-count inflation**: the public plays endpoint de-duplicates an identified
  user's repeat plays within a 30s window server-side.
- **Content-Type**: downloaded/streamed media is labelled from its real extension
  instead of always `audio/mpeg`.
- **Telegram bot**: poll offset is now persisted (so restarts stop re-scanning)
  and links point at the track page rather than the site root.
- Removed leftover `__jmTick` debug instrumentation from the web player.

### Security
- **SSRF socket-pinning** closes the DNS-rebinding TOCTOU that `url-guard`
  documented as "a mitigation, not a sandbox". A new `apps/api/src/lib/safe-fetch.ts`
  runs `assertPublicUrl`'s scheme/literal-host policy and then hands `undici` a
  custom `connect.lookup` that re-validates the address at dial time, so the IP
  that passes the guard is the IP the socket connects to. Wired into the three
  user-facing egress paths (`probeStream`, the `/stream` relay, and outbound
  webhooks); fixed-host provider fetches (LRCLIB, discover) are unchanged. Covered
  by offline unit tests (private literals refused before any socket) plus a live
  probe (real public fetch through the pinned agent; metadata endpoint refused).
- **Ingest scraper SSRF** — `getHtml` in `apps/api/src/sourcer/index.ts` followed
  redirects via `axios` with no host validation, and the post URLs it fetches
  come from third-party listing HTML (attacker-influenced), so a malicious source
  page could point the server at `127.0.0.1` / the cloud metadata endpoint. It now
  runs through `safeFetch` with redirects followed by hand and re-guarded every
  hop (same pattern as `probeStream`); the now-unused `axios` dependency was
  removed. Verified with a live probe (public fetch returns HTML; loopback and the
  metadata IP are refused).
- **CSP** ships as `Content-Security-Policy-Report-Only` (observe first, then
  enforce) alongside STS; `Swagger`/OpenAPI UI is disabled in production unless
  `KANZHE_ENABLE_DOCS=1`.
- Lyrics endpoint carries a tight per-IP rate limit; cover-URL writes are parsed
  and restricted to `http(s)`; admin import uses the module ACL; room codes grew
  to 4 random bytes.

### Changed
- `/api/v1/rails` runs its independent queries as two concurrent `Promise.all`
  waves instead of five sequential round-trips (same semantics, fewer round-trips).
- **LRC parsing extracted to `@kanzhe/core`** (`parseLrc`, `activeLrcIndex`,
  `hasSyncedTags`) with unit tests; the synced-lyrics UI now calls the shared,
  tested functions instead of an inline, untested copy (no behaviour change).
- **Zero lint warnings** — the last four advisory `react-hooks` / unused-vars
  warnings were cleared with behaviour-preserving edits, so `npm run lint` now
  passes with 0 errors *and* 0 warnings: the unused `promote` `source` parameter
  is renamed `_source`; `engine` was added to `promote`'s dependency list (it is
  read there); the redundant `promote` was dropped from `tick`'s list (it is only
  reached via `advanceFade`); and the i18n locale bootstrap compares against the
  live value inside a functional `setState` updater instead of depending on
  `locale`. All three are stable-reference or mount-only cases, so the observed
  behaviour is unchanged. The root gate was then tightened from
  `eslint . --max-warnings 10` to `--max-warnings 0`, so warnings can never
  creep back unnoticed.
- **Duplicate-cluster logic extracted + tested** — the pure half of
  `detectDuplicates` (group-by-skeleton, empty-key skip, singleton drop,
  size-ordered output, report-field mapping) is now
  `clusterDuplicateTracks(tracks)` in `apps/api/src/duplicates.ts`, called by
  the DB-fetching wrapper. Six offline tests pin behaviour the admin merge
  queue depends on: ZWNJ-vs-space title variants cluster together, junk keys
  never cluster, and the largest suspected set sorts first.
- **Audio-preferences + room-chat logic extracted to `@kanzhe/core`** with
  unit tests, following the LRC pattern: `sanitizeAudioPrefs`/`clampEqBand`
  (player.tsx's localStorage round-trip keeps only the `window` side) and
  `mergeRoomMessages` (dedupe-by-id, chronological re-order, cap). `EqBands`/
  `EQ_FLAT` now live in core and are re-exported from `audio-graph.ts`, so the
  EQ shape has one source of truth. 10 new offline tests (67 core total) cover
  malformed/hand-edited JSON falling back to playable defaults and out-of-order
  chat frames merging correctly — none of which the inline copies had tested.
- **Browser smoke verification** — the Playwright suite (`e2e/smoke.spec.ts`)
  ran green against the dev web server after the player/i18n edits: home render,
  command-palette navigation, the search → now-playing player path, and the
  public playlist page (the palette run needed a retry — first-hit dev-mode
  route compile, not a regression).

### Review follow-up (post-hardening pass)
A code review of the new egress/ACL surface produced four targeted fixes:
- **SSRF signal preserved** — a connect-time rejection raised by `safeFetch`'s
  pinned lookup is now unwrapped from undici's `TypeError: fetch failed` back to
  `UnsafeUrlError`, so a rebinding attempt is classified as blocked (`403` on the
  stream relay, SSRF reason in the webhook audit row) instead of a generic 502.
- **Webhook socket release** — `deliver()` drains/cancels the response body after
  reading the status, so the socket returns to the shared pinned agent rather than
  staying claimed until the body timeout under retries.
- **Admin ACL scopes** — the effective-permission map (`mine`) in
  `GET /admin/acl` now passes the caller's key scopes to `can(...)`, so a
  scope-gated `bot` key sees the access it actually holds (the `hasAnyAdmin` gate
  already let it in, but `mine` was computed role-only and came back empty).
- **Service worker suffix range** — a `bytes=-N` suffix longer than the entity now
  serves the whole representation (RFC 9110) instead of returning `416`.
- **safeFetch typing** — the undici `lookup`/`dispatcher` wiring uses real
  `LookupFunction`/`Dispatcher`/`RequestInit` types instead of `as never`, so the
  security-critical pinning can't silently rot if undici changes the option shape;
  `safeLookup` now fails loudly without a callback, and `pickPublicAddress` honours
  a requested address family (ENOTFOUND on mismatch) per the `dns.lookup` contract.

### Deferred (tracked, not shipped)
- **Streaming backup** and a **scheduler-lock redesign** — both rewrites were
  declined after the current behaviour was verified correct against a live DB;
  a format-changing rewrite of a working, data-loss-critical path is not worth
  the regression risk at self-host scale.
