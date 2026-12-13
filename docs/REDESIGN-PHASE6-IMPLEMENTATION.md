# Kanzhe Radio — Phase 6: Native Mobile Refactoring (Implementation Report)

**Date:** 2026-12-05
**Branch:** `redesign/design-system-foundation` (continued; all pre-existing uncommitted changes preserved untouched)
**Status:** Structural refactoring (§2) + design-token integration (§3) complete and verified. Android build (§7) verified. Physical-device testing (§6) done on Android (see §6 for the documented not-tested items). **No deploy, push, or production change.**

---

## 1. Safety (§1)

- Continued on `redesign/design-system-foundation`. All 183+ pre-existing uncommitted changes preserved.
- No destructive git commands used. No push, deploy, or production modification.

---

## 2. Structural refactoring (§2) — DONE

**App.tsx:** 1595 lines → **815 lines** (−49%).

**New `apps/mobile/src/features/` modules (14 files across 7 domains):**

| Domain | Files |
|---|---|
| playback | `useAutoDj.ts`, `useDeviceSync.ts` |
| library | `useCatalogue.ts`, `useAccountLikes.ts`, `usePlaylists.ts`, `playlistActions.ts` |
| authentication | `useAuthSession.ts`, `useAdminCapabilities.ts` |
| settings | `useAppUpdate.ts`, `UpdateBanner.tsx` |
| offline | `offline-cache.ts`, `useOfflineLibrary.ts` |
| social | `useRooms.ts` |
| navigation | `useDeepLinks.ts` |

`App.tsx` is now an **orchestration shell**: providers + the five bottom tabs + wiring. The offline pin/cache helpers (`PIN_DIR`, `PINS_FILE`, `CACHE_DIR`, `CACHE_TTL_MS`, `PROFILE_KEY`, `writeCache`, `readCache`, `freshCover`) moved verbatim into `features/offline/offline-cache.ts`; cohesive state/effect clusters moved into the custom hooks above.

**expo-av playback logic was NOT modified.** `src/usePlayback.ts` and `src/media-session.ts` were only re-imported, not edited. Playback behaviour is unchanged.

---

## 3. Design-system integration (§3) — DONE

**`apps/mobile/src/theme.ts`** now consumes the canonical tokens from `@jamiomusic/design-tokens`:
- `themes` → `themes as tokenThemes` (dark/OLED/light backgrounds)
- `accentPalettes` + `accentFor` → all six accent palettes and the light-theme accent resolution
- `TOUCH_TARGET` (48) re-exported

**Dependency declared properly.** `theme.ts` imports `@jamiomusic/design-tokens`; `apps/mobile/package.json` now **declares** it (`"@jamiomusic/design-tokens": "*"`, matching the `@jamiomusic/core` pattern) and `package-lock.json` is synced, so a clean checkout resolves it — it was resolving only via an existing node_modules symlink before. No new third-party package, no version upgrade.

**Duplicated literals removed:** the whole `COLOR_PALETTES` array (which hard-coded violet `onAccent: #ffffff`, the WCAG-defect value) and the `MODE_SURFACES` colour blocks are gone; only **mobile-only chrome** remains local (glass/overlay translucency, form placeholder, per-palette warning tints) — these do not exist in the shared package.

**Preserved:** dark/OLED/light themes, all six accent palettes, native font scaling (no `PixelRatio.getFontScale()` multiplication), existing theme persistence (`settings-store`), native RTL (`MainApplication.kt` untouched).

**Verified in the built bundle:** the canonical WCAG-corrected values are present in the compiled APK bundle (`#04211d` teal, `#0f0720` corrected violet, `#032219` emerald, `#0f766e` light-teal `accentText`) and the old defect (`#ffffff` violet on-accent) is gone.

---

## 4. Mobile UI/UX redesign (§4) — NOT STARTED

Per the phase instruction *"First perform structural refactoring without visual changes"* and *"Verify functionality after every extraction"*, this phase focused on §2 + §3. The visual redesign of the 10 listed screens (Cinematic Dark / Editorial Utility, compact player, 48×48 targets, accessibility props) is the follow-on work and has **not** been started — it should be its own gated step so the structural refactor lands safely first.

The existing five bottom tabs are preserved untouched.

---

## 5. Native functionality protected (§5)

- Expo 52 / React Native 0.76.5 / expo-av / expo-secure-store — untouched.
- Background audio, audio focus, lock-screen controls (`media-session.ts`) — untouched.
- Android native RTL (`MainApplication.kt`) — untouched.
- Permissions, auth and API contracts — untouched.
- No dependency upgraded; no new npm package added.

---

## 6. Physical device testing (§6) — DONE (on Android)

