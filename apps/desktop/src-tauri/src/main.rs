// Prevents an extra console window on Windows in release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use tauri::menu::{Menu, MenuItem, Submenu};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Manager, WindowEvent};

/// Menu id of the "change server address" item, matched in `dispatch`.
const CHANGE_SERVER: &str = "change-server";
const SHOW_WINDOW: &str = "show-window";
const PLAY_PAUSE: &str = "play-pause";
const NEXT_TRACK: &str = "next-track";
const PREV_TRACK: &str = "prev-track";
const QUIT: &str = "quit";

/** Native playback controls click the same data-attributes the web transport uses. */
const PLAY_PAUSE_JS: &str = r#"(function(){var b=document.querySelector('[data-jm-action="play-pause"]');if(b){b.click();return;}var a=document.querySelector('audio');if(a){a.paused?a.play():a.pause();}})();"#;
const NEXT_JS: &str = r#"(function(){var b=document.querySelector('[data-jm-action="next"]');if(b)b.click();})();"#;
const PREV_JS: &str = r#"(function(){var b=document.querySelector('[data-jm-action="prev"]');if(b)b.click();})();"#;

/// Label of the window declared in tauri.conf.json.
const MAIN_WINDOW: &str = "main";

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
fn build_menu(app: &AppHandle) -> tauri::Result<Menu> {
    let change_server = MenuItem::with_id(app, CHANGE_SERVER, "تغییر آدرس سرور…", true, None::<&str>)?;
    // Minimize-to-tray needs a way back: this is the tray item that restores the
    // window (and also available in the menubar, where it is equally harmless).
    let show_window = MenuItem::with_id(app, SHOW_WINDOW, "نمایش پنجره", true, None::<&str>)?;
    let play_pause = MenuItem::with_id(app, PLAY_PAUSE, "پخش / توقف", true, None::<&str>)?;
    let next = MenuItem::with_id(app, NEXT_TRACK, "آهنگ بعدی", true, None::<&str>)?;
    let prev = MenuItem::with_id(app, PREV_TRACK, "آهنگ قبلی", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, QUIT, "خروج", true, None::<&str>)?;
    let player_menu = Submenu::with_items(app, "پخش", true, &[&play_pause, &next, &prev])?;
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
        QUIT => app.exit(0),
        _ => {}
    }
}

fn main() {
    tauri::Builder::default()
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
