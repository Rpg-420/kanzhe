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

  // Clear a pending timer only when the component unmounts.
  useEffect(() => () => {
    if (syncTimer.current) clearTimeout(syncTimer.current);
    syncTimer.current = null;
  }, []);

  // Keyed on the snapshot key itself. The old effect tore down its cleanup on
  // every dependency change (profileHeaders identity, etc.), which cleared a
  // pending push even when the key had not changed — the debounce dropped it.
  const snapshot = engine.snapshot();
  const key = token && serverReady
    ? JSON.stringify([profileId, snapshot.trackId, snapshot.playing, snapshot.shuffle, snapshot.repeat, snapshot.queueIds])
    : '';

  useEffect(() => {
    if (!token || !serverReady) {
      if (syncTimer.current) clearTimeout(syncTimer.current);
      lastSyncKey.current = '';
      return;
    }
    if (!key || key === lastSyncKey.current) return;
    lastSyncKey.current = key;
    if (syncTimer.current) clearTimeout(syncTimer.current);
    const next = engine.snapshot();
    syncTimer.current = setTimeout(() => {
      syncTimer.current = null;
      void fetch(apiUrl('/api/v1/sync'), {
        method: 'PUT',
        headers: { ...profileHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...next, profileId }),
      }).catch(() => undefined);
    }, 800);
  }, [key, token, serverReady, profileId, engine, profileHeaders, player.queue, player.index, player.playing, player.shuffle, player.repeat]);
}
