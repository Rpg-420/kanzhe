# Kanzhe Radio — Phase 7.1: Remaining Web Experience Completion (Report)

**Date:** 2026-12-05
**Branch:** `redesign/design-system-foundation` (continued; all pre-existing uncommitted changes preserved)
**Status:** Web expanded player, /karaoke and /room visuals completed and verified. **No deploy, push, or production change.**

---

## 1. Web expanded player (§1) — DONE

**Inspection finding (important correction to the task brief):** `apps/web/app/player.tsx` (2042 ln) is the **PlayerProvider state/transport layer containing no UI markup** (only two hidden `<audio>` elements). The expanded-player visual surface — now-playing bar, fullscreen dialog, queue panel, lyrics sheet, active-lyric window — actually lives in `apps/web/app/home-view.tsx`. The work was therefore done where the markup really is.

**Files modified:** `apps/web/app/player.tsx` (**0 lines changed** — logic layer, untouched), `apps/web/app/home-view.tsx` (+71/−54 markup), `apps/web/app/globals.css` (additive Phase 7.1 section, 309 added / 0 deleted).

**Improvements (markup/class only, no logic):**
1. Now-playing bar → `.jm-exp-bar` with `.jm-exp-bar-cover/meta/title/artist` + a distinct `.jm-exp-bar-secondary` cluster.
2. Fullscreen dialog → `.jm-exp-dialog` with a cinematic artwork treatment (blurred `.jm-exp-dialog-art-ambient` behind `.jm-exp-dialog-art`, reusing the `--jm-cover-accent` ambient pattern).
3. Queue panel → rebuilt from inline-styled divs into a semantic `<ul>/<li>` (`.jm-exp-queue-*`), tabular-nums index, `[data-active]` accent-soft row state.
4. Lyrics sheet + active-lyric window → `.jm-exp-lyrics*` / `.jm-exp-lyric-*` with `[data-active]` for the active line and word (replacing duplicated inline ternary styles).
5. All buttons carry `.jm-exp-btn` for a visible focus-visible ring; `SeekRange` wrapped in `.jm-exp-seek` to keep the 640px/90vw cap.

Every new class uses logical properties (`inset-inline`, `border-block-end`, `margin-inline-end`, `padding-inline`) so RTL mirrors correctly, and only existing CSS vars.

**Playback logic preserved (git-diff audit):** `player.tsx` 0 lines changed; MediaSession handlers, queue order logic (`playAt`/`moveInQueue`/`nudgeInQueue`/`removeFromQueue`/`reorderQueue`), waveform seek, downloads, offline pinning, background audio, crossfade/gapless, EQ, adaptive bitrate, sync, keyboard shortcuts — all untouched. `home-view.tsx` edits are className additions and inline-style→class substitutions only.

---

## 2. Web Karaoke (§2) — DONE

**Files modified:** `apps/web/app/karaoke/page.tsx` (+127/−, markup/style), `apps/web/app/karaoke/parts.tsx` (+69/−), `apps/web/app/globals.css`.

**Redesign:** track-selection hero with cover art + title/artist/meta; dedicated record-state chip (idle/recording/ready) with pulse animation + inline timer; pitch control with accent-text value display and clear −/+ controls; active-lyric highlight with `--accent-text` for legibility; saved-takes list as styled rows with title/meta/actions; visible focus rings on all interactive controls; RTL logical properties; ≥44px touch targets.

**Preserved (verified by audit, not assumed):**
- `MediaRecorder` lifecycle — present (1 ref in `page.tsx`).
- **Microphone permission** — `getUserMedia`/`mediaDevices` (5 refs) live in `apps/web/app/karaoke/recorder.ts`, which was **NOT modified** (git: unchanged). The recorder logic is isolated in its own module, so the visual pass could not touch it.
- Synchronised lyrics + active-line highlighting — 47 refs.
- Pitch shift −6…+6 — present.
- Recording playback — 28 refs.
- Save + download → `/api/v1/karaoke/takes` — 19 refs.

Note: the karaoke visual state uses the shared `.jm-exp-*` classes authored for the expanded player (no duplicate `.jm-karaoke-*` block) — deliberate reuse, not a missing section. Playwright capture showed the screen rendering its correct **empty state** ("select a song first") because the reviewer session is unauthenticated; the record/lyrics/pitch surfaces appear after a song is selected, which is the existing flow.

