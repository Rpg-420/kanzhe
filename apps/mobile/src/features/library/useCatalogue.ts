/**
 * Public catalogue the shell owns: the full track list (hydrated from the
 * offline document cache first, so a cold start still shows something), a
 * debounced pull-to-refresh, a foreground refresh and the server-curated
 * discovery rails.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { apiUrl, isApiConfigured } from '../../config';
import { MOBILE_STRINGS } from '../../strings';
import type { Track } from '@jamiomusic/core';
import { readCache, writeCache } from '../offline/offline-cache';

export type CuratedRail = { id: string; title: string; coverUrl: string | null; trackCount: number };

export interface CatalogueOptions {
  serverReady: boolean;
  /** Load the whole catalogue into the engine on a cold start (queue untouched
   * when the listener already has something queued). */
  onFirstCatalogue: (list: Track[]) => void;
  /** Cache cover art next to the catalog JSON. */
  cacheCovers: (list: Track[]) => Promise<void>;
  announce: (message: string) => void;
}

export interface Catalogue {
  tracks: Track[];
  setTracks: React.Dispatch<React.SetStateAction<Track[]>>;
  tracksRef: React.MutableRefObject<Track[]>;
  curated: CuratedRail[];
  /** Resolves true when the server answered with a list, false on failure. */
  reloadTracks: (force?: boolean) => Promise<boolean>;
  loadCatalogue: () => Promise<void>;
}

export function useCatalogue({
  serverReady, onFirstCatalogue, cacheCovers, announce,
}: CatalogueOptions): Catalogue {
  const [tracks, setTracks] = useState<Track[]>([]);
  const tracksRef = useRef<Track[]>([]);
  const lastReloadAtRef = useRef(0);
  const [curated, setCurated] = useState<CuratedRail[]>([]);

  // The shell passes these callbacks as fresh inline arrows on every render.
  // Read through refs so loadCatalogue keeps ONE identity: keyed on the arrows
  // it changed every render → the load effect refired → setTracks → render → …
  // an unbounded fetch/render loop that pegged the JS thread (every tap dead,
  // home half-loaded, ~100% CPU, "resource failed to call close" floods).
  const onFirstRef = useRef(onFirstCatalogue);
  const cacheCoversRef = useRef(cacheCovers);
  const announceRef = useRef(announce);
  onFirstRef.current = onFirstCatalogue;
  cacheCoversRef.current = cacheCovers;
  announceRef.current = announce;

  useEffect(() => { tracksRef.current = tracks; }, [tracks]);

  const reloadTracks = useCallback(async (force = false): Promise<boolean> => {
    if (!isApiConfigured()) return false;
    const now = Date.now();
    if (!force && now - lastReloadAtRef.current < 30_000) return true;
    lastReloadAtRef.current = now;
    try {
      const res = await fetch(apiUrl(`/api/v1/tracks?ts=${Date.now()}`), {
        cache: 'no-store',
        headers: { 'Cache-Control': 'no-cache' },
      });
      if (!res.ok) return false;
      const d = (await res.json()) as { tracks?: Track[] };
      if (Array.isArray(d.tracks)) {
        setTracks(d.tracks);
        void writeCache('tracks', d.tracks);
        return true;
      }
      return false;
    } catch {
      // Report failure instead of letting pull-to-refresh claim success.
      return false;
    }
  }, []);

  const loadCatalogue = useCallback(async () => {
    if (!isApiConfigured()) return;
    let hadCache = false;
    // Hydrate first: a cold start (or a dead server) still shows and searches
    // everything the listener has seen before.
    try {
      const cached = await readCache<Track[]>('tracks');
      if (Array.isArray(cached) && cached.length > 0) {
        hadCache = true;
        setTracks(cached);
        onFirstRef.current(cached);
      }
    } catch { /* unreadable cache is just a miss */ }
    try {
      const res = await fetch(apiUrl('/api/v1/tracks'));
      if (!res.ok) throw new Error(String(res.status));
      const data = await res.json();
      const list: Track[] = Array.isArray(data.tracks) ? data.tracks : [];
      setTracks(list);
      onFirstRef.current(list);
      void writeCache('tracks', list);
      void cacheCoversRef.current(list);
    } catch {
      if (!hadCache) announceRef.current(MOBILE_STRINGS.catalogFailed);
    }
  }, []);

  // Anonymous listening is allowed (the web player allows it too): a missing
  // token only disables personal features, it does not hide the catalogue.
  useEffect(() => {
    if (serverReady) void loadCatalogue();
  }, [loadCatalogue, serverReady]);

  useEffect(() => {
    if (!serverReady) return;
    let alive = true;
    void fetch(apiUrl('/api/v1/playlists/discover?limit=24'))
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { playlists?: Array<{ id: string; title: string; coverUrl?: string | null; _count?: { items?: number }; items?: unknown[] }> } | null) => {
        if (!alive || !d?.playlists) return;
        setCurated(
          d.playlists.map((p) => ({
            id: p.id,
            title: p.title,
            coverUrl: p.coverUrl ?? null,
            trackCount: p._count?.items ?? (Array.isArray(p.items) ? p.items.length : 0),
          })),
        );
      })
      .catch(() => { /* offline — the library still works */ });
    return () => { alive = false; };
  }, [serverReady]);

  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') void reloadTracks(false);
    });
    return () => sub.remove();
  }, [reloadTracks]);

  return { tracks, setTracks, tracksRef, curated, reloadTracks, loadCatalogue };
}
