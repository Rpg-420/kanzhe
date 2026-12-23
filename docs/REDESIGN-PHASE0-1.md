# Kanzhe Radio — Phase 0 & Phase 1: Repository Audit & UX Report

**Date:** 2026-12-05
**Scope:** PHASE 0 (Discovery) + PHASE 1 (Product Audit) only. No source modified.
**Verification baseline (executed & passing):** `lint` exit 0 · `test` 856/856 pass · `build` exit 0 · `typecheck` exit 0.

---

# PART A — PHASE 0: REPOSITORY DISCOVERY

## A.1 Monorepo Architecture (verified)

npm workspaces + Turborepo + TypeScript. `package.json` `workspaces: ["apps/*","packages/*"]`.
Node engine `>=22`, packageManager `npm@11.19.1`. License AGPL-3.0-only.

Turborepo tasks: `build` (dependsOn `^build`, outputs `.next/**`), `typecheck` (`^typecheck`), `test` (`^build`), `dev` (cache:false, persistent).

Root scripts: `dev:api`, `dev:web`, `build`, `typecheck`, `test`, `lint`, and per-workspace variants.
NOTE: root `build`/`typecheck`/`test` do NOT include `apps/desktop` (Tauri). Desktop has its own `npm run test` inside the workspace.

## A.2 Applications

### apps/web — Next.js 15 / React 19 / App Router
- 41 route segments (`page.tsx`), including: `/`, `/archive`, `/albums`, `/album`, `/artist/[slug]`, `/track/[id]`, `/playlist/[id]`, `/podcasts`, `/podcasts/[id]`, `/podcasts/offline`, `/karaoke`, `/room`, `/radio/[id]`, `/feed`, `/wrapped`, `/profile`, `/profile/security`, `/car`, `/embed/track/[id]`, `/u/[id]`, plus 21 `/admin/*` routes.
- Styling: raw CSS in `app/globals.css` (~836 lines) + shared tokens/components from `@jamiomusic/ui`. No Tailwind (per directive).
- Fonts: locally hosted Vazirmatn variable via next font loader (`public/fonts`).
- PWA: `public/manifest.webmanifest`, `public/sw.js` (272 lines).

### apps/api — Fastify 5 / Prisma 6.19 / PostgreSQL 16
- Entry `apps/api/src/server.ts`. Routes under `/api/v1/...`.
- 28 Prisma migrations. `pg_trgm` extension in use. Raw SQL via `pg`/`$queryRaw`.
- Source surface is large: ~110 route/service modules in `apps/api/src` plus 27 ops scripts in `apps/api/scripts`.

### apps/mobile — React Native 0.76.5 / Expo 52
- `app.json`: package `ir.jamiomusic.mobile`, versionCode 6, version 0.1.5, dark UI, portrait.
- Android permissions: FOREGROUND_SERVICE, FOREGROUND_SERVICE_MEDIA_PLAYBACK, POST_NOTIFICATIONS.
- iOS: UIBackgroundModes audio; plugin `withIosNowPlaying`.
- Native RTL configured at Android level (MainApplication.kt) — must not be bypassed.
- Screens (9): HomeScreen, ExploreScreen, LibraryScreen, PodcastsScreen, SocialProfileScreen, DetailSheets, SettingsModal, ListeningStatsModal, MobileAdminSheet.
- Root `App.tsx` is 68KB — the mobile app concentrates most logic in one file.

### apps/desktop — Tauri v2
- `src-tauri/tauri.conf.json`: identifier `ir.jamiomusic.desktop`, window 1200×800 (min 900×640), frontendDist `../dist`, targets msi/dmg/appimage.
- CSP present; wraps the web player. Desktop tests run via `node --import tsx --test`.

## A.3 Shared Packages

