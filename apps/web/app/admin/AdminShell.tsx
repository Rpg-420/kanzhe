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
import type { MessageKey } from '@kanzhe/core';
import { LocaleToggle, useLocale } from '../i18n';
import { ResourceMessage } from '../resource-state';
import { useResource } from '../use-resource';
import { ADMIN_NAV_GROUPS, type AdminNavGroup, type AdminNavItem } from './modules';
import { useAdmin } from './admin-context';
import { adminRequest, setStepUpHandler, type StepUpCredentials } from './admin-fetch';
import { useDialog } from '../use-dialog';
import type { DeliveryRow, DownloadRow, DupCluster, QuarantineRow, ScheduledJobRow } from './types';
import {
  IconArchive, IconBell, IconChart, IconChat, IconCheck, IconClock, IconClose, IconDisc, IconDownload,
  IconFile, IconGlobe, IconGrid, IconHeadphones, IconKey, IconLayers, IconList, IconLock, IconMegaphone, IconMenu, IconMic,
  IconMusic, IconPalette, IconPin, IconRadio, IconSearch, IconSettings, IconShield, IconSliders, IconSparkles,
  IconStethoscope, IconUser, IconUsers, IconWebhook, IconActivity,
} from '../components/Icons';

/** One icon per module — the rail has to be scanable by shape, not by reading. */
const NAV_ICONS: Record<string, (p: { size?: number }) => React.ReactElement> = {
  dashboard: IconGrid,
  ops: IconActivity,
  assistant: IconSparkles,
  infra: IconLayers,
  errors: IconShield,
  tasks: IconList,
  search: IconSearch,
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
  access: IconLock,
  rooms: IconRadio,
  config: IconSliders,
  settings: IconSettings,
  flags: IconSliders,
  branding: IconPalette,
  approvals: IconCheck,
  keys: IconKey,
  webhooks: IconWebhook,
  storage: IconLayers,
  backups: IconArchive,
  audit: IconFile,
  playlists: IconDisc,
  reports: IconShield,
  aliases: IconUsers,
  mail: IconGlobe,
  campaigns: IconMegaphone,
  notices: IconBell,
  seo: IconGlobe,
  archive: IconArchive,
};

/**
 * One sentence per screen. A workspace should say what a page is for before it
 * shows a table, and this keeps the copy in one place instead of 22 pages.
 */
const PAGE_DESCRIPTIONS: Record<string, MessageKey> = {
  '/admin': 'adminPageDescDashboard',
  '/admin/ops': 'adminPageDescOps',
  '/admin/errors': 'adminPageDescErrors',
  '/admin/tasks': 'adminPageDescTasks',
  '/admin/notices': 'adminPageDescNotices',
  '/admin/seo': 'adminPageDescSeo',
  '/admin/access': 'adminPageDescAccess',
  '/admin/search': 'adminPageDescSearch',
  '/admin/analytics': 'adminPageDescAnalytics',
  '/admin/tracks': 'adminPageDescTracks',
  '/admin/artists': 'adminPageDescArtists',
  '/admin/duplicates': 'adminPageDescDuplicates',
  '/admin/health': 'adminPageDescHealth',
  '/admin/infra': 'adminPageDescInfra',
  '/admin/rules': 'adminPageDescRules',
  '/admin/podcasts': 'adminPageDescPodcasts',
  '/admin/comments': 'adminPageDescComments',
  '/admin/sources': 'adminPageDescSources',
  '/admin/downloads': 'adminPageDescDownloads',
  '/admin/jobs': 'adminPageDescJobs',
  '/admin/users': 'adminPageDescUsers',
  '/admin/rooms': 'adminPageDescRooms',
  '/admin/settings': 'adminPageDescSettings',
  '/admin/config': 'adminPageDescConfig',
  '/admin/branding': 'adminPageDescBranding',
  '/admin/approvals': 'adminPageDescApprovals',
  '/admin/keys': 'adminPageDescKeys',
  '/admin/webhooks': 'adminPageDescWebhooks',
  '/admin/storage': 'adminPageDescStorage',
  '/admin/backups': 'adminPageDescBackups',
  '/admin/audit': 'adminPageDescAudit',
  '/admin/metrics': 'adminPageDescMetrics',
  '/admin/playlists': 'adminPageDescPlaylists',
  '/admin/reports': 'adminPageDescReports',
  '/admin/aliases': 'adminPageDescAliases',
  '/admin/mail': 'adminPageDescMail',
  '/admin/campaigns': 'adminPageDescCampaigns',
  '/admin/archive': 'adminPageDescArchive',
};

