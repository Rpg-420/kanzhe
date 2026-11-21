// Prevents an extra console window on Windows in release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};
use tauri::menu::{Menu, MenuItem, Submenu};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Manager, WindowEvent};

/// Menu id of the "change server address" item, matched in `dispatch`.
const CHANGE_SERVER: &str = "change-server";
const SHOW_WINDOW: &str = "show-window";
const PLAY_PAUSE: &str = "play-pause";
const NEXT_TRACK: &str = "next-track";
const PREV_TRACK: &str = "prev-track";
const CYCLE_QUALITY: &str = "cycle-quality";
const QUIT: &str = "quit";

/** Native playback controls click the same data-attributes the web transport uses. */
const PLAY_PAUSE_JS: &str = r#"(function(){var b=document.querySelector('[data-jm-action="play-pause"]');if(b){b.click();return;}var a=document.querySelector('audio');if(a){a.paused?a.play():a.pause();}})();"#;
const NEXT_JS: &str = r#"(function(){var b=document.querySelector('[data-jm-action="next"]');if(b)b.click();})();"#;
const PREV_JS: &str = r#"(function(){var b=document.querySelector('[data-jm-action="prev"]');if(b)b.click();})();"#;
/// The web player listens for this event and cycles its real quality tiers.
const QUALITY_JS: &str = r#"window.dispatchEvent(new CustomEvent('jm-cycle-quality'));"#;

/// Label of the window declared in tauri.conf.json.
const MAIN_WINDOW: &str = "main";

/// Audio containers the API import route accepts (mirrors `AUDIO_EXT` in
/// apps/api/src/admin.ts). Kept in sync by hand — the shell has no access to
/// the API's TypeScript constants.
const AUDIO_EXTENSIONS: [&str; 9] = ["mp3", "m4a", "aac", "ogg", "oga", "opus", "wav", "flac", "weba"];

/// The shell is a plain webview loader: `dist/index.html` asks for a server
/// address once and then the window shows that server. "Change server address"
/// therefore has to work from the bundled address screen *and* from a remote
/// page (where the bundled screen is not loaded), so the handler runs one small
/// script in whatever page is current: prompt, persist, navigate. Keeping it in
/// JS avoids a dialog plugin, which this crate does not depend on.
const CHANGE_SERVER_JS: &str = r#"
(function () {
  var KEY = 'jm_desktop_server';
  var current = '';
  try { current = localStorage.getItem(KEY) || ''; } catch (e) {}
  if (typeof window.prompt !== 'function') return;
  var answer = window.prompt('آدرس سرور جامیو را وارد کن', current || 'http://localhost:3100');
  if (!answer) return;
  var value = String(answer).trim();
  if (!value) return;
  if (!/^https?:\/\//i.test(value)) value = 'https://' + value;
  var url;
  try { url = new URL(value); } catch (e) { return; }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return;
  var next = url.toString().replace(/\/$/, '');
  try { localStorage.setItem(KEY, next); } catch (e) {}
  window.location.replace(next);
})();
"#;

/// One menu shared by the native menubar and the system tray, so a control
/// behaves the same regardless of where the listener clicks it.
fn build_menu(app: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let change_server = MenuItem::with_id(app, CHANGE_SERVER, "تغییر آدرس سرور…", true, None::<&str>)?;
    // Minimize-to-tray needs a way back: this is the tray item that restores the
    // window (and also available in the menubar, where it is equally harmless).
    let show_window = MenuItem::with_id(app, SHOW_WINDOW, "نمایش پنجره", true, None::<&str>)?;
    let play_pause = MenuItem::with_id(app, PLAY_PAUSE, "پخش / توقف", true, None::<&str>)?;
    let next = MenuItem::with_id(app, NEXT_TRACK, "آهنگ بعدی", true, None::<&str>)?;
    let prev = MenuItem::with_id(app, PREV_TRACK, "آهنگ قبلی", true, None::<&str>)?;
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
                let _ = window.eval(CHANGE_SERVER_JS);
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
    /// Absolute path of the chosen folder. The API re-resolves it under its
    /// configured `JAMIO_IMPORT_ROOT`, so the shell does not pre-validate it.
    path: String,
    /// Absolute paths of the audio files found directly under `path`.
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
            .map(|entry| entry.path())
            .filter(|path| path.is_file() && is_audio(path))
            .filter_map(|path| path.to_str().map(str::to_owned))
            .collect(),
        Err(_) => Vec::new(),
    };
    ImportSelection {
        path: dir.to_string_lossy().into_owned(),
        files,
    }
}

