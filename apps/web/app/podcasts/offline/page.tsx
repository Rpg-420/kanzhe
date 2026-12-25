'use client';

/**
 * Podcast offline pins — the listener-facing half of the offline manifest.
 *
 * This page never talks to the service worker's cache directly: it asks the API
 * for the show's real, proxyable episodes and hands each proxy URL to the same
 * `jm-pin` message the player's pin button uses (apps/web/app/page.tsx), writing
 * the identical `jm_pins` localStorage entry. The service worker in
 * apps/web/public/sw.js does the actual downloading and range-served playback.
 *
 * Open as /podcasts/offline?id=<showId> (also accepts ?showId= or ?show=).
 */
import { useEffect, useState, type CSSProperties } from 'react';
import Link from 'next/link';
import { resolveStreamUrl } from '@kanzhe/core';
import { API, api } from '../../api';
import { storageGet, storageJson } from '../../storage';
import { pinAudio, reconcileAudio, savedAudio } from '../../offline-audio';
import { usePlayer } from '../../player';
import { LocaleToggle, useLocale } from '../../i18n';
import { IconPin } from '../../components/Icons';
import { useRoutingConfig } from '../../media-routing';

interface OfflinePin {
  id: string;
  title: string;
  url: string;
}

interface Manifest {
  showId: string;
  pins: OfflinePin[];
}

function readPins(): OfflinePin[] {
  const stored = storageJson<unknown>('jm_pins', []);
  return Array.isArray(stored) ? (stored as OfflinePin[]) : [];
}

/** Feature-specific copy not yet represented in the shared message catalog. */
const text = {
  fa: {
    back: 'بازگشت به پادکست‌ها',
    title: 'ذخیره آفلاین قسمتها',
    intro: 'تنها قسمتهایی که به آهنگ واقعی متصلاند و از طریق پروکسی قابل پخشاند ذخیره میشوند.',
    idRequired: 'شناسه پادکست را مشخص کنید (مثلاً ?id=شناسه).',
    pinAll: (n: string) => `ذخیره همه (${n})`,
    sentAll: (n: string) => `${n} قسمت برای ذخیره آفلاین ارسال شد.`,
    attachedTrack: 'آهنگ متصل:',
    saved: 'ذخیره شد',
  },
  en: {
    back: 'Back to podcasts',
    title: 'Save episodes offline',
    intro: 'Only episodes with a real attached track and a proxyable playback URL can be saved.',
    idRequired: 'Specify a podcast id (for example ?id=ID).',
    pinAll: (n: string) => `Save all (${n})`,
    sentAll: (n: string) => `${n} episodes were sent for offline saving.`,
    attachedTrack: 'Attached track:',
    saved: 'Saved',
  },
} as const;