/** Titles for drill-down routes, matched by path prefix (longest prefix wins). */
const PREFIX_TITLES: Array<[string, MessageKey]> = [
  ['/admin/users/', 'adminUserEditTitle'],
];

/** A nav item stays active on its drill-down routes (e.g. /admin/users/:id). */
function routeMatches(href: string, pathname: string): boolean {
  if (pathname === href) return true;
  return href !== '/admin' && pathname.startsWith(`${href}/`);
}

/** One label per alert id from `/admin/alerts`. */
const ALERT_LABEL_KEYS: Record<string, MessageKey> = {
  reports: 'adminAlertReports',
  approvals: 'adminAlertApprovals',
  maintenance: 'adminAlertMaintenance',
  jobs: 'adminAlertJobs',
  downloads: 'adminAlertDownloads',
};

interface AlertRow {
  id: string;
  tone: 'bad' | 'warn';
  count: number;
  href: string;
  unread?: boolean;
}

/**
 * Sensitive admin writes answer 403 `step_up_required`; `adminRequest` routes
 * that to this dialog once, retries with the credentials, and the page never
 * has to know re-authentication happened.
 */
function StepUpDialog({ message, onCancel, onSubmit }: {
  message: string;
  onCancel: () => void;
  onSubmit: (credentials: StepUpCredentials) => void;
}) {
  const { t: tr } = useLocale();
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const ref = useRef<HTMLDivElement>(null);
  const cancelRef = useRef(onCancel);
  cancelRef.current = onCancel;
  useDialog(ref, true, () => cancelRef.current());
  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!password && !code.trim()) return;
    onSubmit({
      ...(password ? { password } : {}),
      ...(code.trim() ? { code: code.trim() } : {}),
    });
  }
  return (
    <div role="dialog" aria-modal="true" aria-labelledby="adm-stepup-title" className="adm-modal-backdrop">
      <div ref={ref} tabIndex={-1} className="adm-modal">
        <h2 id="adm-stepup-title" className="adm-modal-title">{tr('adminStepUpTitle')}</h2>
        <p style={{ color: 'var(--muted)', fontSize: 12.5, marginTop: 0 }}>{tr('adminStepUpDesc')}</p>
        {message && <p role="alert" style={{ color: 'var(--danger-fg)', fontSize: 12.5, marginTop: 0 }}>{message}</p>}
        <form onSubmit={submit} style={{ display: 'grid', gap: 12 }}>
          <label className="adm-field">
            <span className="adm-label">{tr('adminStepUpPassword')}</span>
            <input
              autoFocus
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="adm-input"
            />
          </label>
          <label className="adm-field">
            <span className="adm-label">{tr('adminStepUpCode')}</span>
            <input
              inputMode="numeric"
              dir="ltr"
              maxLength={6}
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
              className="adm-input"
            />
          </label>
          <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 4 }}>
            <button type="button" className="adm-btn" data-variant="ghost" data-size="sm" onClick={onCancel}>
              {tr('adminStepUpCancel')}
            </button>
            <button type="submit" className="adm-btn" data-size="sm" disabled={!password && !code.trim()}>
              {tr('adminStepUpSubmit')}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

/** Privileged roles are asked to enrol in 2FA; the banner never blocks a route. */
const TWO_FA_ROLES = ['editor', 'moderator', 'superadmin'];

