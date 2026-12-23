/**
 * kanzhe:// deep links: tab switches, mix/track playback and the
 * token-bearing auth link that logs the listener in from a browser.
 *
 * Registered schemes are `kanzhe` and `kanzhe.radio`; older builds shared
 * `jamiomusic://` links, so the same paths are still accepted from that scheme.
 */
import { useEffect } from 'react';
import { AppState, Linking, NativeModules } from 'react-native';
import { apiUrl, isApiConfigured } from '../../config';
import { consumeOAuthVerifier } from '../../oauth-pkce';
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

      if (segment === 'share') {
        const text = parsed.params.get('text')?.trim() ?? '';
        if (text && isApiConfigured()) {
          const parts = text.split(/\s+[-–—]\s+/);
          const title = (parts.length > 1 ? parts.slice(1).join(' - ') : text).trim().slice(0, 200);
          const artist = parts.length > 1 ? parts[0].trim().slice(0, 160) : '';
          try {
            await fetch(apiUrl('/api/v1/requests'), {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ title, artist }),
            });
          } catch { /* keep the app usable even when offline */ }
        }
        setActiveTab('explore');
        return;
      }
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
      if (!isApiConfigured()) return;
      let t = parsed.params.get('token')?.trim() ?? '';
      const code = parsed.params.get('code')?.trim() ?? '';
      if (!t && code) {
        const verifier = await consumeOAuthVerifier();
        if (verifier) {
          try {
            const res = await fetch(apiUrl('/api/v1/auth/oauth/exchange'), {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ code, verifier }),
            });
            if (res.ok) {
              const data = (await res.json()) as { token?: string };
              t = data.token?.trim() ?? '';
            }
          } catch { /* ignore */ }
        }
      }
      if (!t) return;
      try {
        const res = await fetch(apiUrl('/api/v1/auth/me'), { headers: { ...authHeader(t) } });
        if (res.ok) {
          const d = (await res.json()) as { user?: Me };
          await persistSessionRef.current(t, d.user ?? null);
          setActiveTab('home');
        }
      } catch { /* ignore */ }
    }
    const drainNativeShare = async () => {
      try {
        const jm = (NativeModules as { JamioMedia?: { consumeSharedText?: () => Promise<string> } }).JamioMedia;
        const text = await jm?.consumeSharedText?.();
        if (typeof text === 'string' && text.trim()) {
          await handleDeepLink(`kanzhe://share?text=${encodeURIComponent(text.trim().slice(0, 1000))}`);
        }
      } catch { /* share bridge unavailable */ }
    };
    void Linking.getInitialURL().then(handleDeepLink);
    void drainNativeShare();
    const appSub = AppState.addEventListener('change', (state) => { if (state === 'active') void drainNativeShare(); });
    const sub = Linking.addEventListener('url', (ev) => { void handleDeepLink(ev.url); });
    return () => { sub.remove(); appSub.remove(); };
  }, [engine, setActiveTab, persistSessionRef, tracksRef, setShowNowPlayingModal]);
}
