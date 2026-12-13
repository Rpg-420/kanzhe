/**
 * DeviceSync push: only meaningful state changes (never the 1 Hz position
 * ticks) are debounced to the server, with the active profile on the call.
 */
import { useEffect, useRef } from 'react';
import { apiUrl } from '../../config';
import type { PlayerEngine, PlayerState } from '@jamiomusic/core';

export interface DeviceSyncOptions {
  token: string | null;
  serverReady: boolean;
  engine: PlayerEngine;
  player: PlayerState;
  profileId: string | null;
  profileHeaders: () => Record<string, string>;
}

export function useDeviceSync({
  token, serverReady, engine, player, profileId, profileHeaders,
}: DeviceSyncOptions): void {
  const syncTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastSyncKey = useRef('');

  useEffect(() => {
    if (!token || !serverReady) return;
    const snapshot = engine.snapshot();
    const key = JSON.stringify([profileId, snapshot.trackId, snapshot.playing, snapshot.shuffle, snapshot.repeat, snapshot.queueIds]);
    if (key === lastSyncKey.current) return;
    lastSyncKey.current = key;
    if (syncTimer.current) clearTimeout(syncTimer.current);
    syncTimer.current = setTimeout(() => {
      void fetch(apiUrl('/api/v1/sync'), {
        method: 'PUT',
        headers: { ...profileHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...snapshot, profileId }),
      }).catch(() => undefined);
    }, 800);
    return () => { if (syncTimer.current) clearTimeout(syncTimer.current); };
  }, [serverReady, player.queue, player.index, player.playing, player.shuffle, player.repeat, token, profileId, engine, profileHeaders]);
}