export default function PodcastOfflinePage() {
  const { locale, t: tr, num } = useLocale();
  const s = text[locale];
  const player = usePlayer();
  const routing = useRoutingConfig();
  const [showId, setShowId] = useState('');
  const [queryReady, setQueryReady] = useState(false);
  // Without ?id this page is still useful: it is where the nav's «دانلودهای آفلاین»
  // points, so list what is already saved instead of dead-ending on an error.
  // Read localStorage after mount so SSR and the first client render agree.
  const [savedPins, setSavedPins] = useState<OfflinePin[]>([]);
  const [token, setToken] = useState<string | null>(null);
  const [pins, setPins] = useState<OfflinePin[]>([]);
  const [pinnedUrls, setPinnedUrls] = useState<Set<string>>(new Set());
  const [msg, setMsg] = useState('');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    setShowId(params.get('id') ?? params.get('showId') ?? params.get('show') ?? '');
    setToken(storageGet('jm_token'));
    const stored = readPins();
    setSavedPins(stored);
    setPinnedUrls(new Set(stored.map((p) => p.url)));
    setQueryReady(true);
    // Reconcile with the worker's media cache; evicted downloads must not stay
    // marked as saved/disabled.
    const syncPins = () => {
      const rows = savedAudio();
      setSavedPins(rows);
      setPinnedUrls(new Set(rows.map((p) => p.url)));
    };
    window.addEventListener('jm-pins-changed', syncPins);
    void reconcileAudio().then(syncPins).catch(() => {});
    return () => window.removeEventListener('jm-pins-changed', syncPins);
  }, []);

  useEffect(() => {
    if (!queryReady) return;
    const id = showId.trim();
    setMsg('');
    if (!id) {
      setPins([]);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    void api.get<Manifest>(`/podcasts/${encodeURIComponent(id)}/offline-manifest`).then((res) => {
      if (cancelled) return;
      if (res.ok && res.data) {
        setPins(res.data.pins ?? []);
        setMsg('');
      } else {
        setPins([]);
        setMsg(res.error ?? tr('errLoad'));
      }
      setLoading(false);
    });
    return () => { cancelled = true; };
  }, [queryReady, showId, tr]);

  // Without an id this page explains once that a podcast id is needed.
  useEffect(() => {
    if (!queryReady || showId.trim()) return;
    setMsg(s.idRequired);
  }, [queryReady, showId, s]);

  /**
   * The existing web pin mechanism: post the proxy URL to the shared worker,
   * then record the same `{ id, title, url }` shape page.tsx keeps in jm_pins.
   * No service-worker or cache code is duplicated here.
   */
  const pin = async (entry: OfflinePin) => {
    if (!storageGet('jm_token') && !routing.guestOfflineAllowed) {
      setMsg(tr('offlineSignInRequired'));
      return false;
    }
    try {
      const saved = await pinAudio({ id: entry.id, title: entry.title, artistName: '', streamUrl: entry.url, duration: 0, coverUrl: '' });
      setPinnedUrls((prev) => new Set(prev).add(saved.url));
      setSavedPins(readPins());
      return true;
    } catch (error) { setMsg(error instanceof Error ? error.message : tr('msgGenericError')); return false; }
  };
  const pinAll = async () => {
    let count = 0;
    for (const entry of pins) if (await pin(entry)) count += 1;
    setMsg(`${s.saved}: ${num(count)} / ${num(pins.length)}`);
  };

  return (
    <main id="main" className="jm-page">
      <header className="jm-page-head">
        <div>
          <h1 className="jm-page-title">{s.title}</h1>
          <p className="jm-page-sub">{s.intro}</p>
        </div>
        <span className="jm-page-actions">
          <Link href="/podcasts" className="jm-ctl">{s.back}</Link>
          <LocaleToggle />
        </span>
      </header>

      <div className="jm-tbar">
        {!token && <span className="jm-tbar-label">{tr('errUnauthorized')}</span>}
        <span className="jm-tbar-spacer" />
        {!loading && pins.length > 0 && (
          <button type="button" onClick={pinAll} className="jm-ctl" style={{ background: 'var(--accent)', borderColor: 'var(--accent)', color: 'var(--on-accent)' }} data-jm-action="podcast-offline-pin-all">
            <IconPin size={15} /> {s.pinAll(num(pins.length))}
          </button>
        )}
      </div>

      {queryReady && !showId.trim() && savedPins.length > 0 && (
        <section style={{ marginBlock: 16 }}>
          <h2 style={{ fontSize: 15, marginBlock: 8 }}>
            {s.saved} ({num(savedPins.length)})
          </h2>
          <ul className="jm-list">
            {savedPins.map((entry) => (
              <li key={entry.id} className="jm-row">
                <span className="jm-lib-art jm-lib-offline"><IconPin size={18} /></span>
                <button className="jm-ctl" onClick={() => player.playTrack({ id: entry.id, title: entry.title, artistName: '', streamUrl: entry.url, duration: 0, coverUrl: '' })}>{tr('play')}</button>
                <div className="jm-row-main">
                  <span className="jm-row-title">{entry.title}</span>
                  <span className="jm-row-sub">{entry.url.split('/').pop()?.slice(0, 30) ?? ''}</span>
                </div>
              </li>
            ))}
          </ul>
          <p style={muted}>{s.intro}</p>
        </section>
      )}

      {msg && <p style={note} role="status">{msg}</p>}
      {loading && (
        <div style={{ display: 'grid', gap: 8 }} role="status" aria-live="polite" aria-label={tr('loading')}>
          <div className="jm-skeleton" style={{ height: 52 }} />
          <div className="jm-skeleton" style={{ height: 52 }} />
        </div>
      )}

      {!loading && pins.length > 0 && (
        <ul className="jm-list">
          {pins.map((entry) => {
            const url = resolveStreamUrl(entry.url, API);
            const isPinned = pinnedUrls.has(url);
            return (
              <li key={entry.id} className="jm-row" data-active={isPinned ? 'true' : undefined}>
                <span className="jm-lib-art jm-lib-offline"><IconPin size={18} /></span>
                <div className="jm-row-main">
                  <span className="jm-row-title">{entry.title}</span>
                  <span className="jm-row-sub">{s.attachedTrack} {entry.id}</span>
                </div>
                <button
                  type="button"
                  onClick={() => pin(entry)}
                  disabled={isPinned}
                  aria-pressed={isPinned}
                  aria-label={isPinned ? s.saved : `${tr('pinOfflineTitle')}: ${entry.title}`}
                  className="jm-ctl"
                  style={isPinned ? { color: 'var(--muted)', cursor: 'default' } : undefined}
                  data-jm-action="podcast-offline-pin"
                >
                  {isPinned ? s.saved : tr('pinOfflineTitle')}
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {!loading && !msg && pins.length === 0 && <p style={muted}>{tr('noResults')}</p>}
    </main>
  );
}

const muted: CSSProperties = { color: 'var(--muted)' };
const note: CSSProperties = { background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 8, padding: '10px 12px', fontSize: 13, margin: '0 0 14px' };

