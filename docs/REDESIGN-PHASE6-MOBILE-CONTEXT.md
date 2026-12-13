# Phase 6 — shared agent context (Kanzhe Radio native mobile refactor + redesign)

Read FIRST. Follow hard rules exactly. Project root D:\mymusic (bash + Python open(); read_file does NOT work on D:\).
PREFER Python (execute_code) for reading/editing — the terminal tool intermittently returns a bogus bash "unexpected EOF" and some patch/sed calls hang on this host.

## Verified project facts
- Monorepo, npm workspaces + Turborepo.
- Mobile: apps/mobile — Expo 52, React Native 0.76.5, expo-av, expo-secure-store, expo-font. Package id ir.jamiomusic.mobile.
- Android native RTL is set in android/app/src/main/java/ir/jamiomusic/mobile/MainApplication.kt (I18nUtil allowRTL + forceRTL in onCreate + manifest supportsRtl). NEVER mirror manually. directionStyle(isRTL) from src/i18n goes on the shell root and every Modal root.
- Design tokens: packages/design-tokens (@jamiomusic/design-tokens) — apps/mobile ALREADY depends on it ("*").
  - src/primitives.ts: numeric space, radius, fontWeight, fontSize, motionMs, zIndex (platform-neutral, no px/clamp).
  - src/colors.ts: themes{dark,oled,light}, accentPalettes{teal,violet,sunset,rose,ocean,emerald} each {accent, accentText{dark,oled,light}, onAccent, accentSoft}, brand. WCAG-corrected on-accent: teal #04211d, violet #0f0720, sunset/rose/ocean #04211d, emerald #032219. Light teal accentText #0f766e.
  - src/rn-adapter.ts: rn{space,radius,fontSize,fontWeight,motionMs,zIndex}, rnColors(theme,palette), TOUCH_TARGET=48.
  - Ships TS SOURCE ("main":"src/index.ts", "type":"module"), NO build output.
- Web phases already done: design system, web redesign (5), completion + visual QA (5.1). Baseline root tests 856/856.

## Import-path reality (critical for mobile)
design-tokens ships ESM TS source. A bare `import ... from '@jamiomusic/design-tokens'` from Expo/Metro may fail to resolve. The repo's babel.config.js already uses a NODE_PATH pattern pointing Metro at the app's own node_modules. If the bare import fails at typecheck/bundle: prefer extending babel NODE_PATH; relative path into ../../../packages/design-tokens/src is a LAST resort. Do NOT add a build step or a new dependency. Verify with `npm run typecheck --workspace apps/mobile`.

## Verified mobile structure
- apps/mobile/App.tsx: 1595 lines. Top-level defs: PIN_DIR(79) PINS_FILE(80) CACHE_DIR(85) CACHE_TTL_MS(86) PROFILE_KEY(87) writeCache(95) readCache(103) freshCover(113) App(118) ThemedShellRoot(1580). App component ~1462 lines, 15 useState / 23 useEffect / 23 useCallback.
- src/ ALREADY has: screens/ (HomeScreen, ExploreScreen, LibraryScreen, PodcastsScreen, SocialProfileScreen, DetailSheets, MobileAdminSheet), ui/, NowPlayingBar.tsx, NowPlayingModal.tsx, QueueSheetModal.tsx, RecapModal.tsx, ShareCardModal.tsx, RoomPanel.tsx, OfflinePanel.tsx, AuthScreen.tsx, SetupScreen.tsx, BottomTabs.tsx, hooks usePlayback.ts, media-session.ts, stores settings-store.ts / audio-profiles-store.ts, api.ts, config.ts, theme.ts, i18n.tsx, rtl.ts, styles.ts, types.ts, persian.ts, credits.ts, data-saver.ts, network.ts, podcast-resume.ts, recent-history.ts, offline-actions.ts (at app root), useOfflineSync.ts, direct-downloads.ts, AppErrorBoundary.tsx.
- No src/features/ directory yet.
- Five bottom tabs preserved: Home / Explore / Library / Podcasts / Social.
- Physical test device available: Samsung Galaxy A70 (SM-A705FN, Android 11, arm64), Jamio installed. adb reverse tcp:4001 + tcp:8081 for device testing.

## Mobile UI facts (from prior device testing — do not regress)
- Native font scaling: do NOT multiply fontSize by PixelRatio.getFontScale() (double-scaling).
- A ScrollView a screen owns needs style={{flex:1}} when a sibling of a fixed header in a flex:1 parent.
- position absolute + left:'N%' does not track RTL; express fills as two flex children.
- CoverArt takes numeric size (not '100%'); Dimensions must be imported.
- Minimum interactive touch target 48x48.
- Accessibility: accessibilityLabel, accessibilityRole, accessibilityState on every interactive control.

## HARD RULES
- Preserve ALL uncommitted changes (183+ entries). Continue on branch redesign/design-system-foundation.
- Never destructive git. No push, deploy, or production change. Do not upgrade dependencies. No new npm packages.
- Preserve: Expo 52, RN 0.76.5, expo-av, expo-secure-store, background audio, audio focus, lock-screen controls, native RTL, permissions, auth + API contracts.
- Do NOT modify expo-av playback logic unnecessarily.
- Preserve the five bottom tabs.
- After every extraction/major change: `npm run typecheck --workspace apps/mobile` must exit 0.

## Verification commands (run in D:\mymusic via bash)
- npm run typecheck --workspace apps/mobile (~15s)
- npm run typecheck (root, all workspaces, ~40s)
- npm run test (root, ~90s, expect 856/856)
- Android build: cd apps/mobile/android && ./gradlew assembleRelease (see jamio-music-platform skill references/mobile-release-build.md for the expo-asset hoisting prerequisite)
