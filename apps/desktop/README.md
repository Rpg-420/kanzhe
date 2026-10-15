# Desktop (Tauri shell)

The desktop app **is** the web player wrapped by Tauri (tiny binary, no Electron).

## One-time setup (requires Rust toolchain — `rustup` + cargo)

```bash
npm i -g @tauri-apps/cli
cd apps/desktop
tauri dev      # boots the web dev server and opens the native window
tauri build    # msi / dmg / appimage installers
```

`tauri.conf.json` points `devUrl` at `:3100` and expects the API on `:4001`
(same env contract as the web app). Icons go in `apps/desktop/icons/`.
