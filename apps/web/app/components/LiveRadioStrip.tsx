'use client';

import { useEffect, useState } from 'react';
import type { Track } from '@jamiomusic/core';
import { api } from '../api';
import { useLocale } from '../i18n';
import { IconRadio } from './Icons';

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
    <section aria-label={locale === 'fa' ? 'رادیو ۲۴ ساعته' : '24/7 Radio'} style={{ display: 'flex', flexDirection: 'column', gap: 10, minWidth: 0, flex: 1 }}>
      <div className="jm-station-stack-head">
        <span className="jm-live-dot" aria-hidden="true" />
        <span>{locale === 'fa' ? 'رادیو ۲۴ ساعته' : '24/7 Radio'}</span>
        <span className="jm-section-count">
          {shown.length.toLocaleString(locale === 'fa' ? 'fa-IR' : 'en-US')}
          {locale === 'fa' ? ' ایستگاه' : ' stations'}
        </span>
      </div>
      {shown.map((st) => (
        <button
          key={st.slug}
          type="button"
          disabled={st.queue.length === 0}
          className="jm-station"
          onClick={() => {
            if (st.queue.length > 0) {
              const idx = st.currentTrack ? Math.max(0, st.queue.findIndex((t) => t.id === st.currentTrack!.id)) : 0;
              onPlayQueue(st.queue, idx);
            }
          }}
        >
          <span className="jm-station-cover" aria-hidden="true"><IconRadio size={20} /></span>
          <span style={{ minWidth: 0 }}>
            <span className="jm-station-name">{locale === 'fa' ? st.nameFa : st.nameEn}</span>
            <span className="jm-station-now">
              {st.currentTrack ? `${st.currentTrack.title} — ${st.currentTrack.artistName}` : (locale === 'fa' ? st.subtitleFa : st.subtitleEn)}
            </span>
          </span>
          <span className="jm-station-tag">{locale === 'fa' ? 'زنده' : 'Live'}</span>
        </button>
      ))}
    </section>
  );
}
