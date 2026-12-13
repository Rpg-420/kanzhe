/**
 * kanzhe:// deep links: tab switches, mix/track playback and the
 * token-bearing auth link that logs the listener in from a browser.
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

export function useDeepLinks({
  engine, tracksRef, setActiveTab, setShowNowPlayingModal, persistSessionRef,
}: DeepLinkOptions): void {
  useEffect(() => {
    async function handleDeepLink(url: string | null) {
      if (!url) return;
      if (url.includes('kanzhe://explore')) {
        setActiveTab('explore');
        return;
      }
      if (url.includes('kanzhe://likes')) {
        setActiveTab('library');
        return;
      }
      if (url.includes('kanzhe://mix')) {
        const list = tracksRef.current;
        if (list.length > 0) {
          engine.setQueue(list, 0);
          engine.play();
        }
        setActiveTab('home');
        return;
      }
      const trackMatch = url.match(/jamiomusic:\/\/track\/([^/?#]+)/);
      if (trackMatch?.[1]) {
        const targetSlugOrId = decodeURIComponent(trackMatch[1]);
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
      if (!url.includes('kanzhe://auth')) return;
      const m = url.match(/[?&]token=([^&]+)/);
      const t = m?.[1] ? decodeURIComponent(m[1]) : '';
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