/// Open the OS folder picker and return the folder plus its audio files.
/// Called by the web glue (`apps/web/app/desktop-import.tsx`) over IPC.
///
/// The blocking variant is safe here: Tauri runs commands on a worker thread,
/// not the webview's UI thread. Cancelling the dialog is reported as an error
/// so the caller can distinguish it from "picked an empty folder".
#[tauri::command]
fn pick_music_folder(app: AppHandle) -> Result<ImportSelection, String> {
    use tauri_plugin_dialog::DialogExt;
    let picked = app
        .dialog()
        .file()
        .set_title("پوشهٔ موسیقی را انتخاب کن")
        .blocking_pick_folder()
        .ok_or_else(|| "انتخاب پوشه لغو شد.".to_string())?;
    let path = picked.into_path().map_err(|err| err.to_string())?;
    Ok(scan_folder(&path))
}

/// Path-argument variant for callers that already hold a folder path (e.g. a
/// trusted deep link or a future menu item). This is also the documented
/// fallback when the dialog plugin is unavailable: the shell cannot open a
/// picker for you, but it can still scan a path you supply. Returns an error
/// for a non-directory instead of silently importing nothing.
#[tauri::command]
fn scan_music_folder(path: String) -> Result<ImportSelection, String> {
    let dir = PathBuf::from(&path);
    if !dir.is_dir() {
        return Err("پوشه معتبر نیست.".to_string());
    }
    Ok(scan_folder(&dir))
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

            // OS-level media keys. GNOME/multi-media hubs often already own
            // these, so a failed registration is logged instead of aborting the
            // shell — the menubar/tray controls still work.
            #[cfg(desktop)]
            {
                use tauri_plugin_global_shortcut::{
                    Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState,
                };
                let play = Shortcut::new(None::<Modifiers>, Code::MediaPlayPause);
                let next = Shortcut::new(None::<Modifiers>, Code::MediaTrackNext);
                let prev = Shortcut::new(None::<Modifiers>, Code::MediaTrackPrevious);
                handle.plugin(
                    tauri_plugin_global_shortcut::Builder::new()
                        .with_handler(move |app, shortcut, event| {
                            if event.state() != ShortcutState::Pressed { return; }
                            if shortcut == &play { dispatch(app, PLAY_PAUSE); }
                            else if shortcut == &next { dispatch(app, NEXT_TRACK); }
                            else if shortcut == &prev { dispatch(app, PREV_TRACK); }
                        })
                        .build(),
                )?;
                for shortcut in [play, next, prev] {
                    if let Err(err) = handle.global_shortcut().register(shortcut) {
                        eprintln!("global media key unavailable: {err}");
                    }
                }
            }
            Ok(())
        })
        .on_menu_event(|app, event| dispatch(app, &event.id().0))
        // Local-library import IPC. Custom commands are reachable from the
        // webview without extra capability entries; `dialog:default` in
        // capabilities/default.json covers the plugin the picker uses.
        .invoke_handler(tauri::generate_handler![pick_music_folder, scan_music_folder])
        // The window's ✕ minimises to the tray instead of exiting; the tray's
        // «نمایش پنجره» restores it and «خروج» remains the real quit.
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running the Jamio Music desktop shell");
}
