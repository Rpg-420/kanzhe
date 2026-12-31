'use client';

/**
 * Kanzhe Pro bottom player, end drawer (lyrics & queue), mini restore FAB and
 * the add-to-playlist modal. Mirrors the concept's markup and behaviours, wired
 * to the real shared player, likes, quality ladder and playlists API.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from './api';
import { openAuthModal, storageGet } from './storage';
import { useLyrics, useSleepRemaining } from './player-hooks';
import { useSleepTimer } from './sleep-timer';
import { usePlayer, usePlayerPosition, type PlayerTrack } from './player';
import { Cover } from './components/kanzhe-cover';
import { faDigits, fmtTime, durFa, readPlayerMode, showToast, totalMinutes } from './components/kanzhe-ui';

interface Variant {
  id: string;
  bitrate: number;
}

/** Speeds the dock offers; same set as the podcast players. */
const DOCK_SPEEDS = [1, 1.25, 1.5, 2] as const;

/** Persian label for a speed, e.g. `1.5` -> «۱٫۵×». */
const rateLabel = (value: number): string => `${faDigits(String(value)).replace('.', '٫')}×`;

interface SidePlaylist {
  id: string;
  title: string;
  coverUrl?: string | null;
  trackCount?: number;
  _count?: { items?: number };
}

function syncAppClasses(drawerOpen: boolean, hidden: boolean) {
  const app = document.getElementById('kz-app');
  if (!app) return;
  app.classList.toggle('drawer-closed', !drawerOpen);
  app.classList.toggle('player-hidden', hidden);
}

/* ── Seek row (subscribes to the 4×/s playhead on its own) ─────────────── */
function SeekRow({ duration, onSeek }: { duration: number; onSeek: (seconds: number) => void }) {
  const position = usePlayerPosition();
  const barRef = useRef<HTMLDivElement | null>(null);
  const [drag, setDrag] = useState<number | null>(null);
  const [hover, setHover] = useState<number | null>(null);

  // In RTL the rail starts at the right edge, so physical pointer positions and
  // arrow keys are mirrored relative to the page direction.
  const rtl = () => typeof document !== 'undefined'
    && getComputedStyle(document.documentElement).direction === 'rtl';

  const ratioAt = (clientX: number): number => {
    const rect = barRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return 0;
    const raw = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    return rtl() ? 1 - raw : raw;
  };

  const currentRatio = duration > 0 ? Math.max(0, Math.min(1, position / duration)) : 0;
  const shownRatio = drag ?? currentRatio;
  const pct = shownRatio * 100;
  const elapsed = drag !== null ? drag * duration : position;

  return (
    <div className="p-seek">
      <span className="tnum">{fmtTime(elapsed)}</span>
      <div
        ref={barRef}
        className={`p-bar${drag !== null ? ' dragging' : ''}`}
        role="slider"
        aria-label="جلو یا عقب بردن آهنگ"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(pct)}
        tabIndex={0}
        onPointerDown={(e) => {
          if (duration <= 0) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          const r = ratioAt(e.clientX);
          setDrag(r);
          setHover(r);
        }}
        onPointerMove={(e) => {
          if (duration <= 0) return;
          const r = ratioAt(e.clientX);
          setHover(r);
          if (drag !== null) setDrag(r);
        }}
        onPointerUp={(e) => {
          if (drag === null) return;
          const r = ratioAt(e.clientX);
          setDrag(null);
          onSeek(r * duration);
        }}
        onPointerCancel={() => setDrag(null)}
        onPointerLeave={() => { if (drag === null) setHover(null); }}
        onKeyDown={(e) => {
          if (duration <= 0) return;
          if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
            e.preventDefault();
            const forward = (e.key === 'ArrowLeft') === rtl();
            onSeek(Math.max(0, Math.min(duration, position + (forward ? 5 : -5))));
          }
        }}
      >
        {hover !== null && duration > 0 && (
          <span className="p-hover-tip tnum" style={{ insetInlineStart: `${hover * 100}%` }}>
            {fmtTime(hover * duration)}
          </span>
        )}
        <div className="p-track">
          <span className="p-buf" style={{ width: 0 }} />
          <i style={{ width: `${pct}%` }} />
          <span className="p-thumb" style={{ insetInlineStart: `${pct}%` }} />
        </div>
      </div>
      <span className="tnum">{fmtTime(duration)}</span>
    </div>
  );
}

/* ── Mobile hairline progress ───────────────────────────────────────────── */
function MobileProgress({ duration }: { duration: number }) {
  const position = usePlayerPosition();
  const pct = duration > 0 ? Math.max(0, Math.min(100, (position / duration) * 100)) : 0;
  // Decorative hairline only: the cover and title buttons open the full-screen
  // sheet, so this strip never swallows taps meant for the transport controls.
  return (
    <div className="p-mobile-prog" aria-hidden="true">
      <i style={{ width: `${pct}%` }} />
    </div>
  );
}

