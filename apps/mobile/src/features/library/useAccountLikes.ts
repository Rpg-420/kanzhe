/**
 * Account likes hydrated only after a validated login, overlaid with that same
 * user's pending offline intents so the heart state is truthful across a restart.
 */
import { useEffect, useState } from 'react';
import { apiUrl } from '../../config';
import type { Track } from '@jamiomusic/core';
import { readQueue } from '../../../offline-actions';

export interface AccountLikesOptions {
  token: string | null;
  userId: string | null;
  serverReady: boolean;
  authHeaders: () => Record<string, string>;
  requestReauth: () => void;
}

export interface AccountLikes {
  likedIds: string[];
  setLikedIds: React.Dispatch<React.SetStateAction<string[]>>;
}

export function useAccountLikes({
  token, userId, serverReady, authHeaders, requestReauth,
}: AccountLikesOptions): AccountLikes {
  const [likedIds, setLikedIds] = useState<string[]>([]);

  useEffect(() => {
    let cancelled = false;
    if (!token || !userId || !serverReady) {
      setLikedIds([]);
      return () => { cancelled = true; };
    }
    void (async () => {
      let serverIds: string[] = [];
      try {
        const res = await fetch(apiUrl('/api/v1/likes'), { headers: authHeaders() });
        if (res.status === 401) {
          if (!cancelled) requestReauth();
          return;
        }
        if (res.ok) {
          const data = (await res.json().catch(() => ({}))) as { tracks?: Track[] };
          if (Array.isArray(data.tracks)) serverIds = data.tracks.map((track) => track.id);
        }
      } catch { /* offline: pending intents still provide local heart state */ }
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
    })();
    return () => { cancelled = true; };
  }, [serverReady, token, userId, authHeaders, requestReauth]);

  return { likedIds, setLikedIds };
}
