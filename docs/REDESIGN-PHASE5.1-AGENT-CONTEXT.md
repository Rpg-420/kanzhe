# Phase 5.1 — shared agent context (Kanzhe Radio web completion + visual QA)

Read FIRST. Follow hard rules exactly. Project root D:\mymusic (bash + Python open(); read_file does NOT work on D:\).

CRITICAL TOOL NOTE: some shell/patch tools hang on this host (bash heredoc quoting bug; sed/grep with backticks can hang awaiting input). PREFER Python (execute_code) for reading and editing files via string replacement. Avoid backticks in shell commands.

## Project facts (verified)
- Monorepo, npm workspaces + Turborepo. Web: apps/web (Next.js 15, React 19, App Router, RAW CSS — NO Tailwind).
- Design tokens: packages/design-tokens (@jamiomusic/design-tokens).
  - src/primitives.ts: numeric space, radius, fontWeight, fontSize, motionMs, zIndex.
  - src/colors.ts: themes(dark/oled/light), accentPalettes(teal/violet/sunset/rose/ocean/emerald) each {accent, accentText{dark,oled,light}, onAccent, accentSoft}, AccentPaletteName.
  - src/web-adapter.ts: cssVariables(theme,palette) -> Record<string,string> of CSS custom properties; cssVariablesBlock(theme,palette) -> serialized block.
  - apps/web already depends on @jamiomusic/design-tokens ("*").
- Theme: data-theme = oled | light on <html> (absent = dark). Palette: data-palette on <html>. Persisted localStorage jm_web_mode + jm_web_palette via layout.tsx inline script — DO NOT change persistence.
- RTL: <html dir> from @jamiomusic/core. Persian-first. Logical CSS properties only.

## globals.css token contract
Required vars on every theme/palette: --bg --fg --muted --card --surface-elevated --border --accent --accent-text --on-accent --accent-soft --danger --danger-fg --warning --qr-bg.
--accent (fill/large icon) · --accent-text (accent as NORMAL-SIZE text on page bg — always use for body accent text) · --on-accent (text ON accent fill).
All 6 palettes x 3 themes already pass WCAG 2.2 AA. Do not regress.
globals.css :root currently declares its OWN literals (~1145 chars block) duplicating the tokens. globals.css is ~925+ lines.

## Verified Library APIs (REAL — do NOT invent backend)
- Playlists: api/v1/playlists, api/v1/playlists/{id}/items, api/v1/playlists/{id}/export, api/v1/playlists/public, api/v1/ai/prompt-playlist.
- Personal/account: api/v1/me/export, api/v1/me/account/export, api/v1/auth/me.
- Likes/favorites + listening history/recent: rendered on the existing profile/home My-library view (profile/page.tsx has Liked + Recent-plays sections) — reuse EXISTING endpoints/components, do not create new backend routes.
- Offline pins: the jm_pins / jm-pin service-worker flow (see apps/web/app/podcasts/offline/page.tsx).
NOTE: a dedicated /library route does NOT exist. Do NOT create a fake one or invent backend.

## Verified search behaviour (preserve)
- Search results flow through the root route (?q=) and the CommandPalette (apps/web/app/command-palette.tsx, 372 lines, opened via Ctrl+K or the jm-command-open event). SiteHeader has a search pill dispatching jm-command-open.
- The inner-pages pass already added shared Editorial Utility vocabulary to globals.css: jm-page, jm-page-head/title/sub/actions, jm-tbar (toolbar), jm-ctl/jm-ctl-icon, jm-list/jm-row (compact rows), jm-detail + detail-art/kicker/title/meta, jm-lib-row/jm-lib-art. REUSE these.

## Player files (preserve ALL logic)
- apps/web/app/player.tsx (2042 lines — PlayerProvider + expanded player; do NOT rewrite wholesale).
- apps/web/app/player-dock.tsx (347 lines — the dock).
- apps/web/app/player-hooks.ts (66 lines).
Features to preserve: MediaSession, queue, lyrics, downloads, offline, endless radio, sound panel, waveform seek, speed, variants, sleep timer, mini/maximize, karaoke.

## Component rules
Music/album cards: <article>/<li> wrapper with INDEPENDENT controls (Play, Like, Queue, Menu) — NEVER nested interactive buttons inside a single <button>. Links use nav semantics. Touch targets >=44px (>=48 mobile). Visible focus ring. aria-label on every icon button.

## HARD RULES
- Do NOT rewrite large files wholesale; incremental focused edits only.
- Preserve ALL existing functionality, APIs, backend behaviour, MediaSession, queue, lyrics, downloads, offline, themes, palettes, RTL, PWA.
- Do NOT remove dark/OLED/light or any of the six palettes.
- Do NOT deploy, push, or run destructive git commands. No git reset/clean/stash --hard.
- No new npm dependencies.
- After changes: npm run typecheck and npm run build --workspace apps/web MUST exit 0.

## Verification commands
npm run typecheck (~35s) · npm run lint · npm run build --workspace apps/web (~60s) · npm run test (~65s, expect 856/856).
