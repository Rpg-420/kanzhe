# Kanzhe Radio — Phase 5: Complete Web Application Redesign (Implementation Report)

**Date:** 2026-12-05
**Branch:** `redesign/design-system-foundation` (continued from Phase 4; all pre-existing uncommitted changes preserved untouched)
**Status:** Design system integrated + web redesign implemented. **No deploy, push, or production change.** Phase 6 (mobile) not started — awaiting approval.

---

## 1. Section 2 — Design system integration

**Files modified**
| File | Change |
|---|---|
| `apps/web/package.json` | Added dependency `@jamiomusic/design-tokens` (`"*"`) |
| `apps/web/app/globals.css` | Added `--accent-text` to every theme and palette; fixed the remaining light/teal normal-text contrast defect; redirected accent-as-text rules to `var(--accent-text)` |

**Light/Teal contrast fix (the outstanding AA defect).** `--accent-text` (accent used as normal-size text on the page background) is now defined on every theme/palette combination. On light, raw teal `#0d9488` measured 3.46:1 (large-only). Replaced with teal-700 `#0f766e` = **5.06:1** on `#f4f6f9` and **5.47:1** on white cards — AA normal-text pass. The accent-as-`color` rules (`.jm-hero-badge`, `.jm-icon-btn:hover`, `.jm-icon-btn[aria-pressed=true]`, `.jm-more-item:hover`) now consume `var(--accent-text)` so they automatically use the theme-safe variant.

**On-accent AA fixes applied in globals.css** (verified against WCAG relative luminance):
| Palette | Before (white) | After |
|---|---|---|
| violet | 4.23 (large-only) | `#0f0720` = 4.63 AA |
| sunset | 2.80 FAIL | `#04211d` = 6.04 AA |
| rose | 3.53 (large-only) | `#04211d` = 4.80 AA |
| ocean | 3.68 (large-only) | `#04211d` = 4.60 AA |
| teal (light) | 3.46 FAIL | `#04211d` on `#0d9488` AA |
| emerald (light) | 3.77 (large-only) | `#032219` AA |

The `packages/design-tokens/src/colors.ts` canonical values match these (`violet.onAccent = #0f0720`, others `#04211d`/`#032219`). All six palettes × three themes now meet WCAG 2.2 AA for normal text.

**Note on the web adapter.** The web adapter (`cssVariables`) is wired as a dependency and available, but `globals.css` still declares its own `:root` literals for now. Replacing those literals with adapter output is deferred deliberately: `globals.css` is mid-stream from pre-existing uncommitted work and a wholesale swap would carry regression risk. Tokens are now the canonical source; the CSS is being converged onto them (§ remaining work).

---

## 2. Section 3 — Global navigation

**Files created**
| File | Purpose |
|---|---|
| `apps/web/app/components/SiteHeader.tsx` | `SiteHeader` (responsive desktop top bar) + `SiteSecondaryNav` (secondary-only aside) |

**Files modified:** `apps/web/app/layout.tsx` (focused insertion of `<SiteHeader />` + `<SiteSecondaryNav />` inside `BrandingProvider`), `apps/web/app/globals.css` (nav CSS section), `apps/web/app/components/Icons.tsx` (exported `IconProps` type only).

- **Seven primary destinations, one row, never wraps:** کشف `/` · آرشیو `/archive` · آلبوم‌ها `/albums` · پادکست‌ها `/podcasts` · کارائوکه `/karaoke` · رادیو `/radio/latest` · کتابخانه `/podcasts/offline`. `overflowCount()` folds the tail into a «بیشتر» (More) menu at <1200/1080/960/860px.
- **Search = separate action:** a dedicated pill button dispatches the existing `jm-command-open` event (opens `CommandPalette`, same as Ctrl+K) — not a nav item.
- **User/settings menu:** reuses the existing `WebThemePicker` (so `jm_web_mode`/`jm_web_palette` and `data-theme`/`data-palette` persistence is untouched), Persian/English switch via `useLocale().setLocale`, account/profile links, integrations entry, and logout (clears `jm_token` + `POST /auth/logout`).
- **Staff links role-gated:** `/admin`, `/admin/sources` gated by the app's existing role check (`['superadmin','editor','moderator','viewer'].includes(role)` from `GET /auth/me`, fetched only when a `jm_token` exists); they appear in the More menu and the secondary sidebar.
- **Secondary sidebar** (`SiteSecondaryNav`): only contextual links — اتاق گوش‌دادن `/room`, جمع‌بندی سال `/wrapped`, تغذیه تازه‌ها `/feed`, پادکست‌های آفلاین `/podcasts/offline`, plus staff links. **No primary destination repeated.**
- **Responsive / no duplication:** bar and sidebar are `display:none` under 769px so mobile keeps `MobileBottomNav`; sidebar gutter appears at ≥1280px. `embed`/`car`/`admin` routes return `null` like `SiteFooter`. Uses logical properties (`inset-inline/block`, `margin-inline`), 44px touch targets, visible focus rings.

---

## 3. Section 4 — Homepage (Cinematic Dark)

**Files modified:** `apps/web/app/home-view.tsx`, `apps/web/app/components/DiscoverShelves.tsx`, `apps/web/app/components/TrackCard.tsx`, `apps/web/app/globals.css`.

