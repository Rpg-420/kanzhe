# Phase 5 — shared agent context (Kanzhe Radio web redesign)

Read this BEFORE editing anything. Follow the rules exactly.

## Project facts (verified)
- Monorepo, npm workspaces + Turborepo. Web app: apps/web (Next.js 15, React 19, App Router, RAW CSS — NO Tailwind).
- Design tokens package: packages/design-tokens (@jamiomusic/design-tokens).
  - src/primitives.ts — numeric space, radius, fontWeight, fontSize, motionMs, zIndex.
  - src/colors.ts — themes (dark/oled/light), accentPalettes (teal/violet/sunset/rose/ocean/emerald), AccentPaletteName.
  - src/web-adapter.ts — cssVariables(theme,palette) -> CSS custom properties, cssVariablesBlock.
- apps/web already depends on @jamiomusic/design-tokens ("*").
- Theme switching: data-theme = oled | light on <html> (absent = dark). Palette: data-palette = one of six on <html>. Persisted in localStorage keys jm_web_mode and jm_web_palette (see layout.tsx inline script — DO NOT change persistence).
- Locale/RTL: <html dir=...> from @jamiomusic/core dir(locale) / resolveLocale. Persian-first. Never manually mirror; use logical CSS properties (margin-inline-*, inset-inline-*).

## CSS variable contract (in apps/web/app/globals.css)
Required on every theme/palette combination:
--bg --fg --muted --card --surface-elevated --border --accent --accent-text --on-accent --accent-soft --danger --danger-fg --warning --qr-bg
- --accent = accent as FILL or large icon.
- --accent-text = accent as NORMAL-SIZE text on the page background (already wired into globals.css; use it, never var(--accent) for body-size accent text).
- --on-accent = text/icon ON TOP of an accent fill.
- All six palettes x three themes already meet WCAG 2.2 AA (verified). Do not regress.

## Navigation target (Phase 5 section 3)
Seven primary web destinations, ONE row, never wraps:
1 Discover (/) 2 Archive (/archive) 3 Albums (/albums) 4 Podcasts (/podcasts) 5 Karaoke (/karaoke) 6 Radio (/radio/[id]) 7 Library (home My library view + /podcasts/offline).
- Search = separate action (trigger + Ctrl+K), NOT a nav item.
- Sidebar = secondary only (Rooms /room, Wrapped /wrapped, Feed /feed, Recently played, staff). NEVER repeat primary destinations.
- Settings (theme/language/account/integrations/logout) in user menu. Staff management role-gated.
- No duplicated navigation.
- NOTE: web currently has ONLY MobileBottomNav (5 tabs). A desktop top navigation does NOT exist yet — that is the gap to fill.

## Component rules
- Music cards / album cards: use an article/li wrapper with INDEPENDENT controls (Play, Like, Queue, Menu). NEVER nest interactive buttons inside a single button.
- Links use nav semantics; tablist only for real tab interfaces.
- Touch targets >=44px (>=48 mobile). Visible focus ring. aria-label on every icon button.
- Player dock: primary controls always visible (cover, title/artist, prev, play/pause FAB, next, seek, volume); everything else (shuffle, repeat, queue, lyrics, sound, radio, download, pin-offline, sleep, speed, variants, maximize) reachable — no feature removed.

## HARD RULES
- Do NOT rewrite large files unnecessarily; prefer focused edits.
- Preserve ALL existing functionality, APIs, backend behaviour, MediaSession, queue, lyrics, downloads, offline.
- Do NOT remove dark/OLED/light themes or any of the six palettes.
- Do NOT deploy, push, or run destructive git commands. No git reset/clean/stash --hard.
- Do NOT introduce unnecessary dependencies (no new npm packages without approval).
- Keep RTL correct.
- After your changes: run npm run typecheck and the relevant build; they MUST pass.

## Verification commands (run in D:\mymusic via bash)
- npm run typecheck (all workspaces, ~60s)
- npm run lint
- npm run build --workspace apps/web (~65s)
- npm run test
