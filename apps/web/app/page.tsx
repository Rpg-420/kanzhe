'use client';

/**
 * Jamio Music player — Phase-1 single-surface client.
 * Real login → real catalogue → real playback (queue, next/prev, likes,
 * playlists, play-events). Everything hits the live API; nothing is mocked.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { faNum, formatDuration, t, type Track } from '@jamiomusic/core';
import { LocaleToggle, useLocale } from './i18n';

const API = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4001';
const fmt = formatDuration;

export default function PlayerPage() {
  const { locale: L } = useLocale();
  const [token, setToken] = useState<string | null>(null);
  const [me, setMe] = useState<{ displayName: string; role: string } | null>(null);
  const [tracks, setTracks] = useState<Track[]>([]);
  const [query, setQuery] = useState('');
  const [current, setCurrent] = useState<Track | null>(null);
  const [playing, setPlaying] = useState(false);
  const [pins, setPins] = useState<string[]>([]);
  const [showPins, setShowPins] = useState(false);
  const [pinsOpen, setPinsOpen] = useState(false);
  const [position, setPosition] = useState(0);
  const [playlists, setPlaylists] = useState<Array<{ id: string; title: string }>>([]);
  const [msg, setMsg] = useState('');
  const [lyrics, setLyrics] = useState<string | null>(null);
  const [showLyrics, setShowLyrics] = useState(false);
  const [shuffle, setShuffle] = useState(false);
  const [repeat, setRepeat] = useState<'off' | 'all' | 'one'>('off');
  const [queueOpen, setQueueOpen] = useState(false);
  const [rails, setRails] = useState<{ weeklyTop: Track[]; dailyMix: Track[]; featured: Track[] } | null>(null);
  const [curated, setCurated] = useState<Array<{ id: string; title: string; description: string | null; coverUrl: string | null; isAuto: boolean; items: Array<{ track: Track }> }>>([]);
  const [queue, setQueue] = useState<Track[]>([]);
  const [sleepMinutes, setSleepMinutes] = useState(0);
  const [sleepLeft, setSleepLeft] = useState(0);
  const [speed, setSpeed] = useState(1);
  const [showNowPlaying, setShowNowPlaying] = useState(false);
  const [variants, setVariants] = useState<Array<{ id: string; url: string; bitrate: number; isDefault: boolean }>>([]);
  const [chosenVariant, setChosenVariant] = useState<string | null>(null);
  const [profiles, setProfiles] = useState<Array<{ id: string; name: string; isDefault: boolean; kidMode: boolean }>>([]);
  const [activeProfile, setActiveProfile] = useState<string | null>(null);
  const dragItemRef = useRef<string | null>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  const preloadedRef = useRef<string | null>(null);
  /** The family profile a play/like is attributed to (survives re-renders). */
  const activeProfileRef = useRef<string | null>(null);
  // DeviceSync plumbing
  const pullStartedRef = useRef(false);
  const syncReadyRef = useRef(false);
  const pendingSeekRef = useRef<number | null>(null);
  const positionRef = useRef(0);
  const tracksRef = useRef<Track[]>([]);
  const queueRef = useRef<Track[]>([]);
  const transportRef = useRef<{ current: Track | null; playing: boolean; shuffle: boolean; repeat: 'off' | 'all' | 'one' }>({
    current: null, playing: false, shuffle: false, repeat: 'off',
  });

  const authHeaders = useCallback(
    (): Record<string, string> => (token ? { Authorization: `Bearer ${token}` } : {}),
    [token],
  );

  const loadTracks = useCallback(async (q = '') => {
    const res = await fetch(`${API}/api/v1/tracks${q ? `?q=${encodeURIComponent(q)}` : ''}`);
    const data = await res.json();
    const list = (data.tracks ?? []) as Track[];
    setTracks(list);
    setQueue(list); // the visible catalogue is also the playback order
  }, []);

  const loadPlaylists = useCallback(async () => {
    if (!token) return;
    const res = await fetch(`${API}/api/v1/playlists`, { headers: authHeaders() });
    if (res.ok) setPlaylists((await res.json()).playlists ?? []);
  }, [token, authHeaders]);

  useEffect(() => {
    const saved = localStorage.getItem('jm_token');
    if (saved) setToken(saved);
    try { setPins(JSON.parse(localStorage.getItem('jm_pins') ?? '[]')); } catch {}
    loadTracks();
    fetch(`${API}/api/v1/rails`).then((r) => r.json()).then((d) => setRails(d)).catch(() => {});
    fetch(`${API}/api/v1/playlists/discover`).then((r) => r.json()).then((d) => setCurated(d.playlists ?? [])).catch(() => {});
  }, [loadTracks]);

  useEffect(() => {
    if (!token) { setProfiles([]); return; }
    fetch(`${API}/api/v1/auth/me`, { headers: authHeaders() })
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then((d) => setMe(d.user))
      .catch(() => { setToken(null); localStorage.removeItem('jm_token'); });
    loadPlaylists();
    // Family profiles: keep the saved pick if it still exists, else the default.
    fetch(`${API}/api/v1/profiles`, { headers: authHeaders() })
      .then((r) => (r.ok ? r.json() : { profiles: [] }))
      .then((d) => {
        const list = (d.profiles ?? []) as Array<{ id: string; name: string; isDefault: boolean; kidMode: boolean }>;
        setProfiles(list);
        let saved: string | null = null;
        try { saved = localStorage.getItem('jm_profile'); } catch {}
        const pick = list.find((p) => p.id === saved)?.id ?? list.find((p) => p.isDefault)?.id ?? list[0]?.id ?? null;
        setActiveProfile(pick);
        activeProfileRef.current = pick;
        if (pick) { try { localStorage.setItem('jm_profile', pick); } catch {} }
      })
      .catch(() => {});
  }, [token, authHeaders, loadPlaylists]);

  const play = useCallback((t: Track) => {
    setCurrent(t);
    setLyrics(null);
    setMsg('');
    // Attribute the play to the active family profile (the server also records
    // the global PlayEvent, so platform analytics stay complete).
    fetch(`${API}/api/v1/tracks/${t.id}/plays`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders() },
      body: JSON.stringify({ profileId: activeProfileRef.current ?? undefined }),
    }).catch(() => {});
    fetch(`${API}/api/v1/tracks/${t.id}/lyrics`).then((r) => r.json()).then((d) => setLyrics(d.syncedLyrics ?? null)).catch(() => {});
  }, [authHeaders]);

  /** Switch the active family profile and remember it for the next visit. */
  const pickProfile = useCallback((id: string) => {
    setActiveProfile(id);
    activeProfileRef.current = id;
    try { localStorage.setItem('jm_profile', id); } catch {}
    setMsg(`پروفایل فعال: ${profiles.find((p) => p.id === id)?.name ?? ''}`);
  }, [profiles]);

  // ── DeviceSync ──────────────────────────────────────────────────────────
  useEffect(() => {
    positionRef.current = position;
    tracksRef.current = tracks;
    queueRef.current = queue;
    transportRef.current = { current, playing, shuffle, repeat };
  }, [position, tracks, queue, current, playing, shuffle, repeat]);

  const pushSync = useCallback(() => {
    if (!token) return;
    const s = transportRef.current;
    void fetch(`${API}/api/v1/sync`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', ...authHeaders() },
      body: JSON.stringify({
        trackId: s.current?.id ?? null,
        position: positionRef.current,
        playing: s.playing,
        shuffle: s.shuffle,
        repeat: s.repeat,
        queueIds: (queueRef.current.length ? queueRef.current : tracksRef.current).slice(0, 50).map((t) => t.id),
      }),
    }).catch(() => {});
  }, [token, authHeaders]);

  // Push on discrete transport changes …
  useEffect(() => {
    if (!token || !syncReadyRef.current) return;
    pushSync();
  }, [token, pushSync, current?.id, playing, shuffle, repeat]);

  // … and periodically, so the resume position is roughly current.
  useEffect(() => {
    if (!token) return;
    const id = setInterval(() => { if (syncReadyRef.current) pushSync(); }, 10000);
    return () => clearInterval(id);
  }, [token, pushSync]);

  // Resume the last session once the catalogue is loaded.
  useEffect(() => {
    if (!token || pullStartedRef.current || tracks.length === 0) return;
    pullStartedRef.current = true;
    let cancelled = false;
    fetch(`${API}/api/v1/sync`, { headers: authHeaders() })
      .then((r) => (r.ok ? r.json() : { snapshot: null }))
      .then((d) => {
        if (cancelled) return;
        const s = d.snapshot as { trackId: string | null; position: number; shuffle: boolean; repeat: string } | null;
        if (!s?.trackId) return;
        const t = tracks.find((x) => x.id === s.trackId);
        if (!t) return;
        setShuffle(Boolean(s.shuffle));
        setRepeat(s.repeat === 'all' || s.repeat === 'one' ? s.repeat : 'off');
        pendingSeekRef.current = typeof s.position === 'number' ? s.position : 0;
        play(t);
        setMsg('از آخرین دستگاه ادامه یافت');
      })
      .catch(() => {})
      .finally(() => { if (!cancelled) syncReadyRef.current = true; });
    return () => { cancelled = true; };
  }, [token, tracks, authHeaders, play]);

  // LRC parse: [{time,text}] with the timestamps stripped from display
  const parsedLyrics: Array<{ at: number; text: string }> = (() => {
    if (!lyrics || !/\[\d+:\d+/.test(lyrics)) return [];
    const out: Array<{ at: number; text: string }> = [];
    for (const line of lyrics.split(/\r?\n/)) {
      const times = [...line.matchAll(/\[(\d+):(\d+(?:\.\d+)?)\]/g)];
      const text = line.replace(/\[[^\]]*\]/g, '').trim();
      for (const t of times) out.push({ at: Number(t[1]) * 60 + Number(t[2]), text });
    }
    return out.sort((a, b) => a.at - b.at);
  })();

  const activeLine = (() => {
    if (parsedLyrics.length === 0) return -1;
    let idx = -1;
    for (let i = 0; i < parsedLyrics.length; i++) {
      if (parsedLyrics[i].at <= position + 0.25) idx = i;
      else break;
    }
    return idx;
  })();

  const lyricsBoxRef = useRef<HTMLDivElement>(null);
  const activeLineRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (showLyrics && activeLineRef.current && lyricsBoxRef.current) {
      const box = lyricsBoxRef.current;
      const line = activeLineRef.current;
      box.scrollTo({ top: line.offsetTop - box.clientHeight / 2 + line.clientHeight / 2, behavior: 'smooth' });
    }
  }, [activeLine, showLyrics]);

  const step = useCallback((dir: 1 | -1) => {
    const order = queue.length ? queue : tracks;
    setCurrent((cur) => {
      if (!cur || order.length === 0) return cur;
      if (shuffle) {
        const pool = order.filter((t) => t.id !== cur.id);
        return pool[Math.floor(Math.random() * pool.length)] ?? cur;
      }
      const idx = order.findIndex((t) => t.id === cur.id);
      return order[(idx + dir + order.length) % order.length] ?? cur;
    });
  }, [tracks, queue, shuffle]);

  /** 15-second skip — the standard transport modifier (buttons, keys, headset). */
  const skipBy = useCallback((seconds: number) => {
    const a = audioRef.current;
    if (!a) return;
    const dur = Number.isFinite(a.duration) && a.duration > 0 ? a.duration : (current?.duration || 0);
    const next = Math.max(0, a.currentTime + seconds);
    a.currentTime = dur > 0 ? Math.min(next, dur) : next;
    setPosition(a.currentTime);
  }, [current?.duration]);

  useEffect(() => {
    const a = audioRef.current;
    if (!a || !current) return;
    // Local imports carry a relative /api/v1/media/... path — resolve it against the API.
    const chosenUrl = chosenVariant ?? current.streamUrl;
    a.src = chosenUrl.startsWith('http') ? chosenUrl : `${API}${chosenUrl}`;
    a.play().then(() => {
      setPlaying(true);
      if (pendingSeekRef.current != null) {
        a.currentTime = pendingSeekRef.current;
        pendingSeekRef.current = null;
      }
    }).catch(() => { setPlaying(false); setMsg('این استریم پخش نشد — بعدی را امتحان کن'); });
    if ('mediaSession' in navigator) {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: current.title,
        artist: current.artistName,
        album: current.albumTitle ?? 'جامیو موزیک',
        artwork: current.coverUrl ? [{ src: current.coverUrl, sizes: '256x256' }] : [],
      });
      navigator.mediaSession.setActionHandler('previoustrack', () => step(-1));
      navigator.mediaSession.setActionHandler('nexttrack', () => step(1));
      navigator.mediaSession.setActionHandler('seekbackward', () => skipBy(-15));
      navigator.mediaSession.setActionHandler('seekforward', () => skipBy(15));
    }
    // preload the next track for gapless-ish transitions (same lookup as step)
  }, [current, step, skipBy, chosenVariant]);

  // Quality ladder: load the available tiers for the current track.
  useEffect(() => {
    setChosenVariant(null);
    if (!current) { setVariants([]); return; }
    fetch(`${API}/api/v1/tracks/${current.id}/variants`)
      .then((r) => r.json())
      .then((d) => setVariants(d.variants ?? []))
      .catch(() => setVariants([]));
  }, [current]);

  const toggle = () => {
    const a = audioRef.current;
    if (!a) return;
    if (playing) { a.pause(); setPlaying(false); } else { a.play().then(() => setPlaying(true)).catch(() => {}); }
  };

  // Sleep timer: pause playback when the countdown reaches zero.
  useEffect(() => {
    if (sleepMinutes <= 0) { setSleepLeft(0); return; }
    setSleepLeft(sleepMinutes * 60);
    const id = setInterval(() => {
      setSleepLeft((left) => {
        if (left <= 1) {
          clearInterval(id);
          audioRef.current?.pause();
          setPlaying(false);
          setSleepMinutes(0);
          setMsg('تایمر خواب: پخش متوقف شد');
          return 0;
        }
        return left - 1;
      });
    }, 1000);
    return () => clearInterval(id);
  }, [sleepMinutes]);

  // Keyboard transport (ignored while typing in a field).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable)) return;
      if (e.key === ' ') {
        e.preventDefault();
        const a = audioRef.current;
        if (!a) return;
        if (a.paused) a.play().then(() => setPlaying(true)).catch(() => {});
        else { a.pause(); setPlaying(false); }
      } else if (e.key === 'ArrowRight' || e.key === 'l' || e.key === 'L') skipBy(15);
      else if (e.key === 'ArrowLeft' || e.key === 'j' || e.key === 'J') skipBy(-15);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [skipBy]);

  const moveInQueue = (id: string, dir: -1 | 1) => {
    setQueue((q) => {
      const i = q.findIndex((t) => t.id === id);
      const j = i + dir;
      if (i < 0 || j < 0 || j >= q.length) return q;
      const next = q.slice();
      [next[i], next[j]] = [next[j], next[i]];
      return next;
    });
  };
  const removeFromQueue = (id: string) => setQueue((q) => q.filter((t) => t.id !== id));

  /** Drag-to-reorder (the ↑/↓ buttons remain for keyboard users). */
  const reorderQueue = (fromId: string, toId: string) => {
    if (fromId === toId) return;
    setQueue((q) => {
      const from = q.findIndex((t) => t.id === fromId);
      const to = q.findIndex((t) => t.id === toId);
      if (from < 0 || to < 0) return q;
      const next = q.slice();
      const [moved] = next.splice(from, 1);
      next.splice(to, 0, moved);
      return next;
    });
  };

  // Playback speed (0.75×–2×) with pitch preservation — safe on every source.
  useEffect(() => {
    const a = audioRef.current;
    if (!a) return;
    a.playbackRate = speed;
    (a as HTMLAudioElement & { preservesPitch?: boolean }).preservesPitch = true;
  }, [speed, current?.id]);

  const pinOffline = (t: Track) => {
    navigator.serviceWorker?.controller?.postMessage({ type: 'jm-pin', url: t.streamUrl });
    setPins((prev) => {
      const next = prev.includes(t.streamUrl) ? prev : [...prev, t.streamUrl];
      localStorage.setItem('jm_pins', JSON.stringify(next));
      return next;
    });
    setMsg('برای گوش دادن آفلاین پین شد');
  };

  const unpin = (url: string) => {
    setPins((prev) => {
      const next = prev.filter((u) => u !== url);
      localStorage.setItem('jm_pins', JSON.stringify(next));
      navigator.serviceWorker?.controller?.postMessage({ type: 'jm-unpin', url });
      return next;
    });
  };

  async function auth(path: 'login' | 'register', form: FormData) {
    const res = await fetch(`${API}/api/v1/auth/${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(Object.fromEntries(form)),
    });
    const data = await res.json();
    if (!res.ok) { setMsg(data.error ?? 'خطا'); return; }
    localStorage.setItem('jm_token', data.token);
    setToken(data.token);
    setMe(data.user);
    setMsg('');
  }

  const logout = () => { localStorage.removeItem('jm_token'); setToken(null); setMe(null); setPlaylists([]); };

  /* ── render ── */
  return (
    <main id="main" style={wrap}>
      <header style={header}>
        <h1 style={logo}>{t(L, 'appName')}</h1>
        <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
          <button onClick={() => setShowPins((v) => !v)} style={{ ...btnGhost }}>📌 {t(L, 'pins')}</button>
          {me && me.role && ['superadmin', 'editor'].includes(me.role) && (
            <a href="/admin" style={btnGhost}>{t(L, 'admin')}</a>
          )}
          <a href="/wrapped" style={btnGhost}>{t(L, 'wrapped')}</a>
          {me && profiles.length > 0 && (
            <select
              value={activeProfile ?? ''}
              onChange={(e) => pickProfile(e.target.value)}
              title="پروفایل فعال"
              aria-label="پروفایل فعال"
              style={btnGhost}
            >
              {profiles.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}{p.isDefault ? ' (پیش‌فرض)' : ''}{p.kidMode ? ' · کودک' : ''}
                </option>
              ))}
            </select>
          )}
          <LocaleToggle style={btnGhost} />
          {me ? (
            <>
              <span style={{ color: 'var(--muted)' }}>{me.displayName}</span>
              <button onClick={logout} style={btnGhost}>{t(L, 'logout')}</button>
            </>
          ) : (
            <span style={{ color: 'var(--muted)' }}>{t(L, 'guest')}</span>
          )}
        </div>
      </header>

      {!me && (
        <section style={card}>
          <h2 style={h2}>{t(L, 'login')} / {t(L, 'register')}</h2>
          <div style={twoCols}>
            <form onSubmit={(e) => { e.preventDefault(); auth('login', new FormData(e.currentTarget)); }} style={formGrid}>
              <b>{t(L, 'login')}</b>
              <input name="email" placeholder={t(L, 'email')} required style={input} />
              <input name="password" type="password" placeholder={t(L, 'password')} required style={input} />
              <button style={btn}>{t(L, 'login')}</button>
            </form>
            <form onSubmit={(e) => { e.preventDefault(); auth('register', new FormData(e.currentTarget)); }} style={formGrid}>
              <b>{t(L, 'register')}</b>
              <input name="displayName" placeholder={t(L, 'displayName')} required style={input} />
              <input name="email" type="email" placeholder={t(L, 'email')} required style={input} />
              <input name="password" type="password" placeholder={t(L, 'password')} required style={input} />
              <button style={btn}>{t(L, 'register')}</button>
            </form>
          </div>
        </section>
      )}

      {msg && <p style={msgStyle}>{msg}</p>}

      {current && (
        <div style={nowPlaying}>
          <audio ref={audioRef}
            onTimeUpdate={(e) => setPosition(e.currentTarget.currentTime)}
            onEnded={() => { if (repeat === 'one' && audioRef.current) { audioRef.current.currentTime = 0; audioRef.current.play().catch(() => {}); } else if (repeat === 'all' || tracks.length > 1) step(1); }}
            onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)}
          />
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={current.coverUrl ?? ''} alt="" width={56} height={56} style={{ borderRadius: 8, objectFit: 'cover', background: 'var(--border)' }} />
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontWeight: 700, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{current.title}</div>
            <div style={{ color: 'var(--muted)', fontSize: 13 }}>{current.artistName}</div>
            <input type="range" min={0} max={current.duration || 100} value={position}
              onChange={(e) => { if (audioRef.current) audioRef.current.currentTime = Number(e.target.value); }}
              style={{ width: '100%', marginTop: 6 }} />
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button title='فالو هنرمند' style={btnGhost}
              onClick={async () => {
                if (!me || !current?.artistId) { setMsg('برای فالو وارد شو'); return; }
                await fetch(`${API}/api/v1/artists/${current.artistId}/follow`, { method: 'POST', headers: authHeaders() });
                setMsg(`${current.artistName} را فالو کردی — ریلیزهایش در پروفایلت میآید`);
              }}>⭐ فالو</button>
            {variants.length > 1 && (
              <select
                title="کیفیت پخش"
                value={chosenVariant ?? ''}
                onChange={(e) => setChosenVariant(e.target.value || null)}
                style={{ ...btnGhost, cursor: 'pointer' }}
              >
                {variants.map((v) => (
                  <option key={v.id} value={v.isDefault ? '' : v.url}>
                    {faNum(v.bitrate)}k{v.isDefault ? ' پیش‌فرض' : ''}
                  </option>
                ))}
              </select>
            )}
            <button onClick={() => setShuffle((v) => !v)} style={shuffle ? { ...btnGhost, color: 'var(--accent)', borderColor: 'var(--accent)' } : btnGhost}>شافل</button>
            <button onClick={() => setRepeat(repeat === 'off' ? 'all' : repeat === 'all' ? 'one' : 'off')} style={repeat !== 'off' ? { ...btnGhost, color: 'var(--accent)', borderColor: 'var(--accent)' } : btnGhost}>
              {repeat === 'one' ? 'ریپیت ۱' : repeat === 'all' ? 'ریپیت همه' : 'ریپیت'}
            </button>
            <button onClick={() => setQueueOpen((v) => !v)} style={queueOpen ? { ...btnGhost, color: 'var(--accent)' } : btnGhost}>صف</button>
          <button onClick={() => setPinsOpen((v) => !v)} style={pinsOpen ? { ...btnGhost, color: 'var(--accent)' } : btnGhost}>پینها</button>
          <a href={current.streamUrl.startsWith('http') ? current.streamUrl : `${API}${current.streamUrl}`} download style={btnGhost}>{t(L, 'download')}</a>
            <button onClick={() => current && pinOffline(current)} style={btnGhost}>آفلاین</button>
            <button onClick={() => setShowLyrics((v) => !v)} style={showLyrics ? { ...btnGhost, color: 'var(--accent)' } : btnGhost}>متن</button>
            <button onClick={() => step(-1)} style={btnGhost} title="ترک قبلی">⏮ قبلی</button>
            <button onClick={() => skipBy(-15)} style={btnGhost} title="۱۵ ثانیه عقب (فلش چپ)">↺ ۱۵</button>
            <button onClick={toggle} style={btn}>{playing ? 'توقف' : 'پخش'}</button>
            <button onClick={() => skipBy(15)} style={btnGhost} title="۱۵ ثانیه جلو (فلش راست)">۱۵ ↻</button>
            <button onClick={() => step(1)} style={btnGhost} title="ترک بعدی">بعدی ⏭</button>
            <select
              title="تایمر خواب"
              value={sleepMinutes}
              onChange={(e) => setSleepMinutes(Number(e.target.value))}
              style={{ ...btnGhost, padding: '6px 8px' }}
            >
              <option value={0}>تایمر خواب: خاموش</option>
              <option value={15}>۱۵ دقیقه</option>
              <option value={30}>۳۰ دقیقه</option>
              <option value={45}>۴۵ دقیقه</option>
              <option value={60}>۶۰ دقیقه</option>
            </select>
            <select
              title="سرعت پخش"
              aria-label="سرعت پخش"
              value={speed}
              onChange={(e) => setSpeed(Number(e.target.value))}
              style={{ ...btnGhost, padding: '6px 8px' }}
            >
              {[0.75, 1, 1.25, 1.5, 1.75, 2].map((s) => <option key={s} value={s}>{faNum(s)}×</option>)}
            </select>
            <button onClick={() => setShowNowPlaying(true)} style={btnGhost} title="نمای تمامصفحه">⛶ تمامصفحه</button>
            {sleepMinutes > 0 && <span style={{ color: 'var(--muted)', fontSize: 12, alignSelf: 'center' }}>{fmt(sleepLeft)}</span>}
          </div>
        </div>
      )}

      {current && showLyrics && (
        <div style={{ ...card, position: 'fixed', insetInline: 0, insetBlock: 0, zIndex: 8, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(4,6,8,.92)', borderRadius: 0 }} onClick={() => setShowLyrics(false)}>
          <div
            ref={lyricsBoxRef}
            style={{ maxWidth: 640, maxHeight: '70vh', overflowY: 'auto', padding: '48px 24px', textAlign: 'center' }}
            onClick={(e) => e.stopPropagation()}
          >
            {parsedLyrics.length > 0
              ? parsedLyrics.map((line, i) => (
                  <div
                    key={i}
                    ref={i === activeLine ? activeLineRef : undefined}
                    style={{
                      fontSize: i === activeLine ? 24 : 17,
                      fontWeight: i === activeLine ? 800 : 400,
                      color: i === activeLine ? 'var(--accent)' : 'var(--muted)',
                      padding: '8px 0',
                      transition: 'all .25s ease',
                      direction: /[؀-ۿ]/.test(line.text) ? 'rtl' : 'ltr',
                    }}
                  >
                    {line.text || '♪'}
                  </div>
                ))
              : <p style={{ color: 'var(--muted)' }}>{lyrics ? lyrics.trim() : 'متن ترانه پیدا نشد'}</p>}
          </div>
        </div>
      )}

      {current && showNowPlaying && (
        <div style={{ ...card, position: 'fixed', inset: 0, zIndex: 20, borderRadius: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 16, padding: 24, background: 'linear-gradient(180deg, rgba(4,6,8,.98), rgba(10,12,16,.98))' }}>
          <button onClick={() => setShowNowPlaying(false)} style={{ ...btnGhost, position: 'absolute', top: 16, insetInlineEnd: 16 }} title="بستن">✕ بستن</button>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={current.coverUrl ?? ''} alt="" width={240} height={240} style={{ borderRadius: 16, objectFit: 'cover', background: 'var(--border)', boxShadow: '0 20px 60px rgba(0,0,0,.5)' }} />
          <div style={{ textAlign: 'center', maxWidth: 640 }}>
            <div style={{ fontSize: 24, fontWeight: 800 }}>{current.title}</div>
            <div style={{ color: 'var(--muted)', fontSize: 15, marginTop: 4 }}>{current.artistName}</div>
          </div>
          <input type="range" min={0} max={current.duration || 100} value={position}
            onChange={(e) => { if (audioRef.current) audioRef.current.currentTime = Number(e.target.value); }}
            style={{ width: 'min(640px, 90vw)' }} />
          <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', justifyContent: 'center' }}>
            <button onClick={() => setShuffle((v) => !v)} style={shuffle ? { ...btnGhost, color: 'var(--accent)', borderColor: 'var(--accent)' } : btnGhost}>شافل</button>
            <button onClick={() => step(-1)} style={btnGhost}>⏮</button>
            <button onClick={() => skipBy(-15)} style={btnGhost}>↺ ۱۵</button>
            <button onClick={toggle} style={{ ...btn, fontSize: 18, padding: '12px 28px' }}>{playing ? 'توقف' : 'پخش'}</button>
            <button onClick={() => skipBy(15)} style={btnGhost}>۱۵ ↻</button>
            <button onClick={() => step(1)} style={btnGhost}>⏭</button>
            <button onClick={() => setRepeat(repeat === 'off' ? 'all' : repeat === 'all' ? 'one' : 'off')} style={repeat !== 'off' ? { ...btnGhost, color: 'var(--accent)', borderColor: 'var(--accent)' } : btnGhost}>
              {repeat === 'one' ? 'ریپیت ۱' : repeat === 'all' ? 'ریپیت همه' : 'ریپیت'}
            </button>
            <select aria-label="سرعت پخش" value={speed} onChange={(e) => setSpeed(Number(e.target.value))} style={{ ...btnGhost, padding: '6px 8px' }}>
              {[0.75, 1, 1.25, 1.5, 1.75, 2].map((s) => <option key={s} value={s}>{faNum(s)}×</option>)}
            </select>
          </div>
          {parsedLyrics.length > 0 && (
            <div style={{ maxHeight: 132, overflowY: 'auto', textAlign: 'center', width: 'min(640px, 90vw)' }}>
              {[activeLine - 1, activeLine, activeLine + 1].filter((i) => i >= 0 && i < parsedLyrics.length).map((i) => (
                <div key={i} style={{ color: i === activeLine ? 'var(--accent)' : 'var(--muted)', fontWeight: i === activeLine ? 700 : 400, fontSize: i === activeLine ? 17 : 14, padding: '3px 0', direction: /[؀-ۿ]/.test(parsedLyrics[i].text) ? 'rtl' : 'ltr' }}>
                  {parsedLyrics[i].text || '♪'}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {queueOpen && (
        <div style={{ ...card, position: 'fixed', insetInline: 16, bottom: current ? 150 : 16, zIndex: 9, maxHeight: '46vh', overflowY: 'auto' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
            <b>صف پخش ({faNum(queue.length)})</b>
            <button style={btnGhost} onClick={() => setQueueOpen(false)}>بستن</button>
          </div>
          {queue.slice(0, 30).map((t, i) => (
            <div
              key={t.id}
              draggable
              onDragStart={() => { dragItemRef.current = t.id }}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => { e.preventDefault(); if (dragItemRef.current) reorderQueue(dragItemRef.current, t.id); dragItemRef.current = null }}
              onDragEnd={() => { dragItemRef.current = null }}
              style={{ display: 'flex', gap: 6, alignItems: 'center', padding: '4px 0', borderBottom: '1px solid var(--border)' }}
            >
              <span title="برای جابهجایی بکش" style={{ color: 'var(--muted)', cursor: 'grab', fontSize: 14 }}>⠿</span>
              <span style={{ color: 'var(--muted)', fontSize: 12, width: 20 }}>{faNum(i + 1)}</span>
              <button onClick={() => play(t)} style={{ flex: 1, minWidth: 0, textAlign: 'start', background: 'transparent', border: 'none', color: current?.id === t.id ? 'var(--accent)' : 'var(--fg)', cursor: 'pointer', fontFamily: 'inherit', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                {t.title} — {t.artistName}
              </button>
              <button style={{ ...btnGhost, padding: '2px 8px' }} title="بالا" disabled={i === 0} onClick={() => moveInQueue(t.id, -1)}>↑</button>
              <button style={{ ...btnGhost, padding: '2px 8px' }} title="پایین" disabled={i === queue.length - 1} onClick={() => moveInQueue(t.id, 1)}>↓</button>
              <button style={{ ...btnGhost, padding: '2px 8px' }} title="حذف از صف" onClick={() => removeFromQueue(t.id)}>✕</button>
            </div>
          ))}
          {queue.length === 0 && <span style={{ color: 'var(--muted)' }}>صف خالی است</span>}
        </div>
      )}

      {rails && rails.featured.length > 0 && (
        <section style={card}>
          <h2 style={h2}>✦ پیشنهادی سردبیر</h2>
          <div style={{ display: 'flex', gap: 12, overflowX: 'auto', paddingBottom: 8 }}>
            {rails.featured.map((t) => (
              <button key={t.id} onClick={() => play(t)} style={{ minWidth: 120, background: 'transparent', border: 'none', color: 'var(--fg)', cursor: 'pointer', textAlign: 'start', fontFamily: 'inherit' }}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={t.coverUrl ?? ''} alt="" width={120} height={120} style={{ borderRadius: 10, objectFit: 'cover', background: 'var(--border)' }} />
                <div style={{ fontSize: 13, marginTop: 4, fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: 120 }}>{t.title}</div>
                <div style={{ fontSize: 11, color: 'var(--muted)' }}>{t.artistName}</div>
              </button>
            ))}
          </div>
        </section>
      )}

      {rails && rails.weeklyTop.length > 0 && (
        <section style={card}>
          <h2 style={h2}>🔥 پرمخاطبهای هفته (از آمار واقعی پخش)</h2>
          <div style={{ display: 'flex', gap: 12, overflowX: 'auto', paddingBottom: 8 }}>
            {rails.weeklyTop.map((t) => (
              <button key={t.id} onClick={() => play(t)} style={{ minWidth: 120, background: 'transparent', border: 'none', color: 'var(--fg)', cursor: 'pointer', textAlign: 'start', fontFamily: 'inherit' }}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={t.coverUrl ?? ''} alt="" width={120} height={120} style={{ borderRadius: 10, objectFit: 'cover', background: 'var(--border)' }} />
                <div style={{ fontSize: 13, marginTop: 4, fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: 120 }}>{t.title}</div>
                <div style={{ fontSize: 11, color: 'var(--muted)' }}>{t.artistName}</div>
              </button>
            ))}
          </div>
          {rails.dailyMix.length > 0 && (
            <>
              <h2 style={h2}>🎧 میکس روزانه برای تو (از هنرمندهایی که گوش دادهای)</h2>
              <ul style={{ listStyle: 'none', padding: 0 }}>
                {rails.dailyMix.slice(0, 6).map((t) => (
                  <li key={t.id}><button onClick={() => play(t)} style={{ background: 'transparent', border: 'none', color: 'var(--fg)', cursor: 'pointer', padding: '4px 0', fontFamily: 'inherit' }}>{t.title} — {t.artistName}</button></li>
                ))}
              </ul>
            </>
          )}
        </section>
      )}

      {curated.length > 0 && curated.map((p) => (
        <section key={p.id} style={card}>
          <h2 style={h2}>
            {p.isAuto ? '✨ ' : ''}{p.title}{' '}
            <span style={{ color: 'var(--muted)', fontSize: 12, fontWeight: 400 }}>— {faNum(p.items.length)} ترک</span>
          </h2>
          {p.description && <p style={{ color: 'var(--muted)', fontSize: 12, marginTop: 0 }}>{p.description}</p>}
          <div style={{ display: 'flex', gap: 12, overflowX: 'auto', paddingBottom: 8 }}>
            {p.items.filter((it) => it.track).map((it) => (
              <button key={it.track.id} onClick={() => play(it.track)} style={{ minWidth: 120, background: 'transparent', border: 'none', color: 'var(--fg)', cursor: 'pointer', textAlign: 'start', fontFamily: 'inherit' }}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={it.track.coverUrl ?? ''} alt="" width={120} height={120} style={{ borderRadius: 10, objectFit: 'cover', background: 'var(--border)' }} />
                <div style={{ fontSize: 13, marginTop: 4, fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: 120 }}>{it.track.title}</div>
                <div style={{ fontSize: 11, color: 'var(--muted)' }}>{it.track.artistName}</div>
              </button>
            ))}
          </div>
        </section>
      ))}

      {showPins && (
        <section style={card}>
          <h2 style={h2}>📌 پینشدههای آفلاین ({faNum(pins.length)})</h2>
          <ul style={{ listStyle: 'none', padding: 0 }}>
            {pins.map((u) => (
              <li key={u} style={{ display: 'flex', justifyContent: 'space-between', padding: '4px 0', borderBottom: '1px solid var(--border)', fontSize: 13, direction: 'ltr' }}>
                {u.slice(0, 60)}…
                <button onClick={() => unpin(u)} style={btnGhost}>حذف</button>
              </li>
            ))}
            {pins.length === 0 && <li style={{ color: 'var(--muted)' }}>چیزی پین نشده — دکمه 📌 روی هر ترک</li>}
          </ul>
        </section>
      )}

      <form onSubmit={(e) => { e.preventDefault(); loadTracks(query); }} style={{ display: 'flex', gap: 8, margin: '24px 0' }}>
        <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t(L, 'searchPlaceholder')} style={{ ...input, flex: 1 }} />
        <button style={btn}>{t(L, 'search')}</button>
      </form>

      {me && (
        <section style={card}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <h2 style={h2}>پلیلیستهای من ({faNum(playlists.length)})</h2>
            <form onSubmit={async (e) => {
              e.preventDefault();
              const title = new FormData(e.currentTarget).get('title') as string;
              if (!title?.trim()) return;
              await fetch(`${API}/api/v1/playlists`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...authHeaders() }, body: JSON.stringify({ title }) });
              (e.target as HTMLFormElement).reset();
              loadPlaylists();
            }} style={{ display: 'flex', gap: 8 }}>
              <input name="title" placeholder={t(L, 'createPlaylist')} style={{ ...input, padding: '6px 10px' }} />
              <button style={btn}>ساخت</button>
            </form>
          </div>
          <ul style={chipRow}>
            {playlists.map((p) => <li key={p.id} style={chip}>{p.title}</li>)}
            {playlists.length === 0 && <li style={{ color: 'var(--muted)' }}>هنوز پلیلیستی نداری — یکی بساز و ترک اضافه کن</li>}
          </ul>
        </section>
      )}

      <section>
        <h2 style={h2}>ترکهای آرشیو ({faNum(tracks.length)})</h2>
        <ul style={{ listStyle: 'none', padding: 0, display: 'grid', gap: 6 }}>
          {tracks.map((t) => (
            <li key={t.id} style={{ ...row, background: current?.id === t.id ? 'var(--card)' : undefined }}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={t.coverUrl ?? ''} alt="" width={40} height={40} style={{ borderRadius: 6, objectFit: 'cover', background: 'var(--border)' }} />
              <button onClick={() => play(t)} style={{ ...row, flex: 1, minWidth: 0, background: 'transparent', border: 'none', cursor: 'pointer', textAlign: 'start', color: 'inherit', flexDirection: 'column', alignItems: 'flex-start', gap: 2 }}>
                <span style={{ fontWeight: 600 }}>{t.title}</span>
                <span style={{ color: 'var(--muted)', fontSize: 13 }}>
                  {t.artistId ? <a href={`/artist/${t.artistId}`} style={{ color: 'var(--accent)', textDecoration: 'underline' }}>{t.artistName}</a> : t.artistName}
                  {' · '}{faNum(t.qualityBitrate)} kbps{t.duration > 0 ? ` · ${fmt(t.duration)}` : ''}
                </span>
              </button>
              <button title="پین آفلاین" style={pins.includes(t.streamUrl) ? { ...btnGhost, color: 'var(--accent)' } : btnGhost}
                onClick={() => (pins.includes(t.streamUrl) ? unpin(t.streamUrl) : pinOffline(t))}>📌</button>
              <button title="لایک" style={btnGhost} onClick={async () => { if (!token) { setMsg('برای لایک وارد شو'); return; } await (activeProfileRef.current ? fetch(`${API}/api/v1/profiles/${activeProfileRef.current}/likes/${t.id}`, { method: 'PUT', headers: authHeaders() }) : fetch(`${API}/api/v1/tracks/${t.id}/like`, { method: 'POST', headers: authHeaders() })); setMsg('به لایکها اضافه شد'); }}>♡</button>
              {me && (
                <select title="افزودن به پلیلیست" style={{ ...input, width: 'auto', padding: '4px 8px' }} defaultValue=""
                  onChange={async (e) => {
                    const pid = e.target.value; if (!pid) return;
                    const res = await fetch(`${API}/api/v1/playlists/${pid}/items`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...authHeaders() }, body: JSON.stringify({ trackId: t.id }) });
                    setMsg(res.ok ? 'به پلیلیست اضافه شد' : 'افزودن نشد');
                    e.target.value = '';
                  }}>
                  <option value="">+ پلیلیست…</option>
                  {playlists.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
                </select>
              )}
            </li>
          ))}
          {tracks.length === 0 && <li style={{ color: 'var(--muted)', padding: 12 }}>{t(L, 'noResults')}</li>}
        </ul>
      </section>
    </main>
  );
}

/* ── styles (tokens per docs/UI-UX.md) ── */
const wrap: React.CSSProperties = { maxWidth: 860, marginInline: 'auto', padding: '36px 20px 140px' };
const header: React.CSSProperties = { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 28 };
const logo: React.CSSProperties = { fontSize: 30, margin: 0 };
const h2: React.CSSProperties = { fontSize: 18, margin: '0 0 10px' };
const card: React.CSSProperties = { background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 12, padding: '16px 18px', marginBottom: 18 };
const twoCols: React.CSSProperties = { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16 };
const formGrid: React.CSSProperties = { display: 'grid', gap: 8 };
const input: React.CSSProperties = { background: 'var(--bg)', border: '1px solid var(--border)', color: 'var(--fg)', borderRadius: 8, padding: '9px 12px', fontFamily: 'inherit' };
const btn: React.CSSProperties = { background: 'var(--accent)', color: '#04211d', border: 'none', borderRadius: 8, padding: '9px 16px', fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit' };
const btnGhost: React.CSSProperties = { background: 'transparent', color: 'var(--fg)', border: '1px solid var(--border)', borderRadius: 8, padding: '6px 12px', cursor: 'pointer', fontFamily: 'inherit' };
const msgStyle: React.CSSProperties = { color: 'var(--accent)', background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 8, padding: '8px 14px' };
const nowPlaying: React.CSSProperties = { position: 'fixed', insetInline: 16, bottom: 16, zIndex: 10, background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 14, padding: 14, display: 'flex', gap: 14, alignItems: 'center', boxShadow: '0 8px 30px rgba(0,0,0,.45)' };
const row: React.CSSProperties = { display: 'flex', gap: 12, alignItems: 'center', padding: '8px 10px', borderRadius: 10 };
const chipRow: React.CSSProperties = { listStyle: 'none', padding: 0, display: 'flex', gap: 8, flexWrap: 'wrap' };
const chip: React.CSSProperties = { background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 999, padding: '4px 14px', fontSize: 14 };
