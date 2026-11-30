'use client';

/**
 * Persistent transport bar — shown on every page that does not own a full player.
 *
 * The progress slider is a child component on purpose: the playhead ticks four
 * times a second and must not re-render the bar (or its buttons) with it.
 *
 * A small chevron toggles a compact "mini" mode: the dock shrinks to a narrow
 * bar with the cover, title and transport controls, while the seek bar and
 * secondary controls hide. Play/pause, previous and next are never lost, and
 * the expanded view stays the default.
 */
import { useState } from 'react';
import Image from 'next/image';
import { usePathname } from 'next/navigation';
import { usePlayer } from './player';
import { WaveformSeekBar } from './waveform-seek';
import { useLocale } from './i18n';
import { RadioButton } from './radio-button';
import { accentVars, useCoverAccent } from './cover-color';
import { SpectrumVisualizer } from './components/SpectrumVisualizer';

export function PlayerDock() {
  const pathname = usePathname() ?? '/';
  const { current, state, notice, endlessRadio, setEndlessRadio, toggle, next, prev, stop, preparingStream } = usePlayer();
  const { t } = useLocale();
  const [mini, setMini] = useState(false);
  // Called before the early return below: hooks cannot follow a bail-out.
  const accent = useCoverAccent(current?.coverUrl ?? null);

  const collapseLabel = t('dockCollapse');
  const expandLabel = t('dockExpand');

  // Home already renders the full player; the room page renders its own transport.
  if (!current || pathname === '/' || pathname.startsWith('/room')) return null;

  return (
    <div
      className={mini ? 'jm-dock jm-dock-mini jm-liquid-glass' : 'jm-dock jm-liquid-glass'}
      style={{ ...dock, ...(mini ? dockMini : null), ...accentVars(accent) }}
      role="region"
      aria-label={t('dockLabel')}
    >
      {/* Cover hosts are arbitrary (API media table); `unoptimized` keeps the
          original URL instead of routing it through Next's host allow-list. */}
      <Image
        src={current.coverUrl ?? '/icon.svg'}
        alt=""
        width={mini ? 34 : 44}
        height={mini ? 34 : 44}
        unoptimized
        loading="lazy"
        style={mini ? { ...cover, ...coverMini } : cover}
      />
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, alignItems: 'center' }}>
          <div style={{ minWidth: 0 }}>
            <div style={title}>{current.title}</div>
            {!mini && (
              <div style={muted}>
                {preparingStream && state.playing ? `${current.artistName} — ${t('preparingStream')}` : current.artistName}
              </div>
            )}
          </div>
          <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
            <button onClick={prev} data-jm-action="prev" style={iconBtn} aria-label={t('previousTrack')} title={t('previousTrack')}>⏮</button>
            <button
              onClick={toggle}
              data-jm-action="play-pause"
              style={{ ...playBtn, opacity: preparingStream && state.playing ? 0.75 : 1 }}
              aria-label={preparingStream && state.playing ? t('preparingStream') : state.playing ? t('pause') : t('play')}
              title={preparingStream && state.playing ? t('preparingStream') : state.playing ? t('pause') : t('play')}
              aria-busy={preparingStream && state.playing}
            >{preparingStream && state.playing ? '◌' : state.playing ? '⏸' : '▶'}</button>
            <button onClick={next} data-jm-action="next" style={iconBtn} aria-label={t('nextTrack')} title={t('nextTrack')}>⏭</button>
            {/* The chevron toggles compact mode; transport stays in both states. */}
            <button
              onClick={() => setMini((v) => !v)}
              style={iconBtn}
              aria-label={mini ? expandLabel : collapseLabel}
              title={mini ? expandLabel : collapseLabel}
              aria-expanded={!mini}
            >{mini ? '▴' : '▾'}</button>
            {!mini && <RadioButton track={current} style={{ ...iconBtn, padding: '4px 8px' }} />}
            {!mini && (
              <button
                type="button"
                onClick={() => setEndlessRadio(!endlessRadio)}
                style={{
                  ...iconBtn,
                  borderColor: endlessRadio ? 'var(--accent)' : 'var(--border)',
                  color: endlessRadio ? 'var(--accent)' : 'var(--muted)',
                }}
                aria-pressed={endlessRadio}
                title="رادیو هوشمند بی‌پایان"
              >∞</button>
            )}
            <button onClick={stop} style={iconBtn} aria-label={t('closePlayer')} title={t('closePlayer')}>✕</button>
          </div>
        </div>
        {!mini && (
          <>
            <div style={{ marginTop: 4 }}>
              <SpectrumVisualizer barCount={24} height={20} color="var(--jm-cover-accent, var(--accent))" />
            </div>
            <WaveformSeekBar
              trackId={current.id}
              max={current.duration || 100}
              label={t('seekPosition')}
              height={24}
              style={{ ...range, marginTop: 4 }}
            />
            {notice && <div style={noticeStyle} role="status">{notice}</div>}
          </>
        )}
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
/** Compact bar: narrower, tighter padding; transport buttons remain. */
/** Logical anchoring: the far edge stays unset so RTL and LTR both hug the
 *  reading start. `.jm-dock-mini` keeps the mobile override from re-adding it. */
const dockMini: React.CSSProperties = {
  insetInlineStart: 12, insetInlineEnd: 'auto', width: 320,
  padding: '6px 10px', gap: 9,
};
const cover: React.CSSProperties = { borderRadius: 8, objectFit: 'cover', background: 'var(--border)' };
const coverMini: React.CSSProperties = { borderRadius: 6 };
const title: React.CSSProperties = { fontWeight: 700, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' };
const muted: React.CSSProperties = { color: 'var(--muted)', fontSize: 12 };
const range: React.CSSProperties = { width: '100%', marginTop: 4, accentColor: 'var(--jm-cover-accent, var(--accent))' };
const iconBtn: React.CSSProperties = {
  background: 'transparent', color: 'var(--fg)', border: '1px solid var(--border)',
  borderRadius: 8, padding: '4px 9px', cursor: 'pointer', fontFamily: 'inherit', fontSize: 13,
};
const playBtn: React.CSSProperties = {
  background: 'var(--accent)', color: 'var(--on-accent)', border: 'none', borderRadius: 999,
  width: 34, height: 34, cursor: 'pointer', fontFamily: 'inherit', fontSize: 14,
};
const noticeStyle: React.CSSProperties = { color: 'var(--accent)', fontSize: 12, marginTop: 2 };