/** Range slider for the full-screen sheet (the dock's .p-seek row is hidden on mobile). */
function FullSeek({ duration, onSeek }: { duration: number; onSeek: (seconds: number) => void }) {
  const position = usePlayerPosition();
  const [drag, setDrag] = useState<number | null>(null);
  const max = Math.max(1, duration || 1);
  const value = Math.min(drag ?? position, max);
  return (
    <div className="np-seek" style={{ width: '100%', display: 'flex', flexDirection: 'column', gap: 6 }}>
      <input
        type="range"
        min={0}
        max={max}
        step={0.5}
        value={value}
        onChange={(e) => setDrag(Number(e.target.value))}
        onPointerUp={(e) => {
          const v = Number((e.target as HTMLInputElement).value);
          setDrag(null);
          onSeek(v);
        }}
        onTouchEnd={(e) => {
          const v = Number((e.target as HTMLInputElement).value);
          setDrag(null);
          onSeek(v);
        }}
        onKeyUp={(e) => {
          if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'Home' || e.key === 'End') {
            const v = Number((e.target as HTMLInputElement).value);
            setDrag(null);
            onSeek(v);
          }
        }}
        aria-label="جابه‌جایی زمان پخش"
        style={{ width: '100%', accentColor: 'var(--accent)', height: 28, colorScheme: 'dark' }}
      />
      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, color: 'var(--muted)' }}>
        <span className="tnum">{fmtTime(value)}</span>
        <span className="tnum">{fmtTime(duration)}</span>
      </div>
    </div>
  );
}

const npBtn: React.CSSProperties = {
  border: 0,
  color: 'var(--fg)',
  width: 46,
  height: 46,
  borderRadius: 14,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  cursor: 'pointer',
};

/* ── Lyrics list inside the drawer ──────────────────────────────────────── */
function DrawerLyrics({
  track,
  lyrics,
  sync,
  onSeek,
}: {
  track: PlayerTrack;
  lyrics: string | null;
  sync: Array<{ at: number; text: string }>;
  onSeek: (seconds: number) => void;
}) {
  const position = usePlayerPosition();
  const synced = sync.length > 0 && sync.some((l) => l.at > 0);
  let activeIdx = -1;
  if (synced) {
    for (let i = 0; i < sync.length; i++) {
      if (sync[i].at <= position + 0.2) activeIdx = i;
    }
  }
  const plainLines = useMemo(() => {
    if (sync.length > 0) return sync;
    if (!lyrics) return [];
    return lyrics
      .split(/\r?\n/)
      .map((line) => line.replace(/\[[^\]]*\]/g, '').trim())
      .filter(Boolean)
      .map((text) => ({ at: -1, text }));
  }, [sync, lyrics]);

  if (plainLines.length === 0) {
    return (
      <>
        <div className="queue-summary">
          <span>متن آهنگ · <b>{track.title}</b></span>
        </div>
        <div className="empty-state" style={{ padding: '22px 10px' }}>
          <b>متنی برای این آهنگ ثبت نشده است.</b>
        </div>
      </>
    );
  }

  return (
    <>
      <div className="queue-summary">
        <span>متن آهنگ · <b>{track.title}</b></span>
        <span className="tnum">{fmtTime(position)} از {fmtTime(track.duration)}</span>
      </div>
      {plainLines.map((line, i) => (
        <button
          key={`${i}-${line.at}`}
          type="button"
          className={`lyric-line${i === activeIdx ? ' active' : ''}`}
          onClick={() => {
            if (!synced || line.at < 0) return;
            const target = line.at;
            onSeek(target);
          }}
        >
          {line.text}
        </button>
      ))}
    </>
  );
}

