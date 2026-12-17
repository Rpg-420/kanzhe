'use client';

/**
 * Admin shell — the chrome around every /admin route.
 *
 * Structure: a sticky rail (grouped destinations, one icon per module), a sticky
 * top bar (breadcrumb + command palette + locale + a way back to the player), and
 * one content column capped at 1240px. The rail scrolls on its own so a long menu
 * can never push its footer off-screen, and below 1000px it becomes a drawer.
 *
 * The API still authorizes every request; hiding an item here is presentation only
 * (see modules.ts).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { LocaleToggle, useLocale } from '../i18n';
import { ResourceMessage } from '../resource-state';
import { ADMIN_NAV_GROUPS, type AdminNavGroup, type AdminNavItem } from './modules';
import { useAdmin } from './admin-context';
import { useDialog } from '../use-dialog';
import {
  IconArchive, IconChart, IconChat, IconCheck, IconClock, IconClose, IconDisc, IconDownload,
  IconFile, IconGlobe, IconGrid, IconHeadphones, IconKey, IconLayers, IconMenu, IconMic,
  IconMusic, IconPalette, IconRadio, IconSearch, IconSettings, IconShield, IconSliders, IconSparkles,
  IconStethoscope, IconUser, IconWebhook,
} from '../components/Icons';

/** One icon per module — the rail has to be scanable by shape, not by reading. */
const NAV_ICONS: Record<string, (p: { size?: number }) => React.ReactElement> = {
  dashboard: IconGrid,
  analytics: IconChart,
  edits: IconMusic,
  artists: IconUser,
  dups: IconLayers,
  health: IconStethoscope,
  rules: IconSparkles,
  podcasts: IconMic,
  comments: IconChat,
  sources: IconGlobe,
  downloads: IconDownload,
  jobs: IconClock,
  users: IconUser,
  rooms: IconRadio,
  config: IconSliders,
  settings: IconSettings,
  flags: IconSliders,
  branding: IconPalette,
  approvals: IconCheck,
  keys: IconKey,
  webhooks: IconWebhook,
  backups: IconArchive,
  audit: IconFile,
};

/**
 * One sentence per screen. A workspace should say what a page is for before it
 * shows a table, and this keeps the copy in one place instead of 22 pages.
 */
const PAGE_DESCRIPTIONS: Record<string, string> = {
  '/admin': 'آنچه باز مانده، و سلامت وابستگی‌ها در یک نگاه.',
  '/admin/analytics': 'آمار پخش، شنونده‌ها و روند کاتالوگ.',
  '/admin/tracks': 'ویرایش، قرنطینه، حذف گروهی و ساخت ترک یا پلی‌لیست.',
  '/admin/artists': 'دیسکوگرافی هنرمندان، ادغام تکراری‌ها و غنی‌سازی متادیتا.',
  '/admin/duplicates': 'خوشه‌های ترک و پلی‌لیست تکراری و ادغام ایمن.',
  '/admin/health': 'آنچه کاتالوگ کم دارد، با ترمیم یک‌کلیکی برای هر شکاف.',
  '/admin/rules': 'پلی‌لیست‌هایی که با قانون ساخته می‌شوند و زمان‌بندی اجرایشان.',
  '/admin/podcasts': 'شوها، قسمت‌ها و اتصال یک قسمت به فایل قابل پخش.',
  '/admin/comments': 'نظرات کاربران و بازبینی آن‌ها.',
  '/admin/sources': 'سلامت منابع جذب، قطع‌کننده‌ها و اجرای دستی هر منبع.',
  '/admin/downloads': 'کشف از منابع بیرونی، صف دانلود و پیوند فایل به ترک.',
  '/admin/jobs': 'کارهای زمان‌بندی‌شده: آخرین اجرا، وضعیت و اجرای فوری.',
  '/admin/users': 'کاربران، نقش‌ها و نشست‌های فعال.',
  '/admin/rooms': 'اتاق‌های پخش هم‌زمان و اعضای آن‌ها.',
  '/admin/settings': 'هویت سایت، نسخهٔ اپ، اطلاعیه و مسیر رسانه — همه از یک صفحه.',
  '/admin/config': 'پرچم‌های تنظیمات که بدون ری‌استارت اثر می‌کنند.',
  '/admin/branding': 'نام، رنگ و لوگوی نسخهٔ سفیدبرچسب.',
  '/admin/approvals': 'تغییرهایی که منتظر تأیید یک اپراتور دیگر هستند.',
  '/admin/keys': 'کلیدهای API برای ربات‌ها و یکپارچه‌سازی‌ها.',
  '/admin/webhooks': 'اشتراک رویدادها، تحویل‌های مرده و تلاش مجدد.',
  '/admin/backups': 'ساخت، دانلود و بازگردانی نسخهٔ پشتیبان.',
  '/admin/audit': 'دفتر رویدادهای مدیریتی و سیاست نگهداری.',
  '/admin/metrics': 'متریک‌های سیستم و اجرای عملیات نگهداری.',
};

