/**
 * Offline pins (downloaded tracks) and the cover-art cache.
 *
 * Pins live in the app documents directory with a small JSON manifest. No
 * AsyncStorage dependency: FileSystem ships with Expo and survives restarts.
 * Covers are cached next to the catalog JSON so rows keep their art offline.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import * as FileSystem from 'expo-file-system';
import { absoluteUrl, trackStreamUrl, getApiBase } from '../../config';
import { inferAudioExt } from '../../api';
import { MOBILE_STRINGS, tr } from '../../strings';
import type { CoverEntry, LocalPin } from '../../types';
import { credentialHeadersFor, type Track } from '@jamiomusic/core';
import { CACHE_DIR, freshCover, PIN_DIR, PINS_FILE, readCache, writeCache } from './offline-cache';
import { captureAsyncGeneration, invalidateAsyncGeneration, isAsyncGenerationCurrent } from '../../async-generation';

export interface OfflineLibraryOptions {
  authHeaders: () => Record<string, string>;
  announce: (message: string) => void;
}

export interface OfflineLibrary {
  pins: LocalPin[];
  pinsRef: React.MutableRefObject<LocalPin[]>;
  savePins: (next: LocalPin[]) => Promise<void>;
  clearPins: () => Promise<void>;
  togglePin: (track: Track) => Promise<void>;
  covers: Record<string, CoverEntry>;
  setCovers: (covers: Record<string, CoverEntry>) => void;
  cacheCovers: (list: Track[]) => Promise<void>;
}

export function useOfflineLibrary({ authHeaders, announce }: OfflineLibraryOptions): OfflineLibrary {
  const [pins, setPins] = useState<LocalPin[]>([]);
  const pinsRef = useRef<LocalPin[]>([]);
  const pinGenerationRef = useRef(0);
  const [covers, setCovers] = useState<Record<string, CoverEntry>>({});

  useEffect(() => { pinsRef.current = pins; }, [pins]);

  // Restore the pin manifest exactly once, guarded by a generation counter so an
  // account switch that resets the in-memory list cannot be overwritten by a
  // stale read finishing later.
  useEffect(() => {
    const generation = captureAsyncGeneration();
    void (async () => {
      try {
        const raw = await FileSystem.readAsStringAsync(PINS_FILE);
        const parsed = JSON.parse(raw) as LocalPin[];
        if (Array.isArray(parsed) && isAsyncGenerationCurrent(generation)) setPins(parsed);
      } catch { /* no manifest yet */ }
    })();
  }, []);

  const savePins = useCallback(async (next: LocalPin[]) => {
    pinsRef.current = next;
    setPins(next);
    try { await FileSystem.writeAsStringAsync(PINS_FILE, JSON.stringify(next)); } catch { /* cache full */ }
  }, []);

  /** Pins may have been downloaded with a user's bearer token. Remove the
   * manifest, in-memory selection, and audio files on account isolation. */
  const clearPins = useCallback(async () => {
    pinGenerationRef.current += 1;
    invalidateAsyncGeneration();
    const old = pinsRef.current;
    pinsRef.current = [];
    setPins([]);
    await FileSystem.writeAsStringAsync(PINS_FILE, '[]').catch(() => undefined);
    await Promise.all(old.map((pin) => (
      FileSystem.deleteAsync(pin.uri, { idempotent: true }).catch(() => undefined)
    )));
  }, []);

  const togglePin = useCallback(async (track: Track) => {
    const generation = captureAsyncGeneration();
    const currentPins = pinsRef.current;
    const existing = currentPins.find((p) => p.id === track.id);
    if (existing) {
      await FileSystem.deleteAsync(existing.uri, { idempotent: true }).catch(() => { });
      const next = pinsRef.current.filter((p) => p.id !== track.id);
      pinsRef.current = next;
      await savePins(next);
      announce(tr('remove') + ': ' + track.title);
      return;
    }
    const ext = inferAudioExt(track.streamUrl);
    const uri = `${PIN_DIR}jm-pin-${encodeURIComponent(track.id)}${ext}`;
    try {
      const result = await FileSystem.downloadAsync(trackStreamUrl(track), uri, { headers: credentialHeadersFor(trackStreamUrl(track), getApiBase(), authHeaders()) });
      if (result.status < 200 || result.status >= 300) throw new Error(String(result.status));
      if (!isAsyncGenerationCurrent(generation)) { await FileSystem.deleteAsync(result.uri, { idempotent: true }); return; }
      const next = [...pinsRef.current.filter((p) => p.id !== track.id), { id: track.id, title: track.title, uri: result.uri }];
      pinsRef.current = next;
      await savePins(next);
      announce(tr('pinnedOffline'));
    } catch {
      // Do not leave a half-downloaded file behind on a failed pin.
      await FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => { });
      announce(MOBILE_STRINGS.pinFailed);
    }
  }, [authHeaders, savePins, announce]);

  /** Cache cover art next to the catalog JSON so rows keep their art offline. */
  const cacheCovers = useCallback(async (list: Track[]) => {
    const index = await readCache<Record<string, CoverEntry>>('covers') ?? {};
    let changed = false;
    const targets = list.filter((track) => track.coverUrl && !freshCover(index[track.id], track.coverUrl)).slice(0, 40);
    await Promise.all(targets.map(async (track) => {
      const file = `${CACHE_DIR}cover-${encodeURIComponent(track.id)}.jpg`;
      try {
        const result = await FileSystem.downloadAsync(absoluteUrl(track.coverUrl), file, { headers: credentialHeadersFor(absoluteUrl(track.coverUrl), getApiBase(), authHeaders()) });
        if (result.status < 200 || result.status >= 300) throw new Error(String(result.status));
        index[track.id] = { uri: result.uri, url: track.coverUrl, cachedAt: Date.now() };
        changed = true;
      } catch { /* a missing cover never blocks the catalog */ }
    }));
    if (changed) {
      setCovers(index);
      void writeCache('covers', index);
    }
  }, [authHeaders]);

  return {
    pins, pinsRef, savePins, clearPins, togglePin,
    covers, setCovers, cacheCovers,
  };
}