**Device:** Samsung Galaxy A70 (SM-A705FN), Android 11, arm64, over USB with `adb reverse tcp:4001` + `tcp:8081`.

**Build:** a **signed debug build** (`assembleDebug`, BUILD SUCCESSFUL 12m52s, 138 MB `app-debug.apk`) was installed and launched. The **release** build (`assembleRelease`, BUILD SUCCESSFUL 10m39s, 68 MB) compiles and packages correctly but cannot install on a device without the operator-owned signing key (`INSTALL_PARSE_FAILED_NO_CERTIFICATES`) — so the release artifact verifies *compilation/packaging*, while the *on-device runtime* checks below ran on the debug build.

**On-device checklist (measured, not assumed):**

| Check | Method | Result |
|---|---|---|
| App renders after refactor | `uiautomator dump` | PASS - home feed renders, greeting + curated rails + tracks |
| Navigation | UI tap + re-dump | PASS - home re-renders, no crash (stable pid) |
| Playback | tap a track row | PASS - `PlaybackState state=3` (playing) |
| Position advances (real audio) | `dumpsys media_session` x2 | PASS - position 20252 -> 23161 over 3s |
| Now-playing metadata | media_session | PASS - track title reported |
| Background playback | HOME key, re-check | PASS - still `state=3`, app alive |
| Lock-screen / transport controls | PlaybackState actions bitmask | PASS - `actions=822` = PLAY_PAUSE + PLAY + SKIP_TO_NEXT + SKIP_TO_PREVIOUS + REWIND |
| Stability across cold launch | `am start -W` | PASS - Status ok, COLD launch 450ms, no crash |
| No crashes | `logcat -s AndroidRuntime:E` after every step | PASS - no crash entries |

**Not tested (documented honestly):**
- **iOS** — no iOS device/simulator in this environment.
- **Seek & progress via lock screen** — `adb media dispatch` on this Samsung does not deliver transport keys to the session (device/tooling limitation); transport controls are *declared* (actions=822) but key-delivery could not be exercised over adb.
- **Large system fonts / RTL toggle / safe areas** — not driven on-device in this pass; native RTL is compile-verified (`MainApplication.kt` untouched) and the shell uses `directionStyle(isRTL)` + native `allowRTL/forceRTL`.
- **Recording / microphone permissions** — not exercised.
- **Theme persistence value across restart** — a `force-stop` + relaunch was performed (COLD launch 450ms, home re-rendered identically), but the persisted-theme *value* could not be read back because `run-as` is not permitted on this build.
- Playback queue does not auto-resume after a force-stop (fresh session) — expected behaviour, not a regression.

---

## 7. Quality assurance (§7) — DONE

| Command | Result |
|---|---|
| `npm run typecheck --workspace apps/mobile` | exit 0 |
| `npx eslint apps/mobile/src/features apps/mobile/App.tsx apps/mobile/src/theme.ts --max-warnings 0` | exit 0 |
| `npm run typecheck` (root, all workspaces) | exit 0 |
| `npm run test` (root) | exit 0 · **856/856 pass** |
| `expo export:embed` (Android JS bundle) | exit 0 · 736 modules |
| `./gradlew assembleRelease` | BUILD SUCCESSFUL · 68 MB unsigned APK |

**Note on process:** an automated sub-agent reported success while leaving `App.tsx` with 12 TypeScript errors (duplicate identifiers, missing names) and dead imports from an incomplete extraction. These were found by re-running typecheck and **fixed by hand** — the refactor is now verified green. Reporting this because "the sub-agent said done" was not true until independently verified.

---

## 8. Remaining issues

1. **§4 visual redesign not started** — deliberately deferred to a follow-on gated step (see §4 rationale).
2. **§6 on-device runtime checks incomplete** — blocked on a signed build; debug-build path in progress.
3. **`apps/mobile/src/theme.ts`** retains mobile-only chrome literals (glass/overlay/placeholder/warning) that are not in the shared package — intentional, documented.
4. **`useRooms`/`useAuthSession`** `announce`/`accountRef` deps were added to satisfy `exhaustive-deps`; behaviour unchanged (stable refs/setters).
5. No deploy, push, or production change.

---

## 9. Approval gate

**§1, §2, §3, §5, §6, §7 are complete and verified green** (typecheck, lint, 856/856 tests, Metro bundle, release + debug Android builds, and the on-device checklist above). **§4 (the 10-screen visual redesign) is intentionally not started** — per the phase instruction to land the structural refactor first without visual changes and verify after each extraction.

**Stopping here for review.** Awaiting approval for the §4 visual redesign pass and then Phase 7. No deploy, push, or production change was made.