/** Privileged roles are asked to enrol in 2FA; the banner never blocks a route. */
const TWO_FA_ROLES = ['editor', 'moderator', 'superadmin'];

function NavIcon({ id, size = 16 }: { id: string; size?: number }) {
  const Cmp = NAV_ICONS[id] ?? IconDisc;
  return <Cmp size={size} />;
}

export function AdminShell({ children }: { children: React.ReactNode }) {
  const { t: tr } = useLocale();
  const pathname = usePathname() ?? '/admin';
  const router = useRouter();
  const { canRead, canWrite, session, msg, msgTone, setMsg, role, totpEnabled, readableModules } = useAdmin();
  const needTwoFactor = TWO_FA_ROLES.includes(role) && totpEnabled !== true;

  const [paletteOpen, setPaletteOpen] = useState(false);
  const [paletteQuery, setPaletteQuery] = useState('');
  const [paletteIndex, setPaletteIndex] = useState(0);
  const [navOpen, setNavOpen] = useState(false);
  const railRef = useRef<HTMLElement | null>(null);
  const paletteRef = useRef<HTMLDivElement | null>(null);

  // Closing a dialog must hand focus back to what opened it, or a keyboard
  // user lands at the top of the document.
  const closePalette = useCallback(() => {
    setPaletteOpen(false);
    requestAnimationFrame(() => document.getElementById('adm-palette-trigger')?.focus());
  }, []);

  // A drawer that survives navigation covers the page you just opened.
  useEffect(() => { setNavOpen(false); }, [pathname]);

  // Esc, focus trap and focus return for both overlays.
  useDialog(paletteRef, paletteOpen, closePalette);
  useDialog(railRef, navOpen, () => setNavOpen(false));

  // A modal overlay must not scroll the page behind it.
  useEffect(() => {
    if (!paletteOpen && !navOpen) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = previous; };
  }, [paletteOpen, navOpen]);

  // A message is an acknowledgement, not a log line: clear it so the panel does
  // not carry a stale "saved" from three screens ago.
  useEffect(() => {
    if (!msg) return;
    const timer = setTimeout(() => setMsg(''), 6000);
    return () => clearTimeout(timer);
  }, [msg, setMsg]);

  // Keep the highlighted row in view as the arrows move it.
  useEffect(() => {
    document.getElementById(`adm-palette-opt-${paletteIndex}`)?.scrollIntoView({ block: 'nearest' });
  }, [paletteIndex, paletteOpen]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((v) => !v);
        setPaletteQuery('');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  /**
   * Permission-gated registry with hidden entries kept in. The breadcrumb and
   * page title need a hidden route's label, while only the non-hidden ones
   * appear in the rail/palette.
   */
  const readable = useMemo(() => {
    const out: Array<{ item: AdminNavItem; group: AdminNavGroup }> = [];
    for (const group of ADMIN_NAV_GROUPS) {
      for (const item of group.items) {
        const gated = !item.module || (item.write ? canWrite(item.module) : canRead(item.module));
        const ok = gated || (item.anyOf?.some((cap) =>
          cap.access === 'write' ? canWrite(cap.module) : canRead(cap.module)) ?? false);
        if (ok) out.push({ item, group });
      }
    }
    return out;
  }, [canRead, canWrite]);

  /** Items the caller may read, each tagged with the group it came from. */
  const allowed = useMemo(() => readable.filter(({ item }) => !item.hidden), [readable]);

  const filteredItems = useMemo(() => {
    const q = paletteQuery.trim().toLowerCase();
    if (!q) return allowed;
    return allowed.filter(({ item }) => {
      const label = tr(item.labelKey, item.params).toLowerCase();
      return label.includes(q) || item.href.toLowerCase().includes(q) || item.id.toLowerCase().includes(q);
    });
  }, [allowed, paletteQuery, tr]);

  const current = readable.find(({ item }) => item.href === pathname);
  const currentTitle = current ? tr(current.item.labelKey, current.item.params) : tr('adminTitle');
  const currentGroup = current ? tr(current.group.titleKey) : tr('adminNavOverview');

  return (
    <div className="admin-app" data-nav-open={navOpen ? 'true' : 'false'}>
      <button
        type="button"
        className="adm-backdrop"
        aria-label="بستن منو"
        tabIndex={-1}
        onClick={() => setNavOpen(false)}
      />

      <nav
        aria-label={tr('adminNavLabel')}
        className="adm-rail"
        id="jm-admin-nav"
        ref={railRef}
        role={navOpen ? 'dialog' : undefined}
        aria-modal={navOpen ? true : undefined}
      >
        <Link href="/admin" className="adm-brand">
          <span className="adm-brand-mark">ک</span>
          <span className="adm-brand-text">
            <span className="adm-brand-title">{tr('adminTitle')}</span>
            <span className="adm-brand-sub">کانژه</span>
          </span>
        </Link>

        <div className="adm-rail-scroll">
          {ADMIN_NAV_GROUPS.map((group) => {
            const items = allowed.filter((entry) => entry.group.id === group.id).map((e) => e.item);
            if (items.length === 0) return null;
            return (
              <div key={group.id} className="adm-group">
                <p className="adm-group-label">{tr(group.titleKey)}</p>
                <ul className="adm-nav">
                  {items.map((item) => {
                    const active = pathname === item.href;
                    return (
                      <li key={item.id}>
                        <Link
                          href={item.href}
                          className="adm-nav-link"
                          aria-current={active ? 'page' : undefined}
                          title={tr(item.labelKey, item.params)}
                        >
                          <span className="adm-nav-icon"><NavIcon id={item.id} /></span>
                          <span className="adm-nav-text">{tr(item.labelKey, item.params)}</span>
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              </div>
            );
          })}
        </div>

        <div className="adm-rail-foot">
          <div
            className="adm-status"
            title={session.ready ? readableModules.join(' · ') : undefined}
          >
            <span className="adm-dot" data-tone={session.ready ? 'ok' : session.anonymous ? 'bad' : 'warn'} />
            <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {session.ready ? (role || tr('dash')) : session.anonymous ? tr('adminNeedsLogin') : tr('loading')}
            </span>
            {session.ready && readableModules.length > 0 && (
              <span className="adm-badge" style={{ marginInlineStart: 'auto' }}>{readableModules.length}</span>
            )}
          </div>
          <Link href="/" className="adm-btn" data-variant="ghost" data-size="sm" style={{ justifyContent: 'flex-start' }}>
            <IconHeadphones size={14} />
            {tr('backToPlayer')}
          </Link>
        </div>
      </nav>

      <div className="adm-main">
        <header className="adm-topbar">
          <button
            type="button"
            className="adm-btn adm-menubtn"
            data-size="sm"
            aria-controls="jm-admin-nav"
            aria-expanded={navOpen}
            aria-label="منوی مدیریت"
            onClick={() => setNavOpen((v) => !v)}
          >
            <IconMenu size={16} />
          </button>
          <div className="adm-crumbs">
            <Link href="/admin">{tr('adminTitle')}</Link>
            {pathname !== '/admin' && (
              <>
                <span aria-hidden="true">/</span>
                <span>{currentGroup}</span>
                <span aria-hidden="true">/</span>
                <strong aria-current="page">{currentTitle}</strong>
              </>
            )}
          </div>
          <div className="adm-topbar-actions">
            <button
              type="button"
              id="adm-palette-trigger"
              className="adm-btn adm-search-btn"
              data-size="sm"
              data-variant="ghost"
              onClick={() => { setPaletteOpen(true); setPaletteQuery(''); setPaletteIndex(0); }}
              title="پالت دستورات (Ctrl+K)"
            >
              <IconSearch size={14} />
              <span className="adm-search-label">جست‌وجو در بخش‌ها</span>
              <kbd className="adm-kbd">Ctrl K</kbd>
            </button>
            <span className="adm-locale"><LocaleToggle /></span>
            {needTwoFactor && (
              <Link href="/profile/security" className="adm-btn" data-size="sm" data-variant="ghost" title={tr('adminTwoFaWarning')}>
                <IconShield size={14} />
              </Link>
            )}
          </div>
        </header>

        <main id="main" className="adm-content">
          {session.ready && (
            <header className="adm-page-head">
              <div style={{ minWidth: 0 }}>
                <h1 className="adm-page-title">{currentTitle}</h1>
                {PAGE_DESCRIPTIONS[pathname] && <p className="adm-page-desc">{PAGE_DESCRIPTIONS[pathname]}</p>}
              </div>
            </header>
          )}
          {msg && (
            <div
              className="adm-toast"
              data-tone={msgTone}
              role={msgTone === 'error' ? 'alert' : 'status'}
              aria-live={msgTone === 'error' ? 'assertive' : 'polite'}
            >
              <span className="adm-dot" data-tone={msgTone === 'error' ? 'bad' : 'ok'} />
              <span style={{ flex: 1 }}>{msg}</span>
              <button type="button" className="adm-btn" data-size="sm" data-variant="ghost" onClick={() => setMsg('')} aria-label="بستن">
                <IconClose size={14} />
              </button>
            </div>
          )}
          {needTwoFactor && (
            <div className="adm-alert" data-tone="warn" role="status">
              <IconShield size={16} />
              <span style={{ flex: 1 }}>{tr('adminTwoFaWarning')}</span>
              <Link href="/profile/security" className="adm-btn" data-size="sm">{tr('adminTwoFaLink')}</Link>
            </div>
          )}
          {session.anonymous ? (
            <div className="adm-empty">
              <strong>{tr('adminNeedsLogin')}</strong>
              <span>برای دیدن این بخش با حساب مدیر وارد شو؛ نشست تو فقط در همین مرورگر می‌ماند.</span>
              <Link href="/" className="adm-btn" data-size="sm">رفتن به صفحهٔ ورود</Link>
            </div>
          ) : session.checking ? (
            <div style={{ display: 'grid', gap: 10 }}>
              <div className="adm-skeleton" style={{ height: 22, width: '35%' }} />
              <div className="adm-skeleton" style={{ height: 120 }} />
              <div className="adm-skeleton" style={{ height: 120 }} />
            </div>
          ) : session.ready ? (
            children
          ) : (
            <ResourceMessage status={session.status} error={session.error} retry={session.retry} />
          )}
        </main>
      </div>

      {paletteOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="پالت دستورات ادمین"
          onClick={closePalette}
          className="adm-palette-backdrop"
        >
          <div
            ref={paletteRef}
            onClick={(e) => e.stopPropagation()}
            className="adm-palette"
          >
            <div className="adm-inline">
              <IconSearch size={15} />
              <input
                autoFocus
                type="text"
                role="combobox"
                aria-expanded="true"
                aria-controls="adm-palette-list"
                aria-activedescendant={filteredItems.length ? `adm-palette-opt-${paletteIndex}` : undefined}
                aria-label="جست‌وجوی بخش مدیریت"
                value={paletteQuery}
                onChange={(e) => { setPaletteQuery(e.target.value); setPaletteIndex(0); }}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    setPaletteIndex((i) => Math.min(Math.max(0, filteredItems.length - 1), i + 1));
                  } else if (e.key === 'ArrowUp') {
                    e.preventDefault();
                    setPaletteIndex((i) => Math.max(0, i - 1));
                  } else if (e.key === 'Enter' && filteredItems[paletteIndex]) {
                    e.preventDefault();
                    closePalette();
                    router.push(filteredItems[paletteIndex].item.href);
                  }
                }}
                placeholder="رفتن به بخش…"
                className="adm-input"
                style={{ flex: 1 }}
              />
              <kbd className="adm-kbd">Esc</kbd>
            </div>
            <ul
              id="adm-palette-list"
              role="listbox"
              aria-label="بخش‌ها"
              className="adm-palette-list"
            >
              {filteredItems.map(({ item, group }, i) => (
                <li key={item.id} id={`adm-palette-opt-${i}`} role="option" aria-selected={i === paletteIndex}>
                  <Link
                    href={item.href}
                    onClick={closePalette}
                    onMouseEnter={() => setPaletteIndex(i)}
                    tabIndex={-1}
                    className="adm-list-item"
                    style={{ border: 0, background: i === paletteIndex ? 'var(--accent-soft)' : 'transparent' }}
                  >
                    <span style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
                      <span className="adm-nav-icon"><NavIcon id={item.id} /></span>
                      {tr(item.labelKey, item.params)}
                    </span>
                    <span style={{ color: 'var(--muted)', fontSize: 11.5 }}>{tr(group.titleKey)}</span>
                  </Link>
                </li>
              ))}
              {filteredItems.length === 0 && <li className="adm-hint" style={{ padding: '10px 12px' }}>موردی یافت نشد.</li>}
            </ul>
            <div className="adm-palette-foot">
              <span>↑↓ جابه‌جایی</span>
              <span>Enter رفتن</span>
              <span>Esc بستن</span>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
