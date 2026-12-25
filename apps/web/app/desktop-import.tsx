'use client';

/**
 * Desktop-only glue for local-library import.
 *
 * The Tauri shell exposes `pick_music_folder`, which opens the native folder
 * picker and returns `{ path, files }`. This workspace has no @tauri-apps/api
 * dependency, so we call the webview's IPC bridge directly. In a plain browser
 * the bridge is absent and the component renders nothing.
 *
 * The import route (apps/api/src/admin.ts) reads exactly one body field,
 * `{ dir }`: it resolves that directory under the server's KANZHE_IMPORT_ROOT
 * and discovers the audio files itself. It does NOT accept a list of file
 * paths. So we post the chosen folder path; the command's `files` array is
 * only used for the on-screen confirmation count. A folder outside the
 * server's import root is rejected with 400 — the server's message is shown
 * verbatim below.
 */
import { useCallback, useEffect, useState } from 'react';
import { API, authHeaders } from './api';
import { useLocale } from './i18n';

type ImportSelection = { path: string; files: string[] };
type Invoke = <T>(command: string, args?: Record<string, unknown>) => Promise<T>;

function tauriInvoke(): Invoke | null {
  if (typeof window === 'undefined') return null;
  const internals = (window as unknown as { __TAURI_INTERNALS__?: { invoke?: Invoke } }).__TAURI_INTERNALS__;
  return internals?.invoke ?? null;
}

/**
 * The native picker only works from an origin the shell's `authorize_import_origin`
 * accepts: the bundled app (tauri:// / file://) or the local dev server on 3100.
 * A hosted page that merely has the Tauri bridge injected must not show a button
 * that always fails with «فقط از صفحه محلی».
 */
function desktopImportAvailable(): boolean {
  if (tauriInvoke() === null) return false;
  const { protocol, hostname, port } = window.location;
  if (protocol === 'tauri:' || protocol === 'file:') return true;
  const local = hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]' || hostname === '::1';
  return local && port === '3100';
}

export default function DesktopImport() {
  const { t: tr } = useLocale();
  const [available, setAvailable] = useState(false);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState('');

  // Reading `window` during render would break Next's server pre-render.
  useEffect(() => {
    setAvailable(desktopImportAvailable());
  }, []);

  const onImport = useCallback(async () => {
    const invoke = tauriInvoke();
    if (!invoke) {
      setMessage(tr('desktopImportUnavailable'));
      return;
    }
    setLoading(true);
    setMessage('');
    try {
      const picked = await invoke<ImportSelection>('pick_music_folder');
      if (!picked || !picked.path) {
        setMessage(tr('desktopImportCancelled'));
        return;
      }
      if (picked.files.length === 0) {
        setMessage(tr('desktopImportEmpty'));
        return;
      }

      const response = await fetch(`${API}/api/v1/admin/import-dir`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        // Exact body shape of POST /api/v1/admin/import-dir: `{ dir?: string }`.
        body: JSON.stringify({ dir: picked.path }),
        signal: AbortSignal.timeout(15_000),
      });
      const result = (await response.json().catch(() => ({}))) as {
        error?: string;
        saved?: number;
        seen?: number;
      };

      if (!response.ok) {
        setMessage(result.error ?? tr('desktopImportFailed', { status: String(response.status) }));
        return;
      }
      setMessage(tr('desktopImportReady', { files: String(picked.files.length), saved: String(result.saved ?? 0), seen: String(result.seen ?? 0) }));
    } catch (err) {
      setMessage((err as Error)?.message ?? String(err));
    } finally {
      setLoading(false);
    }
  }, [tr]);

  if (!available) return null;

  return (
    <div className="desktop-import">
      <button type="button" onClick={onImport} disabled={loading}>
        {loading ? tr('desktopImportBusy') : tr('desktopImportAction')}
      </button>
      {message ? <p role="status">{message}</p> : null}
    </div>
  );
}
