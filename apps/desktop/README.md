# Desktop (Tauri v2 shell)

The desktop app **is** the web player wrapped by Tauri (tiny binary, no Electron).

The shell bundles a tiny local page (`dist/index.html`) that asks for the Kanzhe
server address once, stores it on the device, and then loads that server in the
native window. This is deliberate: Next's standalone server output is not a
static export, so `frontendDist` cannot point at `.next`. A packaged build that
hardcoded `http://localhost:3100` was unusable on any other machine.

- **Dev:** `npm run tauri:dev` boots the web dev server (`:3100`) and opens the window.
- **Packaged:** `npm run tauri:build` bundles the address screen. Connect to
  `https://kanzhe.ir` by default or enter a self-hosted URL. The choice is saved in
  `localStorage` and can be changed at any time from the **Radio Kanzhe →
  تغییر آدرس سرور…** menu item. That native action navigates back to the bundled
  address editor with `?change=1`; edit mode suppresses the saved-address automatic
  redirect, so a stale or unreachable server cannot lock the user out of changing it.

## Scripts

`package.json` here is a script host with a single devDependency:

| Script | Command | Notes |
|---|---|---|
| `npm run tauri:dev` | `npx --no-install tauri dev` | needs the local CLI + Rust |
| `npm run tauri:build` | `npx --no-install tauri build` | msi / dmg / appimage installers |

`@tauri-apps/cli` is declared in this package's `devDependencies`, so a root
`npm ci` installs it and `npx --no-install tauri` resolves the local binary —
no global install is needed. After changing the version, refresh the lockfile
once with `npm install --package-lock-only` from the repo root.

The Rust toolchain (`rustup` + cargo) is required as well; CI checks it with
`cargo check --manifest-path apps/desktop/src-tauri/Cargo.toml`.

## How `beforeDevCommand` finds the web app

`tauri.conf.json` resolves `beforeDevCommand.cwd` relative to the directory
that holds it — `apps/desktop/src-tauri/` — but the `dev:web` script lives in
the **repo root** `package.json`. It is therefore declared in object form with
an explicit working directory:

```json
"beforeDevCommand": { "script": "npm run dev:web", "cwd": "../../.." }
```

From `src-tauri/`, `../../..` is the repo root. The previous `../..` landed one
level short (in `apps/`), and the older
`npm run dev:web --workspace apps/web` was wrong twice over: `dev:web` is not
a script in the web workspace, and the hook never ran from the repo root.

## Layout

```
apps/desktop/
  package.json         # script host (tauri:dev / tauri:build)
  dist/index.html      # bundled server-address screen (frontendDist)
  src-tauri/
    Cargo.toml          # tauri v2 app crate
    build.rs            # tauri-build
    src/main.rs         # Builder + native menu ("change server address")
    tauri.conf.json     # window + bundle + CSP + beforeDevCommand
    capabilities/
      default.json      # local-only core/dialog; command guards live in main.rs
    icons/              # png + generated ico/icns
```

## Window and shell behaviour

The single `main` window opens centred at 1200×800 with a 900×640 minimum, and
it is decorated, resizable, maximizable, minimizable and closable (these flags
are declared explicitly in `tauri.conf.json` rather than left to defaults). The
sidebar, player dock and top navigation are all web chrome — the desktop shell
adds no layout of its own, so the approved Kanzhe design system applies to the
whole window and there is no second, divergent desktop look to keep in sync.
The web app renders `dir`/`lang` from its locale cookie and restores the theme
from `localStorage` before first paint (`apps/web/app/layout.tsx`), so the
desktop window follows the same RTL/LTR and palette choices as the browser with
no shell-side theme store to drift out of sync. The bundled address screen is
hardcoded `lang="fa" dir="rtl"` and dark, matching the brand default.

Closing the window hides it to the tray (`WindowEvent::CloseRequested` →
`prevent_close` + `hide`), so the web audio engine in the hidden webview keeps
playing; the tray's «نمایش پنجره» item shows and focuses it again. «خروج» is
the only real exit. Playback continuity is therefore a property of the shell
(never tearing down the webview) plus the web player — no shell audio code.

## Environment

