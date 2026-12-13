'use client';

/**
 * One of the two clocks beside a seek bar (elapsed / total).
 *
 * It is a component of its own on purpose: the playhead ticks four times a
 * second, and the bar's transport buttons must not re-render with it — only
 * this text node does. Shared by the home bar, the fullscreen player and the
 * dock so every player surface reports time the same way.
 */
import { formatDuration } from '@jamiomusic/core';
import { useLocale } from '../i18n';
import { usePlayerPosition } from '../player';

export function SeekClock({ max, which, className = 'jm-player-time' }: {
  max: number;
  which: 'elapsed' | 'total';
  className?: string;
}) {
  const position = usePlayerPosition();
  const { locale } = useLocale();
  const seconds = which === 'elapsed' ? Math.max(0, Math.floor(position)) : Math.max(0, Math.floor(max || 0));
  return (
    <span className={className}>
      <span dir="ltr">{formatDuration(seconds, locale)}</span>
    </span>
  );
}
