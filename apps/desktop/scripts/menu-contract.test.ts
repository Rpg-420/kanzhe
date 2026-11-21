import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DESKTOP = path.resolve(HERE, '..');
const REPO = path.resolve(HERE, '../../..');

const main = fs.readFileSync(path.join(DESKTOP, 'src-tauri/src/main.rs'), 'utf8');
const cargo = fs.readFileSync(path.join(DESKTOP, 'src-tauri/Cargo.toml'), 'utf8');
const capability = JSON.parse(
  fs.readFileSync(path.join(DESKTOP, 'src-tauri/capabilities/default.json'), 'utf8'),
) as { permissions: string[] };
const webSources = ['apps/web/app/player-dock.tsx', 'apps/web/app/page.tsx']
  .map((p) => fs.readFileSync(path.join(REPO, p), 'utf8'))
  .join('\n');
const desktopImport = fs.readFileSync(path.join(REPO, 'apps/web/app/desktop-import.tsx'), 'utf8');

const actions = ['play-pause', 'next', 'prev'];

test('native menu/tray/media keys all drive a selector that exists in the web player', () => {
  for (const action of actions) {
    assert.ok(main.includes(`data-jm-action="${action}"`), `main.rs does not use ${action}`);
    assert.ok(
      webSources.includes(`data-jm-action="${action}"`),
      `the web player has no data-jm-action="${action}" control`,
    );
  }
});

test('menu ids are dispatched by both the menubar and the tray', () => {
  for (const id of ['change-server', 'show-window', 'play-pause', 'next-track', 'prev-track', 'cycle-quality', 'quit']) {
    const constant = id.replace(/-/g, '_').toUpperCase();
    assert.ok(main.includes(`const ${constant}: &str = "${id}"`), `missing id ${id}`);
    assert.ok(main.includes(`        ${constant} =>`), `missing dispatch arm for ${id}`);
  }
  // Two registrations: the native menubar and the system tray.
  assert.equal((main.match(/set_menu|\.menu\(&tray_menu\)/g) ?? []).length, 2);
});

test('desktop crate enables tray and global-shortcut support', () => {
  assert.match(cargo, /tauri\s*=\s*\{[^}]*tray-icon/);
  assert.match(cargo, /tauri-plugin-global-shortcut/);
  for (const code of ['MediaPlayPause', 'MediaTrackNext', 'MediaTrackPrevious']) {
    assert.ok(main.includes(`Code::${code}`), `media key ${code} is not registered`);
  }
});

test('closing the window hides it to the tray; the tray shows and focuses it back', () => {
  assert.ok(main.includes('WindowEvent::CloseRequested'), 'no CloseRequested handler');
  assert.ok(main.includes('api.prevent_close()'), 'the close is not cancelled');
  assert.ok(main.includes('let _ = window.hide()'), 'the window is not hidden to the tray');
  assert.ok(main.includes('let _ = window.show()'), 'the tray cannot show the window');
  assert.ok(main.includes('let _ = window.set_focus()'), 'the tray cannot focus the window');
  assert.ok(main.includes('"نمایش پنجره"'), 'the restore item is missing its Persian label');
  assert.ok(main.includes('QUIT => app.exit(0)'), 'quit must remain the real exit');
});

test('the shell registers the folder-picker IPC commands and the dialog plugin', () => {
  for (const command of ['pick_music_folder', 'scan_music_folder']) {
    assert.ok(main.includes(`fn ${command}(`), `missing command ${command}`);
  }
  assert.ok(
    main.includes('generate_handler![pick_music_folder, scan_music_folder]'),
    'both import commands must be reachable from the webview',
  );
  assert.match(cargo, /tauri-plugin-dialog\s*=\s*\{\s*version\s*=\s*"2"/);
  assert.ok(main.includes('.plugin(tauri_plugin_dialog::init())'), 'dialog plugin is not registered');
  assert.ok(capability.permissions.includes('dialog:default'), 'dialog permission is not granted');
  // The native picker uses the dialog plugin; the path-argument command keeps a
  // working IPC surface even if the plugin cannot be compiled on a target.
  assert.ok(main.includes('blocking_pick_folder()'), 'no native folder picker call');
  assert.ok(main.includes('fn scan_music_folder(path: String)'), 'no path-argument fallback');
});

test('the web glue invokes the picker and posts the chosen dir to the admin import route', () => {
  assert.ok(desktopImport.includes("'pick_music_folder'"), 'the glue never invokes the picker');
  assert.ok(desktopImport.includes('/api/v1/admin/import-dir'), 'the glue posts to the wrong route');
  // apps/api/src/admin.ts reads `{ dir }` only — a list of file paths is not a
  // valid body for this route, so the folder path is what gets posted.
  assert.ok(desktopImport.includes('dir: picked.path'), 'the glue must post the exact { dir } body');
});
