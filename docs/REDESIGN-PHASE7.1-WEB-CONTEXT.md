# Phase 7.1 — shared agent context (Kanzhe Radio WEB experience completion)

Read FIRST. Hard rules binding. Project root D:\mymusic (bash + Python open(); read_file does NOT work on D:\).
PREFER Python (execute_code) for read/edit — the terminal tool intermittently returns a bogus bash "unexpected EOF" and some patch/sed calls hang on this host.

## Verified design system (web)
- `apps/web/app/globals.css` (50637 B) holds ~130 `.jm-*` classes — the shared visual vocabulary. SEARCH IT before adding any CSS; append new classes as a clearly-commented section reusing existing tokens/vars.
- CSS custom properties required on every theme/palette: `--bg --fg --muted --card --surface-elevated --border --accent --accent-text --on-accent --accent-soft --danger --danger-fg --warning --qr-bg`.
  - `--accent` = fill/large icon. `--accent-text` = accent as NORMAL-SIZE text (always use for body accent text). `--on-accent` = text ON an accent fill.
  - All 6 palettes x 3 themes already pass WCAG 2.2 AA. Do not regress. Light teal `--accent-text` must stay `#0f766e`.
- `packages/ui/src/tokens.ts` exports: `pageWrap, surface, mutedText, sectionTitle, headerRow, btnSolid, btnGhost, field, chip, listRow` — REUSE these style objects.
- Theme switching: `data-theme` = oled|light on <html> (absent = dark); `data-palette` = one of six. Persisted in localStorage `jm_web_mode`/`jm_web_palette` — DO NOT change persistence.
- RTL: `<html dir>` from `@jamiomusic/core`. Persian-first. Logical CSS properties only (`margin-inline-*`, `inset-inline-*`), never manual mirroring.
- Font: Vazirmatn variable, self-hosted.
- Web player ambient artwork: `.jm-hero` / `--jm-cover-accent` radial pool, top corners only, reduced-motion aware.

## Verified target files (all EXIST — improve them, do NOT create new screens)
| File | Lines | Notes |
|---|---|---|
| apps/web/app/player.tsx | 2042 | expanded player. Already restyled in Phase 5/6B — VERIFY visual hierarchy/artwork/controls/queue/lyrics are complete and consistent; make focused improvements only. |
| apps/web/app/player-dock.tsx | 350 | compact dock (redesigned 6B) |
| apps/web/app/karaoke/page.tsx | 628 | /karaoke — MUST PRESERVE: MediaRecorder, mic permissions, synchronised lyrics, pitch shift (-6..+6), recording playback, save+download, existing API integration |
| apps/web/app/karaoke/parts.tsx | 198 | karaoke sub-components |
| apps/web/app/room/page.tsx | 672 | /room listening rooms — check whether its visual redesign is complete; improve UI only |

## CRITICAL SCOPE RULES (Phase 7.1)
- **Web only.** Do NOT touch anything under apps/mobile, apps/desktop, apps/api, packages/design-tokens.
- **No new features.** Karaoke already has recording/pitch/lyrics — preserve them, only improve the VISUAL experience. Rooms already has its backend — do not invent capabilities.
- **No database or API contract changes.** Preserve all fetch paths, request/response shapes.
- **Preserve ALL playback logic** in player.tsx: MediaSession, queue, waveform, downloads, offline, background audio, expo-av-equivalent behaviour. player.tsx is 2042 lines — make INCREMENTAL focused edits, never a wholesale rewrite.
- Preserve all existing uncommitted changes (180+ entries). Never destructive git. No push/deploy/production change. No new npm dependencies.
- RTL correct. Accessibility: visible focus rings, labelled controls, >=44px targets (>=48 touch).

## Verification (run in D:\mymusic via bash)
- npm run typecheck --workspace apps/web (~20s)
- npm run lint (project-wide, --max-warnings 0)
- npm run test (root, ~90s, expect 856/856)
- npm run build --workspace apps/web (~65s)
- Playwright is available for visual QA (chromium installed; node_modules/playwright present). Serve a local production build on :3100 with `npm run start --workspace apps/web` if you need to screenshot; the API runs on :4001 (npm run dev --workspace apps/api) and Postgres on :5499.
