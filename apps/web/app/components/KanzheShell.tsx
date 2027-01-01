'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { kanzhePalettes } from '@kanzhe/design-tokens';
import { StudioRail } from './StudioRail';
import { api } from '../api';
import { openAuthModal, storageGet, storageRemove, storageSet } from '../storage';
import { clearPrivateServiceWorkerCaches } from '../sw-client';
import { PlayerDock } from '../player-dock';
import { MobileBottomNav } from './MobileBottomNav';
import { AuthModal } from './AuthModal';
import { Cover } from './kanzhe-cover';
import { BrandMark } from './Icons';
import { faDigits, readPlayerMode, setPlayerMode, showToast, type PlayerMode } from './kanzhe-ui';
import {
  WEB_THEME_EVENT,
  readWebPalette,
  readWebThemeMode,
  setWebPalette,
  setWebThemeMode,
  type WebPaletteId,
  type WebThemeMode,
} from './WebThemePicker';
import { WebFontPicker } from './WebFontPicker';

interface MeUser {
  displayName: string;
  username?: string | null;
  role?: string;
  avatarUrl?: string | null;
}

interface SidePlaylist {
  id: string;
  title: string;
  coverUrl?: string | null;
  trackCount?: number;
  _count?: { items?: number };
}

interface FollowedArtist {
  id: string;
  name: string;
  slug?: string | null;
  avatarUrl?: string | null;
}

const HIDDEN_PREFIXES = ['/embed', '/car', '/admin'];
const SB_COMPACT_KEY = 'jm_sb_compact';
const PALETTES: Array<{ id: WebPaletteId; color: string; label: string }> = [
  { id: 'crimson', color: kanzhePalettes.crimson.accent, label: 'زرشکی' },
  { id: 'amber', color: kanzhePalettes.amber.accent, label: 'کهربایی' },
  { id: 'forest', color: kanzhePalettes.forest.accent, label: 'سبز جنگلی' },
  { id: 'cobalt', color: kanzhePalettes.cobalt.accent, label: 'سرمه‌ای' },
  { id: 'plum', color: kanzhePalettes.plum.accent, label: 'آلویی' },
  { id: 'sand', color: kanzhePalettes.sand.accent, label: 'خاکی' },
];

