'use client';

import { useEffect, useState } from 'react';
import type { Track } from '@jamiomusic/core';
import { api } from '../api';
import { useLocale } from '../i18n';

interface RadioStation {
  slug: string;
  nameFa: string;
  nameEn: string;
  subtitleFa: string;
  subtitleEn: string;
  color: string;
  currentTrack: Track | null;
  queue: Track[];
}

export function LiveRadioStrip({ onPlayQueue }: { onPlayQueue: (tracks: Track[], index: number) => void }) {
  const { locale } = useLocale();
  const [stations, setStations] = useState<RadioStation[]>([]);

  useEffect(() => {
    void api.get<{ stations?: RadioStation[] }>('/radio/stations').then((r) => {
      if (r.ok && Array.isArray(r.data?.stations)) setStations(r.data.stations);
    });
  }, []);

  if (stations.length === 0) return null;
  const shown = stations.slice(0, 4);

  return (
    <section style={{ marginBottom: 24 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12 }}>
        <span className="jm-live-dot" />
        <h2 style={{ margin: 0, fontSize: 18, fontWeight: 800 }}>
          {locale === 'fa' ? 'رادیو ۲۴ ساعته زنده' : '24/7 Live Radio'}
        </h2>
      </div>
      <div
        className="jm-radio-grid"
        style={{ display: 'grid', gridTemplateColumns: `repeat(${Math.min(stations.length, 4)}, minmax(0, 1fr))`, gap: 12 }}
      >
        {shown.map((st) => (
          <button
            key={st.slug}
            type="button"
            disabled={st.queue.length === 0}
            className="jm-liquid-glass jm-magic-card"
            onClick={() => {
              if (st.queue.length > 0) {
                const idx = st.currentTrack ? Math.max(0, st.queue.findIndex((t) => t.id === st.currentTrack!.id)) : 0;
                onPlayQueue(st.queue, idx);
              }
            }}
            style={{
              textAlign: 'start',
              cursor: st.queue.length > 0 ? 'pointer' : 'not-allowed',
              opacity: st.queue.length > 0 ? 1 : 0.55,
              padding: 14,
              color: 'var(--fg)',
              fontFamily: 'inherit',
              borderColor: `${st.color}55`,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 11, fontWeight: 800, color: 'var(--danger)' }}>
                <span className="jm-live-dot" /> LIVE
              </span>
              <span style={{ fontSize: 12, color: 'var(--fg)', fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                <span aria-hidden="true" style={{ width: 7, height: 7, borderRadius: '50%', background: st.color }} />
                24/7
              </span>
            </div>
            <div style={{ fontWeight: 800, fontSize: 14, marginBottom: 4 }}>
              {locale === 'fa' ? st.nameFa : st.nameEn}
            </div>
            <div style={{
              fontSize: 12, color: 'var(--muted)',
              display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden',
              lineHeight: 1.45,
            }}>
              {st.currentTrack ? `${st.currentTrack.title} — ${st.currentTrack.artistName}` : (locale === 'fa' ? st.subtitleFa : st.subtitleEn)}
            </div>
          </button>
        ))}
      </div>
    </section>
  );
}
