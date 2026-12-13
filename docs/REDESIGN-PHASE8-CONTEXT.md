# Phase 8 — shared agent context (Kanzhe Radio PWA + Desktop)

Read FIRST. Hard rules binding. Project root D:\mymusic (bash + Python open(); read_file does NOT work on D:\).
PREFER Python (execute_code) for read/edit — the terminal tool intermittently returns a bogus bash error; some patch/sed calls hang. Use Python subprocess for npm/git.

## PART A — PWA (apps/web)
Verified files:
- `apps/web/public/sw.js` (10077 B). Service Worker, VERSION = 'v5'. Cache groups preserved: **jm-shell**, **jm-media**, **jm-api-vN**. Has fetch handlers (10) + an activate handler.
- `apps/web/app/manifest.ts` (1309 B) — dynamic Next manifest: name/short_name/description/start_url '/', display 'standalone', bg/theme_color '#0b0d10', lang+dir from locale, icons: /icon.svg (any), /icon-192.png (any+maskable), /icon-512.png (any+maskable).
- `apps/web/public/manifest.webmanifest` (538 B).
- Offline pinning uses the jm_pins / jm-pin service-worker message flow (mobile + web).

PWA RULES:
- PRESERVE: manifest.webmanifest, the Service Worker, jm-shell, jm-media, jm-api-vN cache groups, offline pinning, install behaviour, existing auth behaviour.
- **Do NOT cache private/authenticated API responses insecurely.** Authenticated `/api/v1/*` responses must not be written to a shared cache that another user could read, and no credentials/tokens may be stored in a cache.
- Do NOT break existing offline functionality. Do NOT bump the SW VERSION unless a cache-shape change genuinely requires it (a bump forces a full cache invalidation for every user).
- Verify: installability (manifest + SW + icons), icons/splash, standalone mode, offline navigation, cached media playback, cache invalidation, SW updates (skipWaiting/clients.claim), responsive mobile web navigation.

## PART B — Desktop (apps/desktop, Tauri v2 + Rust)
Verified files:
- `apps/desktop/package.json` — `@jamiomusic/desktop`, "desktop shell (Tauri v2) — wraps the web player". Scripts: `tauri`, `tauri:dev`, `tauri:build`, `test` (node --import tsx --test scripts/*.test.ts). Only devDependency: `@tauri-apps/cli ^2.0.0`.
- `apps/desktop/src-tauri/tauri.conf.json` keys: productName, version, identifier, build(frontendDist, devUrl, beforeDevCommand), app(windows[label,title,width,height,minWidth,minHeight], security.csp, withGlobalTauri), bundle(targets, icon, active).
- Rust source under `apps/desktop/src-tauri/src/`.

DESKTOP RULES:
- PRESERVE the existing Tauri v2 architecture and all Rust functionality. Do NOT upgrade Tauri or Rust deps.
- Verify/improve: window layout + resizing (width/height/minWidth/minHeight), desktop navigation, sidebar behaviour, music player, playback continuity, keyboard shortcuts, native menu + tray controls, theme persistence, RTL/LTR, CSP and permissions.
- The desktop interface must use the approved Jamio Design System (it wraps the web player — so the web design system already applies; verify the shell/chrome around it is consistent).
- CSP: keep it strict; do not weaken it to make something work.

## CROSS-PLATFORM (both agents contribute observations)
Same brand identity across Website / PWA / Android / iOS-architecture / Desktop. Respect platform-specific navigation — do NOT force mobile-native bottom tabs into PWA or desktop layouts.

## HARD RULES (both)
- Preserve all existing uncommitted changes (180+ entries). Continue on branch `redesign/design-system-foundation`.
- No destructive git. No database changes. No unnecessary dependency upgrades. No production deployment. No push. No production config changes.
- After changes: `npm run typecheck --workspace apps/web` exit 0; `npm run lint` exit 0; `npm run test` exit 0 (856/856); `npm run build --workspace apps/web` exit 0.
- Desktop: `npm run test --workspace apps/desktop` where it exists; Rust/tauri build ONLY if the environment permits (Rust toolchain may be absent — document if so, do NOT install a toolchain).
