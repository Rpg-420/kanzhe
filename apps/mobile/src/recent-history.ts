/**
 * Recently Played track history persisted locally in FileSystem.documentDirectory.
 */
import * as FileSystem from 'expo-file-system';
import type { Track } from '@jamiomusic/core';

const HISTORY_FILE = `${FileSystem.documentDirectory ?? FileSystem.cacheDirectory ?? ''}recent_history.json`;
const MAX_ITEMS = 25;

let cached: Track[] | null = null;
const listeners = new Set<() => void>();

export function subscribeRecentHistory(fn: () => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

export async function loadRecentHistory(): Promise<Track[]> {
  if (cached) return cached;
  try {
    const info = await FileSystem.getInfoAsync(HISTORY_FILE);
    if (info.exists) {
      const raw = await FileSystem.readAsStringAsync(HISTORY_FILE);
      const parsed = JSON.parse(raw) as unknown;
      if (Array.isArray(parsed)) {
        cached = parsed as Track[];
        return cached;
      }
    }
  } catch { /* ignore */ }
  cached = [];
  return cached;
}

export async function recordRecentTrack(track: Track): Promise<void> {
  if (!track?.id || track.id.startsWith('dl-')) return;
  const current = await loadRecentHistory();
  const next = [track, ...current.filter((t) => t.id !== track.id)].slice(0, MAX_ITEMS);
  cached = next;
  for (const fn of listeners) fn();
  try {
    await FileSystem.writeAsStringAsync(HISTORY_FILE, JSON.stringify(next));
  } catch { /* ignore */ }
}

export async function clearRecentHistory(): Promise<void> {
  cached = [];
  for (const fn of listeners) fn();
  try {
    await FileSystem.deleteAsync(HISTORY_FILE, { idempotent: true });
  } catch { /* ignore */ }
}
