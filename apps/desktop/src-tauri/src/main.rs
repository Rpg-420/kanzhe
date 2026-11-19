// Prevents an extra console window on Windows in release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use tauri::menu::{Menu, MenuItem, Submenu};
use tauri::Manager;

/// Menu id of the "change server address" item, matched in `on_menu_event`.
const CHANGE_SERVER: &str = "change-server";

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

fn main() {
    tauri::Builder::default()
        .setup(|app| {
            let change_server =
                MenuItem::with_id(app, CHANGE_SERVER, "تغییر آدرس سرور…", true, None::<&str>)?;
            // macOS only allows submenus in the global menubar, so the item lives
            // in an app submenu on every platform (harmless on Windows/Linux).
            let app_menu = Submenu::with_items(app, "Jamio Music", true, &[&change_server])?;
            let menu = Menu::with_items(app, &[&app_menu])?;
            // `setup` hands out an `&mut App`; `set_menu` lives on `AppHandle`
            // (`App` only exposes the `menu()` getter), so go through the handle.
            app.handle().set_menu(menu)?;
            Ok(())
        })
        .on_menu_event(|app, event| {
            // `MenuId` is a tuple struct around a `String`; comparing the inner
            // str avoids the ambiguous `AsRef` impls (`str` vs `Path`).
            if event.id().0.as_str() == CHANGE_SERVER {
                if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
                    let _ = window.eval(CHANGE_SERVER_JS);
                }
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running the Jamio Music desktop shell");
}
