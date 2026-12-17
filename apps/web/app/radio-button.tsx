'use client';

/**
 * The "رادیو / Radio" action that sits on a track row.
 *
 * `GET /tracks/:id/radio` answers with the seed plus a list that already
 * excludes it, so the queue is simply `[seed, ...tracks]` — the seed stays at
 * index 0 and the radio keeps playing the song the listener pointed at.
 *
 * One request at a time: the in-flight guard is a ref, not React state, so a
 * double click in the same frame cannot start a second fetch (state would still
 * be false on the second click).
 */
import { useCallback, useRef, useState } from 'react';
import type { Track } from '@jamiomusic/core';
import { api } from './api';
import { useLocale } from './i18n';
import { usePlayer, type PlayerTrack } from './player';
import { IconRadio } from './components/Icons';

interface RadioButtonProps {
  track: PlayerTrack;
  /** Kept separate from the row's own controls so the page decides the spacing. */
  style?: React.CSSProperties;
}

export function RadioButton({ track, style }: RadioButtonProps) {
  const { t } = useLocale();
  const { playQueue, announce } = usePlayer();
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);

  const start = useCallback(async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try {
      const res = await api.get<{ seed: Track; tracks: Track[] }>(
        `/tracks/${encodeURIComponent(track.id)}/radio`,
        { limit: 20 },
      );
      if (!res.ok || !res.data) {
        announce(res.error ?? t('radioFailed'));
        return;
      }
      const seed: PlayerTrack = res.data.seed ?? track;
      const similar = (res.data.tracks ?? []).filter((x) => x && x.id !== seed.id);
      playQueue([seed, ...similar], 0);
      if (similar.length === 0) announce(t('radioEmpty'));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }, [announce, playQueue, t, track]);

  return (
    <button
      type="button"
      onClick={() => void start()}
      disabled={busy}
      aria-label={t('radioFor', { title: track.title })}
      aria-busy={busy}
      title={busy ? t('radioBuilding') : t('radioFor', { title: track.title })}
      style={{ ...btn, opacity: busy ? 0.6 : 1, ...style }}
    >
      <IconRadio size={16} /> {t('radio')}
    </button>
  );
}

const btn: React.CSSProperties = {
  background: 'transparent',
  color: 'var(--fg)',
  border: '1px solid var(--border)',
  borderRadius: 8,
  padding: '6px 12px',
  cursor: 'pointer',
  fontFamily: 'inherit',
};
