/**
 * Library playlist actions that are not already owned by a screen: import a
 * public user playlist by URL (admin-gated) and download a playlist for offline
 * playback. Kept as plain async functions over the same fetches the shell used
 * to inline in its JSX.
 */
import { apiUrl } from '../../config';
import { mapApiPlaylist, type ApiPlaylistLike } from '../../api';
import type { Playlist } from '../../types';
import type { Track } from '@jamiomusic/core';
import { toPersianDigits } from '../../persian';

export interface PlaylistActionDeps {
  authHeaders: () => Record<string, string>;
  setPlaylists: React.Dispatch<React.SetStateAction<Playlist[]>>;
  announce: (message: string) => void;
  reloadTracks: (force?: boolean) => Promise<unknown>;
}

/** Import a public user playlist by URL into the listener's account. */
export async function importPlaylistUrl(url: string, deps: PlaylistActionDeps): Promise<boolean> {
  const { authHeaders, setPlaylists, announce, reloadTracks } = deps;
  announce('در حال وارد کردن پلی‌لیست...');
  try {
    const res = await fetch(apiUrl('/api/v1/discover/import-user-playlist'), {
      method: 'POST',
      headers: { ...authHeaders(), 'content-type': 'application/json' },
      body: JSON.stringify({ url }),
    });
    const d = (await res.json()) as { playlist?: ApiPlaylistLike; importedCount?: number; error?: string };
    if (!res.ok) {
      announce(d.error ?? 'خطا در ایمپورت پلی‌لیست');
      return false;
    }
    if (d.playlist?.id) {
      setPlaylists((prev) => [mapApiPlaylist(d.playlist!), ...prev]);
    }
    announce(`پلی‌لیست «${d.playlist?.title ?? ''}» با ${d.importedCount ?? 0} قطعه اضافه شد`);
    void reloadTracks(true);
    return true;
  } catch {
    announce('خطا در اتصال به سرور');
    return false;
  }
}

/** Download every track of a playlist for offline playback. */
export async function downloadPlaylist(p: { id: string; name: string }, deps: PlaylistActionDeps): Promise<void> {
  const { authHeaders, announce } = deps;
  announce(`در حال دریافت لیست «${p.name}» برای دانلود آفلاین...`);
  try {
    const res = await fetch(apiUrl(`/api/v1/playlists/${encodeURIComponent(p.id)}`), { headers: authHeaders() });
    if (!res.ok) { announce('خطا در دریافت پلی‌لیست'); return; }
    const d = (await res.json()) as { playlist?: { items?: Array<{ track?: Track }> } };
    const list = (d?.playlist?.items ?? []).map((it) => it.track).filter(Boolean) as Track[];
    const { downloadTrackDirect } = await import('../../direct-downloads');
    let done = 0;
    let failed = 0;
    for (let i = 0; i < list.length; i += 1) {
      const t = list[i]!;
      announce(`دانلود آفلاین ${toPersianDigits(i + 1)} از ${toPersianDigits(list.length)}: ${t.title}`);
      try {
        await downloadTrackDirect(t, authHeaders());
        done += 1;
      } catch {
        failed += 1;
      }
    }
    announce(failed === 0
      ? `دانلود آفلاین «${p.name}» کامل شد (${toPersianDigits(done)} قطعه)`
      : `دانلود آفلاین «${p.name}»: ${toPersianDigits(done)} از ${toPersianDigits(list.length)} قطعه دانلود شد (${toPersianDigits(failed)} ناموفق)`);
  } catch {
    announce('خطا در دانلود آفلاین پلی‌لیست');
  }
}
