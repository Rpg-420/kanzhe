# Kanzhe Radio — Final Release Audit

**Date:** 2026-12-06
**Branch:** `redesign/design-system-foundation`
**Scope:** release-readiness audit only — no redesign, no new features, no deployment, no push, no commits, no destructive git, no DB changes. All 200 pre-existing uncommitted entries preserved untouched.

---

## 1. Git change audit — all 200 uncommitted entries categorised

**152 modified/tracked + 48 untracked = 200 entries. Nothing discarded or overwritten.**

### By area — modified (tracked)
| Area | Count | Owner pre-existing vs redesign |
|---|---|---|
| api | 54 | Owner pre-existing (backend work) |
| mobile | 39 | Owner pre-existing + Phase 6/6B redesign |
| web | 39 | Owner pre-existing + Phase 5/5.1/7.1 redesign |
| root/config | 11 | Mixed (root scripts, CI, package.json) |
| packages | 4 | Phase 4 design-tokens + owner |
| desktop | 3 | Phase 8 (tauri.conf.json, main.rs, README) |
| docs | 2 | Owner |

### By area — untracked
| Area | Count | Note |
|---|---|---|
| docs | 18 | Phase reports (0-1, 2, 3, 4, 5, 5.1, 6, 6B, 7, 7.1, 8, 9, contexts) |
| api | 10 | Owner pre-existing |
| mobile | 7 | Owner (KanzheLegacyPlaybackService.kt, eas.json, plugins/, network.ts, version.ts) + features/ (Phase 6) |
| web | 7 | Owner (Icons, IosInstallBanner, robots, sitemap, manifest) + SiteHeader (Phase 5) |
| root/config | 5 | Owner |
| packages | 1 | `packages/design-tokens/` (Phase 4) |

**Categorisation:** the owner's pre-existing work spans api, mobile, web, root/config and packages. The redesign phases contributed: `packages/design-tokens/`, `apps/mobile/src/features/`, `apps/web/app/components/SiteHeader.tsx`, the `docs/REDESIGN-*.md` reports, and the focused edits inside existing web/mobile/desktop files. No owner file was reverted or overwritten.

---

## 2. Secrets, credentials, temp files, debug artifacts

| Check | Result |
|---|---|
| `.env` files gitignored | ✅ `.env`, `apps/web/.env`, `apps/api/.env` all gitignored |
| `.env` tracked in git | ✅ only `.env.example` files tracked (no real secrets) |
| Secret patterns in tracked modified files | ✅ one hit: `secret: 'backup-it-secret'` in `apps/api/src/backup.integration.test.ts` — an **obvious test placeholder inside a test file**, not a real secret |
| QA test-account credentials in repo | ✅ **none** — the two QA accounts (`superadmin` + `user`) were created in the local DB and their credentials stored only in the Hermes scratch dir, never committed |
| Temp / debug artifacts tracked | ✅ none (`.log/.tmp/.bak/.orig`, Playwright `.cjs` scripts, screenshots all moved out to the scratch dir) |
| Untracked temp files that would be committed | ✅ none |

**One item for the owner's decision (not changed):** `apps/web/app/home-view.BACKUP.tsx` is an **untracked** backup file left from the Phase 5 refactor. It is not staged/committed; the owner may delete it or keep it.

**Android signing keys:** no `.jks`/`.keystore` in the repo. Release signing reads external env vars `KANZHE_RELEASE_STORE_FILE` / `KANZHE_RELEASE_STORE_PASSWORD` / key alias — **private keys are external and were never accessed.**

---

## 3. Desktop Rust compilation via CI (§3)

**CI environment exists and covers Rust.** `.github/workflows/ci.yml` has a **`desktop` job** on `ubuntu-latest` that:
- installs `dtolnay/rust-toolchain@stable`
- runs `cargo check --manifest-path apps/desktop/src-tauri/Cargo.toml`

So the Phase 8 Rust changes (the `MENU_MODIFIER`/`ACC_*` accelerator constants passed as the `MenuItem::with_id` accelerator argument) **are compiled by CI** even though no Rust toolchain exists on this local host. The CI `e2e` job also runs the Playwright suite.

`ci.yml` jobs: `quality`, `desktop`, `e2e`, `migrations`. `release.yml` has a `release` job.

---

## 4. PWA offline media Range E2E (§4) — RUN, PASSED

Executed the real Playwright offline-Range test with `E2E_PROD_BUILD=1` (which requires a production `next build` + `next start`, since the dev layout unregisters the service worker):

```
npx playwright test e2e/hero.spec.ts --reporter=list   (E2E_PROD_BUILD=1)
✓ anonymous visitors cannot see admin screens
✓ locale choice persists across a reload
✓ the player audio element survives client-side navigation
✓ pinned audio answers an offline Range request with a 206 slice
4 passed
```

The specific `pinned audio answers an offline Range request with a 206 slice` test — the exact concern from Phase 8 — **passed**. All cache groups (`jm-shell`, `jm-media`, `jm-api-v5`) preserved; SW `VERSION` still `v5`.

