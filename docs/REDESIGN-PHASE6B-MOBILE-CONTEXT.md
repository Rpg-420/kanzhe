# Phase 6B — shared agent context (Kanzhe Radio native mobile VISUAL redesign)

Read FIRST. Hard rules are binding. Project root D:\mymusic (bash + Python open(); read_file does NOT work on D:\).
PREFER Python (execute_code) for reading/editing — the terminal tool intermittently returns a bogus bash error and some patch/sed calls hang on this host.

## Approved design direction (from the web phases, now applied to mobile)
- **Cinematic Dark** for Home, Explore (Discover), Now Playing: immersive, cover-art-forward, ambient artwork glow driven by the track accent, generous spacing, large section headers.
- **Editorial Utility** for Library, Podcasts, Lists: fast scanning, compact rows (44-56px art), sort/filter always visible, hairline borders, information-dense.
- One brand: same tokens, type scale, radius, icon set across both. Only density and artwork prominence differ.

## Verified available primitives (REUSE these, do not reinvent)
`apps/mobile/src/ui/index.tsx` exports: `Screen`, `PressableScale`, `Card`, `SectionHeader`, `Chip`, `IconButton`, `StatTile`, `Skeleton`, `EmptyState`, `Badge`, `Rail`, `ProgressBar`, `Spinner`.
`apps/mobile/src/ui/tokens.ts` exports: `FONT`, `LINE`, `SPACE`, `RADIUS`, `TYPE`, `ELEVATION`, `MOTION`, `GUTTER`, `typeStyle`, `safeTopInset`, `safeBottomInset`.
`apps/mobile/src/theme.ts` exports: `Theme`, `COLOR_PALETTES`, `resolveTheme`, `theme`, `AppThemeProvider`, `useAppTheme`, plus re-exported `rn` and `TOUCH_TARGET` (48). Theme carries the four accent roles incl. `accentText`; `resolveTheme()` applies canonical `accentFor()` so light gets the measured darker fill.
- Canonical tokens: `@jamiomusic/design-tokens` (declared in apps/mobile/package.json).
- Type is Vazirmatn (loaded in App.tsx `useFonts`). NEVER multiply fontSize by PixelRatio.getFontScale().

## Verified screens (all EXIST — redesign them, do NOT create fake screens)
| File | Lines | Direction |
|---|---|---|
| screens/HomeScreen.tsx | 812 | Cinematic Dark |
| screens/ExploreScreen.tsx | 811 | Cinematic Dark |
| screens/LibraryScreen.tsx | 660 | Editorial Utility |
| screens/PodcastsScreen.tsx | 373 | Editorial Utility |
| screens/SocialProfileScreen.tsx | 769 | hybrid |
| screens/DetailSheets.tsx | 533 | Editorial Utility |
| screens/SettingsModal.tsx | 565 | Editorial Utility |
| screens/ListeningStatsModal.tsx | 260 | Editorial Utility |
| screens/MobileAdminSheet.tsx | 508 | Editorial Utility |
| NowPlayingModal.tsx | 1356 | Cinematic Dark (expanded player) |
| NowPlayingBar.tsx | 270 | compact persistent player |
| BottomTabs.tsx | 85 | 5 tabs preserved |

## Three measured weaknesses to fix (from a device screenshot review of Home)
1. Inconsistent card/cover-art system — mixed corner radii, mixed overlay treatments, inconsistent card heights. -> ONE card component, unified radius, consistent cover ratio.
2. Weak section hierarchy & rhythm — section titles too small, uneven vertical spacing. -> Larger clearer headers, consistent rail padding.
3. Bottom-zone congestion — content clipped, then mini player, then tab bar with no separation. -> spacing/elevation cues so content, mini player and nav read as separate layers.

## HARD RULES
- Preserve the five bottom tabs: Home, Explore, Library, Podcasts, Social. Consistent visual nav system.
- Compact persistent player above the bottom nav + a dedicated expanded Now Playing screen. Primary controls accessible; secondary features in an overflow menu. Preserve ALL playback functionality.
- Preserve existing APIs and business logic. Do NOT modify expo-av playback logic. Preserve background playback and lock-screen controls (media-session.ts).
- Native RTL (MainApplication.kt untouched). Use logical props / directionStyle. Do NOT manually mirror.
- Accessibility: every interactive target >=48x48; add accessibilityLabel / accessibilityRole / accessibilityState.
- Do NOT rewrite App.tsx again (it is now a clean 815-line shell). Do NOT create fake screens or backend features.
- No new npm dependencies. No dependency upgrades. Never destructive git. No push/deploy/production change.
- After EACH screen: `npm run typecheck --workspace apps/mobile` must exit 0 before moving on.
- Take before/after screenshots where possible (device is a Samsung A70 over adb; `adb exec-out screencap -p` to a NATIVE Windows path, never a /tmp redirect).

## Verification commands (D:\mymusic via bash)
- npm run typecheck --workspace apps/mobile (~15s)
- npx eslint apps/mobile/src/features apps/mobile/App.tsx apps/mobile/src/theme.ts apps/mobile/src/screens --max-warnings 0
- npm run typecheck (root, ~40s) · npm run test (root, ~90s, expect 856/856)
- Android build: cd apps/mobile/android && ./gradlew assembleDebug --no-daemon (needs the node_modules/expo-asset junction -> apps/mobile/node_modules/expo-asset, already created)
