# Desktop (Tauri v2 shell)

The desktop app **is** the web player wrapped by Tauri (tiny binary, no Electron).

The shell bundles a tiny local page (`dist/index.html`) that asks for the Jamio
server address once, stores it on the device, and then loads that server in the
native window. This is deliberate: Next's standalone server output is not a
static export, so `frontendDist` cannot point at `.next`. A packaged build that
hardcoded `http://localhost:3100` was unusable on any other machine.

- **Dev:** `npm run tauri:dev` boots the web dev server (`:3100`) and opens the window.
- **Packaged:** `npm run tauri:build` bundles the address screen; the user enters
  their hosted URL (e.g. `https://music.example.com`). The choice is saved in
  `localStorage` and can be changed at any time from the **Jamio Music →
  تغییر آدرس سرور…** menu item (it prompts for the new origin and reloads the
  window at it).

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
      default.json      # ACL: core:default only — the window calls no IPC
    icons/              # png + generated ico/icns
```

## Capabilities

`capabilities/default.json` grants `core:default` to the `main` window and
nothing else: the shell's own page uses plain DOM APIs, and the player talks to
its API over HTTP rather than through Tauri commands. Any future IPC command or
plugin has to be added there explicitly — which is the point.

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

The env contract is identical to the web app (`NEXT_PUBLIC_API_URL` for the web
build, API on `:4001`).