export function KanzheShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname() ?? '/';
  const router = useRouter();
  const hidden = HIDDEN_PREFIXES.some((p) => pathname.startsWith(p));

  const [me, setMe] = useState<MeUser | null>(null);
  const [playlists, setPlaylists] = useState<SidePlaylist[]>([]);
  const [follows, setFollows] = useState<FollowedArtist[]>([]);
  const [likedCount, setLikedCount] = useState(0);
  // Starts false on the server *and* the first client render so the markup
  // hydrates identically; the mount effect flips it once storage is readable.
  const [hasToken, setHasToken] = useState(false);
  const [sbFilter, setSbFilter] = useState<'all' | 'playlist' | 'artist'>('all');
  const [compact, setCompact] = useState(false);
  const [dense, setDense] = useState(false);
  const [themeOpen, setThemeOpen] = useState(false);
  const [mode, setMode] = useState<WebThemeMode>('dark');
  const [palette, setPalette] = useState<WebPaletteId>('crimson');
  const [pmode, setPmode] = useState<PlayerMode>('pinned');
  const [loggingOut, setLoggingOut] = useState(false);
  const [query, setQuery] = useState('');
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const popRef = useRef<HTMLDivElement | null>(null);
  const themeBtnRef = useRef<HTMLButtonElement | null>(null);
  const appRef = useRef<HTMLDivElement | null>(null);

  // ── appearance + player-mode hydration ────────────────────────────────
  useEffect(() => {
    try {
      setCompact(localStorage.getItem(SB_COMPACT_KEY) === '1');
    } catch { /* blocked */ }
    setDense(storageGet('kanzhe.dense') === 'yes');
    setMode(readWebThemeMode());
    setPalette(readWebPalette());
    setPmode(readPlayerMode());
    const syncTheme = () => {
      setMode(readWebThemeMode());
      setPalette(readWebPalette());
    };
    const syncPmode = () => setPmode(readPlayerMode());
    window.addEventListener(WEB_THEME_EVENT, syncTheme);
    window.addEventListener('jm-pmode-changed', syncPmode);
    return () => {
      window.removeEventListener(WEB_THEME_EVENT, syncTheme);
      window.removeEventListener('jm-pmode-changed', syncPmode);
    };
  }, []);

  // ── account, library, likes ───────────────────────────────────────────
  const loadAccount = useCallback(() => {
    const token = storageGet('jm_token');
    setHasToken(Boolean(token));
    if (!token) {
      setMe(null);
      setLikedCount(0);
      setFollows([]);
      void api.get<{ playlists?: SidePlaylist[] }>('/playlists/discover').then((res) => {
        if (res.ok && res.data?.playlists) setPlaylists(res.data.playlists.slice(0, 14));
      });
      return;
    }
    void api.get<{ user: MeUser }>('/auth/me').then((res) => {
      setMe(res.ok && res.data?.user ? res.data.user : null);
    });
    void api.get<{ playlists?: SidePlaylist[] }>('/playlists').then((res) => {
      if (res.ok && res.data?.playlists) setPlaylists(res.data.playlists.slice(0, 20));
    });
    void api.get<{ tracks?: unknown[] }>('/likes').then((res) => {
      if (res.ok) setLikedCount(res.data?.tracks?.length ?? 0);
    });
    void api.get<{ artists?: FollowedArtist[] }>('/follows').then((res) => {
      if (res.ok) setFollows(res.data?.artists ?? []);
    });
  }, []);

  useEffect(() => {
    if (hidden) return;
    loadAccount();
    const reload = () => loadAccount();
    const reloadPlaylists = () => {
      const token = storageGet('jm_token');
      if (!token) return;
      void api.get<{ playlists?: SidePlaylist[] }>('/playlists').then((res) => {
        if (res.ok && res.data?.playlists) setPlaylists(res.data.playlists.slice(0, 20));
      });
    };
    const reloadLikes = () => {
      if (!storageGet('jm_token')) { setLikedCount(0); return; }
      void api.get<{ tracks?: unknown[] }>('/likes').then((res) => {
        if (res.ok) setLikedCount(res.data?.tracks?.length ?? 0);
      });
    };
    window.addEventListener('jm-auth-changed', reload);
    window.addEventListener('jm-pl-changed', reloadPlaylists);
    window.addEventListener('jm-likes-changed', reloadLikes);
    return () => {
      window.removeEventListener('jm-auth-changed', reload);
      window.removeEventListener('jm-pl-changed', reloadPlaylists);
      window.removeEventListener('jm-likes-changed', reloadLikes);
    };
  }, [hidden, pathname, loadAccount]);

  // Pick up `?q=` when landing on the home search results.
  useEffect(() => {
    if (pathname !== '/') return;
    try {
      const q = new URLSearchParams(window.location.search).get('q');
      if (q) {
        setQuery(q);
        window.dispatchEvent(new CustomEvent('jm-search', { detail: q }));
      }
    } catch { /* ignore */ }
  }, [pathname]);

  // ── popover outside click / escape ────────────────────────────────────
  useEffect(() => {
    if (!themeOpen) return;
    const onDown = (ev: MouseEvent) => {
      const target = ev.target as Node;
      if (popRef.current?.contains(target) || themeBtnRef.current?.contains(target)) return;
      setThemeOpen(false);
    };
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') setThemeOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [themeOpen]);

  useEffect(() => { setThemeOpen(false); }, [pathname]);

  if (hidden) return <>{children}</>;

  const toggleCompact = () => {
    setCompact((v) => {
      const next = !v;
      try { localStorage.setItem(SB_COMPACT_KEY, next ? '1' : '0'); } catch { /* blocked */ }
      return next;
    });
  };

  const chooseMode = (next: WebThemeMode) => {
    setMode(next);
    setWebThemeMode(next);
    // setWebThemeMode applies the attribute + event; keep the palette attribute intact.
    const p = readWebPalette();
    document.documentElement.setAttribute('data-palette', p);
    setPalette(p);
  };
  const choosePalette = (next: WebPaletteId) => {
    setPalette(next);
    setWebPalette(next);
  };
  const choosePmode = (next: PlayerMode) => {
    setPmode(next);
    setPlayerMode(next);
  };

  const onSearchChange = (value: string) => {
    setQuery(value);
    window.dispatchEvent(new CustomEvent('jm-search', { detail: value }));
  };
  const onSearchKey = (ev: React.KeyboardEvent<HTMLInputElement>) => {
    if (ev.key !== 'Enter') return;
    const q = query.trim();
    if (!q) return;
    if (pathname !== '/') router.push(`/?q=${encodeURIComponent(q)}`);
    else window.dispatchEvent(new CustomEvent('jm-search', { detail: q }));
  };
  const clearSearch = () => {
    setQuery('');
    window.dispatchEvent(new CustomEvent('jm-search', { detail: '' }));
    searchInputRef.current?.focus();
    if (pathname === '/' && window.location.search) {
      try { window.history.replaceState({}, '', '/'); } catch { /* ignore */ }
    }
  };

  const openAuth = openAuthModal;

  /**
   * Revoke the session on the server first, then clear local state. Clearing the
   * token before the request would make `/auth/logout` answer 401 and leave the
   * session usable until expiry. A network/server failure keeps the session and
   * tells the listener; an already-expired 401 is treated as signed out.
   */
  const logout = async () => {
    if (loggingOut) return;
    setLoggingOut(true);
    const res = await api.post('/auth/logout');
    if (!res.ok && res.status !== 401) {
      setLoggingOut(false);
      showToast(res.error || 'خروج انجام نشد؛ دوباره تلاش کن');
      return;
    }
    clearPrivateServiceWorkerCaches();
    storageRemove('jm_profile');
    storageRemove('jm_token');
    setHasToken(false);
    setMe(null);
    setLikedCount(0);
    setFollows([]);
    setPlaylists([]);
    setLoggingOut(false);
    showToast('از حساب خارج شدی');
  };

  const createPlaylist = async () => {
    if (!storageGet('jm_token')) {
      openAuth();
      return;
    }
    const n = playlists.filter((p) => p.title.startsWith('پلی‌لیست')).length + 1;
    const title = `پلی‌لیست ${faDigits(n)}`;
    const res = await api.post<{ playlist?: SidePlaylist }>('/playlists', { title });
    if (!res.ok || !res.data?.playlist) {
      showToast(res.error || 'ساخت پلی‌لیست انجام نشد');
      return;
    }
    setSbFilter('all');
    setPlaylists((prev) => [{ ...res.data!.playlist!, trackCount: 0 }, ...prev]);
    window.dispatchEvent(new Event('jm-pl-changed'));
    showToast(`«${title}» ساخته شد`);
  };

  const isActive = (match: string) => (match === '/' ? pathname === '/' : pathname.startsWith(match));
  const navClass = (match: string, active?: boolean) =>
    (active ?? isActive(match)) ? 'nav-item active' : 'nav-item';

  const playlistCount = (p: SidePlaylist) => p.trackCount ?? p._count?.items ?? 0;

  return (
    <>
      <div
        ref={appRef}
        id="kz-app"
        data-density={dense ? 'compact' : 'roomy'}
        className={`app drawer-closed${compact ? ' sidebar-compact' : ''}`}
      >
        {/* ── Sidebar ── */}
        <aside className="sidebar" aria-label="ناوبری اصلی">
          <div className="sb-card sb-nav-card">
            <div className="sb-brand-row">
              <div className="sb-brand-main">
                <span className="brand-mark" aria-hidden="true">
                  <BrandMark size={19} />
                </span>
                <div className="sb-brand-text">
                  <strong>رادیو کانژه</strong>
                  <small>استریم موسیقی فارسی</small>
                </div>
              </div>
              <button
                type="button"
                className="sb-collapse"
                onClick={toggleCompact}
                title="جمع یا باز کردن منو"
                aria-label="جمع یا باز کردن منو"
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round">
                  <path d="m9 6 6 6-6 6" />
                </svg>
              </button>
            </div>

            <nav className="nav-group">
              <Link href="/" className={navClass('/')} title="خانه">
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinejoin="round">
                  <path d="m4 11 8-7 8 7v9H4z" />
                </svg>
                <span>خانه</span>
              </Link>
              <button
                type="button"
                className="nav-item"
                title="کشف و مرور"
                onClick={() => window.dispatchEvent(new Event('jm-command-open'))}
              >
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round">
                  <circle cx="11" cy="11" r="7" />
                  <path d="m20 20-3.5-3.5" />
                </svg>
                <span>کشف و مرور</span>
              </button>
              <Link href="/radio" className={navClass('/radio')} title="رادیو زنده">
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round">
                  <circle cx="12" cy="12" r="2" />
                  <path d="M16.2 7.8a6 6 0 0 1 0 8.4M7.8 16.2a6 6 0 0 1 0-8.4M19.1 4.9a10 10 0 0 1 0 14.2M4.9 19.1a10 10 0 0 1 0-14.2" />
                </svg>
                <span>رادیو زنده</span>
                <em className="nav-badge" aria-label="ایستگاه‌های زنده"><i /><span>زنده</span></em>
              </Link>
              <Link href="/podcasts" className={navClass('/podcasts')} title="پادکست‌ها">
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round">
                  <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" />
                  <path d="M19 10v2a7 7 0 0 1-14 0v-2M12 19v3M8 22h8" />
                </svg>
                <span>پادکست‌ها</span>
              </Link>
              <Link href="/profile" className={navClass('/profile')} title="کتابخانه من">
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round">
                  <path d="M4 6h16M4 12h16M4 18h10" />
                </svg>
                <span>کتابخانه من</span>
              </Link>
              <Link href="/stats" className={navClass('/stats')} title="آمار من">
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round">
                  <path d="M4 20V10M10 20V4M16 20v-7M22 20H2" />
                </svg>
                <span>آمار من</span>
              </Link>
              <Link href="/apps" className={navClass('/apps')} title="اپلیکیشن‌ها">
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round">
                  <rect x="6" y="2.5" width="12" height="19" rx="2.5" />
                  <path d="M11 18.5h2" />
                </svg>
                <span>اپلیکیشن‌ها</span>
              </Link>
            </nav>
          </div>

          <div className="sb-card sb-lib-card">
            <div className="sb-lib-head">
              <span className="sb-lib-title">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round">
                  <path d="M4 19.5V5a1 1 0 0 1 1-1h3v16H5a1 1 0 0 1-1-.5ZM11 4h3v16h-3zM17 5.5l3 14" />
                </svg>
                <span>کتابخانه تو</span>
              </span>
              <div className="sb-lib-actions">
                <Link href="/profile" className="sb-see-all" title="باز کردن کتابخانه کامل">همه</Link>
                <button type="button" className="sb-add-btn" onClick={() => void createPlaylist()} title="ساخت پلی‌لیست جدید" aria-label="ساخت پلی‌لیست جدید">
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                    <path d="M12 5v14M5 12h14" />
                  </svg>
                </button>
              </div>
            </div>

            <div className="sb-filters" role="group" aria-label="فیلتر کتابخانه">
              <button type="button" className={`sb-chip${sbFilter === 'all' ? ' active' : ''}`} aria-pressed={sbFilter === 'all'} onClick={() => setSbFilter('all')}>همه</button>
              <button type="button" className={`sb-chip${sbFilter === 'playlist' ? ' active' : ''}`} aria-pressed={sbFilter === 'playlist'} onClick={() => setSbFilter('playlist')}>پلی‌لیست</button>
              <button type="button" className={`sb-chip${sbFilter === 'artist' ? ' active' : ''}`} aria-pressed={sbFilter === 'artist'} onClick={() => setSbFilter('artist')}>هنرمند</button>
            </div>

            {sbFilter !== 'artist' && (
              <Link href="/profile" className="liked-tile" title="آهنگ‌های پسندیده‌شده">
                <span className="liked-art" aria-hidden="true">
                  <svg viewBox="0 0 24 24" fill="currentColor">
                    <path d="M12 20.5C6.8 16.9 3.5 13.5 3.5 9.6 3.5 6.8 5.6 4.8 8.1 4.8c1.6 0 3.1.8 3.9 2.1.8-1.3 2.3-2.1 3.9-2.1 2.5 0 4.6 2 4.6 4.8 0 3.9-3.3 7.3-8.5 10.9Z" />
                  </svg>
                </span>
                <span className="liked-text">
                  <b>آهنگ‌های پسندیده‌شده</b>
                  <span>{hasToken ? `${faDigits(likedCount)} آهنگ` : 'وارد شوید تا ببینید'}</span>
                </span>
              </Link>
            )}

            <div className="sidebar-playlists">
              {sbFilter === 'artist' ? (
                follows.length > 0 ? follows.map((a) => (
                  <Link key={a.id} href={`/artist/${encodeURIComponent(a.slug || a.id)}`} className="pl-link" title={a.name}>
                    <span className="pl-thumb"><Cover src={a.avatarUrl} alt="" seed={a.name} /></span>
                    <span className="pl-text"><b>{a.name}</b><span>هنرمند دنبال‌شده</span></span>
                  </Link>
                )) : (
                  <span className="pl-text" style={{ padding: '8px 6px', color: 'var(--muted)', fontSize: 12 }}>
                    {hasToken ? 'هنوز هنرمندی را دنبال نکرده‌ای.' : 'برای دیدن هنرمندان دنبال‌شده وارد شوید.'}
                  </span>
                )
              ) : (
                playlists.map((p) => {
                  const href = `/playlist/${p.id}`;
                  const active = pathname === href;
                  return (
                    <Link key={p.id} href={href} className={`pl-link${active ? ' active' : ''}`} title={p.title}>
                      <span className="pl-thumb">
                        <Cover src={p.coverUrl} alt="" seed={p.title} />
                        <span className="pl-hover-play" aria-hidden="true">
                          <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M7 4v16l13-8z" /></svg>
                        </span>
                      </span>
                      <span className="pl-text">
                        <b>{p.title}</b>
                        <span className="sub-line">{faDigits(playlistCount(p))} آهنگ</span>
                      </span>
                    </Link>
                  );
                })
              )}
            </div>
          </div>
        </aside>

        {/* ── Appearance popover ── */}
        <div ref={popRef} id="themePopover" className={`theme-popover${themeOpen ? ' open' : ''}`} role="dialog" aria-label="تنظیمات ظاهر و رنگ">
          <h4>حالت نمایش</h4>
          <div className="theme-modes" role="group" aria-label="حالت نمایش">
            <button type="button" className={`theme-mode${mode === 'dark' ? ' active' : ''}`} onClick={() => chooseMode('dark')}>تیره</button>
            <button type="button" className={`theme-mode${mode === 'oled' ? ' active' : ''}`} onClick={() => chooseMode('oled')}>OLED</button>
            <button type="button" className={`theme-mode${mode === 'light' ? ' active' : ''}`} onClick={() => chooseMode('light')}>روشن</button>
          </div>
          <h4>پالت رنگ تاکیدی</h4>
          <div className="swatches" role="group" aria-label="پالت رنگ">
            {PALETTES.map((p) => (
              <button
                key={p.id}
                type="button"
                className={`swatch${palette === p.id ? ' active' : ''}`}
                style={{ background: p.color }}
                aria-label={p.label}
                aria-pressed={palette === p.id}
                onClick={() => choosePalette(p.id)}
              />
            ))}
          </div>
          <h4>فونت رابط</h4>
          <WebFontPicker compact />
          <button type="button" className="studio-density" aria-pressed={dense} onClick={() => {
            setDense(!dense);
            storageSet('kanzhe.dense', dense ? 'no' : 'yes');
          }}>نمای فشردهٔ فهرست‌ها <span>{dense ? 'روشن' : 'خاموش'}</span></button>
          <h4>حالت پلیر پایین</h4>
          <div className="pmode-modes" role="group" aria-label="حالت پلیر پایین">
            <button type="button" className={`pmode-btn${pmode === 'pinned' ? ' active' : ''}`} onClick={() => choosePmode('pinned')}>همیشه نمایان</button>
            <button type="button" className={`pmode-btn${pmode === 'auto' ? ' active' : ''}`} onClick={() => choosePmode('auto')}>فقط هنگام پخش</button>
          </div>
        </div>

        {/* ── Main stage ── */}
        <main className="stage" id="stage">
          <header className="topbar">
            <label className={`search-wrap${query.trim() ? ' has-val' : ''}`} id="searchWrap">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round">
                <circle cx="11" cy="11" r="7" />
                <path d="m20 20-3.5-3.5" />
              </svg>
              <input
                ref={searchInputRef}
                type="search"
                value={query}
                onChange={(e) => onSearchChange(e.target.value)}
                onKeyDown={onSearchKey}
                placeholder="جست‌وجوی آهنگ، هنرمند یا آلبوم…"
                aria-label="جست‌وجو"
              />
              <button type="button" className="search-clear" onClick={clearSearch} aria-label="پاک‌کردن جست‌وجو">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                  <path d="M18 6 6 18M6 6l12 12" />
                </svg>
              </button>
            </label>
            <div className="topbar-end">
              <button
                ref={themeBtnRef}
                type="button"
                className={`icon-pill${themeOpen ? ' active' : ''}`}
                aria-expanded={themeOpen}
                aria-controls="themePopover"
                title="ظاهر و رنگ"
                aria-label="ظاهر و رنگ"
                onClick={() => setThemeOpen((v) => !v)}
              >
                <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinejoin="round">
                  <circle cx="12" cy="12" r="4" />
                  <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
                </svg>
              </button>
              {me ? (
                <>
                  <Link href="/profile" className="user-chip" aria-label="حساب کاربری">
                    <span className="avatar">{me.displayName.trim().charAt(0) || 'ک'}</span>
                    <span>{me.username ? `@${me.username}` : me.displayName}</span>
                  </Link>
                  <button
                    type="button"
                    className="icon-pill"
                    onClick={() => void logout()}
                    disabled={loggingOut}
                    aria-busy={loggingOut}
                    title="خروج از حساب"
                    aria-label="خروج از حساب"
                  >
                    <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4M10 17l5-5-5-5M15 12H3" />
                    </svg>
                  </button>
                </>
              ) : (
                <button type="button" className="user-chip is-guest" onClick={openAuth} aria-label="ورود یا حساب کاربری">
                  <span className="avatar">و</span>
                  <span>ورود / عضویت</span>
                </button>
              )}
            </div>
          </header>

          <StudioRail />
          <div className="content" id="viewRoot">{children}</div>
        </main>

        <PlayerDock />
      </div>

      <MobileBottomNav />
      <AuthModal />
    </>
  );
}