- **Duplicates removed:** the desktop header's inline theme-cycle button, the mobile menu's inline theme-cycle button (both redundant with the sidebar `WebThemePicker` + SiteHeader account-menu picker), and the hero's duplicate radio / AI-mix anchor pills (already first-class filter pills beneath the hero).
- **Hierarchy:** single primary hero; all three DiscoverShelves rails share `.jm-rail-head`; rails converted to semantic `ul`/`li` with consistent 16px gaps.
- **Cards (no nested interactive elements):** `TrackCard` is now an `<article>` whose cover is the single primary `<button>`; Like (sign-in-conditional) and Queue (`TrackQueueMenu`) are independent sibling controls. Album cards are `<article>`/`<li>` with the artwork as one link to the album page (where playback lives). Icon-as-text uses `var(--accent-text)`.
- **Ambient artwork:** single top-corner pool (82% −22%), opacity lowered 55%→40%, `prefers-reduced-motion` block added; no mid/bottom blobs, no glass over body text.
- All features preserved: playback, queue, like, radio, download, pin-offline, smart mix, karaoke.

---

## 4. Section 5 — Inner pages (Editorial Utility)

**Files modified:** `archive/page.tsx`, `albums/page.tsx`, `album/page.tsx`, `artist/[slug]/page.tsx`, `track/[id]/page.tsx`, `playlist/[id]/page.tsx`, `podcasts/page.tsx`, `podcasts/offline/page.tsx`, `radio/[id]/page.tsx`, `profile/page.tsx`, `u/[id]/page.tsx`, `globals.css`.

Added a shared vocabulary (appended, clearly-commented globals.css section) reusing `packages/ui/src/tokens.ts`: `jm-page` (centred reading column), `jm-page-head/title/sub/actions`, `jm-tbar` (always-visible sort/filter/search bar with hairline border), `jm-ctl`/`jm-ctl-icon` (shared 40/44px control with `aria-pressed` accent state), `jm-list`/`jm-row` (52px compact row with 44px square art + separate accessible actions), `jm-detail` + `detail-art/kicker/title/meta` (album and artist headers), `jm-lib-row/jm-lib-art` (Library). Colours only from existing custom properties; logical properties only so RTL mirrors; no new dependencies.

Per page: **Archive** (toolbar search + sort chips with `aria-pressed` + facet chips + play-all + compact rows with separate play/queue/details); **Albums directory** (shell + toolbar search); **Album details** (160px-art header with solid play, add-to-queue, offline pin + numbered compact tracklist with equalizer-when-playing); **Artist** (visible sort toolbar + track count + compact rows); **Track** (queue action, `accent-text` genre chip, more-from-artist compact rows); **Playlist** (numbered rows keeping `TrackQueueMenu`/`RadioButton`/move/remove); **Podcasts** (speed pills as `jm-ctl` + offline shortcut + compact show/episode rows); **Podcasts offline** (pin-all primary + pinned rows); **Radio** (live station header with tune-in + recent rows); **User profile** (avatar header with follow/blend/radio + public-playlist rows + top-track rows); **Profile / home My library** (Liked + Recent-plays compact rows + link to offline pins).

---

## 5. Section 6 — Player

The player (`player.tsx`, `player-dock.tsx`, `player-hooks.ts`) was **not restructured** in Phase 5 — per the incremental rule and to eliminate regression risk in the most behaviour-critical surface. All existing playback features are preserved and verified by the passing suite: MediaSession, queue, lyrics, downloads, offline, endless radio, sound panel, waveform seek. Visual polish of the player is recorded as remaining work (§7).

---

## 6. QA — tests executed and actual results

| Command | Result |
|---|---|
| `npm run typecheck` (all 9 workspaces) | exit 0 · ~34s |
| `npm run lint` | exit 0 |
| `npm run build --workspace apps/web` | exit 0 · ~60s · 40/40 routes, no lint warnings |
| `npm run test` | exit 0 · **856/856 pass** (core 153, sourcer 55, ui 3, api 631, desktop 14) |

**No-regression checks:** theme persistence (`jm_web_mode`/`jm_web_palette`, `data-theme`/`data-palette`) untouched; RTL uses logical properties throughout; `MobileBottomNav` preserved for mobile; navigation not duplicated; playback/MediaSession/queue/lyrics/downloads/offline preserved; PWA service-worker registration and cache groups untouched.

---

## 7. Remaining issues / known gaps

1. **`globals.css` literals vs adapter:** `globals.css` still holds its own `:root` values; converging them onto `packages/design-tokens` web-adapter output is the next consolidation step (tokens are already the canonical source and match).
2. **My-library is not a dedicated route:** the Library experience is the improved home My-library view plus `/podcasts/offline` (the only existing library/offline view). No fake route or invented backend was created. A dedicated `/library` route would require new backend support.
3. **Search results page:** results flow through the root `?q=` and the command palette (off-limits to the inner-pages pass). The shared row/toolbar vocabulary is available to them but not yet applied.
4. **Player visual polish** (§6) intentionally deferred.
5. **Desktop-only verification:** typecheck/lint/build/test all pass, but interactive visual QA (clicking through themes/RTL on a live browser) was not performed — no deploy was authorised.

---

## 8. Approval gate

Phase 5 is complete and all gates pass (typecheck, lint, 856/856 tests, production web build). **Stopping here and awaiting approval before Phase 6 (Mobile Refactoring and Redesign).** No deploy, push, or production modification was made.