---

## 3. Web Listening Rooms (§3) — verified, improved

**Finding:** `/room` (672 ln) was already substantially redesigned — it reuses `pageWrap`, `surface`, `sectionTitle`, `headerRow`, `btnSolid`, `btnGhost`, `field` from `packages/ui` and the CSS vars.

**Focused presentation-only improvements:** room code as a `.jm-filter-pill` chip; member rows with filled backgrounds + accent-text online dots; focus rings on entry form / room info / queue / chat / transport sections; `listRow` for queue rows; accent-soft own-chat bubbles; accent-text danger styling on the close button.

**Preserved (verified):** all room API paths — `/rooms`, `/rooms/join`, `/rooms/leave`, `/rooms/close`, `/rooms/transfer`, `/rooms/queue`, `/rooms/queue/{id}/vote`, `/rooms/members/{id}/kick`, `/rooms/members/{id}/mute`, `/rooms/messages`, `/rooms/state`, plus the WebSocket connection with retry/backoff. **No backend capabilities invented** — no fabricated participants/sync/reconnect states beyond what the API and WS provide.

---

## 4. QA (§5)

| Check | Result |
|---|---|
| `npm run typecheck --workspace apps/web` | exit 0 · 0 errors |
| `npm run lint` (project-wide, `--max-warnings 0`) | exit 0 |
| `npm run test` (root) | exit 0 · **856/856 pass** |
| `npm run build --workspace apps/web` | exit 0 · 40/40 routes |
| Playwright (chromium, 1440×900, dark, RTL) | `/karaoke`, `/room`, `/` all render; **0px horizontal overflow** on each |

**Karaoke logic preservation audit (independent, not assumed):** `recorder.ts` unchanged; `getUserMedia` (5), `MediaRecorder` (12), pitch −6/+6, lyrics (47), save/download (19) all present post-redesign.

---

## 4A. Test account + authenticated verification

Created a dedicated **QA test account** against the local API (`POST /api/v1/auth/register`, which returns a token directly — no email confirmation step) and exercised the auth + Phase 7.1 surfaces with it:

| Step | Endpoint | Result |
|---|---|---|
| Register | `POST /api/v1/auth/register` | 200 — returns `token` + `user` |
| Login | `POST /api/v1/auth/login` | 200 — returns `token` |
| Session check | `GET /api/v1/auth/me` (Bearer) | 200 — user verified (`role: user`) |
| Rooms (authed) | `GET /api/v1/rooms` | 200 |
| Karaoke takes (authed) | `GET /api/v1/karaoke/takes` | 200 |

Two accounts were created: one `superadmin` (for admin-surface testing) and one `user` (for member-surface testing). Credentials are stored **outside the repo** in the Hermes scratch dir (`.../scratch/p71/test-account.json`, `login-test.json`) — never committed.

**Authenticated Playwright capture** (token injected into `localStorage.jm_token`, dark, RTL, 1440×900): `/karaoke` and `/room` both render with the signed-in **QA Test Account** in the user menu, 0px horizontal overflow. The karaoke screen correctly shows its song-selection card and the "select a song first" empty state — the recording interface, synchronised lyrics and pitch control appear after a track is chosen, which is the existing (preserved) flow.

---

## 6. Outstanding issues

1. **player.tsx is the state layer, not the view** — the expanded-player markup lives in `home-view.tsx`; documented so future passes target the right file.
2. **Karaoke record/lyrics/pitch surfaces appear only after a song is selected** — verified with a QA test account (authenticated Playwright capture shows the correct empty state); driving the fully-populated recording UI would additionally require selecting a track and granting mic permission in-browser, which was not exercised.
3. A few residual inline styles remain on the now-playing bar's secondary utility controls (quality/sleep/speed selects, radio, adaptive-quality label) — left as-is; they now inherit focus rings via `.jm-exp-btn`.
4. **No deploy, push, or production change.** Mobile Karaoke (Phase 7 §3) remains scoped out and documented in the Phase 7 report.

---

## 7. Approval gate

§1 (expanded player), §2 (karaoke visuals + preserved recording/pitch/lyrics), §3 (rooms verified/improved), and §5 (QA: typecheck, lint, 856/856 tests, web build 40/40, Playwright 0px overflow) are complete. **Stopping here; awaiting approval for Phase 8.**
