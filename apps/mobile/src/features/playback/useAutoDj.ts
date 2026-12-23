/**
 * Infinite Auto-DJ: when the queue runs to its final track in repeat: 'off',
 * append related radio tracks. A podcast episode is not in the catalogue, so the
 * radio endpoint can only answer 404 for one — episodes are skipped.
 */
import { useEffect, useRef, useSyncExternalStore } from 'react';
import { getAppSettings, subscribeAppSettings } from '../../settings-store';
import { apiUrl } from '../../config';
import type { PlayerEngine, PlayerState, Track } from '@jamiomusic/core';

export interface AutoDjOptions {
  serverReady: boolean;
  engine: PlayerEngine;
  player: PlayerState;
  current: Track | null;
}

export function useAutoDj({ serverReady, engine, player, current }: AutoDjOptions): void {
  const autoDjFetchedRef = useRef(new Set<string>());
  const settings = useSyncExternalStore(subscribeAppSettings, getAppSettings);

  useEffect(() => {
    // The engine defaults to repeat:'all', which used to disable Auto-DJ entirely.
    // Radio only makes no sense in repeat-one (the same track loops on purpose).
    if (!settings.autoPlayEndless || settings.offlineOnly || !serverReady || !player.playing || player.repeat !== 'off' || !current?.id || player.queue.length === 0) return;
    if (player.index < player.queue.length - 1) return;
    if (current.id.startsWith('pod-')) return;
    if (autoDjFetchedRef.current.has(current.id)) return;
    // Mark the track only once the radio actually arrived: adding it up front made
    // one failed request disable Auto-DJ for that track for the whole session.
    const queue = engine.getState().queue;
    let cancelled = false;
    void fetch(apiUrl(`/api/v1/tracks/${encodeURIComponent(current.id)}/radio?limit=6`))
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { tracks?: Track[] } | null) => {
        if (cancelled || engine.getState().queue !== queue || !getAppSettings().autoPlayEndless || !d?.tracks?.length) return;
        autoDjFetchedRef.current.add(current.id);
        for (const t of d.tracks) engine.enqueue(t);
      })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, [settings.autoPlayEndless, settings.offlineOnly, serverReady, current?.id, engine, player.index, player.playing, player.repeat, player.queue.length]);
}
