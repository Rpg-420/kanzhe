'use client';

/**
 * A live "new tracks" pill.
 *
 * The API pushes `tracks` over Server-Sent Events whenever the catalogue grew
 * (a crawler ran, an admin imported, another replica wrote). Polling the page
 * would be wasteful and would still show stale rails, so the pill offers an
 * explicit refresh instead: the user decides when the view changes under them.
 *
 * EventSource reconnects on its own using the `retry:` value the server sends.
 */
import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useLocale } from './i18n';
import { API } from './api';

export function LiveUpdates() {
  const router = useRouter();
  const { t: tr, num } = useLocale();
  const [added, setAdded] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  // Keep a ref so the effect below can add up counts without re-subscribing.
  const total = useRef(0);

  useEffect(() => {
    // Nothing to subscribe to when the API origin is unknown (misconfigured build).
    if (!API || typeof window === 'undefined' || typeof EventSource === 'undefined') return;
    const source = new EventSource(`${API}/api/v1/events`);
    const onTracks = (event: MessageEvent) => {
      try {
        const payload = JSON.parse(event.data) as { added?: number };
        const count = Number(payload.added);
        if (!Number.isFinite(count) || count <= 0) return;
        total.current += count;
        setAdded(total.current);
      } catch {
        // A malformed frame must not break the connection.
      }
    };
    source.addEventListener('tracks', onTracks);
    return () => {
      source.removeEventListener('tracks', onTracks);
      source.close();
    };
  }, []);

  if (added === 0) return null;

  const label = added === 1 ? tr('liveNewTrackOne') : tr('liveNewTracks', { n: num(added) });
  return (
    <button
      type="button"
      onClick={() => {
        setRefreshing(true);
        window.dispatchEvent(new Event('jm-catalogue-changed'));
        router.refresh();
        // The server components re-render in place; the count is spent either way.
        total.current = 0;
        setAdded(0);
        setRefreshing(false);
      }}
      style={{
        position: 'fixed',
        insetInlineStart: 16,
        bottom: 16,
        zIndex: 60,
        display: 'inline-flex',
        alignItems: 'center',
        gap: 8,
        padding: '10px 14px',
        borderRadius: 999,
        border: '1px solid var(--border)',
        background: 'var(--accent)',
        color: 'var(--on-accent)',
        font: 'inherit',
        fontWeight: 700,
        fontSize: 13,
        cursor: 'pointer',
        boxShadow: 'var(--shadow-card)',
      }}
      aria-live="polite"
      aria-busy={refreshing}
    >
      {label}
    </button>
  );
}