---

## 5. manifest.ts / manifest.webmanifest duplication (§6)

**Single source of truth = `apps/web/public/manifest.webmanifest`.** `apps/web/app/layout.tsx` points `manifest: '/manifest.webmanifest'`, so browsers fetch the **static** file; the dynamic `apps/web/app/manifest.ts` route is effectively **dead config**.

**Fixed in Phase 9:** `manifest.webmanifest` had `theme_color: #1db9a3` (the accent) — corrected to `#0b0d10` (the approved dark surface, matching `manifest.ts`, `colors.ts` and the Android splash), and the missing `/icon.svg` (`any`) entry was added so both manifests agree.

**Remaining owner decision (not changed — out of audit scope):** the dynamic `manifest.ts` is now redundant. The owner should either delete it or make `layout.tsx` point at it. Recommended: keep `manifest.webmanifest` as the single source and remove `manifest.ts` in a follow-up.

---

## 6. Final release checklist

### Web
- [x] `npm run typecheck` exit 0
- [x] `npm run lint` exit 0
- [x] `npm run test` exit 0 — 856/856
- [x] `npm run build --workspace apps/web` exit 0 — 40/40 routes
- [x] Playwright hero suite (E2E_PROD_BUILD=1) — 4/4 pass incl. offline Range 206
- [x] Design system applied; player/karaoke/rooms/archive/library/admin redesigned
- [x] No secrets; `.env` gitignored
- [ ] Owner: decide `manifest.ts` vs `manifest.webmanifest` single source
- [ ] Owner: delete or keep `apps/web/app/home-view.BACKUP.tsx`

### PWA
- [x] Installable manifest (icons 192+512 any+maskable + SVG)
- [x] `theme_color` corrected to `#0b0d10`
- [x] Standalone mode; offline navigation via `jm-shell`
- [x] Offline media Range → 206 (E2E pass)
- [x] Cache invalidation + SW updates (skipWaiting/clients.claim)
- [x] No private/authenticated API responses cached; no tokens in cache
- [x] Responsive mobile web navigation (no native tabs imposed)
- [x] Cache groups `jm-shell`/`jm-media`/`jm-api-v5` preserved; SW `v5` (no forced invalidation)

### Android
- [x] `npm run typecheck --workspace apps/mobile` exit 0
- [x] Root lint + tests green
- [x] Debug build BUILD SUCCESSFUL
- [x] On-device playback/background/transport regression PASS (A70)
- [x] 18/18 theme+palette WCAG AA contrast
- [x] Release signing via external `KANZHE_RELEASE_*` env vars (no keys in repo)
- [ ] Owner: provide the release signing key to produce a signed release APK/AAB

### Desktop (Tauri v2)
- [x] `npm run test --workspace apps/desktop` exit 0 — 14/14
- [x] Config + Rust audited; window flags explicit; accelerators added + documented
- [x] CSP strict (pinned by `config.test.ts`); minimal capabilities; no weakening
- [x] Tray + playback continuity (`prevent_close` → hide) verified in source
- [x] CI `desktop` job runs `cargo check` with Rust stable (compiles the Phase 8 changes)
- [ ] **Rust build NOT run locally** (no toolchain) — MSI/DMG/AppImage not produced here; CI `cargo check` is the compile gate
- [ ] Owner: run `npm run tauri:build` in a Rust-enabled environment to produce installers

### Cross-platform
- [x] Same brand identity (Vazirmatn, teal `#1db9a3`, dark `#0b0d10`, canonical tokens) across web/PWA/Android/desktop
- [x] Platform-specific navigation respected (native bottom tabs only on Android)

### iOS
- [x] Honest limitation — **no iOS device/simulator in this environment; iOS untested.** Canonical tokens + Expo architecture are in place but nothing iOS-specific was executed.

---

## 7. iOS limitations (honest)

- No iOS device or simulator available in this environment — **no iOS build, install, playback, background-audio, theme, RTL or touch-target test was executed.**
- The shared architecture (canonical `@kanzhe/design-tokens`, Expo 52, Vazirmatn, native font scaling) is in place and typechecks, but iOS-specific behaviour (Safe Areas on notched devices, iOS audio-session/lock-screen, App Store submission) is **unverified**.
- Karaoke does not exist on mobile (documented in Phase 7), so there is no iOS karaoke to test either.

---

## 8. Release-readiness verdict

| Platform | Verdict |
|---|---|
| **Web** | **READY** — all gates green, full e2e pass |
| **PWA** | **READY** — installable, offline Range 206 verified, caching hardened |
| **Android** | **READY pending owner signing key** — all tests + on-device regression green; unsigned release builds |
| **Desktop (Tauri)** | **READY pending CI `cargo check` + owner installer build** — config/Rust audited, 14/14 node tests green, no local Rust toolchain |
| **iOS** | **NOT VERIFIED** — no environment |

**Nothing was deployed, pushed, committed, or changed in production. All 200 pre-existing uncommitted entries preserved.**
