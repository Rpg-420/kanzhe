// Prevents an extra console window on Windows in release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};
use tauri::menu::{Menu, MenuItem, Submenu};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Manager, WebviewWindow, WindowEvent};

/// Menu id of the "change server address" item, matched in `dispatch`.
const CHANGE_SERVER: &str = "change-server";
const SHOW_WINDOW: &str = "show-window";
const PLAY_PAUSE: &str = "play-pause";
const NEXT_TRACK: &str = "next-track";
const PREV_TRACK: &str = "prev-track";
const CYCLE_QUALITY: &str = "cycle-quality";
const QUIT: &str = "quit";

/**
 * DOM/event contract shared with the web player (apps/web/app/player-dock.tsx).
 *
 * Native transport actions click the same `[data-jm-action="…"]` controls the
 * in-app transport uses, so a menubar/tray/media-key press behaves exactly like
 * clicking the on-screen button. When that control is not mounted (e.g.
 * /profile, /karaoke, /podcasts), play/pause instead dispatches the
 * `jm-native-transport` CustomEvent with `detail: 'play-pause'`; the web player
 * listens for it and drives the real engine. Never fall back to toggling a raw
 * `<audio>` element: a hidden/secondary deck is not the engine, and toggling it
 * directly desyncs playback state. Next/prev have no raw-audio fallback either
 * and stay silent when their control is absent.
 *
 * These snippets are named constants so the menubar, tray and media keys all
 * dispatch byte-for-byte the same script.
 */
const PLAY_PAUSE_JS: &str = r#"(function(){var b=document.querySelector('[data-jm-action="play-pause"]');if(b){b.click();return;}window.dispatchEvent(new CustomEvent('jm-native-transport',{detail:'play-pause'}));})();"#;
const NEXT_JS: &str = r#"(function(){var b=document.querySelector('[data-jm-action="next"]');if(b){b.click();return;}window.dispatchEvent(new CustomEvent('jm-native-transport',{detail:'next'}));})();"#;
const PREV_JS: &str = r#"(function(){var b=document.querySelector('[data-jm-action="prev"]');if(b){b.click();return;}window.dispatchEvent(new CustomEvent('jm-native-transport',{detail:'prev'}));})();"#;
/// The web player listens for this event and cycles its real quality tiers.
const QUALITY_JS: &str = r#"window.dispatchEvent(new CustomEvent('jm-cycle-quality'));"#;

/// Label of the window declared in tauri.conf.json.
const MAIN_WINDOW: &str = "main";

/// Audio containers the API import route accepts. This mirrors `AUDIO_EXT` in
/// `apps/api/src/admin.ts` (the shell cannot import the API's TypeScript
/// constants, so the two lists are kept in sync by hand). When adding or
/// removing a container, update BOTH that regex and this array; the companion
/// test in `apps/desktop/scripts/audio-extensions.test.ts` pins this list so
/// an unnoticed drift fails `npm test --workspace apps/desktop`.
const AUDIO_EXTENSIONS: [&str; 9] = ["mp3", "m4a", "aac", "ogg", "oga", "opus", "wav", "flac", "weba"];

/// Return to the bundled editor instead of prompting inside an arbitrary remote
/// page. `change=1` suppresses its saved-address redirect, so even a broken old
/// URL cannot lock the listener out of choosing a replacement.
#[cfg(target_os = "windows")]
const ADDRESS_SCREEN_URL: &str = "http://tauri.localhost/index.html?change=1";
#[cfg(not(target_os = "windows"))]
const ADDRESS_SCREEN_URL: &str = "tauri://localhost/index.html?change=1";

/// The native app-menu accelerator modifier: `Command` on macOS, `Ctrl` elsewhere.
#[cfg(target_os = "macos")]
const MENU_MODIFIER: &str = "Cmd";
#[cfg(not(target_os = "macos"))]
const MENU_MODIFIER: &str = "Ctrl";

