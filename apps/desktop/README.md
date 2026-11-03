# Desktop (Tauri v2 shell)

The desktop app **is** the web player wrapped by Tauri (tiny binary, no Electron).

The shell bundles a tiny local page (`dist/index.html`) that asks for the Jamio
server address once, stores it on the device, and then loads that server in the
native window. This is deliberate: Next's standalone server output is not a
static export, so `frontendDist` cannot point at `.next`. A packaged build that
hardcoded `http://localhost:3100` was unusable on any other machine.

- **Dev:** `tauri dev` boots the web dev server (`:3100`) and opens the window.
- **Packaged:** `tauri build` bundles the address screen; the user enters their
  hosted URL (e.g. `https://music.example.com`). The choice is saved in
  `localStorage` and can be changed from the address screen.

## One-time setup (requires the Rust toolchain — `rustup` + cargo)

```bash
npm i -g @tauri-apps/cli
cd apps/desktop
tauri dev      # boots the web dev server and opens the native window
tauri build    # msi / dmg / appimage installers
```

## Layout

```
apps/desktop/
  dist/index.html      # bundled server-address screen (frontendDist)
  src-tauri/
    Cargo.toml          # tauri v2 app crate
    build.rs            # tauri-build
    src/main.rs         # Builder::default().run(...)
    tauri.conf.json     # window + bundle + CSP
    icons/              # png + generated ico/icns
```

## Icons

The committed icons are **solid-colour placeholders** so the scaffold builds.
`icon.ico` and `icon.icns` are generated from the PNGs (PNG payloads inside the
ICO/ICNS containers) so the Windows/macOS bundlers have the formats they require.
Replace them with the real brand mark:

```bash
npx tauri icon path/to/logo.png   # writes the full png/ico/icns set
```

## CSP

`app.security.csp` is no longer `null`: the address screen only allows its own
scripts/styles, and the remote app is governed by the web app's own CSP headers
(see `apps/web/next.config.mjs`).

The env contract is identical to the web app (`NEXT_PUBLIC_API_URL` for the web
build, API on `:4001`).