- `packages/core` — shared pure logic: PlayerEngine, formatters, i18n, cover-color dominant-accent extraction, lyrics/LRC, jalali dates, media-routing, stream-url, waveform, dj-transition, gapless. Test suite 153 tests.
- `packages/sourcer` — source resolution + circuit-breaker. 55 tests.
- `packages/ui` — **the shared design system.** Files: `tokens.ts`, `components.tsx`, `cx.ts`, `index.ts`. Exports: `pageWrap`, `surface`, `mutedText`, `sectionTitle`, `headerRow`, `btnSolid`, `btnGhost`, `field`, `chip`, `listRow`; components `Card`, `Button`, `MutedText`, `SectionTitle`, `PageHeader`. 3 tests.
- `packages/api-types` — generated API types. (typecheck only)

## A.4 Design System Inventory (current state)

Design tokens live in TWO places, which is a structural finding:
1. `packages/ui/src/tokens.ts` — TS style objects (`surface`, `btnSolid`, `btnGhost`, `chip`, `field`, `sectionTitle`, `headerRow`, `pageWrap`, `listRow`). Consumed by web pages.
2. `apps/web/app/globals.css` — CSS custom properties (`--bg`, `--fg`, `--muted`, `--accent`, `--card`, `--surface-elevated`, `--border`, `--danger`, `--on-accent`, `--warning`) + 3 palettes (dark / OLED / light) + 6 accent palettes (teal/violet/sunset/rose/ocean/emerald).

Component-level classes in `globals.css` use the `jm-*` namespace (jm-shell, jm-sidebar, jm-hero, jm-mcard, jm-liquid-glass, jm-magic-card, jm-rail-scroll, jm-quick-grid, jm-topnav, jm-more-menu, jm-skeleton, jm-live-dot, etc.).

Typography: Vazirmatn variable. Accent teal `#1db9a3` (6.8:1 on dark), `--on-accent #04211d`.

## A.5 PWA Architecture

Service worker cache groups (verified): `jm-shell`, `jm-media`, `jm-api-vN`, plus offline pin keys (`jm-pin`/`jm-unpin`/`jm-cached-at`). Manifest: standalone, portrait, theme `#1db9a3`, bg `#0b0d10`, icons 192/512 maskable.

## A.6 Dependency Map

`web` → core, ui, api-types (types), sourcer (parser)
`api` → core, api-types, prisma
`mobile` → core (PlayerEngine, i18n, formatters), expo-av, expo-secure-store
`desktop` → wraps `web` build
`ui` → no internal workspace deps (leaf)
`core` → leaf (pure)

---

# PART B — PHASE 1: PRODUCT UX/UI AUDIT

Method: live-rendered screenshots of the deployed web home (Playwright), direct reading of source for every audited area, and executed baseline commands. Mobile was inspected by source + an installed device build; a live on-device playback smoke test was performed earlier in this engagement.

## B.1 Web — Home / Discovery

| Finding | Severity | Files |
|---|---|---|
| Navigation duplicated across a sidebar AND the hero action row (Radio / Smart Mix / Shuffle appear in both) | P1 | `apps/web/app/home-view.tsx` |
| Hero title truncated aggressively at smaller widths (`nowrap` + ellipsis on the brand line) | P2 | `home-view.tsx` |
| Cover-less tracks render as bright accent blobs that compete with real artwork | P2 | `components/TrackCard.tsx` |
| Repeated identical album titles in "New albums" rail (real distinct releases sharing a title) | P3 | `components/DiscoverShelves.tsx` |
| Bottom ambient wash created a stray colour blob on the catalogue section (fixed during this engagement) | P2 (resolved) | `globals.css` |

## B.2 Web — Global Shell / Navigation

| Finding | Severity | Files |
|---|---|---|
| 15 primary nav entries in the top bar; wraps to two rows and crowds the header | P1 | `home-view.tsx`, `globals.css` |
| Theme picker + colour swatches sit in the nav column, adding header density | P2 | `home-view.tsx` |
| A missing `}` in `.jm-shell` briefly broke the sidebar into the header (fixed; added build-gate discipline) | P0 (resolved) | `globals.css` |

## B.3 Web — Player