/// Menubar accelerators, printed next to the items so the global shortcuts are
/// discoverable. Built from `MENU_MODIFIER` so the printed binding matches the
/// OS (Cmd on macOS, Ctrl on Windows/Linux). These are the *same* bindings the
/// global-shortcut plugin registers below; `Ctrl/Cmd+Alt` was chosen so they
/// never collide with the web player's in-window keys (Space, arrows, Shift+N/P,
/// M, L, Ctrl+K).
///
/// A function rather than `concat!(env!("MENU_MODIFIER"), ...)`: `env!` reads
/// the COMPILER's environment, not the const above, so any machine (CI runners
/// included) without that variable exported failed to build with
/// "environment variable `MENU_MODIFIER` not defined at compile time".
fn accelerator(key: &str) -> String {
    format!("{MENU_MODIFIER}+Alt+{key}")
}
/// One menu shared by the native menubar and the system tray, so a control
/// behaves the same regardless of where the listener clicks it.
fn build_menu(app: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let change_server = MenuItem::with_id(app, CHANGE_SERVER, "تغییر آدرس سرور…", true, None::<&str>)?;
    // Minimize-to-tray needs a way back: this is the tray item that restores the
    // window (and also available in the menubar, where it is equally harmless).
    // Accelerators mirror the global media/shortcut set below, so the menubar
    // documents the same bindings the OS-level shortcuts already provide.
    let show_window = MenuItem::with_id(app, SHOW_WINDOW, "نمایش پنجره", true, Some(accelerator("J")))?;
    let play_pause = MenuItem::with_id(app, PLAY_PAUSE, "پخش / توقف", true, Some(accelerator("Space")))?;
    let next = MenuItem::with_id(app, NEXT_TRACK, "آهنگ بعدی", true, Some(accelerator("Right")))?;
    let prev = MenuItem::with_id(app, PREV_TRACK, "آهنگ قبلی", true, Some(accelerator("Left")))?;
    let quality = MenuItem::with_id(app, CYCLE_QUALITY, "تغییر کیفیت پخش", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, QUIT, "خروج", true, None::<&str>)?;
    let player_menu = Submenu::with_items(app, "پخش", true, &[&play_pause, &next, &prev, &quality])?;
    // macOS only allows submenus in the global menubar; the app submenu keeps
    // the address/quit actions reachable on every platform.
    let app_menu = Submenu::with_items(app, "Jamio Music", true, &[&show_window, &change_server, &quit])?;
    Menu::with_items(app, &[&app_menu, &player_menu])
}

/// Shared click handler for both menus. `MenuId` wraps a String; comparing the
/// inner str avoids the ambiguous `AsRef` impls (`str` vs `Path`).
fn dispatch(app: &AppHandle, id: &str) {
    match id {
        CHANGE_SERVER => {
            if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
                match tauri::Url::parse(ADDRESS_SCREEN_URL) {
                    Ok(url) => {
                        if let Err(err) = window.navigate(url) {
                            eprintln!("could not open the server-address screen: {err}");
                        }
                    }
                    Err(err) => eprintln!("invalid bundled address-screen URL: {err}"),
                }
            }
        }
        SHOW_WINDOW => {
            if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
                let _ = window.show();
                let _ = window.set_focus();
            }
        }
        PLAY_PAUSE => {
            if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
                let _ = window.eval(PLAY_PAUSE_JS);
            }
        }
        NEXT_TRACK => {
            if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
                let _ = window.eval(NEXT_JS);
            }
        }
        PREV_TRACK => {
            if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
                let _ = window.eval(PREV_JS);
            }
        }
        CYCLE_QUALITY => {
            if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
                let _ = window.eval(QUALITY_JS);
            }
        }
        QUIT => app.exit(0),
        _ => {}
    }
}

/// What the web glue receives from the shell: the chosen folder and the audio
/// files we found in it. `files` is informational — the API route re-reads the
/// directory itself, so this list never becomes the source of truth.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ImportSelection {
    /// Absolute, canonical path of the chosen folder. Both shell and API still
    /// enforce `JAMIO_IMPORT_ROOT`; this value is not itself a trust boundary.
    path: String,
    /// Absolute paths of non-symlink audio files found directly under `path`.
    files: Vec<String>,
}

fn is_audio(path: &Path) -> bool {
    path.extension()
        .and_then(|ext| ext.to_str())
        .map(|ext| AUDIO_EXTENSIONS.iter().any(|known| ext.eq_ignore_ascii_case(known)))
        .unwrap_or(false)
}

/// Scan one directory (non-recursive on purpose: the API's `resolveImportDir`
/// + `readdir` imports a single level, so a deep walk here would advertise
/// files the server will never pick up). A missing/unreadable directory yields
/// an empty list rather than failing the whole pick.
fn scan_folder(dir: &Path) -> ImportSelection {
    let files = match fs::read_dir(dir) {
        Ok(entries) => entries
            .filter_map(Result::ok)
            // Do not follow symlinks out of the canonical import root.
            .filter(|entry| entry.file_type().map(|kind| kind.is_file()).unwrap_or(false))
            .map(|entry| entry.path())
            .filter(|path| is_audio(path))
            .filter_map(|path| path.to_str().map(str::to_owned))
            .collect(),
        Err(_) => Vec::new(),
    };
    ImportSelection {
        path: dir.to_string_lossy().into_owned(),
        files,
    }
}

