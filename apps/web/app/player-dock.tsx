'use client';

/**
 * Persistent transport bar — shown on every page that does not own a full player.
 *
 * The progress slider is a child component on purpose: the playhead ticks four
 * times a second and must not re-render the bar (or its buttons) with it.
 */
import { usePathname } from 'next/navigation';
import { usePlayer } from './player';
import { WaveformSeekBar } from './waveform-seek';
import { useLocale } from './i18n';
import { RadioButton } from './radio-button';
import { accentVars, useCoverAccent } from './cover-color';

export function PlayerDock() {
  const pathname = usePathname() ?? '/';
  const { current, state, notice, toggle, next, prev, stop } = usePlayer();
  const { t } = useLocale();
  // Called before the early return below: hooks cannot follow a bail-out.
  const accent = useCoverAccent(current?.coverUrl ?? null);

  // Home already renders the full player; the room page renders its own transport.
  if (!current || pathname === '/' || pathname.startsWith('/room')) return null;

  return (
    <div className="jm-dock" style={{ ...dock, ...accentVars(accent) }} role="region" aria-label={t('dockLabel')}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={current.coverUrl ?? '/icon.svg'} alt="" width={44} height={44} style={cover} />
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10 }}>
          <div style={{ minWidth: 0 }}>
            <div style={title}>{current.title}</div>
            <div style={muted}>{current.artistName}</div>
          </div>
          <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
            <button onClick={prev} data-jm-action="prev" style={iconBtn} aria-label={t('previousTrack')} title={t('previousTrack')}>⏮</button>
            <button onClick={toggle} data-jm-action="play-pause" style={playBtn} aria-label={state.playing ? t('pause') : t('play')}>{state.playing ? '⏸' : '▶'}</button>
            <button onClick={next} data-jm-action="next" style={iconBtn} aria-label={t('nextTrack')} title={t('nextTrack')}>⏭</button>
            <RadioButton track={current} style={{ ...iconBtn, padding: '4px 8px' }} />
            <button onClick={stop} style={iconBtn} aria-label={t('closePlayer')} title={t('closePlayer')}>✕</button>
          </div>
        </div>
        <WaveformSeekBar
          trackId={current.id}
          max={current.duration || 100}
          label={t('seekPosition')}
          height={24}
          style={{ ...range, marginTop: 4 }}
        />
        {notice && <div style={noticeStyle} role="status">{notice}</div>}
      </div>
    </div>
  );
}

const dock: React.CSSProperties = {
  position: 'fixed', insetInline: 12, bottom: 12, zIndex: 30,
  background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 14,
  padding: '10px 14px', display: 'flex', gap: 12, alignItems: 'center',
  boxShadow: '0 10px 34px rgba(0,0,0,.45)',
};
const cover: React.CSSProperties = { borderRadius: 8, objectFit: 'cover', background: 'var(--border)' };
const title: React.CSSProperties = { fontWeight: 700, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' };
const muted: React.CSSProperties = { color: 'var(--muted)', fontSize: 12 };
const range: React.CSSProperties = { width: '100%', marginTop: 4, accentColor: 'var(--jm-cover-accent, var(--accent))' };
const iconBtn: React.CSSProperties = {
  background: 'transparent', color: 'var(--fg)', border: '1px solid var(--border)',
  borderRadius: 8, padding: '4px 9px', cursor: 'pointer', fontFamily: 'inherit', fontSize: 13,
};
const playBtn: React.CSSProperties = {
  background: 'var(--accent)', color: '#04211d', border: 'none', borderRadius: 999,
  width: 34, height: 34, cursor: 'pointer', fontFamily: 'inherit', fontSize: 14,
};
const noticeStyle: React.CSSProperties = { color: 'var(--accent)', fontSize: 12, marginTop: 2 };
