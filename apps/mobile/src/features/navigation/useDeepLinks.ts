/**
 * kanzhe:// deep links: tab switches, mix/track playback and the
 * token-bearing auth link that logs the listener in from a browser.
 *
 * Registered schemes are `kanzhe` and `kanzhe.radio`; older builds shared
 * `jamiomusic://` links, so the same paths are still accepted from that scheme.
 */
import { useEffect } from 'react';
import { Linking } from 'react-native';
import { apiUrl, isApiConfigured } from '../../config';
import { authHeader } from '../../api';
import type { PlayerEngine, Track } from '@jamiomusic/core';
import type { Me } from '../authentication/useAuthSession';

export interface DeepLinkOptions {
  engine: PlayerEngine;
  tracksRef: React.MutableRefObject<Track[]>;
  /** Switch the bottom tab; the shell owns the tab state. */
  setActiveTab: (tab: 'home' | 'explore' | 'library' | 'podcasts' | 'social') => void;
  setShowNowPlayingModal: (visible: boolean) => void;
  persistSessionRef: React.MutableRefObject<(token: string, user: Me | null) => Promise<void>>;
}

interface ParsedDeepLink {
  /** Path after the scheme host, without a leading slash (e.g. `track/abc`). */
  path: string;
  params: URLSearchParams;
}

/**
 * Parse `kanzhe://track/abc`, `kanzhe.radio/mix` or the legacy
 * `jamiomusic://track/abc?x=1` into one normalized shape. Returns null for
 * anything that is not one of our own schemes.
 */
export function parseDeepLink(url: string): ParsedDeepLink | null {
  const raw = url.trim();
  const schemeMatch = /^(kanzhe\.radio|kanzhe|jamiomusic):\/\/(.*)$/i.exec(raw);
  if (!schemeMatch) return null;
  const rest = schemeMatch[2] ?? '';
  const queryAt = rest.indexOf('?');
  const beforeQuery = queryAt >= 0 ? rest.slice(0, queryAt) : rest;
  const query = queryAt >= 0 ? rest.slice(queryAt + 1) : '';
  // `kanzhe://mix` has the first segment as host; `kanzhe:///mix` may leave an
  // empty authority. Either way the path is everything after the leading slash.
  const path = beforeQuery.replace(/^\/+/, '').replace(/\/+$/, '');
  return { path, params: new URLSearchParams(query) };
}

export function useDeepLinks({
  engine, tracksRef, setActiveTab, setShowNowPlayingModal, persistSessionRef,
}: DeepLinkOptions): void {
  useEffect(() => {
    async function handleDeepLink(url: string | null) {
      if (!url) return;
      const parsed = parseDeepLink(url);
      if (!parsed) return;
      const rawPath = parsed.path;
      const segment = (rawPath.split('/')[0] ?? '').toLowerCase();

      if (segment === 'explore') {
        setActiveTab('explore');
        return;
      }
      if (segment === 'likes') {
        setActiveTab('library');
        return;
      }
      if (segment === 'mix') {
        const list = tracksRef.current;
        if (list.length > 0) {
          engine.setQueue(list, 0);
          engine.play();
        }
        setActiveTab('home');
        return;
      }
      if (segment === 'track' && rawPath.length > 'track/'.length) {
        const targetSlugOrId = decodeURIComponent(rawPath.slice('track/'.length));
        if (!targetSlugOrId) return;
        const found = tracksRef.current.find((x) => x.id === targetSlugOrId || x.slug === targetSlugOrId);
        if (found) {
          engine.setQueue(tracksRef.current, Math.max(0, tracksRef.current.indexOf(found)));
          engine.play();
          setShowNowPlayingModal(true);
        } else if (isApiConfigured()) {
          try {
            const res = await fetch(apiUrl(`/api/v1/tracks/${encodeURIComponent(targetSlugOrId)}`));
            if (res.ok) {
              const d = (await res.json()) as { track?: Track };
              if (d.track) {
                engine.setQueue([d.track], 0);
                engine.play();
                setShowNowPlayingModal(true);
              }
            }
          } catch { /* ignore */ }
        }
        return;
      }
      if (segment !== 'auth') return;
      const t = parsed.params.get('token')?.trim() ?? '';
      if (!t || !isApiConfigured()) return;
      try {
        const res = await fetch(apiUrl('/api/v1/auth/me'), { headers: { ...authHeader(t) } });
        if (res.ok) {
          const d = (await res.json()) as { user?: Me };
          await persistSessionRef.current(t, d.user ?? null);
          setActiveTab('home');
        }
      } catch { /* ignore */ }
    }
    void Linking.getInitialURL().then(handleDeepLink);
    const sub = Linking.addEventListener('url', (ev) => { void handleDeepLink(ev.url); });
    return () => sub.remove();
  }, [engine, setActiveTab, persistSessionRef, tracksRef, setShowNowPlayingModal]);
}