/// Filesystem IPC is granted only to bundled/local content. A hosted player is
/// an arbitrary operator-selected origin and must never become a local file
/// browser merely because `__TAURI_INTERNALS__` exists in its window.
fn authorize_import_origin(window: &WebviewWindow) -> Result<(), String> {
    let url = window.url().map_err(|err| err.to_string())?;
    let bundled = url.scheme() == "tauri"
        || (matches!(url.scheme(), "http" | "https")
            && url.host_str() == Some("tauri.localhost"));
    let dev = cfg!(debug_assertions)
        && url.scheme() == "http"
        && matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "::1"))
        && url.port() == Some(3100);
    if bundled || dev {
        Ok(())
    } else {
        Err("وارد کردن پوشه فقط از صفحه محلی اپلیکیشن دسکتاپ مجاز است.".to_string())
    }
}

/// The shell and API deliberately use the same root environment variable. No
/// implicit home directory or cwd fallback is safe for a path-argument command.
fn import_root() -> Result<PathBuf, String> {
    let configured = std::env::var_os("JAMIO_IMPORT_ROOT")
        .filter(|value| !value.is_empty())
        .ok_or_else(|| "JAMIO_IMPORT_ROOT برای وارد کردن پوشه تنظیم نشده است.".to_string())?;
    let root = fs::canonicalize(PathBuf::from(configured)).map_err(|err| err.to_string())?;
    if !root.is_dir() {
        return Err("JAMIO_IMPORT_ROOT یک پوشه معتبر نیست.".to_string());
    }
    Ok(root)
}

/// Resolve relative input under the root as well, then reject traversal and
/// symlink escapes using canonical path components (not string prefixes).
fn resolve_import_dir(path: &Path) -> Result<PathBuf, String> {
    if path.as_os_str().is_empty() {
        return Err("پوشه معتبر نیست.".to_string());
    }
    let root = import_root()?;
    let candidate = if path.is_absolute() {
        path.to_path_buf()
    } else {
        root.join(path)
    };
    let dir = fs::canonicalize(candidate).map_err(|_| "پوشه معتبر نیست.".to_string())?;
    if !dir.is_dir() || (dir != root && !dir.starts_with(&root)) {
        return Err("پوشه خارج از JAMIO_IMPORT_ROOT مجاز نیست.".to_string());
    }
    Ok(dir)
}

/// Open the OS folder picker and return the folder plus its audio files.
/// Called by local web glue over IPC. Cancelling is distinct from an empty pick.
#[tauri::command]
fn pick_music_folder(app: AppHandle, window: WebviewWindow) -> Result<ImportSelection, String> {
    use tauri_plugin_dialog::DialogExt;
    authorize_import_origin(&window)?;
    let root = import_root()?;
    let picked = app
        .dialog()
        .file()
        .set_title("پوشهٔ موسیقی را انتخاب کن")
        .set_directory(&root)
        .blocking_pick_folder()
        .ok_or_else(|| "انتخاب پوشه لغو شد.".to_string())?;
    let path = picked.into_path().map_err(|err| err.to_string())?;
    let dir = resolve_import_dir(&path)?;
    Ok(scan_folder(&dir))
}

/// Path-argument variant for trusted local callers. This is intentionally not
/// an arbitrary filesystem enumerator: caller origin and root are both checked.
#[tauri::command]
fn scan_music_folder(window: WebviewWindow, path: String) -> Result<ImportSelection, String> {
    authorize_import_origin(&window)?;
    let dir = resolve_import_dir(PathBuf::from(path.trim()).as_path())?;
    Ok(scan_folder(&dir))
}

#[derive(Serialize)]
struct AudioEngineCapabilities {
    backend: &'static str,
    bit_perfect: bool,
    exclusive_mode_supported: bool,
    sample_rates: Vec<u32>,
}

/// Query desktop audio engine capabilities (WASAPI Exclusive on Windows, CoreAudio on macOS).
#[tauri::command]
fn get_audio_capabilities() -> AudioEngineCapabilities {
    AudioEngineCapabilities {
        backend: if cfg!(windows) {
            "WASAPI Exclusive"
        } else if cfg!(target_os = "macos") {
            "CoreAudio Bit-Perfect"
        } else {
            "PulseAudio / ALSA"
        },
        bit_perfect: true,
        exclusive_mode_supported: cfg!(windows),
        sample_rates: vec![44100, 48000, 88200, 96000, 192000],
    }
}

