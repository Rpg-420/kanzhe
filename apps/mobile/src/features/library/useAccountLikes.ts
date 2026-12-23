/**
 * Account likes hydrated only after a validated login, overlaid with that same
 * user's pending offline intents so the heart state is truthful across a restart.
 */
import { useEffect, useState } from 'react';
import { apiUrl } from '../../config';
import type { Track } from '@jamiomusic/core';
import { readQueue } from '../../../offline-actions';
import { readCache, writeCache } from '../offline/offline-cache';

export interface AccountLikesOptions {
  token: string | null;
  userId: string | null;
  serverReady: boolean;
  authHeaders: () => Record<string, string>;
  requestReauth: () => void;
}

export interface AccountLikes {
  likedIds: string[];
  /** Full liked-track snapshot for cold offline browsing (independent of catalogue). */
  likedTracks: Track[];
  setLikedIds: React.Dispatch<React.SetStateAction<string[]>>;
}

export function useAccountLikes({
  token, userId, serverReady, authHeaders, requestReauth,
}: AccountLikesOptions): AccountLikes {
  const [likedIds, setLikedIds] = useState<string[]>([]);
  const [likedTracks, setLikedTracks] = useState<Track[]>([]);

  useEffect(() => {
    let cancelled = false;
    if (!token || !userId || !serverReady) {
      setLikedIds([]);
      setLikedTracks([]);
      return () => { cancelled = true; };
    }
    void (async () => {
      let serverIds: string[] = [];
      let snapshot: Track[] = [];
      const cacheKey = `likes-${userId}`;
      try {
        const cached = await readCache<Track[]>(cacheKey);
        if (Array.isArray(cached) && !cancelled) {
          snapshot = cached;
          setLikedTracks(cached);
          serverIds = cached.map((track) => track.id);
        }
      } catch { /* cache is best effort */ }
      try {
        const res = await fetch(apiUrl('/api/v1/likes'), { headers: authHeaders() });
        if (res.status === 401) {
          if (!cancelled) requestReauth();
          return;
        }
        if (res.ok) {
          const data = (await res.json().catch(() => ({}))) as { tracks?: Track[] };
          if (Array.isArray(data.tracks)) {
            serverIds = data.tracks.map((track) => track.id);
            snapshot = data.tracks;
            if (!cancelled) setLikedTracks(data.tracks);
            await writeCache(cacheKey, data.tracks);
          }
        }
      } catch { /* offline: cached snapshot + pending intents keep local state */ }
      if (cancelled) return;
      const queue = await readQueue();
      if (cancelled) return;
      const next = new Set(serverIds);
      for (const action of queue) {
        if (action.userId !== userId) continue;
        const like = action.key.startsWith('like:');
        const unlike = action.key.startsWith('unlike:');
        if (!like && !unlike) continue;
        const trackId = action.key.slice(like ? 'like:'.length : 'unlike:'.length);
        if (!trackId) continue;
        if (like) next.add(trackId);
        else next.delete(trackId);
      }
      setLikedIds([...next]);
      setLikedTracks(snapshot);
    })();
    return () => { cancelled = true; };
  }, [serverReady, token, userId, authHeaders, requestReauth]);

  return { likedIds, likedTracks, setLikedIds };
}
