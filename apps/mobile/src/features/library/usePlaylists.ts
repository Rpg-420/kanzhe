/**
 * Personal playlists: create, blend-create with another listener, and warm the
 * playlists feed into the offline document cache (SWR).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { apiUrl } from '../../config';
import { mapApiPlaylist, type ApiPlaylistLike } from '../../api';
import type { Playlist } from '../../types';
import { writeCache, readCache } from '../offline/offline-cache';
import { captureAsyncGeneration, isAsyncGenerationCurrent } from '../../async-generation';

export interface PlaylistsOptions {
  token: string | null;
  serverReady: boolean;
  userId: string | null;
  authHeaders: () => Record<string, string>;
  requestReauth: () => void;
  announce: (message: string) => void;
  /** Drop the personal playlist list on account change / logout. */
  clearAccountCatalogue: () => void;
}

export interface Playlists {
  playlists: Playlist[];
  setPlaylists: React.Dispatch<React.SetStateAction<Playlist[]>>;
  createPlaylist: (title: string) => Promise<boolean>;
  createBlendPlaylist: (targetUser: string) => Promise<void>;
}

export function usePlaylists({
  token, serverReady, userId, authHeaders, requestReauth, announce, clearAccountCatalogue,
}: PlaylistsOptions): Playlists {
  const [playlists, setPlaylists] = useState<Playlist[]>([]);

  // Fresh inline arrow from the shell every render — through a ref, so the
  // warm-cache effect (which calls it on logout) cannot refire per render and
  // loop: effect → setPlaylists([]) → render → new callback → effect …
  const clearAccountRef = useRef(clearAccountCatalogue);
  clearAccountRef.current = clearAccountCatalogue;
  // A response issued for a previous account or server origin must never
  // repopulate the new account's state or cache.
  const identity = `${userId ?? ''}|${apiUrl('/api/v1/playlists')}`;

  const createPlaylist = useCallback(async (title: string) => {
    if (!token) {
      announce('برای ساخت پلی‌لیست ابتدا وارد حساب شو');
      return false;
    }
    const startedFor = captureAsyncGeneration();
    try {
      const res = await fetch(apiUrl('/api/v1/playlists'), {
        method: 'POST',
        headers: { ...authHeaders(), 'content-type': 'application/json' },
        body: JSON.stringify({ title }),
      });
      if (!isAsyncGenerationCurrent(startedFor)) return false;
      if (res.ok) {
        const d = (await res.json()) as { playlist?: ApiPlaylistLike };
        if (!isAsyncGenerationCurrent(startedFor)) return false;
        if (d.playlist) {
          setPlaylists((prev) => [mapApiPlaylist(d.playlist!), ...prev]);
        }
        announce(`پلی‌لیست «${title}» ساخته شد`);
        return true;
      }
      announce('ساخت پلی‌لیست ناموفق بود');
      return false;
    } catch {
      if (isAsyncGenerationCurrent(startedFor)) announce('خطا در اتصال به سرور');
      return false;
    }
  }, [authHeaders, token, announce]);

  const createBlendPlaylist = useCallback(async (targetUser: string) => {
    if (!token) {
      announce('برای ساخت پلی‌لیست مشترک ابتدا وارد حساب شو');
      return;
    }
    const startedFor = captureAsyncGeneration();
    try {
      const res = await fetch(apiUrl('/api/v1/playlists/blend'), {
        method: 'POST',
        headers: { ...authHeaders(), 'content-type': 'application/json' },
        body: JSON.stringify({ targetUserId: targetUser.trim(), title: 'میکس مشترک من' }),
      });
      const d = (await res.json().catch(() => ({}))) as { playlist?: ApiPlaylistLike; error?: string };
      if (!isAsyncGenerationCurrent(startedFor)) return;
      if (res.ok && d.playlist) {
        setPlaylists((prev) => [mapApiPlaylist(d.playlist!), ...prev]);
        announce('پلی‌لیست مشترک (Blend) ساخته شد');
      } else {
        announce(d.error ?? 'ساخت پلی‌لیست مشترک ناموفق بود');
      }
    } catch {
      if (isAsyncGenerationCurrent(startedFor)) announce('خطا در اتصال به سرور');
    }
  }, [authHeaders, token, announce]);

  // Warm the other two catalog endpoints into the same document cache (SWR).
  useEffect(() => {
    if (!serverReady) return;
    if (!token) {
      setPlaylists([]);
      clearAccountRef.current();
    }
    const startedFor = captureAsyncGeneration();
    const controller = new AbortController();
    let active = true;
    void (async () => {
      const feeds = [
        ['artists', '/api/v1/artists', 'artists'],
        ['playlists', '/api/v1/playlists', 'playlists'],
      ] as const;
      for (const [key, path, field] of feeds) {
        try {
          if (key === 'playlists' && (!token || !userId)) continue;
          const cacheKey = key === 'playlists' ? `playlists-${userId}` : key;
          const cached = await readCache<ApiPlaylistLike[]>(cacheKey);
          if (!active || !isAsyncGenerationCurrent(startedFor)) return;
          if (key === 'playlists' && Array.isArray(cached)) {
            setPlaylists(cached.map(mapApiPlaylist));
          }
          const res = await fetch(apiUrl(path), { headers: authHeaders(), signal: controller.signal });
          if (!active || !isAsyncGenerationCurrent(startedFor)) return;
          if (key === 'playlists' && res.status === 401) {
            requestReauth();
            return;
          }
          if (!res.ok) continue;
          const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
          if (!active || !isAsyncGenerationCurrent(startedFor)) return;
          const rows = data[field];
          if (Array.isArray(rows)) {
            if (!isAsyncGenerationCurrent(startedFor)) return;
            await writeCache(cacheKey, rows);
            if (!active || !isAsyncGenerationCurrent(startedFor)) return;
            if (key === 'playlists') setPlaylists((rows as ApiPlaylistLike[]).map(mapApiPlaylist));
          }
        } catch { /* offline or aborted: keep whatever is already cached */ }
      }
    })();
    return () => {
      active = false;
      controller.abort();
    };
  }, [authHeaders, identity, userId, requestReauth, token, serverReady]);

  return { playlists, setPlaylists, createPlaylist, createBlendPlaylist };
}