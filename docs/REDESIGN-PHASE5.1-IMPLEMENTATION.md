# Kanzhe Radio — Phase 5.1: Web Redesign Completion & Visual QA (Report)

**Date:** 2026-12-05
**Branch:** `redesign/design-system-foundation` (continued; all pre-existing uncommitted changes preserved untouched)
**Status:** Phase 5 remaining tasks completed + visual QA performed. **No deploy, push, or production change.** Phase 6 not started — awaiting approval.

---

## 1. Design-token web adapter connected to the CSS architecture (task 1)

**Files changed:** `apps/web/app/globals.css`, `packages/design-tokens/src/colors.ts`, `packages/design-tokens/src/web-adapter.ts`, `scripts/tokens-check.mjs` (new), `package.json`.

- All 13 colour tokens in `globals.css :root` were **diffed programmatically** against the canonical `packages/design-tokens/src/colors.ts` — they matched exactly, so they are now documented as a **materialised copy** of the canonical source (via `cssVariables`), not an independent source.
- **Two genuinely divergent groups were single-sourced:**
  1. **Light-theme teal** — `colors.ts accentText.light` was `#0d9488`, which fails AA as text (3.46:1). The AA-passing `globals.css` value `#0f766e` (5.06:1) was made canonical; new `lightAccent` / `lightAccentSoft` fields now drive light `--accent` (`#0d9488` fill, 3.74:1, large-icon) and `--accent-soft`.
  2. **Light emerald** accent/soft now come from the same `accentFor()` resolver used by `cssVariables`.
- **New guard `npm run tokens:check`** (`scripts/tokens-check.mjs`) re-derives the canonical `:root` and all 6 palettes × dark/light from `colors.ts` and **fails the build on drift** — verified it both passes (exit 0) and catches an injected wrong value (exit 1).
- Preserved: every non-token declaration (`color-scheme`, `--shadow-card`, `--shadow-float`, `--qr-bg`), all 3 themes, all 6 palettes, all 14 required vars per theme, and light `--accent-text = #0f766e`. WCAG AA recomputed for every changed pair — no regression.

---

## 2. Library navigation fixed (task 2)

**Files changed:** `apps/web/app/components/SiteHeader.tsx`, `apps/web/app/profile/page.tsx`.

- Inspected the **real existing** surfaces: playlists, likes, listening history/recent (profile My-library view), offline pins (`jm_pins` service-worker flow). **No backend was invented** and no fake `/library` route created.
- The primary nav item **کتابخانه** now points at `/profile` (the signed-in personal collection — likes, recent plays, playlists, offline pins, follows) instead of `/podcasts/offline`.
- The duplicate secondary entry was **re-labelled دانلودهای آفلاین** (with `IconPin`) so the two entries no longer both read as "Library" and no route hosts two nav entries.
- Offline pins are now reachable from **inside** Library: `profile/page.tsx` gained a pinned-offline card (`jm-list`/`jm-row` rows reading the existing `jm_pins` key, unpin via the existing `jm-unpin` message) plus a `jm-tbar` "کتابخانه من" section map.

---

## 3. Duplicated token / navigation consolidation (additional, found in visual QA)

**Visual QA surfaced a real §3 violation:** the legacy home-page sidebar (`home-view.tsx`) still rendered a full **primary** nav block (خانه / رادیو / آرشیو / آلبوم‌ها / پادکست‌ها / کارائوکه + More), duplicating the new top bar — the "no duplicated navigation" rule.

- **Removed** that duplicated primary `<nav>` block from the home sidebar (`~2.3 KB`), keeping the brand header, now-playing widget and theme picker.
- **Cleaned up** the now-dead code: 9 unused icon imports, `canManage`, and `pathname`/`usePathname` (verified each against remaining usages).
- Result: the **top bar is the single owner of the 7 primary destinations**; the sidebar holds only brand/theme/now-playing (secondary).

---

## 4. Search results — Editorial Utility (task 3)

**File changed:** `apps/web/app/command-palette.tsx`.

Results now use the shared Editorial Utility row vocabulary via new `jm-cmd-*` classes (`jm-cmd-group`, `jm-cmd-head`, `jm-cmd-row` with 44px+ hit area and `aria-selected`/`focus-visible`, `jm-cmd-glyph` tile, `jm-cmd-title` + `jm-cmd-sub`, `jm-cmd-hint` in tabular numerals). Query issuing/resolution untouched — same `/tracks` lookup, debounce, Ctrl/Cmd+K toggle, `jm-command-open` event, keyboard nav and `aria-activedescendant` preserved.

---

## 5. Music player visual hierarchy (task 4)

**Files changed:** `apps/web/app/player-dock.tsx`, `apps/web/app/globals.css`.

