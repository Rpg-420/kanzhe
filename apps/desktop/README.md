# Desktop (Tauri v2 shell)

The desktop app **is** the web player wrapped by Tauri (tiny binary, no Electron).

The shell loads the web app over HTTP (`frontendDist` / `devUrl` →
`http://localhost:3100`) rather than bundling Next's server output, so the API
(`:4001`) and web (`:3100`) run as usual and the native window simply points at
them. Point `frontendDist` at your hosted URL for a packaged build.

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
  src-tauri/
    Cargo.toml          # tauri v2 app crate
    build.rs            # tauri-build
    src/main.rs         # Builder::default().run(...)
    tauri.conf.json     # window + bundle config
    icons/              # placeholder PNGs — replace before shipping
```

## Icons

The committed icons in `src-tauri/icons/` are **solid-colour placeholders** so the
scaffold builds. Replace them with the real brand mark:

```bash
npx tauri icon path/to/logo.png   # writes the full png/ico/icns set
```

The env contract is identical to the web app (`NEXT_PUBLIC_API_URL` for the web
build, API on `:4001`).
