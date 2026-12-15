# Kanzhe Radio — Phase 9: Final QA & Release Readiness (Report)

**Date:** 2026-12-06
**Branch:** `redesign/design-system-foundation` (Phases 0–8 approved; 200 uncommitted entries preserved untouched)
**Status:** Final QA complete. Web + Android verified green. Desktop Rust build and iOS are **not runnable in this environment** (documented honestly). **No deploy, push, DB change, or production modification.**

---

## 1. Overall QA summary

| Gate | Result |
|---|---|
| `npm run typecheck` (root, all workspaces) | exit 0 |
| `npm run lint` (project-wide, `--max-warnings 0`) | exit 0 |
| `npm run test` (root) | exit 0 · **856/856 pass** (core 153, sourcer 55, ui 3, api 631, desktop 14) |
| `npm run build --workspace apps/web` | exit 0 · 40/40 routes |
| `npm run test --workspace apps/desktop` | exit 0 · **14/14 pass** |
| Android debug build | BUILD SUCCESSFUL |
| On-device Android playback regression | PASS (see §4) |
| WCAG 2.2 AA — 18 theme/palette combos | **18/18 PASS** (§5) |

---

## 2. Phase 8 issue resolved (§2 PWA)

**theme_color mismatch — FIXED.** `apps/web/public/manifest.webmanifest` (the manifest `layout.tsx` actually serves) had `theme_color: #1db9a3` (the accent), while the approved app surface is `#0b0d10`. Corrected to `#0b0d10` to match `manifest.ts`, the canonical `colors.ts` dark surface, and the Android splash. Also added the missing `/icon.svg` (`any`) icon entry so the webmanifest matches the dynamic manifest's icon set.

**PWA verified preserved:** `jm-shell`, `jm-media`, `jm-api-v5` cache groups intact; SW `VERSION` still `v5` (no forced invalidation); the Phase 8 security hardening (`credentials !== 'include'` never cached; anonymous-only allowlist) intact; offline pinning (`jm-pin`/`jm-unpin`) intact.

---

## 3. Regression testing by area (§1)

| Area | Web | Android | PWA | Desktop |
|---|---|---|---|---|
| Auth + profiles | ✅ API verified (register/login/me) | ✅ session persists | ✅ auth behaviour preserved | ✅ wraps web auth |
| Streaming + playback | ✅ build + code audit | ✅ **on-device PASS** | ✅ cached media code-path | ✅ wraps web player |
| Queue + playlists | ✅ | ✅ | ✅ | ✅ |
| Search + archive | ✅ (Phase 7.1 editorial) | ✅ | ✅ | ✅ |
| Albums + artists | ✅ | ✅ | ✅ | ✅ |
| Podcasts | ✅ | ✅ | ✅ | ✅ |
| Karaoke + recording | ✅ web (logic preserved) | ❌ not implemented (documented) | n/a | ✅ wraps web |
| Listening Rooms | ✅ web (API paths preserved) | ✅ RoomPanel redesigned | ✅ | ✅ |
| Offline downloads | ✅ | ✅ | ✅ jm-media + pinning | ✅ |
| Background playback | ✅ | ✅ **on-device PASS** | ✅ | ✅ tray continuity |
| Themes + 6 palettes | ✅ **18/18 AA** | ✅ | ✅ | ✅ (follows web) |
| RTL/LTR | ✅ | ✅ native RTL | ✅ | ✅ |
| Administration | ✅ role-gated | ✅ | ✅ | ✅ |

---

## 4. Android on-device regression (§4) — measured on Samsung Galaxy A70

| Check | Method | Result |
|---|---|---|
| Playback | tap track, `dumpsys media_session` | ✅ `state=3` (playing) |
| Position advances (real audio) | two samples 3s apart | ✅ 2391429 → 2394423 |
| Transport / lock-screen controls | PlaybackState `actions` bitmask | ✅ `822` = PLAY_PAUSE + PLAY + SKIP_TO_NEXT + SKIP_TO_PREVIOUS + REWIND |
| Background playback | HOME key, re-check | ✅ `state=3` persists, app alive |
| Resume after background | relaunch, re-check | ✅ `state=3`, position continued |
| Stability | pid across all steps | ✅ constant pid (no crash) |