- Dock restructured into `.jm-dock-main` (cover/title/transport, then seek) with `.jm-dock-top/title/sub` wrappers; transport split into `.jm-dock-primary` (prev, play/pause FAB, next, stop) and a new inline-end `.jm-dock-secondary` cluster (queue, collapse, radio, endless radio) separated by a `border-inline-start` rule so utilities read as secondary.
- Responsive: ≤900px the secondary cluster wraps to its own full-width row under the seek bar; ≤640px cover drops to 40px and secondary buttons grow to 40px.
- **All playback logic untouched** — MediaSession, queue, lyrics, downloads, offline pins, endless radio, sound panel, waveform seek, speed, variants, sleep, karaoke, mini/maximize. `player.tsx` (the expanded full-screen player) was deliberately not modified (outside the dock scope, avoids regression in the most behaviour-critical file).

---

## 6. Visual QA performed (tasks 5 & 6)

Method: **Playwright** (Chromium) for desktop breakpoints + device emulation, and a **physical Samsung Galaxy A70 (SM‑A705FN, Android 11, 1080×2400)** over USB with `adb reverse` for real mobile-web rendering. Local stack: API on 4001, production web build on 3100, live Postgres.

### Desktop (Playwright, 1440px) — 3 themes × 7 pages
All pages returned **200**; no horizontal overflow; `MobileBottomNav` correctly **hidden** and desktop top nav visible. Themes dark/OLED/light all rendered. One failing sub-resource on `/archive` was an **external Audius cover image (502)** — an upstream content-node outage, not a code fault; it does not affect layout.

### Mobile web (physical device + Playwright device emulation)
| Check | Result |
|---|---|
| Bottom nav (5 tabs) present | ✅ all pages, all 3 themes |
| Desktop top nav suppressed on mobile | ✅ (769px breakpoint works) |
| Horizontal overflow (`scrollWidth − clientWidth`) | **0px** on every page/theme |
| Layout intact (hero, cards, RTL) | ✅ |

The vision pass flagged "left-edge clipping" on the home hero; **programmatic measurement disproved it** — `scrollWidth == clientWidth` (320 == 320) and the hero box is `left:12 right:308`, fully inside the viewport. The apparent clipping is the **intentional peek** of horizontally-scrolling card rails (`.jm-mcard` inside scroll containers) and the oversized blurred ambient background (`jm-hero-blur-bg`), both by design.

### Responsive breakpoints
Verified 1440 / 1280 / 980 / 900 / 769 / 560 / 360 — **zero horizontal overflow at every width**. The 769–980px band correctly transitions: desktop nav visible ≥769px, mobile bottom nav below it.

### Note on the QA environment
Mid-run the web pages briefly returned 500 / a stale chunk (400 + `text/html`) because the production server was serving a `.next` directory being rebuilt concurrently. After a **clean rebuild and server restart**, all referenced chunks resolve (18/18 present on disk) and pages render correctly. This was environmental, not a code defect.

---

## 7. Verification — tests executed and actual results

| Command | Result |
|---|---|
| `npm run typecheck` (all workspaces) | exit 0 |
| `npm run lint` | exit 0 (after excluding my temporary QA scratch scripts) |
| `npm run test` | exit 0 · **856/856 pass** (core 153, sourcer 55, ui 3, api 631, desktop 14) |
| `npm run build --workspace apps/web` | exit 0 · 40/40 routes |
| `npm run tokens:check` (new guard) | exit 0; verified it fails (exit 1) on an injected wrong value |

**No-regression checks:** theme persistence (`jm_web_mode`/`jm_web_palette`, `data-theme`/`data-palette`) untouched; RTL logical properties throughout; `MobileBottomNav` intact; top bar sole owner of primary nav (duplicate removed); playback/MediaSession/queue/lyrics/downloads/offline preserved; PWA service-worker/cache groups untouched. Temporary QA scripts were kept **outside** the repo (Hermes scratch dir), never committed.

---

## 8. Remaining issues / known gaps

1. **Expanded full-screen player** visual pass not applied — `player.tsx` is a 2000-line behaviour-critical file; only the dock (`player-dock.tsx`) was restyled. The dock's inline styles still override some shared classes.
2. **Dock secondary buttons** sit at 40px in the ≤640px band (below the 44px ideal) — raised from 36px, not to the full 44px to keep the compact mobile bar height.
3. **`apps/mobile/src/theme.ts`** is an independent literal copy of the tokens used by React Native; it does not consume the web adapter and was left untouched (outside this phase's web scope — belongs to Phase 6).
4. **Search results surface** = the command palette + root `?q=`; both now use the shared vocabulary, but the dedicated `/archive?search=` results page was not separately restyled.
5. **My-library remains** the home My-library view + `/profile` + `/podcasts/offline`; no dedicated `/library` route exists (would need new backend support — not invented).
6. **Visual QA was rendered-but-not-deployed**: all checks ran against a local production build; nothing was pushed or deployed.

---

## 9. Approval gate

Phase 5.1 is complete and all gates pass (typecheck, lint, 856/856 tests, production web build, tokens:check) and visual QA was performed on desktop and a physical Android device. **Stopping here and awaiting approval before Phase 6 (Mobile Refactoring and Redesign).** No deploy, push, or production modification was made.