/** Same role names the users screen uses — the rail never shows a raw key. */
const ROLE_LABEL_KEYS: Record<string, MessageKey> = {
  user: 'adminRoleUser',
  moderator: 'adminRoleModerator',
  editor: 'adminRoleEditor',
  superadmin: 'adminRoleSuperadmin',
};

function NavIcon({ id, size = 16 }: { id: string; size?: number }) {
  const Cmp = NAV_ICONS[id] ?? IconDisc;
  return <Cmp size={size} />;
}

export function AdminShell({ children }: { children: React.ReactNode }) {
  const { t: tr, num, dateTime, locale } = useLocale();
  const pathname = usePathname() ?? '/admin';
  const router = useRouter();
  const { canRead, canWrite, userId, session, msg, msgTone, setMsg, role, totpEnabled, readableModules } = useAdmin();
  const fa = locale === 'fa';
  const [filter, setFilter] = useState('');
  const [prefs, setPrefs] = useState<{ compact: boolean; pins: string[] }>({ compact: false, pins: [] });
  const storageKey = userId ? `kanzhe.admin.workspace.v1:${userId}` : null;
  useEffect(() => {
    if (!storageKey) return;
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey) ?? '{}');
      setPrefs({
        compact: saved?.compact === true,
        pins: Array.isArray(saved?.pins) ? saved.pins.filter((id: unknown) => typeof id === 'string') : [],
      });
    } catch { /* Keep in-memory preferences if storage is unavailable. */ }
  }, [storageKey]);
  function savePreferences(next: typeof prefs) {
    setPrefs(next);
    try {
      if (storageKey) localStorage.setItem(storageKey, JSON.stringify(next));
    } catch {
      setMsg(fa ? 'تنظیمات فقط تا بستن صفحه فعال است.' : 'Preferences apply only until you leave this page.', 'error');
    }
  }
  const needTwoFactor = TWO_FA_ROLES.includes(role) && totpEnabled !== true;

  // Alerts: one small scoped feed with per-admin read state for the top-bar bell.
  const alertsRes = useResource<{ alerts?: AlertRow[]; unread?: number; total?: number }>(
    session.ready ? '/admin/inbox' : null,
  );
  const alerts = useMemo(() => alertsRes.data?.alerts ?? [], [alertsRes.data]);
  const unreadCount = alertsRes.data?.unread ?? 0;
  const retryAlerts = alertsRes.retry;
  // The bell is the panel's heartbeat: a quiet 45s poll keeps counts and the
  // live dot current while any admin screen stays open.
  useEffect(() => {
    if (!session.ready) return;
    const timer = setInterval(() => retryAlerts(), 45_000);
    return () => clearInterval(timer);
  }, [session.ready, retryAlerts]);
  const [markingRead, setMarkingRead] = useState(false);
  async function markAlertsRead() {
    if (markingRead || unreadCount === 0) return;
    setMarkingRead(true);
    const out = await adminRequest('/admin/inbox/read', { method: 'POST', body: {} });
    setMarkingRead(false);
    if (out.ok) alertsRes.retry();
    else setMsg(out.error ?? tr('adminAlertsLoadFailed'), 'error');
  }
  // An active maintenance window changes what every screen means to visitors;
  // surface it on every admin page (not only on /admin/settings).
  const maintenanceRes = useResource<{ state?: { active?: boolean; mode?: 'readonly' | 'full'; until?: string | null; message?: string } }>(
    session.ready && canRead('config') ? '/admin/maintenance' : null,
  );
  const maintenance = maintenanceRes.data?.state?.active ? maintenanceRes.data.state : null;
  const [alertsOpen, setAlertsOpen] = useState(false);
  const alertsRef = useRef<HTMLDivElement>(null);
  useDialog(alertsRef, alertsOpen, () => setAlertsOpen(false));

  // Step-up: a sensitive write hit 403 step_up_required; ask once and retry.
  const [stepUp, setStepUp] = useState<{ message: string; resolve: (credentials: StepUpCredentials | null) => void } | null>(null);
  const stepUpRef = useRef(stepUp);
  stepUpRef.current = stepUp;
  useEffect(() => {
    setStepUpHandler((message) => new Promise<StepUpCredentials | null>((resolve) => {
      setStepUp({ message: message ?? '', resolve });
    }));
    return () => {
      setStepUpHandler(null);
      stepUpRef.current?.resolve(null);
    };
  }, []);

  // Lightweight live attention counters for the sidebar rail.
  const jobsRes = useResource<{ jobs?: ScheduledJobRow[] }>(session.ready && canRead('jobs') ? '/admin/jobs' : null);
  const downloadsRes = useResource<{ tasks?: DownloadRow[]; counts?: Record<string, number> }>(session.ready && canRead('downloads') ? '/admin/downloads' : null);
  const deadRes = useResource<{ deliveries?: DeliveryRow[]; total?: number }>(session.ready && canRead('webhooks') ? '/admin/webhooks/deliveries/dead?limit=20' : null);
  const quarantineRes = useResource<{ items?: QuarantineRow[] }>(session.ready && canRead('tracks') ? '/admin/quarantine' : null);
  const dupsRes = useResource<{ clusters?: DupCluster[] }>(session.ready && canRead('tracks') ? '/admin/duplicates' : null);

  const navBadges = useMemo<Record<string, { count: number; tone: 'bad' | 'warn' }>>(() => {
    const counts: Record<string, { count: number; tone: 'bad' | 'warn' }> = {};
    const failedJobs = (jobsRes.data?.jobs ?? []).filter((j) => j.lastStatus === 'FAILED').length;
    if (failedJobs > 0) counts.jobs = { count: failedJobs, tone: 'bad' };
    const failedDownloads = downloadsRes.data?.counts?.FAILED ?? (downloadsRes.data?.tasks ?? []).filter((d) => d.status === 'FAILED').length;
    if (failedDownloads > 0) counts.downloads = { count: failedDownloads, tone: 'bad' };
    const failedDeliveries = deadRes.data?.total ?? deadRes.data?.deliveries?.length ?? 0;
    if (failedDeliveries > 0) counts.webhooks = { count: failedDeliveries, tone: 'bad' };
    const quarantined = quarantineRes.data?.items?.length ?? 0;
    if (quarantined > 0) counts.edits = { count: quarantined, tone: 'warn' };
    const dupClusters = (dupsRes.data?.clusters ?? []).filter((c) => c.tracks.length > 1).length;
    if (dupClusters > 0) counts.dups = { count: dupClusters, tone: 'warn' };
    const openReports = alerts.find((a) => a.id === 'reports')?.count ?? 0;
    if (openReports > 0) counts.reports = { count: openReports, tone: 'warn' };
    return counts;
  }, [jobsRes.data, downloadsRes.data, deadRes.data, quarantineRes.data, dupsRes.data, alerts]);

  const [paletteOpen, setPaletteOpen] = useState(false);
  const [paletteQuery, setPaletteQuery] = useState('');
  const [paletteIndex, setPaletteIndex] = useState(0);
  const [navOpen, setNavOpen] = useState(false);
  const [isMobile, setIsMobile] = useState(false);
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
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 1000px)');
    const sync = () => setIsMobile(mq.matches);
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);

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

  // Never turn a stored string into a destination. Re-resolve against the current ACL.
  const pinned = allowed.filter(({ item }) => item.id !== 'dashboard' && prefs.pins.includes(item.id));
  const query = filter.trim().toLowerCase();
  const matching = allowed.filter(({ item }) => !query ||
    tr(item.labelKey, item.params).toLowerCase().includes(query) || item.href.includes(query));
  const filteredItems = useMemo(() => {
    const q = paletteQuery.trim().toLowerCase();
    if (!q) return allowed;
    return allowed.filter(({ item }) => {
      const label = tr(item.labelKey, item.params).toLowerCase();
      return label.includes(q) || item.href.toLowerCase().includes(q) || item.id.toLowerCase().includes(q);
    });
  }, [allowed, paletteQuery, tr]);

  // A real phrase also offers one extra row: the global search screen, which
  // looks beyond navigation destinations (users, tracks, artists, playlists).
  const paletteSearchQuery = paletteQuery.trim();
  const paletteSearchHref = paletteSearchQuery.length >= 2
    ? `/admin/search?q=${encodeURIComponent(paletteSearchQuery)}`
    : null;
  const paletteTotal = filteredItems.length + (paletteSearchHref ? 1 : 0);

  // Longest matching href so a drill-down (/admin/users/:id) resolves to its
  // parent module instead of falling back to the generic title.
  const current = readable
    .filter(({ item }) => routeMatches(item.href, pathname))
    .sort((a, b) => b.item.href.length - a.item.href.length)[0];
  const prefixTitle = PREFIX_TITLES.find(([prefix]) => pathname.startsWith(prefix))?.[1];
  const currentTitle = prefixTitle
    ? tr(prefixTitle)
    : current ? tr(current.item.labelKey, current.item.params) : tr('adminTitle');
  const currentGroup = current ? tr(current.group.titleKey) : tr('adminNavOverview');
  const descriptionKey = PAGE_DESCRIPTIONS[pathname]
    ?? (current ? PAGE_DESCRIPTIONS[current.item.href] : undefined);
  const roleLabel = ROLE_LABEL_KEYS[role] ? tr(ROLE_LABEL_KEYS[role]) : (role || tr('dash'));

  // The player keeps rewriting the tab title with the track name; on the panel
  // the tab should name the screen instead.
  useEffect(() => {
    document.title = `${currentTitle} · ${tr('appName')}`;
  }, [currentTitle, tr]);

  return (
    <div className="admin-app" data-compact={prefs.compact} data-nav-open={navOpen ? 'true' : 'false'}>
      <button
        type="button"
        className="adm-backdrop"
        aria-label={tr('adminCloseMenu')}
        tabIndex={-1}
        onClick={() => setNavOpen(false)}
      />

      <nav
        aria-label={tr('adminNavLabel')}
        className="adm-rail"
        id="jm-admin-nav"
        ref={railRef}
        // Off-screen mobile drawer must not remain in the tab order.
        inert={isMobile && !navOpen}
        role={navOpen ? 'dialog' : undefined}
        aria-modal={navOpen ? true : undefined}
      >
        <Link href="/admin" className="adm-brand">
          <span className="adm-brand-mark"><IconRadio size={21} /></span>
          <span className="adm-brand-text">
            <span className="adm-brand-title">{tr('adminTitle')}</span>
            <span className="adm-brand-sub">{tr('appName')}</span>
          </span>
        </Link>

        <label className="adm-filter">
          <IconSearch size={16} />
          <input type="search" value={filter} onChange={(e) => setFilter(e.target.value)}
            aria-label={fa ? 'جست‌وجوی ابزارها' : 'Find a tool'} placeholder={fa ? 'جست‌وجوی ابزارها' : 'Find a tool'} />
        </label>
        <div className="adm-rail-scroll">
          {!matching.length && <p role="status" className="adm-hint">{tr('adminPaletteEmpty')}</p>}
          {ADMIN_NAV_GROUPS.map((group) => {
            const items = matching.filter((entry) => entry.group.id === group.id).map((e) => e.item);
            if (items.length === 0) return null;
            return (
              <div key={group.id} className="adm-group">
                <p className="adm-group-label">{tr(group.titleKey)}</p>
                <ul className="adm-nav">
                  {items.map((item) => {
                    const active = routeMatches(item.href, pathname);
                    const badge = navBadges[item.id];
                    const isPinned = prefs.pins.includes(item.id);
                    const pinLabel = `${fa ? (isPinned ? 'برداشتن از میان‌برها' : 'افزودن به میان‌برها') : (isPinned ? 'Unpin' : 'Pin')}: ${tr(item.labelKey, item.params)}`;
                    return (
                      <li key={item.id} className="adm-tool">
                        <Link
                          href={item.href}
                          onClick={() => { setFilter(''); setNavOpen(false); }}
                          className="adm-nav-link"
                          aria-current={active ? 'page' : undefined}
                          title={tr(item.labelKey, item.params)}
                        >
                          <span className="adm-nav-icon"><NavIcon id={item.id} /></span>
                          <span className="adm-nav-text">{tr(item.labelKey, item.params)}</span>
                          {badge && (
                            <span className="adm-nav-count" data-tone={badge.tone}>
                              {num(badge.count)}
                            </span>
                          )}
                        </Link>
                        {session.ready && item.id !== 'dashboard' && (
                          <button type="button" className="adm-pin" data-tool={item.id} title={pinLabel}
                            aria-label={pinLabel} aria-pressed={isPinned}
                            onClick={() => savePreferences({ ...prefs, pins: isPinned
                              ? prefs.pins.filter((id) => id !== item.id) : [...prefs.pins, item.id] })}>
                            <IconPin size={15} />
                          </button>
                        )}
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
              {session.ready ? roleLabel : session.anonymous ? tr('adminNeedsLogin') : tr('loading')}
            </span>
            {session.ready && readableModules.length > 0 && (
              <span className="adm-badge" style={{ marginInlineStart: 'auto' }}>{num(readableModules.length)}</span>
            )}
          </div>
          <Link href="/profile?tab=account" className="adm-btn" data-variant="ghost" data-size="sm" style={{ justifyContent: 'flex-start' }}>
            <IconUser size={14} />
            {tr('menuAccount')}
          </Link>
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
            aria-label={tr('adminMenuToggle')}
            onClick={() => setNavOpen((v) => !v)}
          >
            <IconMenu size={16} />
          </button>
          <div className="adm-crumbs">
            <Link href="/admin" className="adm-crumb-root">{tr('adminTitle')}</Link>
            {pathname !== '/admin' && (
              <>
                <span className="adm-crumb-sep" aria-hidden="true">/</span>
                <span className="adm-crumb-group">{currentGroup}</span>
                <span className="adm-crumb-sep" aria-hidden="true">/</span>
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
              title={tr('adminPaletteTrigger')}
            >
              <IconSearch size={14} />
              <span className="adm-search-label">{tr('adminPaletteSearch')}</span>
              <kbd className="adm-kbd">Ctrl K</kbd>
            </button>
            <span className="adm-locale"><LocaleToggle /></span>
            {session.ready && (
              <div style={{ position: 'relative' }}>
                <button
                  type="button"
                  className="adm-btn"
                  data-size="sm"
                  data-variant="ghost"
                  aria-label={tr('adminAlertsLabel')}
                  aria-expanded={alertsOpen}
                  title={tr('adminAlertsTitle')}
                  onClick={() => setAlertsOpen((v) => !v)}
                >
                  <IconBell size={14} />
                  {unreadCount > 0 && (
                    <span
                      className="adm-badge"
                      data-tone={alerts.some((a) => a.unread !== false && a.tone === 'bad') ? 'bad' : 'warn'}
                    >
                      {num(unreadCount)}
                    </span>
                  )}
                </button>
                {alertsOpen && (
                  <div
                    ref={alertsRef}
                    role="region"
                    aria-label={tr('adminAlertsTitle')}
                    tabIndex={-1}
                    className="adm-popover"
                  >
                    <div className="adm-popover-head">
                      <strong className="adm-popover-title">{tr('adminAlertsTitle')}</strong>
                      {unreadCount > 0 && (
                        <button
                          type="button"
                          className="adm-btn"
                          data-size="sm"
                          data-variant="ghost"
                          disabled={markingRead}
                          onClick={() => void markAlertsRead()}
                        >
                          {markingRead ? '…' : tr('adminInboxMarkAllRead')}
                        </button>
                      )}
                    </div>
                    {alertsRes.status === 'loading' || alertsRes.status === 'idle' ? (
                      <div className="adm-skeleton" style={{ height: 48 }} />
                    ) : alertsRes.status !== 'ok' ? (
                      <div role="alert" className="adm-popover-error">
                        <span>{alertsRes.error || tr('adminAlertsLoadFailed')}</span>
                        <button
                          type="button"
                          className="adm-btn"
                          data-size="sm"
                          data-variant="ghost"
                          onClick={() => alertsRes.retry()}
                        >
                          {tr('retryAction')}
                        </button>
                      </div>
                    ) : alerts.length === 0 ? (
                      <span className="adm-popover-empty">{tr('adminAlertsNone')}</span>
                    ) : alerts.map((a) => (
                      <Link
                        key={a.id}
                        href={a.href}
                        onClick={() => setAlertsOpen(false)}
                        className="adm-alert-row"
                        data-tone={a.tone}
                        data-unread={a.unread ? 'true' : undefined}
                      >
                        <span>{tr(ALERT_LABEL_KEYS[a.id] ?? 'adminAlertsLabel', { n: num(a.count) })}</span>
                        {a.unread && <span className="adm-alert-new">{tr('adminInboxNew')}</span>}
                      </Link>
                    ))}
                  </div>
                )}
              </div>
            )}
            {needTwoFactor && (
              <Link href="/profile/security" className="adm-btn" data-size="sm" data-variant="ghost" title={tr('adminTwoFaWarning')}>
                <IconShield size={14} />
              </Link>
            )}
          </div>
        </header>

        <main id="main" tabIndex={-1} className="adm-content">
          {session.ready && (
            <header className="adm-page-head adm-masthead">
              <div className="adm-heading">
                <span className="adm-eyebrow"><NavIcon id={current?.item.id ?? 'dashboard'} size={18} />{currentGroup}</span>
                <h1 className="adm-page-title">{currentTitle}</h1>
                {descriptionKey && <p className="adm-page-desc">{tr(descriptionKey)}</p>}
              </div>
              <button type="button" className="adm-btn adm-density" aria-pressed={prefs.compact}
                onClick={() => savePreferences({ ...prefs, compact: !prefs.compact })}>
                <IconSliders size={16} /> {fa ? 'نمای فشرده' : 'Compact view'}
              </button>
              <div className="adm-shortcuts">
                <IconPin size={16} />
                {pinned.length ? pinned.map(({ item }) => (
                  <Link href={item.href} key={item.id} aria-current={pathname === item.href ? 'page' : undefined}>
                    <NavIcon id={item.id} />{tr(item.labelKey, item.params)}
                  </Link>
                )) : <span>{fa ? 'برای ساخت میان‌بر، سنجاق کنار ابزار را در منو بزنید.' : 'Pin tools from the menu to keep them here.'}</span>}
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
              <button type="button" className="adm-btn" data-size="sm" data-variant="ghost" onClick={() => setMsg('')} aria-label={tr('close')}>
                <IconClose size={14} />
              </button>
            </div>
          )}
          {maintenance && (
            <div className="adm-alert" data-tone="bad" role="status">
              <IconClock size={16} />
              <span className="adm-alert-text">
                {tr('adminMaintenanceActive')}
                {' · '}
                {maintenance.mode === 'full' ? tr('adminMaintenanceFull') : tr('adminMaintenanceReadonly')}
                {maintenance.until ? ` · ${tr('adminMaintenanceUntil')}: ${dateTime(maintenance.until)}` : ''}
              </span>
              <Link href="/admin/settings" className="adm-btn" data-size="sm">{tr('adminMaintenanceBannerLink')}</Link>
            </div>
          )}
          {needTwoFactor && (
            <div className="adm-alert" data-tone="warn" role="status">
              <IconShield size={16} />
              <span className="adm-alert-text">{tr('adminTwoFaWarning')}</span>
              <Link href="/profile/security" className="adm-btn" data-size="sm">{tr('adminTwoFaLink')}</Link>
            </div>
          )}
          {session.anonymous ? (
            <div className="adm-empty">
              <strong>{tr('adminNeedsLogin')}</strong>
              <span>{tr('adminLoginHint')}</span>
              <Link href="/" className="adm-btn" data-size="sm">{tr('adminGoHome')}</Link>
            </div>
          ) : session.checking ? (
            <div style={{ display: 'grid', gap: 10 }}>
              <div className="adm-skeleton" style={{ height: 22, width: '35%' }} />
              <div className="adm-skeleton" style={{ height: 120 }} />
              <div className="adm-skeleton" style={{ height: 120 }} />
            </div>
          ) : session.ready ? (
            <div key={pathname} className="adm-page">{children}</div>
          ) : (
            <ResourceMessage status={session.status} error={session.error} retry={session.retry} />
          )}
        </main>
      </div>

      {paletteOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={tr('adminPaletteLabel')}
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
                aria-activedescendant={paletteTotal ? `adm-palette-opt-${paletteIndex}` : undefined}
                aria-label={tr('adminPaletteSearchLabel')}
                value={paletteQuery}
                onChange={(e) => { setPaletteQuery(e.target.value); setPaletteIndex(0); }}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    setPaletteIndex((i) => Math.min(Math.max(0, paletteTotal - 1), i + 1));
                  } else if (e.key === 'ArrowUp') {
                    e.preventDefault();
                    setPaletteIndex((i) => Math.max(0, i - 1));
                  } else if (e.key === 'Enter' && paletteIndex < filteredItems.length && filteredItems[paletteIndex]) {
                    e.preventDefault();
                    closePalette();
                    router.push(filteredItems[paletteIndex].item.href);
                  } else if (e.key === 'Enter' && paletteSearchHref && paletteIndex >= filteredItems.length) {
                    e.preventDefault();
                    closePalette();
                    router.push(paletteSearchHref);
                  }
                }}
                placeholder={tr('adminPalettePlaceholder')}
                className="adm-input"
                style={{ flex: 1 }}
              />
              <kbd className="adm-kbd">Esc</kbd>
            </div>
            <ul
              id="adm-palette-list"
              role="listbox"
              aria-label={tr('adminNavSections')}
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
              {paletteSearchHref && (
                <li
                  id={`adm-palette-opt-${filteredItems.length}`}
                  role="option"
                  aria-selected={paletteIndex === filteredItems.length}
                >
                  <Link
                    href={paletteSearchHref}
                    onClick={closePalette}
                    onMouseEnter={() => setPaletteIndex(filteredItems.length)}
                    tabIndex={-1}
                    className="adm-list-item"
                    style={{ border: 0, background: paletteIndex === filteredItems.length ? 'var(--accent-soft)' : 'transparent' }}
                  >
                    <span style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
                      <span className="adm-nav-icon"><IconSearch size={15} /></span>
                      {tr('adminSearchPaletteAction', { query: paletteSearchQuery })}
                    </span>
                    <span style={{ color: 'var(--muted)', fontSize: 11.5 }}>{tr('adminSearchTitle')}</span>
                  </Link>
                </li>
              )}
              {filteredItems.length === 0 && !paletteSearchHref && <li className="adm-hint" style={{ padding: '10px 12px' }}>{tr('adminPaletteEmpty')}</li>}
            </ul>
            <div className="adm-palette-foot">
              <span>{tr('adminPaletteMove')}</span>
              <span>{tr('adminPaletteEnter')}</span>
              <span>{tr('adminPaletteEsc')}</span>
            </div>
          </div>
        </div>
      )}

      {stepUp && (
        <StepUpDialog
          message={stepUp.message}
          onCancel={() => { stepUp.resolve(null); setStepUp(null); }}
          onSubmit={(credentials) => { stepUp.resolve(credentials); setStepUp(null); }}
        />
      )}
    </div>
  );
}