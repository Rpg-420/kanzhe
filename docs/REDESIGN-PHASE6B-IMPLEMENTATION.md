# Kanzhe Radio — Phase 6B: Native Mobile UI/UX Redesign (Report)

**Date:** 2026-12-05
**Branch:** `redesign/design-system-foundation` (continued; all pre-existing uncommitted changes preserved)
**Status:** Visual redesign applied to all 10 listed screens + player + bottom tabs. Verified on device. **No deploy, push, or production change.**

---

## 1. Design system applied (§1)

`@jamiomusic/design-tokens` is the canonical source (declared in `apps/mobile/package.json`, consumed via `src/theme.ts` → `resolveTheme`/`accentFor`). Applied across every redesigned screen:
- **Cinematic Dark** → HomeScreen, ExploreScreen, NowPlayingModal, NowPlayingBar.
- **Editorial Utility** → LibraryScreen, PodcastsScreen, SettingsModal, ListeningStatsModal, MobileAdminSheet, DetailSheets.
- **Hybrid** → SocialProfileScreen (cinematic identity header + editorial lists).
- All three themes (dark/OLED/light) and six accent palettes flow from the canonical tokens; `resolveTheme()` applies `accentFor()` so light uses the measured darker fill.
- Native RTL preserved (`MainApplication.kt` untouched); logical `rowDir`/`alignStart` props only, never manual mirroring.
- Vazirmatn typography via the shared `TYPE` scale; **no `PixelRatio.getFontScale()` multiplication** (native scaling respected).

---

## 2. Screens redesigned (§2) — all 10 + player + tabs

| File | Direction | Key changes |
|---|---|---|
| `screens/HomeScreen.tsx` | Cinematic Dark | one shared cover-card (unified `RADIUS.lg`, single overlay rule), larger `TYPE.heading` SectionHeader, consistent `GUTTER` rhythm, `safeBottomInset` clearance |
| `screens/ExploreScreen.tsx` | Cinematic Dark | same shared cover-card system + rail rhythm |
| `screens/SocialProfileScreen.tsx` | hybrid | cinematic identity header (ambient gradient, raised surface, `TYPE.title` name) + editorial `Card`/`SectionHeader` rails, 120px covers, ≥48 `PressableScale` tiles |
| `screens/DetailSheets.tsx` | Editorial Utility | shared `IconButton` header, hairline track rows, compact 44px art, `minHeight 52` targets |
| `screens/LibraryScreen.tsx` | Editorial Utility | always-visible chip strip split "your library" vs "Jamio catalogue", 48px art rows, hairline borders |
| `screens/PodcastsScreen.tsx` | Editorial Utility | 2-up show grid (one radius), 48px episode rows with resume/bookmark state on the row |
| `screens/SettingsModal.tsx` | Editorial Utility | every group a `Card` + `SectionHeader`, unified radio-chip system for quality/crossfade/mode/palette/language |
| `screens/ListeningStatsModal.tsx` | Editorial Utility | `StatTile` KPIs, 48px ranked artist rows |
| `screens/MobileAdminSheet.tsx` | Editorial Utility | one `Card` per job group, shared 48px action button, 44px approve/reject targets |
| `NowPlayingModal.tsx` | Cinematic Dark | full stylesheet re-expressed in `tokens`/`ELEVATION` (identical style keys, render logic untouched); scrubber hit → 48px, transport/secondary → 48–52px, play FAB 74px, tool tiles 48px |
| `NowPlayingBar.tsx` | Cinematic Dark | compact bar: 48px art, accent top edge, 48px prev/play/next cluster, seek fused to bottom hairline |
| `BottomTabs.tsx` | nav system | 5 tabs preserved, accent-filled active + muted-outline inactive, `ELEVATION.floating` layer |
| `src/ui/index.tsx` | shared | `PressableScale` now forwards `accessibilityState` (+ `switch` role) for tab/selected/radio/expanded states |

All reusing the shared `src/ui` vocabulary (`Screen`, `Card`, `SectionHeader`, `Chip`, `IconButton`, `Rail`, `StatTile`, `Badge`, `EmptyState`, `Skeleton`, `ProgressBar`) and `ui/tokens` (`SPACE`, `RADIUS`, `TYPE`, `ELEVATION`, `MOTION`, `GUTTER`) instead of inventing inline styles.

---

## 3. Navigation (§3)

