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
import { resolveStreamUrl } from '@jamiomusic/core';
import { API, api } from '../../api';
import { storageGet, storageJson, storageSet } from '../../storage';
import { LocaleToggle, useLocale } from '../../i18n';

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
    back: 'بازگشت به پادکستها',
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
  const [showId, setShowId] = useState('');
  const [token, setToken] = useState<string | null>(null);
  const [pins, setPins] = useState<OfflinePin[]>([]);
  const [pinnedUrls, setPinnedUrls] = useState<Set<string>>(new Set());
  const [msg, setMsg] = useState('');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    setShowId(params.get('id') ?? params.get('showId') ?? params.get('show') ?? '');
    setToken(storageGet('jm_token'));
    setPinnedUrls(new Set(readPins().map((p) => p.url)));
  }, []);

  useEffect(() => {
    const id = showId.trim();
    if (!id) {
      setMsg(s.idRequired);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    void api.get<Manifest>(`/podcasts/${encodeURIComponent(id)}/offline-manifest`).then((res) => {
      if (cancelled) return;
      if (res.ok && res.data) setPins(res.data.pins ?? []);
      else setMsg(res.error ?? tr('errLoad'));
      setLoading(false);
    });
    return () => { cancelled = true; };
  }, [showId, s, tr]);

  /**
   * The existing web pin mechanism: post the proxy URL to the shared worker,
   * then record the same `{ id, title, url }` shape page.tsx keeps in jm_pins.
   * No service-worker or cache code is duplicated here.
   */
  const pin = (entry: OfflinePin) => {
    const url = resolveStreamUrl(entry.url, API);
    const controller = navigator.serviceWorker?.controller;
    if (controller) {
      controller.postMessage({ type: 'jm-pin', url });
    } else {
      // First visit: the worker may be installed but not controlling yet.
      void navigator.serviceWorker?.ready
        .then((reg) => { reg.active?.postMessage({ type: 'jm-pin', url }); })
        .catch(() => {});
    }
    setPinnedUrls((prev) => new Set(prev).add(url));
    const next = [...readPins()];
    if (!next.some((p) => p.url === url)) {
      next.push({ id: entry.id, title: entry.title, url });
      storageSet('jm_pins', JSON.stringify(next));
    }
  };

  const pinAll = () => {
    for (const entry of pins) pin(entry);
    setMsg(s.sentAll(num(pins.length)));
  };

  return (
    <main id="main" style={wrap}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
        <Link href="/podcasts" style={{ color: 'var(--accent)' }}>{s.back}</Link>
        <LocaleToggle />
      </div>
      <h1 style={{ fontSize: 24, margin: '18px 0 6px' }}>{s.title}</h1>
      <p style={{ ...muted, margin: '0 0 16px' }}>{s.intro}</p>

      {!token && <p style={{ ...muted, fontSize: 13 }}>{tr('errUnauthorized')}</p>}
      {msg && <p style={note} role="status">{msg}</p>}
      {loading && <p style={muted}>{tr('loading')}</p>}

      {!loading && pins.length > 0 && (
        <>
          <button type="button" onClick={pinAll} style={primaryBtn} data-jm-action="podcast-offline-pin-all">
            {s.pinAll(num(pins.length))}
          </button>
          <ul style={{ listStyle: 'none', padding: 0, margin: '14px 0 0', display: 'grid', gap: 8 }}>
            {pins.map((entry) => {
              const url = resolveStreamUrl(entry.url, API);
              const isPinned = pinnedUrls.has(url);
              return (
                <li key={entry.id} style={{ ...card, display: 'flex', gap: 12, alignItems: 'center' }}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontWeight: 600 }}>{entry.title}</div>
                    <div style={{ ...muted, fontSize: 12, marginTop: 4 }}>{s.attachedTrack} {entry.id}</div>
                  </div>
                  <button
                    type="button"
                    onClick={() => pin(entry)}
                    disabled={isPinned}
                    style={isPinned ? doneBtn : ghostBtn}
                    data-jm-action="podcast-offline-pin"
                  >
                    {isPinned ? s.saved : tr('pinOfflineTitle')}
                  </button>
                </li>
              );
            })}
          </ul>
        </>
      )}
      {!loading && !msg && pins.length === 0 && <p style={muted}>{tr('noResults')}</p>}
    </main>
  );
}

const wrap: CSSProperties = { maxWidth: 720, marginInline: 'auto', padding: '36px 20px 140px' };
const card: CSSProperties = { background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 12, padding: '12px 16px' };
const muted: CSSProperties = { color: 'var(--muted)' };
const note: CSSProperties = { background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 8, padding: '10px 12px', fontSize: 13, margin: '0 0 14px' };
const primaryBtn: CSSProperties = { background: 'var(--accent)', border: 'none', borderRadius: 8, color: 'var(--on-accent)', cursor: 'pointer', fontFamily: 'inherit', fontSize: 13, padding: '9px 16px' };
const ghostBtn: CSSProperties = { background: 'transparent', border: '1px solid var(--border)', borderRadius: 8, color: 'var(--fg)', cursor: 'pointer', fontFamily: 'inherit', fontSize: 13, padding: '8px 12px' };
const doneBtn: CSSProperties = { ...ghostBtn, color: 'var(--muted)', cursor: 'default' };