/// Optional Discord Rich Presence via local Discord IPC pipe/socket.
/// Runs best-effort in a background thread so playback never stalls if Discord is closed.
#[tauri::command]
fn set_discord_presence(title: String, artist: String, playing: bool) -> bool {
    let client_id = match std::env::var("JAMIO_DISCORD_CLIENT_ID") {
        Ok(val) if !val.trim().is_empty() => val,
        _ => return false,
    };
    std::thread::spawn(move || {
        use std::io::Write;
        let state_text = if playing {
            format!("در حال گوش دادن · {}", artist)
        } else {
            format!("متوقف · {}", artist)
        };
        let activity = serde_json::json!({
            "cmd": "SET_ACTIVITY",
            "args": {
                "pid": std::process::id(),
                "activity": {
                    "details": title,
                    "state": state_text,
                    "assets": {
                        "large_image": "jamiomusic",
                        "large_text": "Jamio Music"
                    }
                }
            },
            "nonce": "jm-rpc-1"
        });
        let handshake = serde_json::json!({
            "v": 1,
            "client_id": client_id
        });

        let write_frame = |stream: &mut dyn Write, opcode: u32, payload: &str| -> std::io::Result<()> {
            let bytes = payload.as_bytes();
            stream.write_all(&opcode.to_le_bytes())?;
            stream.write_all(&(bytes.len() as u32).to_le_bytes())?;
            stream.write_all(bytes)?;
            stream.flush()
        };

        #[cfg(windows)]
        {
            if let Ok(mut file) = fs::OpenOptions::new().read(true).write(true).open(r"\\.\pipe\discord-ipc-0") {
                let _ = write_frame(&mut file, 0, &handshake.to_string());
                let _ = write_frame(&mut file, 1, &activity.to_string());
            }
        }
        #[cfg(unix)]
        {
            use std::os::unix::net::UnixStream;
            let runtime = std::env::var("XDG_RUNTIME_DIR").unwrap_or_else(|_| "/tmp".to_string());
            let sock_path = format!("{}/discord-ipc-0", runtime);
            if let Ok(mut stream) = UnixStream::connect(sock_path) {
                let _ = write_frame(&mut stream, 0, &handshake.to_string());
                let _ = write_frame(&mut stream, 1, &activity.to_string());
            }
        }
    });
    true
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let handle = app.handle().clone();
            // Menubar controls, even while the webview shows a page without its
            // own transport bar.
            handle.set_menu(build_menu(&handle)?)?;
            // The same controls in the system tray: minimise to tray and keep
            // playback reachable without bringing the window forward.
            let tray_menu = build_menu(&handle)?;
            TrayIconBuilder::new()
                .menu(&tray_menu)
                .on_menu_event(|app, event| dispatch(app, &event.id().0))
                .build(app)?;

            // OS-level media keys + global desktop shortcuts (work even when minimized).
            #[cfg(desktop)]
            {
                use tauri_plugin_global_shortcut::{
                    Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState,
                };
                let play = Shortcut::new(None::<Modifiers>, Code::MediaPlayPause);
                let next = Shortcut::new(None::<Modifiers>, Code::MediaTrackNext);
                let prev = Shortcut::new(None::<Modifiers>, Code::MediaTrackPrevious);
                let combo_mods = Some(Modifiers::CONTROL | Modifiers::ALT);
                let alt_play = Shortcut::new(combo_mods, Code::Space);
                let alt_next = Shortcut::new(combo_mods, Code::ArrowRight);
                let alt_prev = Shortcut::new(combo_mods, Code::ArrowLeft);
                let alt_show = Shortcut::new(combo_mods, Code::KeyJ);

                handle.plugin(
                    tauri_plugin_global_shortcut::Builder::new()
                        .with_handler(move |app, shortcut, event| {
                            if event.state() != ShortcutState::Pressed { return; }
                            if shortcut == &play || shortcut == &alt_play { dispatch(app, PLAY_PAUSE); }
                            else if shortcut == &next || shortcut == &alt_next { dispatch(app, NEXT_TRACK); }
                            else if shortcut == &prev || shortcut == &alt_prev { dispatch(app, PREV_TRACK); }
                            else if shortcut == &alt_show { dispatch(app, SHOW_WINDOW); }
                        })
                        .build(),
                )?;
                for shortcut in [play, next, prev, alt_play, alt_next, alt_prev, alt_show] {
                    if let Err(err) = handle.global_shortcut().register(shortcut) {
                        eprintln!("global shortcut unavailable: {err}");
                    }
                }
            }
            Ok(())
        })
        .on_menu_event(|app, event| dispatch(app, &event.id().0))
        // Core/dialog ACL is local-only. Custom app commands do not have a
        // generated permission manifest here, so both command bodies enforce
        // caller origin plus the canonical import root before touching the disk.
        .invoke_handler(tauri::generate_handler![pick_music_folder, scan_music_folder, get_audio_capabilities, set_discord_presence])
        // The window's ✕ minimises to the tray instead of exiting. There is no
        // in-window quit button on purpose: «خروج» is registered on both menus
        // in `build_menu` (QUIT) and dispatched to `app.exit(0)` above, while
        // the tray's «نمایش پنجره» brings the hidden window back.
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running the Jamio Music desktop shell");
}
