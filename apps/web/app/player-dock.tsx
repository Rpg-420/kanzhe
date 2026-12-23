'use client';

/**
 * Persistent transport bar - shown on every page that does not own a full player.
 *
 * It is the same three-zone player as the home bar: what is playing, the
 * transport with its seek and clocks, and the few actions worth a permanent
 * seat. The chevron collapses it to a compact bar (cover + transport), and the
 * queue drawer and the fullscreen player stay one click away.
 *
 * The clocks and the seek bar are separate components on purpose: the playhead
 * ticks four times a second and must not re-render the bar or its buttons.
 */
import { useEffect, useRef, useState } from 'react';
import Image from 'next/image';
import { usePathname } from 'next/navigation';
import { usePlayer } from './player';
import { WaveformSeekBar } from './waveform-seek';
import { useLocale } from './i18n';
import { RadioButton } from './radio-button';
import { accentVars, useCoverAccent } from './cover-color';
import { SeekClock } from './components/SeekClock';
import { useDialog } from './use-dialog';
import {
  IconChevronDown,
  IconChevronUp,
  IconClose,
  IconInfinity,
  IconList,
  IconMaximize,
  IconNext,
  IconPause,
  IconPlay,
  IconPrev,
  IconRepeat,
  IconShuffle,
} from './components/Icons';

