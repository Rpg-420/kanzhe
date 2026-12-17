/**
 * Offline storage layer shared by the pins and the offline catalog cache.
 *
 * Documents are backed up and not purged by the OS; the cache can be cleared
 * at any time, which would silently "forget" pins and orphan the audio files.
 */
import * as FileSystem from 'expo-file-system';
import type { CacheEnvelope, CoverEntry } from '../../types';

export const PIN_DIR = FileSystem.documentDirectory ?? FileSystem.cacheDirectory ?? '';
export const PINS_FILE = `${PIN_DIR}jm-pins.json`;

// Offline catalog: the same documents directory as pins, one JSON envelope per
// endpoint plus a cover manifest. Documents are not purged by the OS; entries
// older than the TTL are treated as a miss and refreshed on the next online run.
export const CACHE_DIR = `${PIN_DIR}jm-cache/`;
export const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const PROFILE_KEY = 'jm_profile';

export async function writeCache<T>(key: string, data: T): Promise<void> {
  try {
    await FileSystem.makeDirectoryAsync(CACHE_DIR, { intermediates: true });
    const envelope: CacheEnvelope<T> = { cachedAt: Date.now(), data };
    await FileSystem.writeAsStringAsync(`${CACHE_DIR}${key}.json`, JSON.stringify(envelope));
  } catch { /* read-only filesystem or full disk — online play still works */ }
}

export async function readCache<T>(key: string): Promise<T | null> {
  try {
    const raw = await FileSystem.readAsStringAsync(`${CACHE_DIR}${key}.json`);
    const envelope = JSON.parse(raw) as CacheEnvelope<T>;
    if (!envelope || typeof envelope.cachedAt !== 'number') return null;
    if (Date.now() - envelope.cachedAt > CACHE_TTL_MS) return null;
    return envelope.data ?? null;
  } catch { return null; }
}

/**
 * Drop every cached catalogue/cover/queue document. Called when the account
 * changes or signs out so the next listener on a shared device cannot read the
 * previous listener's cached rows.
 */
export async function clearOfflineCaches(): Promise<void> {
  try {
    await FileSystem.deleteAsync(CACHE_DIR, { idempotent: true });
  } catch { /* cache already gone or read-only — nothing to clear */ }
}

export function freshCover(entry: CoverEntry | undefined, url: string): string | null {
  if (!entry || entry.url !== url || Date.now() - entry.cachedAt > CACHE_TTL_MS) return null;
  return entry.uri;
}
