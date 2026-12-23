'use client';

/**
 * Desktop top navigation (Phase 5 section 3).
 *
 * Seven primary destinations sit in ONE row that never wraps: when the viewport
 * is too narrow for all of them, the tail collapses into a "More" menu instead
 * of wrapping onto a second line. Search is deliberately NOT a nav item - it is
 * its own action that opens the shared command palette (the same palette Ctrl+K
 * opens), so keyboard and mouse users reach one search implementation.
 *
 * The right-hand cluster carries the account/settings menu (theme, language,
 * account, integrations, logout) and, only for signed-in staff, the management
 * links. The staff test is the same one the rest of the app uses
 * (['superadmin','editor','moderator','viewer'].includes(role)); the role
 * itself comes from `GET /auth/me`, the endpoint the home view and the admin
 * shell already read.
 *
 * Mobile keeps `MobileBottomNav`; the whole bar is desktop-only, so the two
 * never render at the same time.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { LOCALE_STORAGE_KEY, type Locale, type MessageKey } from '@jamiomusic/core';
import { api } from '../api';
import { clearPrivateServiceWorkerCaches } from '../sw-client';
import { storageGet } from '../storage';
import { useLocale } from '../i18n';
import {
  IconBell,
  IconChevronDown,
  IconChart,
  IconDisc,
  IconGlobe,
  IconHeadphones,
  IconHome,
  IconList,
  IconLock,
  IconLyrics,
  IconMic,
  IconMusic,
  IconPin,
  IconDownload,
  IconRadio,
  IconSearch,
  IconSettings,
  IconUser,
  type IconProps,
} from './Icons';
import { WebThemePicker } from './WebThemePicker';

/** Roles the app already treats as staff (home-view + admin shell gate). */
const STAFF_ROLES = ['superadmin', 'editor', 'moderator', 'viewer'];

interface MeUser {
  displayName?: string;
  role?: string;
}

/**
 * Shared `/auth/me` cache for the two header components: one request per token
 * instead of one per component per route change. `jm-auth-changed` (login,
 * logout, 2FA) clears it so both bars refresh together.
 */
let meCache: { token: string; ok: boolean; user: MeUser | null } | null = null;
let meInflight: { token: string; promise: Promise<{ ok: boolean; user: MeUser | null }> } | null = null;

function loadMe(token: string): Promise<{ ok: boolean; user: MeUser | null }> {
  if (meCache?.token === token) return Promise.resolve({ ok: meCache.ok, user: meCache.user });
  if (meInflight?.token === token) return meInflight.promise;
  const promise = api
    .get<{ user?: MeUser }>('/auth/me')
    .then((res) => {
      const user = res.ok ? (res.data?.user ?? null) : null;
      meCache = { token, ok: res.ok, user };
      return { ok: res.ok, user };
    })
    .catch(() => ({ ok: false, user: null }))
    .finally(() => {
      if (meInflight?.promise === promise) meInflight = null;
    });
  meInflight = { token, promise };
  return promise;
}

function useHeaderMe(pathname: string): { me: MeUser | null; signedIn: boolean } {
  const [state, setState] = useState<{ me: MeUser | null; signedIn: boolean }>({ me: null, signedIn: false });
  useEffect(() => {
    let cancelled = false;
    const load = () => {
      const token = storageGet('jm_token');
      if (!token) {
        setState({ me: null, signedIn: false });
        return;
      }
      void loadMe(token).then((res) => {
        if (cancelled) return;
        setState({ me: res.ok ? res.user : null, signedIn: res.ok });
      });
    };
    const onAuth = () => {
      meCache = null;
      load();
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === 'jm_token' || event.key === null) onAuth();
    };
    load();
    window.addEventListener('jm-auth-changed', onAuth);
    window.addEventListener('storage', onStorage);
    return () => {
      cancelled = true;
      window.removeEventListener('jm-auth-changed', onAuth);
      window.removeEventListener('storage', onStorage);
    };
  }, [pathname]);
  return state;
}

interface Primary {
  href: string;
  label: string;
  Icon: (p: IconProps) => React.JSX.Element;
  /** `pathname.startsWith` match, like MobileBottomNav. */
  match: string;
}