export function PlayerDock() {
  const pathname = usePathname() ?? '/';
  const {
    current,
    queue,
    state,
    notice,
    error,
    playTrack,
    endlessRadio,
    setEndlessRadio,
    toggle,
    pause,
    next,
    prev,
    playAt,
    removeFromQueue,
    setShuffle,
    setRepeat,
    preparingStream,
  } = usePlayer();
  const { t, locale, num } = useLocale();
  // In an RTL page the row is mirrored, so the arrows must mirror with it: the
  // button on the left advances (left-pointing glyph), the one on the right goes
  // back (right-pointing glyph) - the same pairing the mobile player uses.
  const rtl = locale === 'fa';
  const [mini, setMini] = useState(false);
  // Dismissible: a transport bar that cannot be closed is a permanent banner.
  const [hidden, setHidden] = useState(false);
  useEffect(() => { setHidden(false); }, [current?.id]);
  const [showQueue, setShowQueue] = useState(false);
  const [showFullscreen, setShowFullscreen] = useState(false);
  const queueRef = useRef<HTMLDivElement>(null);
  const fullscreenRef = useRef<HTMLDivElement>(null);
  // Called before the early return below: hooks cannot follow a bail-out.
  const accent = useCoverAccent(current?.coverUrl ?? null);
  useDialog(queueRef, showQueue, () => setShowQueue(false));
  useDialog(fullscreenRef, showFullscreen, () => setShowFullscreen(false));

  const collapseLabel = t('dockCollapse');
  const expandLabel = t('dockExpand');

  // Home already renders the full player; the room page renders its own transport.
  // The admin panel is a workspace, not a listening surface: the dock stole a
  // strip of every screen, and its waveform fetch was rate-limited (429) while
  // an operator was reading a table.
  if (!current || hidden || pathname === '/' || pathname.startsWith('/room') || pathname.startsWith('/admin')) return null;

  const busy = preparingStream && state.playing;
  const playLabel = busy ? t('preparingStream') : state.playing ? t('pause') : t('play');
  const repeatLabel = state.repeat === 'one' ? t('repeatOne') : state.repeat === 'all' ? t('repeatAll') : t('repeatAction');

  return (
    <>
      {showQueue && (
        <div ref={queueRef} tabIndex={-1} className="jm-glass-card" style={queueDrawerStyle} role="dialog" aria-label={t('queueTitle', { n: num(queue.length) })}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
            <strong style={{ fontSize: 14 }}>{t('queueTitle', { n: num(queue.length) })}</strong>
            <button type="button" onClick={() => setShowQueue(false)} className="jm-tbtn" aria-label={t('close')}>
              <IconClose size={15} />
            </button>
          </div>
          <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: 6, maxHeight: 280, overflowY: 'auto' }}>
            {queue.map((item, idx) => {
              const active = item.id === current.id;
              return (
                <li
                  key={`${item.id}-${idx}`}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    padding: '6px 8px',
                    borderRadius: 10,
                    background: active ? 'color-mix(in srgb, var(--accent) 16%, transparent)' : 'transparent',
                    border: active ? '1px solid var(--accent)' : '1px solid transparent',
                  }}
                >
                  <button
                    type="button"
                    onClick={() => playAt(idx)}
                    style={{ flex: 1, minWidth: 0, textAlign: 'start', background: 'none', border: 0, color: 'inherit', cursor: 'pointer', padding: 0 }}
                  >
                    <div style={{ fontSize: 13, fontWeight: active ? 700 : 500, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      {item.title}
                    </div>
                    <div style={{ fontSize: 11, color: 'var(--muted)' }}>{item.artistName}</div>
                  </button>
                  {!active && (
                    <button
                      type="button"
                      onClick={() => removeFromQueue(item.id)}
                      className="jm-tbtn"
                      aria-label={t('removeFromQueue')}
                    >
                      <IconClose size={13} />
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {showFullscreen && (
        <div
          ref={fullscreenRef}
          tabIndex={-1}
          className="jm-fs"
          style={{ ...accentVars(accent), accentColor: 'var(--jm-cover-accent, var(--accent))' }}
          role="dialog"
          aria-modal="true"
          aria-label={t('nowPlaying')}
        >
          <div className="jm-fs-bg" style={{ backgroundImage: `url(${current.coverUrl ?? '/icon.svg'})` }} aria-hidden="true" />

          <header className="jm-fs-top">
            <span className="jm-badge">{t('nowPlaying')}</span>
            <button type="button" onClick={() => setShowFullscreen(false)} className="jm-tbtn" autoFocus aria-label={t('close')} title={t('close')}>
              <IconChevronDown size={20} />
            </button>
          </header>

          <div className="jm-fs-body">
            <section className="jm-fs-stage">
              <div className="jm-fs-art-wrap">
                <span className="jm-fs-art-glow" aria-hidden="true" />
                {/* Cover hosts are arbitrary; `unoptimized` keeps the original URL. */}
                <Image src={current.coverUrl ?? '/icon.svg'} alt="" width={380} height={380} unoptimized className="jm-fs-art" />
              </div>
              <div className="jm-fs-meta">
                <h2 className="jm-fs-title">{current.title || '–'}</h2>
                <p className="jm-fs-artist">{current.artistName || '–'}</p>
              </div>
            </section>

            <aside className="jm-fs-side">
              <div className="jm-fs-tabs">
                <button type="button" className="jm-fs-tab" aria-selected="true">{t('queueTitle', { n: num(queue.length) })}</button>
              </div>
              <div className="jm-fs-side-body">
                <ul className="jm-exp-queue-list">
                  {queue.map((item, idx) => (
                    <li key={`${item.id}-${idx}`} className="jm-exp-queue-row" data-active={item.id === current.id ? 'true' : undefined}>
                      <span className="jm-exp-queue-idx">{num(idx + 1)}</span>
                      <div className="jm-exp-queue-main">
                        <button type="button" onClick={() => playAt(idx)} className="jm-exp-queue-title-text">{item.title}</button>
                        <div className="jm-exp-queue-sub">{item.artistName}</div>
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            </aside>
          </div>

          <footer className="jm-fs-bottom">
            <div className="jm-fs-seek">
              <SeekClock max={current.duration || 100} which="elapsed" className="jm-fs-time" />
              <WaveformSeekBar
                trackId={current.id}
                max={current.duration || 100}
                label={t('seekPosition')}
                height={26}
                style={{ flex: 1, minWidth: 0, accentColor: 'var(--jm-cover-accent, var(--accent))' }}
              />
              <SeekClock max={current.duration || 100} which="total" className="jm-fs-time" />
            </div>
            <div className="jm-fs-transport">
              <button onClick={() => setShuffle(!state.shuffle)} aria-pressed={state.shuffle} className="jm-tbtn" aria-label={t('shuffleAction')} title={t('shuffleAction')}>
                <IconShuffle size={19} />
              </button>
              <button onClick={prev} className="jm-tbtn" aria-label={t('previousTrack')} title={t('previousTrack')}>
                {rtl ? <IconNext size={22} /> : <IconPrev size={22} />}
              </button>
              <button onClick={toggle} className="jm-tbtn jm-tbtn-play" aria-label={playLabel} title={playLabel} aria-busy={busy}>
                {state.playing ? <IconPause size={26} /> : <IconPlay size={26} />}
              </button>
              <button onClick={next} className="jm-tbtn" aria-label={t('nextTrack')} title={t('nextTrack')}>
                {rtl ? <IconPrev size={22} /> : <IconNext size={22} />}
              </button>
              <button
                onClick={() => setRepeat(state.repeat === 'off' ? 'all' : state.repeat === 'all' ? 'one' : 'off')}
                aria-pressed={state.repeat !== 'off'}
                className="jm-tbtn"
                aria-label={repeatLabel}
                title={repeatLabel}
              >
                <IconRepeat size={19} />
              </button>
            </div>
          </footer>
        </div>
      )}

      <div
        className={mini ? 'jm-player jm-player-mini' : 'jm-player'}
        style={accentVars(accent)}
        role="region"
        aria-label={t('dockLabel')}
      >
        {/* ── What is playing ─────────────────────────────────────────────── */}
        <div className="jm-player-info">
          <button
            type="button"
            onClick={() => setShowFullscreen(true)}
            className="jm-player-open"
            title={t('fullscreen')}
            aria-label={t('fullscreen')}
          >
            {/* Cover hosts are arbitrary (API media table); `unoptimized` keeps the
                original URL instead of routing it through Next's host allow-list. */}
            <Image
              src={current.coverUrl ?? '/icon.svg'}
              alt=""
              width={mini ? 40 : 52}
              height={mini ? 40 : 52}
              unoptimized
              loading="lazy"
              className="jm-player-cover"
            />
            <span className="jm-player-text">
              <span className="jm-player-title">{current.title || '–'}</span>
              <span className="jm-player-artist">
                {busy ? `${current.artistName} · ${t('preparingStream')}` : current.artistName}
              </span>
            </span>
          </button>
        </div>

        {/* ── Transport, with the seek directly under it ──────────────────── */}
        <div className="jm-player-center">
          <div className="jm-player-transport">
            <button
              onClick={() => setShuffle(!state.shuffle)}
              aria-pressed={state.shuffle}
              data-jm-action="shuffle"
              className="jm-tbtn jm-tbtn-alt"
              aria-label={t('shuffleAction')}
              title={t('shuffleAction')}
            >
              <IconShuffle size={17} />
            </button>
            <button onClick={prev} data-jm-action="prev" className="jm-tbtn" aria-label={t('previousTrack')} title={t('previousTrack')}>
              {rtl ? <IconNext size={19} /> : <IconPrev size={19} />}
            </button>
            <button
              onClick={toggle}
              data-jm-action="play-pause"
              className="jm-tbtn jm-tbtn-play"
              aria-label={playLabel}
              title={playLabel}
              aria-busy={busy}
              style={busy ? { opacity: 0.75 } : undefined}
            >
              {state.playing ? <IconPause size={22} /> : <IconPlay size={22} />}
            </button>
            <button onClick={next} data-jm-action="next" className="jm-tbtn" aria-label={t('nextTrack')} title={t('nextTrack')}>
              {rtl ? <IconPrev size={19} /> : <IconNext size={19} />}
            </button>
            <button
              onClick={() => setRepeat(state.repeat === 'off' ? 'all' : state.repeat === 'all' ? 'one' : 'off')}
              aria-pressed={state.repeat !== 'off'}
              className="jm-tbtn jm-tbtn-alt"
              aria-label={repeatLabel}
              title={repeatLabel}
            >
              <IconRepeat size={17} />
            </button>
          </div>
          <div className="jm-player-seek">
            <SeekClock max={current.duration || 100} which="elapsed" />
            <WaveformSeekBar
              trackId={current.id}
              max={current.duration || 100}
              label={t('seekPosition')}
              height={22}
              style={{ flex: 1, minWidth: 0, accentColor: 'var(--jm-cover-accent, var(--accent))' }}
            />
            <SeekClock max={current.duration || 100} which="total" />
          </div>
        </div>

        {/* ── The few actions worth a permanent seat ─────────────────────── */}
        <div className="jm-player-side">
          <button
            type="button"
            onClick={() => setShowQueue((v) => !v)}
            aria-expanded={showQueue}
            className="jm-tbtn"
            aria-label={t('queueTitle', { n: num(queue.length) })}
            title={t('queueTitle', { n: num(queue.length) })}
          >
            <IconList size={17} />
          </button>
          <RadioButton track={current} style={{ padding: '6px 10px', fontSize: 13, width: 'auto' }} />
          <button
            type="button"
            onClick={() => setEndlessRadio(!endlessRadio)}
            aria-pressed={endlessRadio}
            className="jm-tbtn"
            aria-label={t('endlessRadio')}
            title={t('endlessRadio')}
          >
            <IconInfinity size={18} />
          </button>
          <button onClick={() => setShowFullscreen(true)} className="jm-tbtn" aria-label={t('fullscreen')} title={t('fullscreen')}>
            <IconMaximize size={17} />
          </button>
          <button
            type="button"
            onClick={() => { pause(); setHidden(true); }}
            className="jm-tbtn"
            aria-label={t('close')}
            title={t('close')}
          >
            <IconClose size={16} />
          </button>
          {/* The chevron toggles compact mode; transport stays in both states. */}
          <button
            onClick={() => setMini((v) => !v)}
            className="jm-tbtn"
            aria-label={mini ? expandLabel : collapseLabel}
            title={mini ? expandLabel : collapseLabel}
            aria-expanded={!mini}
          >
            {mini ? <IconChevronUp size={17} /> : <IconChevronDown size={17} />}
          </button>
        </div>

        {notice && <div style={noticeStyle} role="status">{notice}</div>}
        {error && current && (
          <div style={{ ...noticeStyle, color: 'var(--danger-fg)', display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }} role="alert">
            <span>{error}</span>
            <button type="button" className="jm-ctl" onClick={() => playTrack(current)}>{t('retryAction')}</button>
          </div>
        )}
      </div>
    </>
  );
}

const noticeStyle: React.CSSProperties = { gridColumn: '1 / -1', color: 'var(--accent)', fontSize: 12 };
const queueDrawerStyle: React.CSSProperties = {
  position: 'fixed',
  insetInlineEnd: 16,
  bottom: 102,
  width: 'min(360px, calc(100vw - 32px))',
  zIndex: 60,
  padding: 14,
  borderRadius: 16,
  boxShadow: 'var(--shadow-card)',
};