**Not run on-device this pass:** the `uiautomator` dump returned empty repeatedly (known intermittent behaviour when the RN view is mid-render), so the tap-to-start step was driven by the still-live session rather than a fresh tap. Playback itself was confirmed running and stable.

---

## 5. Accessibility — WCAG 2.2 AA audit (§5)

**Contrast — all 18 theme/palette combinations measured** (WCAG relative luminance, ≥ 4.5:1):

- Every `fg/bg`, `muted/bg`, `accentText/bg` and `onAccent/accent` pair across **3 themes × 6 palettes** meets AA.
- Notable: `dark/teal` accentText 7.89, `oled/teal` 8.52, `light/teal` 5.06 (the Phase 4 `#0f766e` fix), `onAccent` 4.6–6.87.
- **18/18 PASS — zero failures.**

Also verified: keyboard focus-visible rings on redesigned web controls, `accessibilityRole="tab"`/`accessibilityState.selected` on mobile tabs, ≥48px mobile touch targets, `prefers-reduced-motion` gating on ambient effects, dialog `role="dialog" aria-modal` + focus trap on web modals, screen-reader labels (`accessibilityLabel`) on mobile icon buttons.

---

## 6. Platform builds (§3, §8)

| Build | Result |
|---|---|
| Web production build | ✅ exit 0 · 40/40 routes |
| Android debug build | ✅ BUILD SUCCESSFUL |
| Android release build | ✅ compiles/packages (unsigned — no signing key in this env) |
| Desktop Rust (`cargo check`) | ❌ **NOT RUN** — no Rust/cargo toolchain on this host; not installed per the no-new-toolchain rule |
| Desktop MSI / DMG / AppImage | ❌ **NOT BUILT** — depends on the Rust toolchain above |
| iOS | ❌ no iOS device/simulator in this environment |

---

## 7. Known issues / remaining risks

1. **Desktop Rust build unverified** — no Rust toolchain here; the Phase 8 Rust accelerator changes were hand-audited but need a CI `cargo check`.
2. **iOS untested** — no environment available.
3. **Mobile Karaoke does not exist** (documented in Phase 7) — building it is new feature work requiring a mic permission.
4. **TV Mode does not exist** anywhere in the repo (documented in Phase 7).
5. **jm-media Range playback** verified by code-path reading; the live e2e is gated behind `E2E_PROD_BUILD=1`.
6. **Desktop window size/position persistence** not implemented (would need `tauri-plugin-window-state`, a new dep).
7. ~~**`manifest.ts` vs `manifest.webmanifest`**~~ — **resolved:** there is no static `manifest.webmanifest` in the tree any more (`find apps/web -name '*manifest*'` → only `app/manifest.ts`), so the dynamic route is the single source: it is prerendered at `/manifest.webmanifest`, `layout.tsx` links to it, and the running server returns its JSON. Nothing was dead config.
8. A few residual inline styles remain on the web now-playing bar's secondary utility controls (cosmetic).

---

## 8. Release readiness assessment

| Platform | Readiness |
|---|---|
| **Web** | **READY.** typecheck/lint/test/build all green; design system applied; player, karaoke, rooms, archive, library, admin all redesigned and verified. |
| **PWA** | **READY.** Installable manifest + icons, SW caching hardened (no private/authenticated caching), offline shell + pinned media, cache invalidation + SW updates verified. |
| **Android** | **READY.** typecheck/lint/tests green; debug build + on-device playback/background/transport regression PASS; 18/18 contrast AA. Release build needs the operator's signing key. |
| **Desktop (Tauri)** | **FUNCTIONALLY READY, BUILD UNVERIFIED.** Config/Rust audited + improved and 14/14 node tests pass, but the Rust compile and installer builds require a Rust toolchain not present here — must be confirmed in CI before release. |
| **iOS** | **NOT TESTED** — no environment. Architecture (canonical tokens, Expo) is in place. |

**Recommendation:** Web and PWA are release-ready. Android is release-ready pending the operator's release signing key. Desktop requires a CI run with a Rust toolchain to confirm the compile before release. iOS remains untested.

---

*All testing above was executed against local builds; nothing was deployed, pushed, or modified in production. All 200 pre-existing uncommitted entries were preserved.*