const PRIMARY: Primary[] = [
  // Five destinations only: the header must stay a signpost, not a sitemap.
  // Everything else lives in the sidebar rail (desktop) or the bottom bar
  // (mobile); repeating them here made the bar read like a debugging list and
  // pushed the account cluster off narrow laptops.
  { href: '/', label: 'خانه', Icon: IconHome, match: '/' },
  { href: '/archive', label: 'آرشیو', Icon: IconMusic, match: '/archive' },
  { href: '/albums', label: 'آلبوم‌ها', Icon: IconDisc, match: '/albums' },
  { href: '/podcasts', label: 'پادکست‌ها', Icon: IconMic, match: '/podcasts' },
  { href: '/radio', label: 'رادیو', Icon: IconRadio, match: '/radio' },
];

/** Secondary destinations: always behind «بیشتر», never inline. */
const SECONDARY: Primary[] = [
  { href: '/profile', label: 'کتابخانه من', Icon: IconList, match: '/profile' },
  { href: '/feed', label: 'تازه‌ها', Icon: IconBell, match: '/feed' },
  { href: '/room', label: 'اتاق گوش‌دادن', Icon: IconHeadphones, match: '/room' },
  { href: '/karaoke', label: 'کارائوکه', Icon: IconLyrics, match: '/karaoke' },
  { href: '/wrapped', label: 'جمع‌بندی سال', Icon: IconChart, match: '/wrapped' },
  { href: '/podcasts/offline', label: 'دانلودهای آفلاین', Icon: IconPin, match: '/podcasts/offline' },
  // The install page answers the one question every new visitor has (and the
  // Play Protect warning they will see): web app or APK, and why the notice exists.
  { href: '/install', label: 'نصب اپ', Icon: IconDownload, match: '/install' },
];

const STAFF_LINKS = [
  { href: '/admin', label: 'پنل مدیریت', Icon: IconSettings },
  { href: '/admin/sources', label: 'خزنده‌ها', Icon: IconGlobe },
];

/** Message catalog key for each known destination (labels follow the locale). */
const NAV_LABEL_KEYS: Record<string, MessageKey> = {
  '/': 'home',
  '/archive': 'topNavArchive',
  '/albums': 'topNavAlbums',
  '/podcasts': 'navPodcasts',
  '/radio': 'topNavRadio',
  '/profile': 'topNavLibrary',
  '/feed': 'navUpdates',
  '/room': 'room',
  '/karaoke': 'navKaraoke',
  '/wrapped': 'wrapped',
  '/podcasts/offline': 'topNavOffline',
  '/install': 'topNavInstall',
  '/admin': 'admin',
  '/admin/sources': 'topNavCrawlers',
};

/** Breakpoints at which the tail of the primary row moves into the More menu. */
/** How many of the five primary links fit inline at this width. */
function overflowCount(width: number): number {
  if (width >= 1100) return 0;
  if (width >= 980) return 1;
  if (width >= 880) return 2;
  return 3;
}