/* ── Main dock ──────────────────────────────────────────────────────────── */
export function PlayerDock() {
  const player = usePlayer();
  const {
    current,
    queue,
    state,
    preparingStream,
    playAt,
    toggle,
    next,
    prev,
    seek,
    setShuffle,
    setRepeat,
    setQualityTier,
    adaptiveQuality,
    volume,
    muted,
    setVolume,
    toggleMute,
    error,
    pause,
    rate,
    setRate,
    gapless,
    setGapless,
    crossfade,
  } = player;

  const currentId = current?.id ?? null;
  const { parsedLyrics, lyrics } = useLyrics(currentId);
  const { sleepMinutes, setSleepMinutes, sleepEndsAt } = useSleepTimer(() => {
    pause();
    showToast('تایمر خواب تمام شد؛ پخش متوقف شد');
  });
  const sleepLeft = useSleepRemaining(sleepEndsAt);
  const [sleepOpen, setSleepOpen] = useState(false);
  const sleepBtnRef = useRef<HTMLButtonElement | null>(null);
  const sleepPopRef = useRef<HTMLDivElement | null>(null);
  const [speedOpen, setSpeedOpen] = useState(false);
  const speedBtnRef = useRef<HTMLButtonElement | null>(null);
  const speedPopRef = useRef<HTMLDivElement | null>(null);

  const [drawerOpen, setDrawerOpen] = useState(false);
  /** Full-screen mobile Now Playing sheet (opened by tapping the cover/title). */
  const [npOpen, setNpOpen] = useState(false);
  const [npLyrics, setNpLyrics] = useState(false);
  const isMobileViewport = () => typeof window !== 'undefined' && window.matchMedia('(max-width: 860px)').matches;
  /** On mobile the side drawer is hidden, so the same tap opens the full-screen sheet. */
  const openNow = (tab: 'lyrics' | 'queue' = 'lyrics') => {
    if (isMobileViewport()) { setNpLyrics(false); setNpOpen(true); }
    else openDrawer(tab);
  };
  const [drawerTab, setDrawerTab] = useState<'lyrics' | 'queue'>('lyrics');
  const [dismissed, setDismissed] = useState(false);
  const [pmode, setPmode] = useState<'pinned' | 'auto'>('pinned');

  const [liked, setLiked] = useState(false);
  const [authTick, setAuthTick] = useState(0);

  const [variants, setVariants] = useState<Variant[]>([]);
  const [tierIdx, setTierIdx] = useState<number | null>(null);

  const [addOpen, setAddOpen] = useState(false);
  const [addTarget, setAddTarget] = useState<PlayerTrack | null>(null);
  const [addPlaylists, setAddPlaylists] = useState<SidePlaylist[]>([]);
  const [addBusy, setAddBusy] = useState<string | null>(null);
  const [newTitle, setNewTitle] = useState('');
  const [addLoading, setAddLoading] = useState(false);

  const mutedRef = useRef(muted);
  mutedRef.current = muted;

  // player mode from the shared setting
  useEffect(() => {
    const sync = () => setPmode(readPlayerMode());
    sync();
    window.addEventListener('jm-pmode-changed', sync);
    return () => window.removeEventListener('jm-pmode-changed', sync);
  }, []);

  // dismiss resets when the track changes
  useEffect(() => { setDismissed(false); }, [currentId]);

  // auth changes re-check the like state
  useEffect(() => {
    const sync = () => setAuthTick((n) => n + 1);
    window.addEventListener('jm-auth-changed', sync);
    return () => window.removeEventListener('jm-auth-changed', sync);
  }, []);

  // apply classes to #kz-app
  const hidden = !current || dismissed || (pmode === 'auto' && !state.playing);
  useEffect(() => {
    syncAppClasses(drawerOpen, hidden);
  }, [drawerOpen, hidden, currentId]);
  useEffect(() => {
    return () => {
      const app = document.getElementById('kz-app');
      app?.classList.add('drawer-closed');
      app?.classList.remove('player-hidden');
    };
  }, []);

  // Escape closes overlays
  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key !== 'Escape') return;
      if (sleepOpen) setSleepOpen(false);
      else if (speedOpen) setSpeedOpen(false);
      else if (addOpen) setAddOpen(false);
      else if (drawerOpen) setDrawerOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [addOpen, drawerOpen, sleepOpen, speedOpen]);

  // Sleep-timer popover closes on outside click.
  useEffect(() => {
    if (!sleepOpen) return;
    const onDown = (ev: MouseEvent) => {
      const target = ev.target as Node;
      if (sleepPopRef.current?.contains(target) || sleepBtnRef.current?.contains(target)) return;
      setSleepOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [sleepOpen]);

  // Speed/gapless popover closes on outside click, mirroring the sleep timer.
  useEffect(() => {
    if (!speedOpen) return;
    const onDown = (ev: MouseEvent) => {
      const target = ev.target as Node;
      if (speedPopRef.current?.contains(target) || speedBtnRef.current?.contains(target)) return;
      setSpeedOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [speedOpen]);

  // like state
  useEffect(() => {
    if (!currentId || !storageGet('jm_token')) {
      setLiked(false);
      return;
    }
    let cancelled = false;
    const pid = storageGet('jm_profile');
    const path = pid ? `/profiles/${pid}/likes` : '/likes';
    void api.get<{ tracks?: Array<{ id: string }> }>(path).then((res) => {
      if (cancelled) return;
      setLiked(Boolean(res.ok && (res.data?.tracks ?? []).some((t) => t.id === currentId)));
    });
    return () => { cancelled = true; };
  }, [currentId, authTick]);

  // quality ladder for the current track
  useEffect(() => {
    setTierIdx(null);
    setQualityTier(null);
    if (!currentId) {
      setVariants([]);
      return;
    }
    let cancelled = false;
    void api.get<{ variants?: Variant[] }>(`/tracks/${currentId}/variants`).then((res) => {
      if (!cancelled) setVariants(res.ok ? (res.data?.variants ?? []) : []);
    });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentId]);

  const toggleLike = useCallback(async () => {
    if (!current || !storageGet('jm_token')) {
      openAuthModal();
      return;
    }
    const nextLiked = !liked;
    setLiked(nextLiked);
    const pid = storageGet('jm_profile');
    const res = pid
      ? nextLiked
        ? await api.put(`/profiles/${pid}/likes/${current.id}`)
        : await api.del(`/profiles/${pid}/likes/${current.id}`)
      : nextLiked
        ? await api.post(`/tracks/${current.id}/like`)
        : await api.del(`/tracks/${current.id}/like`);
    if (!res.ok) {
      setLiked(!nextLiked);
      showToast(res.error || 'ثبت پسندیده انجام نشد');
      return;
    }
    window.dispatchEvent(new Event('jm-likes-changed'));
    showToast(nextLiked ? 'به آهنگ‌های پسندیده اضافه شد' : 'از آهنگ‌های پسندیده حذف شد');
  }, [current, liked]);

  const cycleQuality = () => {
    if (variants.length === 0) {
      showToast('برای این آهنگ کیفیت جایگزینی ثبت نشده است');
      return;
    }
    const nextIdx = tierIdx === null ? 0 : tierIdx + 1 < variants.length ? tierIdx + 1 : null;
    setTierIdx(nextIdx);
    setQualityTier(nextIdx === null ? null : variants[nextIdx].id);
  };

  const qualityLabel = (() => {
    const kbpsOf = (b: number) => {
      const n = Number(b) || 0;
      return Math.round(n > 999 ? n / 1000 : n);
    };
    if (tierIdx !== null && variants[tierIdx]) return `${faDigits(kbpsOf(variants[tierIdx].bitrate))} کیلوبیت`;
    if (adaptiveQuality?.bitrate) return `${faDigits(kbpsOf(adaptiveQuality.bitrate))} کیلوبیت`;
    if (current?.qualityBitrate) return `${faDigits(kbpsOf(current.qualityBitrate))} کیلوبیت`;
    return 'کیفیت خودکار';
  })();

  const openDrawer = (tab: 'lyrics' | 'queue') => {
    if (drawerOpen && drawerTab === tab) {
      setDrawerOpen(false);
      return;
    }
    setDrawerTab(tab);
    setDrawerOpen(true);
  };

  const openAddModal = () => {
    if (!current) return;
    if (!storageGet('jm_token')) {
      openAuthModal();
      return;
    }
    setAddTarget(current);
    setNewTitle('');
    setAddOpen(true);
    setAddLoading(true);
    void api.get<{ playlists?: SidePlaylist[] }>('/playlists').then((res) => {
      setAddPlaylists(res.ok ? (res.data?.playlists ?? []) : []);
      setAddLoading(false);
    });
  };

  const addToPlaylist = async (playlistId: string) => {
    if (!addTarget) return;
    setAddBusy(playlistId);
    const res = await api.post(`/playlists/${playlistId}/items`, { trackId: addTarget.id });
    setAddBusy(null);
    if (!res.ok) {
      showToast(res.error || 'افزودن به پلی‌لیست انجام نشد');
      return;
    }
    window.dispatchEvent(new Event('jm-pl-changed'));
    showToast(`«${addTarget.title}» به پلی‌لیست اضافه شد`);
    setAddOpen(false);
  };

  const createAndAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!addTarget) return;
    const title = newTitle.trim();
    if (!title) return;
    setAddBusy('__new__');
    const created = await api.post<{ playlist?: SidePlaylist }>('/playlists', { title });
    if (!created.ok || !created.data?.playlist) {
      setAddBusy(null);
      showToast(created.error || 'ساخت پلی‌لیست انجام نشد');
      return;
    }
    const id = created.data.playlist.id;
    const added = await api.post(`/playlists/${id}/items`, { trackId: addTarget.id });
    setAddBusy(null);
    if (!added.ok) {
      showToast(added.error || 'پلی‌لیست ساخته شد اما افزودن آهنگ انجام نشد');
      return;
    }
    window.dispatchEvent(new Event('jm-pl-changed'));
    showToast(`«${title}» ساخته شد و آهنگ به آن اضافه شد`);
    setAddOpen(false);
  };

  const queueActiveIdx = current ? queue.findIndex((t) => t.id === current.id) : -1;
  const queueMinutes = totalMinutes(queue);
  const playing = state.playing;

  // volume helpers
  const volPct = Math.round((muted ? 0 : volume) * 100);
  const volRef = useRef<HTMLDivElement | null>(null);
  const volDragRef = useRef(false);
  const volFromX = (clientX: number) => {
    const rect = volRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return;
    const r = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    setVolume(r);
  };

  return (
    <>
      {/* ── End drawer: lyrics & queue ── */}
      <div className="drawer" id="playerDrawer" role="dialog" aria-label="متن آهنگ و صف پخش">
        <div className="drawer-head">
          <div className="drawer-tabs">
            <button
              type="button"
              className={`drawer-tab${drawerTab === 'lyrics' ? ' active' : ''}`}
              onClick={() => setDrawerTab('lyrics')}
            >
              متن آهنگ
            </button>
            <button
              type="button"
              className={`drawer-tab${drawerTab === 'queue' ? ' active' : ''}`}
              onClick={() => setDrawerTab('queue')}
            >
              صف پخش
            </button>
          </div>
          <button type="button" className="drawer-close" onClick={() => setDrawerOpen(false)} title="بستن" aria-label="بستن متن و صف پخش">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M18 6 6 18M6 6l12 12" /></svg>
          </button>
        </div>

        <div className="drawer-now">
          <div className="drawer-now-art">
            <Cover src={current?.coverUrl} alt="" seed={current?.title ?? 'کانژه'} />
          </div>
          <div className="drawer-now-meta">
            <b>{current?.title || 'ترکی برای پخش انتخاب نشده'}</b>
            <small>{current ? current.artistName : 'از خانه یا کتابخانه یک آهنگ انتخاب کن'}</small>
          </div>
        </div>

        <div className="drawer-scroll" id="drawerContent">
          {!current ? (
            <div className="empty-state" style={{ padding: '22px 10px' }}>
              <b>هنوز آهنگی در حال پخش نیست.</b>
            </div>
          ) : drawerTab === 'lyrics' ? (
            <DrawerLyrics
              track={current}
              lyrics={lyrics}
              sync={parsedLyrics as Array<{ at: number; text: string }>}
              onSeek={(s) => seek(s)}
            />
          ) : (
            <>
              <div className="queue-summary">
                <span>صف پخش · <b className="tnum">{faDigits(queue.length)}</b> آهنگ · <span className="tnum">{durFa(queueMinutes)}</span></span>
                <button
                  type="button"
                  className="back-link"
                  style={{ minHeight: 28, paddingInline: 8, fontSize: 11 }}
                  onClick={() => setShuffle(!state.shuffle)}
                >
                  {state.shuffle ? 'پخش به‌هم‌ریخته' : 'پخش با ترتیب'}
                </button>
              </div>
              {queue.map((t, i) => (
                <button
                  key={`${t.id}-${i}`}
                  type="button"
                  className={`qitem${i === queueActiveIdx ? ' active' : ''}`}
                  onClick={() => playAt(i)}
                >
                  <span className="pl-thumb">
                    <Cover src={t.coverUrl} alt="" seed={t.title} />
                  </span>
                  <span className="qitem-meta">
                    <b>{t.title}</b>
                    <small>{t.artistName} · {fmtTime(t.duration)}</small>
                  </span>
                </button>
              ))}
            </>
          )}
        </div>
      </div>

      {/* ── Bottom player ── */}
      <footer className={`player${playing ? ' is-playing' : ''}`} aria-label="پخش‌کننده">
        <div className={`p-now${playing ? ' active' : ''}`}>
          <button type="button" className="p-cover-btn" onClick={() => openNow('lyrics')} title="متن آهنگ" aria-label="متن آهنگ">
            <Cover src={current?.coverUrl} alt={current ? `کاور ${current.title}` : ''} seed={current?.title ?? 'کانژه'} />
          </button>
          <div className="p-meta-wrap">
            <button type="button" className="p-meta-btn" onClick={() => openNow('lyrics')} title="نمایش متن آهنگ">
              <b>{current?.title || 'ترکی برای پخش انتخاب نشده'}</b>
              <small>
                {current
                  ? preparingStream
                    ? 'در حال آماده‌سازی جریان…'
                    : current.artistName
                  : 'از خانه یک آهنگ انتخاب کن'}
              </small>
            </button>
          </div>
          <div className="p-actions">
            <button
              ref={sleepBtnRef}
              type="button"
              className={`p-btn${sleepMinutes > 0 ? ' toggle-on' : ''}`}
              onClick={() => setSleepOpen((v) => !v)}
              title={sleepMinutes > 0 ? `تایمر خواب: ${fmtTime(sleepLeft)}` : 'تایمر خواب'}
              aria-label="تایمر خواب"
              aria-expanded={sleepOpen}
              aria-controls="playerSleepPop"
              disabled={!current}
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round">
                <path d="M20.5 14.2A8.5 8.5 0 0 1 9.8 3.5a8.5 8.5 0 1 0 10.7 10.7Z" />
              </svg>
            </button>
            <button
              type="button"
              className={`p-btn${liked ? ' on' : ''}`}
              onClick={() => void toggleLike()}
              title="پسندیدن"
              aria-label="پسندیدن"
              aria-pressed={liked}
              disabled={!current}
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill={liked ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.85" strokeLinejoin="round">
                <path d="M12 20.5C6.8 16.9 3.5 13.5 3.5 9.6 3.5 6.8 5.6 4.8 8.1 4.8c1.6 0 3.1.8 3.9 2.1.8-1.3 2.3-2.1 3.9-2.1 2.5 0 4.6 2 4.6 4.8 0 3.9-3.3 7.3-8.5 10.9Z" />
              </svg>
            </button>
            <button
              type="button"
              className="p-btn"
              onClick={openAddModal}
              title="افزودن به پلی‌لیست"
              aria-label="افزودن به پلی‌لیست"
              disabled={!current}
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round">
                <circle cx="12" cy="12" r="9" />
                <path d="M12 8v8M8 12h8" />
              </svg>
            </button>
          </div>
        </div>

        <div className="p-center">
          <div className="p-transport">
            <button
              type="button"
              className={`p-btn${state.shuffle ? ' toggle-on' : ''}`}
              data-jm-action="shuffle"
              onClick={() => setShuffle(!state.shuffle)}
              title="پخش به‌هم‌ریخته"
              aria-label="پخش به‌هم‌ریخته"
              aria-pressed={state.shuffle}
            >
              <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round">
                <path d="M16 3h5v5M4 20 21 3M21 16v5h-5M15 15l6 6M4 4l5 5" />
              </svg>
            </button>
            <button type="button" className="p-btn" onClick={() => prev()} data-jm-action="prev" title="پیشین" aria-label="آهنگ قبلی" disabled={!current}>
              <svg width="19" height="19" viewBox="0 0 24 24" fill="currentColor"><path d="M6 6h2.2v12H6zm3.8 6L19 6v12z" /></svg>
            </button>
            <button
              type="button"
              className="p-play"
              onClick={() => toggle()}
              data-jm-action="play-pause"
              title={playing ? 'توقف (Space)' : 'پخش (Space)'}
              aria-label={playing ? 'توقف' : 'پخش'}
              disabled={!current}
            >
              {playing ? (
                <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><path d="M7 5h3.6v14H7zM13.4 5H17v14h-3.6z" /></svg>
              ) : (
                <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><path d="M7 4v16l13-8z" /></svg>
              )}
            </button>
            <button type="button" className="p-btn" onClick={() => next()} data-jm-action="next" title="بعدی" aria-label="آهنگ بعدی" disabled={!current}>
              <svg width="19" height="19" viewBox="0 0 24 24" fill="currentColor"><path d="M15.8 6H18v12h-2.2zM5 6l9.2 6L5 18z" /></svg>
            </button>
            <button
              type="button"
              className={`p-btn${state.repeat !== 'off' ? ' toggle-on' : ''}`}
              data-jm-action="repeat"
              onClick={() => setRepeat(state.repeat === 'off' ? 'all' : state.repeat === 'all' ? 'one' : 'off')}
              title="تکرار پخش"
              aria-label="تکرار پخش"
            >
              <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round">
                <path d="m17 2 4 4-4 4M3 11v-1a4 4 0 0 1 4-4h14M7 22l-4-4 4-4M21 13v1a4 4 0 0 1-4 4H3" />
              </svg>
              <span className="rep-one" hidden={state.repeat !== 'one'}>۱</span>
            </button>
            <button
              ref={speedBtnRef}
              type="button"
              className={`p-btn p-rate-btn${rate !== 1 ? ' toggle-on' : ''}`}
              onClick={() => setSpeedOpen((v) => !v)}
              title={`سرعت پخش: ${rateLabel(rate)}`}
              aria-label="سرعت پخش"
              aria-expanded={speedOpen}
              aria-controls="playerSpeedPop"
              disabled={!current}
            >
              <span className="p-rate-val tnum">{rateLabel(rate)}</span>
            </button>
          </div>
          <SeekRow duration={current?.duration ?? 0} onSeek={(s) => seek(s)} />
        </div>

        <div className="p-end">
          <button type="button" className="qbadge tnum" onClick={cycleQuality} title="کیفیت جریان" aria-label="کیفیت جریان">
            {qualityLabel}
          </button>
          <button
            type="button"
            className={`p-btn${drawerOpen && drawerTab === 'lyrics' ? ' on' : ''}`}
            onClick={() => openDrawer('lyrics')}
            title="متن آهنگ"
            aria-label="متن آهنگ"
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round">
              <path d="M9 18V5l12-2v13" />
              <circle cx="6" cy="18" r="3" />
              <circle cx="18" cy="16" r="3" />
            </svg>
          </button>
          <button
            type="button"
            className={`p-btn${drawerOpen && drawerTab === 'queue' ? ' on' : ''}`}
            onClick={() => openDrawer('queue')}
            title="صف پخش"
            aria-label="صف پخش"
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round">
              <path d="M4 6h16M4 12h12M4 18h8M17 14l4 2.5L17 19z" />
            </svg>
          </button>
          <div className="vol-wrap">
            <button
              type="button"
              className="p-btn"
              onClick={toggleMute}
              title="بی‌صدا یا باصدا (M)"
              aria-label={muted ? 'باصدا کردن' : 'بی‌صدا کردن'}
            >
              {muted || volume === 0 ? (
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M11 5 6 9H2v6h4l5 4z" />
                  <path d="m16 9 6 6M22 9l-6 6" />
                </svg>
              ) : volume < 0.5 ? (
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M11 5 6 9H2v6h4l5 4z" />
                  <path d="M15.5 8.5a5 5 0 0 1 0 7" />
                </svg>
              ) : (
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M11 5 6 9H2v6h4l5 4z" />
                  <path d="M15.5 8.5a5 5 0 0 1 0 7M19 5a10 10 0 0 1 0 14" />
                </svg>
              )}
            </button>
            <div
              ref={volRef}
              className="vol-bar"
              role="slider"
              aria-label="بلندی صدا"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={volPct}
              tabIndex={0}
              onPointerDown={(e) => {
                e.currentTarget.setPointerCapture(e.pointerId);
                volDragRef.current = true;
                volFromX(e.clientX);
              }}
              onPointerMove={(e) => { if (volDragRef.current) volFromX(e.clientX); }}
              onPointerUp={() => { volDragRef.current = false; }}
              onPointerCancel={() => { volDragRef.current = false; }}
              onKeyDown={(e) => {
                if (e.key === 'ArrowLeft') { e.preventDefault(); setVolume(Math.max(0, volume - 0.05)); }
                if (e.key === 'ArrowRight') { e.preventDefault(); setVolume(Math.min(1, volume + 0.05)); }
              }}
            >
              <div className="vol-track">
                <i style={{ width: `${volPct}%` }} />
                <span className="vol-thumb" style={{ insetInlineStart: `${volPct}%` }} />
              </div>
            </div>
          </div>
          <button
            type="button"
            className="p-hide-btn"
            onClick={() => setDismissed(true)}
            title="پنهان کردن پخش‌کننده"
            aria-label="پنهان کردن پخش‌کننده"
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M18 6 6 18M6 6l12 12" /></svg>
          </button>
        </div>

        {sleepOpen && (
          <div ref={sleepPopRef} id="playerSleepPop" className="p-sleep-pop" role="dialog" aria-label="تایمر خواب">
            <div className="p-sleep-head">
              <b>تایمر خواب</b>
              <span className="tnum">{sleepMinutes > 0 ? fmtTime(sleepLeft) : 'خاموش'}</span>
            </div>
            <div className="p-sleep-opts">
              {[15, 30, 45, 60].map((minutes) => (
                <button
                  key={minutes}
                  type="button"
                  className={`p-sleep-opt${sleepMinutes === minutes ? ' active' : ''}`}
                  aria-pressed={sleepMinutes === minutes}
                  onClick={() => {
                    setSleepMinutes(minutes);
                    setSleepOpen(false);
                    showToast(`تایمر خواب برای ${faDigits(minutes)} دقیقه تنظیم شد`);
                  }}
                >
                  {faDigits(minutes)} دقیقه
                </button>
              ))}
              <button
                type="button"
                className="p-sleep-opt"
                disabled={sleepMinutes === 0}
                onClick={() => {
                  setSleepMinutes(0);
                  setSleepOpen(false);
                  showToast('تایمر خواب خاموش شد');
                }}
              >
                خاموش کردن
              </button>
            </div>
          </div>
        )}

        {speedOpen && (
          <div ref={speedPopRef} id="playerSpeedPop" className="p-sleep-pop p-speed-pop" role="dialog" aria-label="سرعت پخش و گاپلس">
            <div className="p-sleep-head">
              <b>سرعت پخش</b>
              <span className="tnum">{rateLabel(rate)}</span>
            </div>
            <div className="p-sleep-opts" role="group" aria-label="سرعت پخش">
              {DOCK_SPEEDS.map((value) => (
                <button
                  key={value}
                  type="button"
                  className={`p-sleep-opt${rate === value ? ' active' : ''}`}
                  aria-pressed={rate === value}
                  onClick={() => setRate(value)}
                >
                  {rateLabel(value)}
                </button>
              ))}
            </div>
            <label className="p-gapless-row">
              <input
                type="checkbox"
                checked={gapless}
                onChange={(e) => setGapless(e.target.checked)}
                aria-label="پخش بی‌وقفه (گاپلس)"
              />
              <span>پخش بی‌وقفه (گاپلس)</span>
            </label>
            <p className="p-speed-hint">
              {crossfade > 0
                ? 'گاپلس فقط وقتی محو تدریجی خاموش باشد اجرا می‌شود.'
                : 'برای تست، یک پلی‌لیست یا آلبوم را پخش کن؛ انتقال ترک‌ها باید بدون سکوت و با همین سرعت باشد.'}
            </p>
          </div>
        )}

        {error && (
          <div className="p-error" role="alert" aria-live="assertive">
            <span>{error}</span>
            <button type="button" className="p-error-retry" onClick={() => toggle()} disabled={!current}>
              تلاش دوباره
            </button>
          </div>
        )}

        <MobileProgress duration={current?.duration ?? 0} />
      </footer>

      {npOpen && current && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="پخش‌کننده تمام‌صفحه"
          className="np-sheet"
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 100000,
            display: 'flex',
            flexDirection: 'column',
            background: 'linear-gradient(180deg, var(--bg) 0%, var(--card) 100%)',
            padding: '16px 18px 26px',
            gap: 12,
            overflow: 'auto',
            direction: 'rtl',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <button type="button" onClick={() => setNpOpen(false)} aria-label="بستن پخش‌کننده" style={{ background: 'transparent', border: 0, color: 'var(--fg)', width: 44, height: 44, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}>
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
            </button>
            <span style={{ fontSize: 12, color: 'var(--muted)' }}>در حال پخش</span>
            <button type="button" onClick={() => setNpLyrics((v) => !v)} aria-pressed={npLyrics} aria-label="متن آهنگ" style={{ background: npLyrics ? 'var(--accent-soft)' : 'transparent', border: '1px solid var(--border)', color: npLyrics ? 'var(--accent-text)' : 'var(--fg)', borderRadius: 10, minHeight: 44, padding: '6px 14px', fontSize: 12, minWidth: 64 }}>متن</button>
          </div>
          {npLyrics ? (
            <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 6, minHeight: 0, overflow: 'auto', textAlign: 'center', padding: '8px 4px' }}>
              {parsedLyrics.length > 0 ? parsedLyrics.map((line, i) => (
                <div key={`${i}-${line.at}`} style={{ fontSize: 15, lineHeight: 1.9, color: 'var(--fg)' }}>{line.text || '…'}</div>
              )) : lyrics ? (
                <div style={{ whiteSpace: 'pre-wrap', fontSize: 15, lineHeight: 1.9, color: 'var(--fg)' }}>{lyrics}</div>
              ) : (
                <div style={{ color: 'var(--muted)', fontSize: 13, padding: '24px 0' }}>متنی برای این آهنگ ثبت نشده است.</div>
              )}
            </div>
          ) : (
            <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: 0 }}>
              <div style={{ width: 'min(74vw, 320px)', aspectRatio: '1 / 1', borderRadius: 22, overflow: 'hidden', boxShadow: '0 18px 50px rgba(0,0,0,.45)' }}>
                <Cover src={current.coverUrl} alt="" seed={current.title ?? 'کانژه'} />
              </div>
            </div>
          )}
          <div style={{ textAlign: 'center' }}>
            <div style={{ fontSize: 19, fontWeight: 800, lineHeight: 1.6 }}>{current.title}</div>
            <div style={{ color: 'var(--muted)', fontSize: 14, marginTop: 2 }}>{current.artistName}</div>
          </div>
          <FullSeek duration={current.duration ?? 0} onSeek={(s) => seek(s)} />
          {/* Physical LTR like the dock and the native app: prev on the left pointing
              out, next on the right pointing out. In RTL DOM order the arrows used to
              face each other and read as swapped. */}
          <div dir="ltr" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 14, direction: 'ltr' }}>
            <button type="button" className={`p-btn${state.shuffle ? ' toggle-on' : ''}`} onClick={() => setShuffle(!state.shuffle)} aria-label="پخش به‌هم‌ریخته" style={npBtn}>
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round"><path d="M16 3h5v5M4 20 21 3M21 16v5h-5M15 15l6 6M4 4l5 5" /></svg>
            </button>
            <button type="button" className="p-btn" onClick={() => prev()} aria-label="آهنگ قبلی" style={npBtn}><svg width="26" height="26" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M6 6h2.2v12H6zm3.8 6L19 6v12z" /></svg></button>
            <button type="button" className="np-play" onClick={() => toggle()} aria-label={playing ? 'توقف' : 'پخش'} style={{ ...npBtn, width: 62, height: 62, borderRadius: '50%', background: 'var(--accent)', color: 'var(--on-accent)', display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}>
              {playing ? <svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M7 5h3.6v14H7zM13.4 5H17v14h-3.6z" /></svg> : <svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M7 4v16l13-8z" /></svg>}
            </button>
            <button type="button" className="p-btn" onClick={() => next()} aria-label="آهنگ بعدی" style={npBtn}><svg width="26" height="26" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M15.8 6H18v12h-2.2zM5 6l9.2 6L5 18z" /></svg></button>
            <button type="button" className={`p-btn${state.repeat !== 'off' ? ' toggle-on' : ''}`} onClick={() => setRepeat(state.repeat === 'off' ? 'all' : state.repeat === 'all' ? 'one' : 'off')} aria-label="تکرار پخش" style={npBtn}>
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round"><path d="m17 2 4 4-4 4M3 11v-1a4 4 0 0 1 4-4h14M7 22l-4-4 4-4M21 13v1a4 4 0 0 1-4 4H3" /></svg>
            </button>
          </div>
        </div>
      )}

      {current && (
        <button
          type="button"
          className="player-mini-fab"
          onClick={() => { setDismissed(false); if (pmode === 'auto' && !state.playing) { toggle(); } }}
          aria-label="نمایش پخش‌کننده"
        >
          <span className="eq" aria-hidden="true"><i /><i /><i /></span>
          <span>{current.title} · {state.playing ? 'در حال پخش' : 'پخش‌کننده'}</span>
        </button>
      )}

      {/* ── Add-to-playlist modal ── */}
      {addOpen && (
        <div
          className="modal-backdrop open"
          id="addPlModal"
          role="dialog"
          aria-modal="true"
          aria-label="افزودن به پلی‌لیست"
          onMouseDown={(e) => { if (e.target === e.currentTarget) setAddOpen(false); }}
        >
          <div className="modal-box">
            <div className="modal-head">
              <h3>افزودن به پلی‌لیست</h3>
              <button type="button" className="p-hide-btn" onClick={() => setAddOpen(false)} aria-label="بستن">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M18 6 6 18M6 6l12 12" /></svg>
              </button>
            </div>
            <div className="modal-list">
              {addLoading ? (
                <div className="empty-state" style={{ padding: '14px 8px' }}><b>در حال بارگذاری پلی‌لیست‌ها…</b></div>
              ) : addPlaylists.length === 0 ? (
                <div className="empty-state" style={{ padding: '14px 8px' }}><b>هنوز پلی‌لیستی نداری؛ از پایین یکی بساز.</b></div>
              ) : (
                addPlaylists.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    className="modal-pl-item"
                    disabled={addBusy !== null}
                    onClick={() => void addToPlaylist(p.id)}
                  >
                    <span className="pl-thumb"><Cover src={p.coverUrl} alt="" seed={p.title} /></span>
                    <span className="pl-text">
                      <b>{p.title}</b>
                      <span>{faDigits(p._count?.items ?? p.trackCount ?? 0)} آهنگ</span>
                    </span>
                  </button>
                ))
              )}
            </div>
            <form className="modal-new" onSubmit={(e) => void createAndAdd(e)}>
              <input
                type="text"
                value={newTitle}
                onChange={(e) => setNewTitle(e.target.value)}
                placeholder="نام پلی‌لیست جدید…"
                aria-label="نام پلی‌لیست جدید"
              />
              <button type="submit" className="btn-primary" style={{ minHeight: 38, paddingInline: 14, fontSize: 12 }} disabled={addBusy !== null || !newTitle.trim()}>
                {addBusy === '__new__' ? 'در حال ساخت…' : 'ساختن'}
              </button>
            </form>
          </div>
        </div>
      )}
    </>
  );
}
