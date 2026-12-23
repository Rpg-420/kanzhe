/**
 * Offline library index (IndexedDB).
 *
 * Stores lightweight track metadata so the full catalogue can be browsed and
 * searched while offline. Audio remains the existing pinned offline-audio cache;
 * this store only holds metadata rows (no blobs).
 */
export interface OfflineTrack {
  id: string; title: string; artistName: string; albumTitle: string | null; duration: number;
  coverUrl: string | null; releaseYear: number | null; genre: string | null; source: string | null;
}
const DB_NAME = 'kanzhe-offline-library';
const DB_VERSION = 1;
const STORE = 'tracks';
const META = 'meta';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') { reject(new Error('IndexedDB unavailable')); return; }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) {
        const s = db.createObjectStore(STORE, { keyPath: 'id' });
        s.createIndex('titleLower', 'titleLower', { unique: false });
        s.createIndex('artistLower', 'artistLower', { unique: false });
      }
      if (!db.objectStoreNames.contains(META)) db.createObjectStore(META, { keyPath: 'key' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB open failed'));
  });
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
  });
}

export async function offlineCount(): Promise<number> {
  try {
    const db = await openDb();
    try {
      return await new Promise<number>((resolve, reject) => {
        const req = db.transaction(STORE, 'readonly').objectStore(STORE).count();
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    } finally { db.close(); }
  } catch { return 0; }
}

export async function offlineLastSync(): Promise<string | null> {
  try {
    const db = await openDb();
    try {
      return await new Promise<string | null>((resolve) => {
        const req = db.transaction(META, 'readonly').objectStore(META).get('lastSync');
        req.onsuccess = () => resolve((req.result as { value?: string } | undefined)?.value ?? null);
        req.onerror = () => resolve(null);
      });
    } finally { db.close(); }
  } catch { return null; }
}

export async function putOfflineTracks(tracks: OfflineTrack[]): Promise<number> {
  if (tracks.length === 0) return 0;
  const db = await openDb();
  try {
    const tx = db.transaction(STORE, 'readwrite');
    const store = tx.objectStore(STORE);
    for (const t of tracks) {
      store.put({
        ...t, titleLower: (t.title || '').toLowerCase(),
        artistLower: (t.artistName || '').toLowerCase(),
        albumLower: (t.albumTitle || '').toLowerCase(),
      });
    }
    await txDone(tx);
    return tracks.length;
  } finally { db.close(); }
}

export async function setOfflineMeta(key: string, value: string): Promise<void> {
  const db = await openDb();
  try {
    const tx = db.transaction(META, 'readwrite');
    tx.objectStore(META).put({ key, value });
    await txDone(tx);
  } finally { db.close(); }
}

/** Sync metadata pages from the public archive endpoint. */
export async function syncOfflineLibrary(
  fetchPage: (offset: number, limit: number) => Promise<{ tracks: OfflineTrack[]; total: number }>,
  onProgress?: (done: number, total: number) => void,
  pageSize = 200,
): Promise<{ total: number; stored: number }> {
  let offset = 0; let total = 0; let stored = 0;
  for (;;) {
    const page = await fetchPage(offset, pageSize);
    total = page.total || total;
    const rows = page.tracks.map((t) => ({
      id: t.id, title: t.title, artistName: t.artistName, albumTitle: t.albumTitle ?? null,
      duration: t.duration ?? 0, coverUrl: t.coverUrl ?? null, releaseYear: t.releaseYear ?? null,
      genre: t.genre ?? null, source: t.source ?? null,
    }));
    stored += await putOfflineTracks(rows);
    offset += pageSize;
    onProgress?.(Math.min(offset, total), total);
    if (page.tracks.length < pageSize || (total > 0 && offset >= total)) break;
  }
  await setOfflineMeta('lastSync', new Date().toISOString());
  return { total, stored };
}

/** Search the offline index (title / artist / album, case-insensitive). */
export async function searchOfflineTracks(query: string, limit = 100): Promise<OfflineTrack[]> {
  const q = query.trim().toLowerCase();
  const db = await openDb();
  try {
    return await new Promise<OfflineTrack[]>((resolve, reject) => {
      const out: OfflineTrack[] = [];
      const tx = db.transaction(STORE, 'readonly');
      const store = tx.objectStore(STORE);
      const req = store.openCursor();
      req.onsuccess = () => {
        const cur = req.result;
        if (!cur || out.length >= limit) { resolve(out); return; }
        const row = cur.value as OfflineTrack & { titleLower?: string; artistLower?: string; albumLower?: string };
        if (!q || (row.titleLower ?? '').includes(q) || (row.artistLower ?? '').includes(q) || (row.albumLower ?? '').includes(q)) {
          const { titleLower: _t, artistLower: _a, albumLower: _b, ...track } = row as OfflineTrack & { titleLower?: string; artistLower?: string; albumLower?: string };
          out.push(track);
        }
        cur.continue();
      };
      req.onerror = () => reject(req.error);
    });
  } finally { db.close(); }
}

export async function clearOfflineLibrary(): Promise<void> {
  const db = await openDb();
  try {
    const tx = db.transaction([STORE, META], 'readwrite');
    tx.objectStore(STORE).clear();
    tx.objectStore(META).clear();
    await txDone(tx);
  } finally { db.close(); }
}