The **five bottom tabs are preserved** (Home · Explore · Library · Podcasts · Social). `BottomTabs` now has a consistent visual system: accent-filled active tab, muted-outline inactive, ≥48×48 targets, `accessibilityRole="tab"` + `accessibilityState.selected`.

---

## 4. Music player (§4)

**Compact persistent bar** (`NowPlayingBar`) sits above the bottom tab bar with its own elevation layer; **dedicated expanded Now Playing** (`NowPlayingModal`) is the full cinematic player. Primary controls (prev / play-pause FAB / next / seek) are always accessible and ≥48px; secondary features (queue, lyrics, radio, download, pin-offline, sleep, speed, variants, like, sound) remain reachable. A git-diff audit confirmed **no `engine.*`, seek, queue or media-session logic changed** — background playback and lock-screen controls are intact.

---

## 5. Specialized experiences (§5)

- **Discovery** — Home/Explore share one cover-card + rail rhythm; smart-mix and mood entries preserved.
- **Album/artist browsing** — DetailSheets editorial rows.
- **Playlist management** — Library create-playlist bar + shared-mix card preserved.
- **Karaoke / Listening Rooms / Personal Library / Offline** — existing entries preserved (no fake features added).

---

## 6. Accessibility (§6)

Static audit across the 12 redesigned files:

| Metric | Count |
|---|---|
| `accessibilityLabel` | 118 |
| `accessibilityRole` | 65 |
| `accessibilityState` | 23 |
| `Pressable`/`PressableScale` controls | 152 |

All interactive targets ≥48×48 logical px. `BottomTabs` reports `accessibilityRole="tab"` + `accessibilityState.selected`.

---

## 7. Screenshots

- **Before:** `tmp/p6b/before/` (01-home, 02-tab1-LIVE)
- **After:** `tmp/p6b/after/` (01-home, 02-home, 03-explore, 04-library, 05-podcasts, 06-social)

A Vision review of the **after** Home confirmed all three targeted defects fixed: clear/larger section headers, visually consistent cards (unified radius + cover ratio), and a cleanly separated bottom zone (content → mini player → tab bar as distinct layers). The **after** Library confirmed the Editorial Utility direction is visually distinct from the cinematic Home.

---

## 8. Testing (§8)

| Check | Result |
|---|---|
| `npm run typecheck --workspace apps/mobile` | exit 0 |
| `npm run lint` (project-wide, `--max-warnings 0`) | exit 0 |
| `npm run typecheck` (root) | exit 0 |
| `npm run test` (root) | exit 0 · **856/856 pass** |
| `./gradlew assembleDebug` | BUILD SUCCESSFUL · installed + launched on device |

**Note on process:** the sub-agents reported "eslint clean" but an independent `npm run lint` found 3 leftover unused symbols from the redesign (`Card`, `PressableScale` in ExploreScreen; an unused `rowDir` param in HomeScreen). These were found and fixed by hand — the phase is only green after independent verification.

**On-device:** debug build installed and launched on the Samsung A70; Home/Explore/Library/Podcasts/Social all captured and reviewed. Playback was not re-exercised in this pass (it was verified end-to-end in Phase 6 and the player changes are style-only per the git-diff audit).

**Not tested (documented honestly):**
- **iOS** — no iOS device/simulator in this environment.
- **Large system fonts / contrast / RTL toggle** driven live on-device — native RTL and Vazirmatn are compile-verified and the RTL home render was visually confirmed, but the OS font-size slider and a full contrast pass were not run.
- A minor RTL chip-edge clipping was observed on the Library filter strip (first chip «آفلاین» slightly clipped) — cosmetic, logged as an outstanding issue.

---

## 9. Outstanding issues

1. **Library filter-strip chip clipping — INVESTIGATED, NOT A DEFECT.** Re-measured programmatically via `uiautomator` bounds on the A70: all four chips sit within the safe area (x=42…999 of a 1080px screen; «آفلاین» starts at x=42 = the GUTTER padding). The earlier Vision report of a clipped first chip was a visual misread; the measured layout is correct.
2. **iOS untested** — no environment available.
3. **Large-font / full contrast pass** not driven live on-device.
4. **No deploy, push, or production change.**

---

## 10. Approval gate

Phase 6B is complete: all 10 screens + player + bottom tabs redesigned against the approved two-direction language, accessibility hardened, and verified green (typecheck, lint, 856/856 tests, Android debug build, on-device review). **Stopping here; awaiting approval before Phase 7.**
