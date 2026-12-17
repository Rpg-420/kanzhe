/**
 * Local podcast playback position store so listeners can resume episodes
 * from where they paused, persisted in FileSystem.documentDirectory.
 */
import * as FileSystem from 'expo-file-system';

const RESUME_FILE = `${FileSystem.documentDirectory ?? FileSystem.cacheDirectory ?? ''}podcast_resume.json`;
let cache: Record<string, number> | null = null;
let lastWriteAt = 0;

async function loadMap(): Promise<Record<string, number>> {
  if (cache) return cache;
  try {
    const info = await FileSystem.getInfoAsync(RESUME_FILE);
    if (info.exists) {
      const raw = await FileSystem.readAsStringAsync(RESUME_FILE);
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === 'object') {
        cache = parsed as Record<string, number>;
        return cache;
      }
    }
  } catch { /* ignore */ }
  cache = {};
  return cache;
}

export async function getPodcastResumeMs(trackId: string): Promise<number> {
  if (!trackId.startsWith('pod-')) return 0;
  const map = await loadMap();
  return map[trackId] ?? 0;
}

export async function getAllPodcastResumeMs(): Promise<Record<string, number>> {
  return { ...(await loadMap()) };
}

/** Forget every saved episode position (logout / account switch). */
export async function clearPodcastResume(): Promise<void> {
  cache = null;
  lastWriteAt = 0;
  try {
    await FileSystem.deleteAsync(RESUME_FILE, { idempotent: true });
  } catch { /* ignore */ }
}

export async function savePodcastResumeMs(trackId: string, positionMs: number): Promise<void> {
  if (!trackId.startsWith('pod-')) return;
  const map = await loadMap();
  const isReset = positionMs < 5000;
  if (isReset) delete map[trackId];
  else map[trackId] = Math.floor(positionMs);
  const now = Date.now();
  if (!isReset && now - lastWriteAt < 4000) return;
  lastWriteAt = now;
  try {
    await FileSystem.writeAsStringAsync(RESUME_FILE, JSON.stringify(map));
  } catch { /* ignore */ }
}