function useViewportWidth(): number {
  const [width, setWidth] = useState(1440);
  useEffect(() => {
    const onResize = () => setWidth(window.innerWidth || 1440);
    onResize();
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  return width;
}

export function SiteHeader() {
  const pathname = usePathname() ?? '/';
  const width = useViewportWidth();
  const { locale, t: tr } = useLocale();

  // embed / car / admin keep their own focused shells, like SiteFooter.
  const hidden =
    pathname.startsWith('/embed') || pathname.startsWith('/car') || pathname.startsWith('/admin');

  const { me, signedIn } = useHeaderMe(pathname);
  const [userOpen, setUserOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);

  const userRef = useRef<HTMLDivElement>(null);
  const moreRef = useRef<HTMLLIElement>(null);

  // Click-outside closes the two dropdowns; Escape too.
  useEffect(() => {
    if (!userOpen && !moreOpen) return;
    const onPointer = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (userOpen && userRef.current && target && !userRef.current.contains(target)) setUserOpen(false);
      if (moreOpen && moreRef.current && target && !moreRef.current.contains(target)) setMoreOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setUserOpen(false);
        setMoreOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [userOpen, moreOpen]);

  const isStaff = Boolean(me?.role && STAFF_ROLES.includes(me.role));
  const overflow = overflowCount(width);
  const inline = useMemo(() => PRIMARY.slice(0, PRIMARY.length - overflow), [overflow]);
  // The «بیشتر» panel always offers the secondary destinations, plus whichever
  // primary links did not fit at this width — so nothing becomes unreachable
  // when the window narrows.
  const overflowed = useMemo(
    () => [...PRIMARY.slice(PRIMARY.length - overflow), ...SECONDARY],
    [overflow],
  );

  const isActive = (item: Primary) =>
    item.match === '/' ? pathname === '/' : pathname.startsWith(item.match);

  const logout = async () => {
    const result = await api.post('/auth/logout');
    if (!result.ok) { window.alert(result.error ?? tr('error')); return; }
    clearPrivateServiceWorkerCaches();
    setUserOpen(false);
    try { localStorage.removeItem('jm_token'); } catch { /* storage blocked */ }
    window.dispatchEvent(new Event('jm-auth-changed'));
    window.location.assign('/');
  };

  if (hidden) return null;

  return (
    <header className="jm-top-header">
      <nav className="jm-top-nav" aria-label={tr('mainNavLabel')}>
        <ul className="jm-top-primary" role="list">
          {inline.map((item) => (
            <li key={item.href}>
              <Link
                href={item.href}
                className="jm-top-link"
                aria-current={isActive(item) ? 'page' : undefined}
              >
                <item.Icon size={17} />
                <span>{tr(NAV_LABEL_KEYS[item.href] ?? 'home')}</span>
              </Link>
            </li>
          ))}
          {(
            <li className="jm-top-menu-wrap" ref={moreRef}>
              <button
                type="button"
                className="jm-top-link jm-top-more-btn"
                aria-label={tr('topNavMore')}
                aria-expanded={moreOpen}
                aria-haspopup="menu"
                onClick={() => {
                  setMoreOpen((v) => !v);
                  setUserOpen(false);
                }}
              >
                <IconList size={17} />
                <span>{tr('topNavMore')}</span>
                <IconChevronDown size={14} />
              </button>
              {moreOpen && (
                <div className="jm-top-menu" role="menu">
                  {overflowed.map((item) => (
                    <Link
                      key={item.href}
                      href={item.href}
                      role="menuitem"
                      className="jm-top-menu-item"
                      onClick={() => setMoreOpen(false)}
                    >
                      <item.Icon size={16} />
                      <span>{tr(NAV_LABEL_KEYS[item.href] ?? 'home')}</span>
                    </Link>
                  ))}
                  {isStaff && (
                    <>
                      <div className="jm-top-menu-sep" />
                      {tr('navGroupAdmin')}
                      {STAFF_LINKS.map(({ href, Icon }) => (
                        <Link
                          key={href}
                          href={href}
                          role="menuitem"
                          className="jm-top-menu-item"
                          onClick={() => setMoreOpen(false)}
                        >
                          <Icon size={16} />
                          <span>{tr(NAV_LABEL_KEYS[href] ?? 'home')}</span>
                        </Link>
                      ))}
                    </>
                  )}
                </div>
              )}
            </li>
          )}
        </ul>

        <div className="jm-top-actions">
          <button
            type="button"
            className="jm-top-search"
            aria-label={tr('searchA11y')}
            title={tr('searchA11y')}
            onClick={() => window.dispatchEvent(new Event('jm-command-open'))}
          >
            <IconSearch size={17} />
            <span className="jm-desktop-wide-only">{tr('search')}</span>
            <kbd className="jm-top-kbd jm-desktop-wide-only">Ctrl+K</kbd>
          </button>

          <div className="jm-top-menu-wrap" ref={userRef}>
            <button
              type="button"
              className="jm-top-account"
              aria-label={signedIn ? tr('menuAccountName') : tr('menuSignIn')}
              aria-haspopup={signedIn ? 'menu' : undefined}
              aria-expanded={signedIn ? userOpen : undefined}
              onClick={() => {
                // Signed out: the header is an entry point to the login dialog,
                // not a dead "account" menu. Home listens for this event; on any
                // other route we send the visitor there first.
                if (!signedIn) {
                  try { sessionStorage.setItem('jm_auth_open', '1'); } catch { /* storage blocked */ }
                  // From another route the dialog lives on "/": carry a one-shot
                  // flag across the navigation, otherwise the dispatched event
                  // fired before unload and the visitor landed on home with
                  // nothing opened (had to press "ورود" a second time).
                  if (window.location.pathname !== '/') {
                    try { sessionStorage.setItem('jm_auth_open', '1'); } catch { /* storage blocked */ }
                    window.location.assign('/');
                    return;
                  }
                  window.dispatchEvent(new Event('jm-auth-open'));
                  return;
                }
                setUserOpen((v) => !v);
                setMoreOpen(false);
              }}
            >
              <IconUser size={17} />
              <span className="jm-desktop-wide-only">
                {signedIn ? me?.displayName || tr('menuAccountName') : tr('login')}
              </span>
              <IconChevronDown size={14} />
            </button>
            {userOpen && (
              <div className="jm-top-menu jm-top-user-menu" role="menu">
                {tr('menuAccount')}
                <Link href="/profile" role="menuitem" className="jm-top-menu-item" onClick={() => setUserOpen(false)}>
                  <IconUser size={16} />
                  <span>{signedIn ? me?.displayName || tr('menuAccountName') : tr('menuSignIn')}</span>
                </Link>
                <Link href="/profile" role="menuitem" className="jm-top-menu-item" onClick={() => setUserOpen(false)}>
                  <IconList size={16} />
                  <span>{tr('menuLibrary')}</span>
                </Link>
                <Link href="/profile/security" role="menuitem" className="jm-top-menu-item" onClick={() => setUserOpen(false)}>
                  <IconLock size={16} />
                  <span>{tr('menuSecurity')}</span>
                </Link>

                <div className="jm-top-menu-sep" />
                {tr('menuLanguage')}
                <LocaleSwitch locale={locale} />

                <div className="jm-top-menu-sep" />
                {tr('menuAppearance')}
                <WebThemePicker />

                {signedIn && (
                  <>
                    <div className="jm-top-menu-sep" />
                    <button
                      type="button"
                      role="menuitem"
                      className="jm-top-menu-item jm-top-logout"
                      onClick={logout}
                    >
                      <IconUser size={16} />
                      <span>{tr('menuLogout')}</span>
                    </button>
                  </>
                )}
              </div>
            )}
          </div>
        </div>
      </nav>
    </header>
  );
}

/** Persian / English switch backed by the existing locale cookie + storage. */
function LocaleSwitch({ locale }: { locale: Locale }) {
  const { setLocale, t: tr } = useLocale();
  const choose = (next: Locale) => {
    setLocale(next);
    try {
      localStorage.setItem(LOCALE_STORAGE_KEY, next);
    } catch {
      /* storage may be blocked; the provider's cookie write still applies */
    }
  };
  return (
    <div className="jm-top-lang">
      <button
        type="button"
        className="jm-top-lang-btn"
        aria-pressed={locale === 'fa'}
        onClick={() => choose('fa')}
      >
        {tr('langPersian')}
      </button>
      <button
        type="button"
        className="jm-top-lang-btn"
        aria-pressed={locale === 'en'}
        onClick={() => choose('en')}
      >
        English
      </button>
    </div>
  );
}

/**
 * Contextual / secondary destinations only - never a primary destination.
 * Rooms, Wrapped, Feed, recently played and (staff only) management links.
 */
export function SiteSecondaryNav() {
  const pathname = usePathname() ?? '/';
  const { t: tr } = useLocale();
  const { me } = useHeaderMe(pathname);

  const isStaff = Boolean(me?.role && STAFF_ROLES.includes(me.role));

  // embed / car / admin keep their own focused shells; hooks stay above so the
  // component's hook order never changes between routes.
  if (pathname.startsWith('/embed') || pathname.startsWith('/car') || pathname.startsWith('/admin')) {
    return null;
  }

  const links = [
    { href: '/room', label: 'اتاق گوش‌دادن', Icon: IconHeadphones },
    { href: '/wrapped', label: 'جمع‌بندی سال', Icon: IconChart },
    { href: '/feed', label: 'تغذیه تازه‌ها', Icon: IconRadio },
    { href: '/podcasts/offline', label: 'دانلودهای آفلاین', Icon: IconPin },
    ...(isStaff ? STAFF_LINKS : []),
  ];

  return (
    <aside className="jm-side-nav" aria-label={tr('sidebarShortcutsLabel')}>
      <p className="jm-side-title">{tr('sidebarShortcutsTitle')}</p>
      <ul role="list">
        {links.map(({ href, Icon }) => (
          <li key={href}>
            <Link
              href={href}
              className="jm-side-link"
              aria-current={pathname === href ? 'page' : undefined}
            >
              <Icon size={16} />
              <span>{tr(NAV_LABEL_KEYS[href] ?? 'home')}</span>
            </Link>
          </li>
        ))}
      </ul>
    </aside>
  );
}

export default SiteHeader;