`KANZHE_IMPORT_ROOT` (or the API's documented `KANZHE_IMPORT_DIR`) must point at an
existing directory for the desktop process before the folder picker will open;
the API accepts either name and both are checked before any directory read.

## Keyboard shortcuts

Three layers, all driving the same `dispatch` handler:

| Action | OS media key | Global combo | Menubar |
|---|---|---|---|
| Play / pause | MediaPlayPause | `Ctrl`/`Cmd`+`Alt`+`Space` | پخش / توقف |
| Next track | MediaTrackNext | `Ctrl`/`Cmd`+`Alt`+`→` | آهنگ بعدی |
| Previous track | MediaTrackPrevious | `Ctrl`/`Cmd`+`Alt`+`←` | آهنگ قبلی |
| Show window (from tray) | — | `Ctrl`/`Cmd`+`Alt`+`J` | نمایش پنجره |

Media keys and the `Ctrl`/`Cmd`+`Alt` combos are registered as OS-level global
shortcuts (`tauri-plugin-global-shortcut`), so they work while the window is
minimised to the tray or unfocused; an unavailable binding is logged and skipped
rather than failing startup. The same combos are also printed as menu
accelerators so they are discoverable in the menubar. In-window transport keys
(Space, ←/→, Shift+N/P, M, L, Ctrl+K) belong to the web player and are listed in
the command palette; `Ctrl`/`Cmd`+`Alt` was chosen for the shell so it never
collides with them.

## Capabilities and local-folder import

`capabilities/default.json` applies only to bundled/local content in `main`; it
has no `remote` grant and lists `core:default` plus `dialog:default`. Tauri's
custom app commands do not have a generated permission manifest in this crate,
so `pick_music_folder` and `scan_music_folder` enforce an explicit live-origin
check in Rust. Both reject remote origins because an operator-selected hosted
player must not gain local file read access. The local-folder import control is
therefore unavailable from a hosted player; this restriction is intentional.

Set `KANZHE_IMPORT_ROOT` for the desktop process to an existing directory before
using import (normally the same root supplied to the API). The picker starts at
this root. Both commands canonicalize the root and selected directory, reject
absolute or relative paths outside it, refuse symlink escapes, and list only
non-symlink audio files directly inside the selected directory. There is no cwd
or home-directory fallback and no arbitrary path enumeration.

## Icons

The committed icons are a simple **music-note mark** (generated locally), not
the final brand artwork. `icon.ico` and `icon.icns` are generated from the PNGs
(PNG payloads inside the ICO/ICNS containers) so the Windows/macOS bundlers have
the formats they require. Replace them with the real brand mark:

```bash
npx tauri icon path/to/logo.png   # writes the full png/ico/icns set
```

## CSP

`app.security.csp` is no longer `null`: the address screen only allows its own
scripts/styles, and the remote app is governed by the web app's own CSP headers
(see `apps/web/next.config.mjs`).

Why `'unsafe-inline'` is still present in **both** `script-src` and `style-src`
(`src-tauri/tauri.conf.json`):

- Tauri injects this policy only into assets it serves itself (the bundled
  `dist/index.html` address screen). A hosted player responds with Next's own
  CSP headers, so the two inline scripts in `apps/web/app/layout.tsx` (theme
  restore at line 100, service-worker registration at line 109) are **not**
  governed by this string. They run under the policy in `next.config.mjs`,
  which must also keep `'unsafe-inline'` for Next's inline hydration/bootstrap
  scripts — those are generated per page and cannot be pinned to fixed hashes.
- `style-src 'unsafe-inline'` is needed by the address screen's single inline
  `<style>` block (`dist/index.html`, lines 7–34). Tauri auto-generates
  SHA-256 hashes for bundled inline `<script>` elements, but **not** for inline
  styles, so removing it would leave the bundled screen unstyled.
- `tauri.conf.json` is parsed with `deny_unknown_fields` and the `config-json5`
  feature is not enabled, so a comment key or `//` comment inside the JSON
  would break both Tauri and `scripts/config.test.ts`. This section is the
  in-repo rationale for that line.

No executable escape hatch is granted: `'unsafe-eval'` is absent, and sources
stay restricted to `'self'` (plus `ipc:` for Tauri's IPC bridge).

The env contract is identical to the web app (`NEXT_PUBLIC_API_URL` for the web
build, API on `:4001`).

## Build status (this working copy)

The Rust toolchain is **not installed on this machine**, so `npm run
tauri:dev` / `npm run tauri:build` (and therefore `cargo check` on
`src-tauri/Cargo.toml`) cannot be executed here — no toolchain was installed to
work around that, per the phase rules. What is verified on this host:

- `npm run test --workspace apps/desktop` — 14/14 pass (audio-extensions,
  config/CSP/capabilities, menu-contract).
- `npm run typecheck --workspace apps/web` — pass (the desktop window loads this
  app, so its types are the content contract).
- `npm run lint` — pass.

Rust changes were reviewed by hand against the Tauri v2 APIs already in use in
this file (`MenuItem::with_id` with an `accelerator` argument, `format!`-built
accelerator strings, the generated `gen/schemas` config schema) and must still
be compiled by `cargo check` in CI, which is the gate the repo already relies on
for Rust.