| Finding | Severity | Files |
|---|---|---|
| Full player, queue, lyrics, TV mode, sleep timer, variants, download, pin-offline all present and functional | — | `player.tsx`, `home-view.tsx` |
| Transport + queue controls are dense in the expanded view; hierarchy could be clearer | P2 | `player.tsx` |
| MediaSession fully wired (play/pause/next/prev/seek + metadata + positionState) | strength | `player.tsx` |

## B.4 Web — Section-level

| Finding | Severity | Files |
|---|---|---|
| Error detail leaked to client on several public discovery routes and the waveform route (fixed during this engagement) | P1 (resolved) | `discover.ts`, `routes.ts` |
| `.catch(() => {})` swallow-line pattern across ingest/backfill scripts makes failures undiagnosable (2 hot spots fixed) | P2 | `apps/api/scripts/*`, `webhooks.ts`, `ytdlp-worker.ts` |
| `quarantine-unplayable` reported false success when the hide update failed (fixed) | P1 (resolved) | `scripts/quarantine-unplayable.ts` |
| `hashApiKey()` is unsalted SHA-256 — acceptable because keys are 192-bit random (documented, not a defect) | P3 (dismissed) | `auth.ts` |
| `$executeRaw` interpolations are Prisma-tagged (parameterised) — not injectable (dismissed) | P3 (dismissed) | `playlists-auto.ts`, `profiles.ts` |

## B.5 Mobile

| Finding | Severity | Files |
|---|---|---|
| `App.tsx` is 68KB — most app logic concentrated in one file, harder to maintain | P2 | `apps/mobile/App.tsx` |
| Live on-device playback smoke test passed (audio focus, media session, no crash) | strength | — |
| Full redesign not yet applied to mobile (web was prioritised) | P1 (roadmap) | Phase 6 |

## B.6 Accessibility

| Finding | Severity | Files |
|---|---|---|
| Strong baseline: 221 `aria-label`, 357 real `<button>`, 0 `onClick` on non-interactive elements, `prefers-reduced-motion` block, `:focus-visible` outline | strength | web app |
| Only 3 `tabIndex` uses — no roving-tabindex anti-patterns detected | strength | web app |

## B.7 Performance

| Finding | Severity |
|---|---|
| Home is fully client-driven (server sends a loading shell, then hydrates) — documented trade-off in `page.tsx` | P2 |
| Vazirmatn self-hosted (no Google Fonts request) | strength |
| SW caches media + API with versioned groups; invalidation must be evaluated on asset changes | P2 (watch) |

---

# PART C — PRIORITISED ROADMAP (for approval — NOT started)

| Phase | Scope | Priority |
|---|---|---|
| P2-a | Collapse web nav to a single clean row + move theme/language into a settings menu | P1 |
| P2-b | De-duplicate hero vs rail actions; clarify home information hierarchy | P1 |
| P2-c | Split `apps/mobile/App.tsx` into feature modules | P2 |
| P2-d | Apply the new visual language to inner routes (archive/album/artist/track/playlist) | P1 |
| P2-e | Admin panel alignment with the new design language (21 routes) | P2 |
| P2-f | Queue side-panel (right) as in BeMusic | P2 |
| P2-g | Karaoke + listening-room dedicated polish | P2 |
| P2-h | Mobile redesign (Phase 6) on the new design language | P1 |
| P2-i | PWA/SW cache re-validation after asset changes | P2 |
| P2-j | Documented accessibility pass (WCAG 2.2 AA) | P2 |

---

# PART D — RISKS & NOTES

- The 1765-line `apps/web/app/home-view.tsx` concentrates home logic + render; broad rewrites are high-risk. Prefer incremental, focused patches.
- A prior CSS edit broke `.jm-shell` (missing brace) and briefly mis-nested the sidebar into the header; root-caused, fixed, and now gated behind a build check before deploy.
- `operator secret store (outside the repo)` (server/domain/CDN reference) is empty; deploy targets were taken from the repo deploy files.
- Mobile (Phase 6) and full inner-route alignment (Phase 5 remainder) are NOT done in this pass.

---

## APPROVAL GATE

Per the directive, implementation stops here. **No source code was modified in producing this report.** Phase 2+ begins only after the project owner approves this audit and roadmap.
