'use client';

/**
 * /admin/sources — the ingest sources and the recent-run ledger they report.
 * One read (`/admin/sources`) carries both halves, so it is the only fetch.
 */
import { useRef, useState } from 'react';
import { crawlerRequest, LatestRequest } from '../request-state';
import { useLocale } from '../../i18n';
import { IconDisc, IconMegaphone, IconUsers } from '../../components/Icons';
import { relativeTime } from '../../relative-time';
import { useResource } from '../../use-resource';
import { useConfirm } from '../../components/confirm-dialog';
import { ResourceMessage } from '../../resource-state';
import { useAdmin } from '../admin-context';
import { adminRequest } from '../admin-fetch';
import { AdminGate, AdminLoading, AdminSection, btn, btnGhost, input, muted, row, srOnly, table, td, th } from '../admin-ui';
import { localeTag } from '@kanzhe/core';
import type { JobRow, SourceHealthRow, SourceRow } from '../types';

/** Circuit-breaker state reported by GET /admin/sources/breakers. */
type BreakerState = 'closed' | 'open' | 'half-open';
interface BreakerSnapshot {
  state: BreakerState;
  failures: number;
}

interface StreamHealthSummary {
  total: number;
  measured: number;
  unmeasured: number;
  healthPercent: number;
  sources: Array<{ source: string; count: number }>;
  recentUnmeasured: Array<{ id: string; title: string; artistName: string; streamUrl: string; source: string; createdAt: string }>;
}

interface ExternalResultItem {
  id: string;
  title: string;
  artist: string;
  album?: string;
  duration: number;
  streamUrl: string;
  coverUrl?: string;
  bitrate?: number;
  /**
   * The preview fans out over every configured source, so this is NOT just
   * JIOSAAVN/DEEZER: Audius, Spotify, iTunes, YouTube, the Persian site scraper,
   * SoundCloud and Telegram all feed the same list. Typing it as a closed pair
   * made the union lie and hid the mismatch from the compiler.
   */
  source: 'JIOSAAVN' | 'DEEZER' | 'AUDIUS' | 'SPOTIFY' | 'ITUNES' | 'YOUTUBE' | 'YOUTUBE_MUSIC' | 'PERSIAN_SITES' | 'SOUNDCLOUD' | 'TELEGRAM';
}

function formatDuration(totalSeconds: number, num: (value: number) => string): string {
  const seconds = Math.max(0, Math.floor(totalSeconds));
  const mm = Math.floor(seconds / 60);
  const ss = seconds % 60;
  return `${num(mm)}:${num(ss).padStart(2, '0')}`;
}

export default function SourcesPage() {
  const { t: tr, num, dateTime, locale, dir } = useLocale();
  const { canRead, canWrite, busy, setBusy, setMsg } = useAdmin();
  const { confirm, dialog } = useConfirm();
  const allowed = canRead('sources');
  const res = useResource<{ sources?: SourceRow[]; recentJobs?: JobRow[] }>(allowed ? '/admin/sources' : null);
  /**
   * The rate-limit board is its own read: it aggregates a different ledger and
   * a slow ingest summary must not hold the source list hostage.
   */
  const health = useResource<{ sources?: SourceHealthRow[] }>(allowed ? '/admin/source-health' : null);
  /**
   * Breaker state is its own read: an open circuit refuses runs, so the panel
   * must show that reason beside the Run button instead of a silent no-op.
   */
  const breakers = useResource<{ breakers?: Record<string, BreakerSnapshot> }>(
    allowed ? '/admin/sources/breakers' : null,
  );
  const streamHealth = useResource<StreamHealthSummary>(allowed ? '/admin/stream-health' : null);
  const streamResolutions = useResource<{
    resolutions?: Array<{ query: string; streamUrl: string; source: string; failures: number; expiresAt: string; createdAt: string; updatedAt: string }>;
    deadCount?: number;
  }>(allowed ? '/admin/stream-resolutions' : null);
  const telegramSources = useResource<{
    sources?: Array<{ username: string; url: string; label: string; kind: 'channel' | 'group'; genre: string }>;
  }>(allowed ? '/discover/telegram-sources' : null);
  const genresRes = useResource<{
    genres?: Array<{ id: string; fa: string; en: string; pages: number; catalogCount: number; labels?: { fa: string; en: string; finglish: string } }>;
  }>(allowed ? '/discover/genres' : null);

  const [externalQuery, setExternalQuery] = useState('');
  const [externalSource, setExternalSource] = useState<'JIOSAAVN' | 'DEEZER' | 'YOUTUBE_MUSIC' | 'SPOTIFY'>('YOUTUBE_MUSIC');
  const [externalResults, setExternalResults] = useState<ExternalResultItem[]>([]);
  const [searching, setSearching] = useState(false);
  const [importingId, setImportingId] = useState<string | null>(null);
  const [runLimit, setRunLimit] = useState<number>(30);
  const [crawlMode, setCrawlMode] = useState<'artist' | 'genre' | 'channel' | 'spotify' | 'telegram'>('artist');
  const [crawlQuery, setCrawlQuery] = useState('');
  const [crawlPage, setCrawlPage] = useState(1);
  const [crawlLang, setCrawlLang] = useState<'fa' | 'en' | 'finglish'>('fa');
  /** Which genre chip is selected — chips are labelled per language, so the id is the stable key. */
  const [selectedGenreId, setSelectedGenreId] = useState<string | null>(null);
  const genreCatalog = genresRes.data?.genres ?? [];
  const [genrePlaylists, setGenrePlaylists] = useState<Array<{ id: string; title: string; owner: string; coverUrl?: string; trackCount?: number; source: string; importQuery: string; deepLink?: string }>>([]);
  const [playlistsBusy, setPlaylistsBusy] = useState(false);
  const [pagesInfo, setPagesInfo] = useState<{ page: number; totalPages: number } | null>(null);
  const [crawlSources, setCrawlSources] = useState<string[]>(['audius', 'jiosaavn', 'youtube_music', 'spotify', 'persian', 'telegram']);
  const [crawlerNotice, setCrawlerNotice] = useState('');
  const [previewData, setPreviewData] = useState<{
    summary: { totalTracks: number; totalAlbums: number; alreadyInCatalog: number; newTracksCount: number; sourcesChecked: string[]; sourceErrors?: Record<string, string> };
    albums: Array<{ id: string; title: string; artist: string; trackCount?: number; year?: string; genre?: string; coverUrl?: string; source: string; canImportDirect: boolean }>;
    tracks: Array<{ id: string; title: string; artist: string; album?: string; genre?: string; duration: number; coverUrl?: string; streamUrl: string; resolveUrl?: string; source: string; bitrate?: number; alreadyExists: boolean }>;
  } | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [albumQuery, setAlbumQuery] = useState('');
  const [albumResults, setAlbumResults] = useState<Array<{ id: string; title: string; artist: string; trackCount?: number; source: string; coverUrl?: string }>>([]);

  const sources = res.data?.sources ?? [];
  const jobs = res.data?.recentJobs ?? [];
  const healthRows = health.data?.sources ?? [];
  const breakerRows = breakers.data?.breakers ?? {};
  const healthData = streamHealth.data;
  const now = Date.now();

  function jobStatusLabel(status: string): string {
    switch (status) {
      case 'COMPLETED': return tr('adminJobStatusCompleted');
      case 'FAILED': return tr('adminJobStatusFailed');
      case 'RUNNING': return tr('adminJobStatusRunning');
      case 'PENDING': return tr('adminJobStatusPending');
      case 'QUEUED': return tr('adminJobStatusQueued');
      default: return status;
    }
  }

  async function scanStreamHealth(repair: boolean) {
    if (repair && !(await confirm(tr('adminStreamScanRepairConfirm')))) return;
    setBusy('scan-health');
    setMsg('');
    const out = await adminRequest<{ scanned?: number; healthy?: number; dead?: number; repaired?: number }>(
      '/admin/stream-health/scan',
      { method: 'POST', body: { limit: 30, autoRepair: repair } },
    );
    setBusy('');
    if (out.ok && out.data) {
      setMsg(tr('msgStreamScanDone', {
        healthy: num(out.data.healthy ?? 0),
        dead: num(out.data.dead ?? 0),
        repaired: num(out.data.repaired ?? 0),
      }));
      streamHealth.retry();
      res.retry();
    } else {
      setMsg(out.error ?? tr('error'), 'error');
    }
  }

  async function scanAllStreams() {
    if (!(await confirm(tr('adminStreamScanAllConfirm')))) return;
    setBusy('scan-all');
    setMsg('');
    const out = await adminRequest<{ scanned?: number; healthy?: number; dead?: number; repaired?: number }>(
      '/admin/stream-health/scan',
      { method: 'POST', body: { limit: 100, autoRepair: false, onlyUnmeasured: false, all: true } },
    );
    setBusy('');
    if (out.ok && out.data) {
      setMsg(tr('msgStreamScanDone', {
        healthy: num(out.data.healthy ?? 0),
        dead: num(out.data.dead ?? 0),
        repaired: num(out.data.repaired ?? 0),
      }));
      streamHealth.retry();
      res.retry();
    } else {
      setMsg(out.error ?? tr('error'), 'error');
    }
  }

  async function searchExternal(e: React.FormEvent) {
    e.preventDefault();
    if (!externalQuery.trim()) return;
    setSearching(true);
    setMsg('');
    const out = await adminRequest<{ items?: ExternalResultItem[] }>(
      `/discover/search?q=${encodeURIComponent(externalQuery.trim())}&source=${externalSource}&limit=12`,
    );
    setSearching(false);
    if (out.ok && out.data?.items) {
      setExternalResults(out.data.items);
    } else {
      setMsg(out.error ?? tr('error'), 'error');
    }
  }

  async function searchGenrePlaylists() {
    if (!crawlQuery.trim()) return;
    setPlaylistsBusy(true);
    setGenrePlaylists([]);
    const out = await adminRequest<{ playlists?: Array<{ id: string; title: string; owner: string; coverUrl?: string; trackCount?: number; source: string; importQuery: string; deepLink?: string }> }>(
      `/discover/genre-playlists?genre=${encodeURIComponent(crawlQuery.trim())}&page=${crawlPage}&limit=12&lang=${crawlLang}`,
    );
    setPlaylistsBusy(false);
    if (out.ok && out.data?.playlists) setGenrePlaylists(out.data.playlists);
    else setMsg(out.error ?? tr('error'), 'error');
  }

  function toggleSourceFilter(key: string) {
    setCrawlSources((prev) => (prev.includes(key) ? prev.filter((s) => s !== key) : [...prev, key]));
  }

  const previewRequests = useRef(new LatestRequest());
  async function runPreviewCrawler(e?: React.FormEvent, overrideQuery?: string, overrideMode?: 'artist' | 'genre' | 'channel' | 'spotify' | 'telegram', overrides: { page?: number; lang?: string } = {}) {
    if (e) e.preventDefault();
    const q = (overrideQuery ?? crawlQuery).trim();
    const mode = overrideMode ?? crawlMode;
    if (!q) return;
    setBusy('preview-crawl');
    setMsg('');
    setPreviewData(null);
    setCrawlerNotice(tr('adminScanStarting', { q }));
    const requestId = previewRequests.current.begin();
    const requestBody = crawlerRequest({ query: q, mode, page: crawlPage, lang: crawlLang, sources: crawlSources }, overrides);
    const out = await adminRequest<{
      notice?: string;
      summary: { totalTracks: number; totalAlbums: number; alreadyInCatalog: number; newTracksCount: number; sourcesChecked: string[]; sourceErrors?: Record<string, string> };
      albums: Array<{ id: string; title: string; artist: string; trackCount?: number; year?: string; genre?: string; coverUrl?: string; source: string; canImportDirect: boolean }>;
      tracks: Array<{ id: string; title: string; artist: string; album?: string; genre?: string; duration: number; coverUrl?: string; streamUrl: string; resolveUrl?: string; source: string; bitrate?: number; alreadyExists: boolean }>;
    }>('/discover/preview', {
      method: 'POST',
      body: requestBody,
    });
    if (!previewRequests.current.isCurrent(requestId)) return;
    setBusy('');
    if (out.ok && out.data) {
      setPreviewData(out.data);
      const newIds = new Set(out.data.tracks.filter((t) => !t.alreadyExists).map((t) => t.id));
      setSelectedIds(newIds);
      const s = out.data.summary;
      setPagesInfo(mode === 'genre' ? { page: (out.data as { page?: number }).page ?? requestBody.page, totalPages: (out.data as { totalPages?: number }).totalPages ?? 1 } : null);
      setCrawlerNotice(
        out.data.notice
          ? tr('adminScanNoticeTracks', { notice: out.data.notice, n: num(s.totalTracks) })
          : tr('adminScanComplete', {
              albums: num(s.totalAlbums),
              tracks: num(s.totalTracks),
              newTracks: num(s.newTracksCount),
              existing: num(s.alreadyInCatalog),
            }),
      );
    } else {
      const errText = out.error ?? tr('error');
      setMsg(errText, 'error');
      setCrawlerNotice(tr('adminScanError', { error: errText }));
    }
  }

  async function importSelectedPreview() {
    if (!previewData) return;
    const chosen = previewData.tracks.filter((t) => selectedIds.has(t.id));
    if (chosen.length === 0) return;
    setBusy('import-batch');
    setMsg('');
    setCrawlerNotice(tr('adminImportingSelected', { n: num(chosen.length) }));
    const out = await adminRequest<{ imported?: number; skipped?: number; failed?: number; smartPlaylists?: number }>(
      '/discover/import-batch',
      {
        method: 'POST',
        body: {
          items: chosen,
          defaultGenre: crawlMode === 'genre' ? crawlQuery.trim() : undefined,
        },
      },
    );
    setBusy('');
    if (out.ok && out.data) {
      const text = tr('adminImportBatchDone', { imported: num(out.data.imported ?? 0), skipped: num(out.data.skipped ?? 0), failed: num(out.data.failed ?? 0), playlists: num(out.data.smartPlaylists ?? 0) });
      setMsg(text);
      setCrawlerNotice(text);
      res.retry();
    } else {
      const errText = out.error ?? tr('error');
      setMsg(errText, 'error');
      setCrawlerNotice(tr('adminErrorPrefix', { error: errText }));
    }
  }

  async function searchAlbumsOnline(e: React.FormEvent) {
    e.preventDefault();
    if (!albumQuery.trim()) return;
    setBusy('search-albums');
    setMsg('');
    const out = await adminRequest<{ albums?: Array<{ id: string; title: string; artist: string; trackCount?: number; source: string; coverUrl?: string }> }>(
      `/discover/albums?q=${encodeURIComponent(albumQuery.trim())}&limit=12`,
    );
    setBusy('');
    if (out.ok && out.data?.albums) setAlbumResults(out.data.albums);
    else setMsg(out.error ?? tr('error'), 'error');
  }

  async function importAlbumOnline(id: string, source: string) {
    setBusy(`imp-alb-${id}`);
    setMsg('');
    const out = await adminRequest<{ imported?: number; albumTitle?: string }>(
      '/discover/import-album',
      { method: 'POST', body: { id, source } },
    );
    setBusy('');
    if (out.ok && out.data) setMsg(tr('adminAlbumImported', { album: out.data.albumTitle ?? '', n: num(out.data.imported ?? 0) }));
    else setMsg(out.error ?? tr('error'), 'error');
  }

  async function refreshSmartPlaylistsWeb() {
    setBusy('smart-pl');
    setMsg('');
    const out = await adminRequest<{ generated?: number }>('/admin/playlists/auto-smart', { method: 'POST' });
    setBusy('');
    setMsg(out.ok ? tr('adminAutoPlaylistsUpdated', { n: num(out.data?.generated ?? 0) }) : (out.error ?? tr('error')), out.ok ? 'ok' : 'error');
  }

  async function backfillLyricsWeb() {
    setBusy('lrc-backfill');
    setMsg('');
    const out = await adminRequest<{ scanned?: number; updated?: number }>('/admin/lyrics/backfill', { method: 'POST', body: { limit: 25 } });
    setBusy('');
    setMsg(out.ok ? tr('adminLyricsBackfilled', { updated: num(out.data?.updated ?? 0), scanned: num(out.data?.scanned ?? 0) }) : (out.error ?? tr('error')), out.ok ? 'ok' : 'error');
  }

  async function importTrack(item: ExternalResultItem) {
    setImportingId(item.id);
    setMsg('');
    const out = item.streamUrl
      ? await adminRequest<{ ok?: boolean; trackId?: string }>('/discover/import', {
          method: 'POST',
          body: item,
        })
      : await adminRequest<{ ok?: boolean; imported?: number }>('/discover/import-batch', {
          method: 'POST',
          body: { items: [item] },
        });
    setImportingId(null);
    if (out.ok) {
      setMsg(tr('msgStreamAttached'));
      streamHealth.retry();
      res.retry();
    } else {
      setMsg(out.error ?? tr('error'), 'error');
    }
  }

  async function runSource(key: string) {
    setBusy(key);
    setMsg('');
    const out = await adminRequest<{ saved?: number; seen?: number }>(`/admin/sources/${key}/run?limit=${runLimit}`, { method: 'POST' });
    setBusy('');
    setMsg(out.ok
      ? tr('msgSourceRun', { key, saved: num(out.data?.saved ?? 0), seen: num(out.data?.seen ?? 0) })
      : (out.error ?? tr('error')), out.ok ? 'ok' : 'error');
    res.retry();
  }

  async function toggleSource(key: string, enabled: boolean) {
    if (busy === `toggle-${key}`) return;
    setBusy(`toggle-${key}`);
    setMsg('');
    const out = await adminRequest(`/admin/source-config/${key}`, { method: 'POST', body: { enabled } });
    setBusy('');
    setMsg(out.ok
      ? tr('msgSourceToggled', { key, state: enabled ? tr('enabled') : tr('disabled') })
      : (out.error ?? tr('error')), out.ok ? 'ok' : 'error');
    res.retry();
  }

  async function resetBreaker(key: string) {
    setBusy(`breaker-${key}`);
    setMsg('');
    const out = await adminRequest(`/admin/sources/breakers/${key}/reset`, { method: 'POST' });
    setBusy('');
    setMsg(out.ok
      ? tr('msgFormOk', { label: tr('adminBreakerReset', { key }) })
      : (out.error ?? tr('error')), out.ok ? 'ok' : 'error');
    breakers.retry();
    res.retry();
  }

  const breakerLabel = (state: BreakerState | undefined) => {
    if (state === 'open') return tr('adminBreakerOpen');
    if (state === 'half-open') return tr('adminBreakerHalfOpen');
    if (state === 'closed') return tr('adminBreakerClosed');
    return tr('dash');
  };

  return (
    <AdminGate allow={allowed}>
      <AdminLoading status={res.status} hasData={res.data !== null} />
      <ResourceMessage status={res.status} error={res.error} retry={res.retry} />
      <ResourceMessage status={breakers.status} error={breakers.error} retry={breakers.retry} />
      {dialog}
      {res.data !== null && (
        <>
          <AdminSection title={tr('sourcesTitle')}>
            {canWrite('sources') && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10 }}>
                <label htmlFor="crawl-limit" style={muted}>{tr('adminCrawlLimit')}</label>
                <select
                  id="crawl-limit"
                  value={runLimit}
                  onChange={(e) => setRunLimit(Number(e.target.value))}
                  style={{ ...input, width: 'auto', padding: '4px 10px' }}
                >
                  <option value={15}>{tr('adminCrawlLimitTracks', { n: num(15) })}</option>
                  <option value={30}>{tr('adminCrawlLimitTracks', { n: num(30) })}</option>
                  <option value={50}>{tr('adminCrawlLimitTracks', { n: num(50) })}</option>
                </select>
              </div>
            )}
            <ul style={{ listStyle: 'none', padding: 0, display: 'grid', gap: 8 }}>
              {sources.map((s) => (
                <li key={s.key} style={row}>
                  <div style={{ flex: 1 }}>
                    <b>{s.label}</b>
                    <span style={{ marginInlineStart: 8, fontSize: 12, color: s.enabled ? 'var(--accent)' : 'var(--danger-fg)' }}>
                      {s.enabled ? tr('enabledDot') : tr('disabledDot')}
                    </span>
                    <div style={muted}>
                      {tr('sourceStats', {
                        n: num(s.totalItems),
                        when: s.lastRunAt ? dateTime(s.lastRunAt) : tr('dash'),
                      })}
                    </div>
                    <div style={{ ...muted, fontSize: 12 }}>
                      {tr('adminBreakerPrefix')}
                      <span style={{
                        color: breakerRows[s.key]?.state === 'closed' ? 'var(--accent)' : breakerRows[s.key] ? 'var(--warning)' : 'var(--muted)',
                        fontWeight: breakerRows[s.key]?.state === 'closed' ? undefined : 700,
                      }}>
                        {breakerLabel(breakerRows[s.key]?.state)}
                        {(breakerRows[s.key]?.failures ?? 0) > 0
                          ? ` · ${num(breakerRows[s.key]?.failures ?? 0)} ${tr('colError')}`
                          : ''}
                      </span>
                    </div>
                  </div>
                  {canWrite('sources') && (
                    <>
                      <button style={btnGhost} disabled={busy === `toggle-${s.key}`} onClick={() => void toggleSource(s.key, !s.enabled)}>
                        {s.enabled ? tr('disableSource') : tr('enableSource')}
                      </button>
                      {breakerRows[s.key] && (
                        <button
                          style={btnGhost}
                          disabled={busy === `breaker-${s.key}`}
                          onClick={() => void resetBreaker(s.key)}
                        >
                          {busy === `breaker-${s.key}` ? tr('loading') : tr('adminResetBreaker')}
                        </button>
                      )}
                      <button style={btn} disabled={busy === s.key || !s.enabled} onClick={() => void runSource(s.key)}>
                        {busy === s.key ? tr('runningAction') : tr('runAction')}
                      </button>
                    </>
                  )}
                </li>
              ))}
              {sources.length === 0 && <li style={{ color: 'var(--muted)' }}>{tr('noSources')}</li>}
            </ul>
          </AdminSection>

          <AdminSection title={tr('ledgerTitle')}>
                        <div className="adm-table-wrap">
<table style={table} aria-labelledby="ledger-caption">
              <caption id="ledger-caption" style={srOnly}>{tr('ledgerTitle')}</caption>
              <thead><tr>
                <th scope="col" style={th}>{tr('colSource')}</th>
                <th scope="col" style={th}>{tr('colStatus')}</th>
                <th scope="col" style={th}>{tr('colItems')}</th>
                <th scope="col" style={th}>{tr('colMessage')}</th>
                <th scope="col" style={th}>{tr('colTime')}</th>
              </tr></thead>
              <tbody>
                {jobs.map((j) => (
                  <tr key={j.id}>
                    <td style={{ ...td, direction: 'ltr' }}>{j.source}</td>
                    <td style={{ ...td, color: j.status === 'COMPLETED' ? 'var(--accent)' : j.status === 'FAILED' ? 'var(--danger-fg)' : 'inherit' }}>{jobStatusLabel(j.status)}</td>
                    <td style={td}>{num(j.itemsCount)}</td>
                    <td style={td}>{j.message ?? tr('dash')}</td>
                    <td style={td}>{dateTime(j.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            </div>
          </AdminSection>

          <AdminSection title={tr('rateLimitsTitle')}>
            <p style={{ ...muted, marginTop: 0 }}>{tr('rateLimitsCaption')}</p>
            <ResourceMessage status={health.status} error={health.error} retry={health.retry} />
            {health.status === 'loading' && health.data === null && (
              <div className="adm-skeleton" style={{ height: 140, borderRadius: 12 }} />
            )}
            {health.data !== null && (
                            <div className="adm-table-wrap">
<table style={table} aria-labelledby="rate-limits-caption">
                <caption id="rate-limits-caption" style={srOnly}>{tr('rateLimitsTitle')}</caption>
                <thead><tr>
                  <th scope="col" style={th}>{tr('colSource')}</th>
                  <th scope="col" style={th}>{tr('colLastRun')}</th>
                  <th scope="col" style={th}>{tr('colRuns24h')}</th>
                  <th scope="col" style={th}>{tr('colFailures24h')}</th>
                  <th scope="col" style={th}>{tr('colThrottled24h')}</th>
                  <th scope="col" style={th}>{tr('colLastThrottle')}</th>
                </tr></thead>
                <tbody>
                  {healthRows.map((s) => {
                    const throttled = s.throttled24h > 0;
                    const lastRun = s.lastRunAt ? relativeTime(s.lastRunAt, localeTag(locale), now) : null;
                    return (
                      <tr key={s.key} style={throttled ? { background: 'color-mix(in srgb, var(--warning) 10%, transparent)' } : undefined}>
                        <td style={td}>{s.label}</td>
                        <td style={td}>
                          {lastRun ?? tr('dash')}
                          {s.lastStatus && (
                            <span style={{
                              marginInlineStart: 6,
                              fontSize: 11,
                              color: s.lastStatus === 'FAILED' ? 'var(--danger-fg)' : 'var(--accent)',
                            }}>
                              · {jobStatusLabel(s.lastStatus)}
                            </span>
                          )}
                        </td>
                        {/* A source that never ran has no numbers to report. */}
                        <td style={td}>{s.runs24h > 0 ? num(s.runs24h) : tr('dash')}</td>
                        <td style={{ ...td, color: s.failures24h > 0 ? 'var(--danger-fg)' : undefined }}>
                          {s.failures24h > 0 ? num(s.failures24h) : tr('dash')}
                        </td>
                        <td style={{ ...td, color: throttled ? 'var(--warning)' : undefined, fontWeight: throttled ? 700 : undefined }}>
                          {throttled ? num(s.throttled24h) : tr('dash')}
                        </td>
                        <td style={td}>{s.lastThrottleAt ? dateTime(s.lastThrottleAt) : tr('dash')}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              </div>
            )}
          </AdminSection>
          <AdminSection title={tr('streamHealthTitle')}>
            <ResourceMessage status={streamHealth.status} error={streamHealth.error} retry={streamHealth.retry} />
            {healthData && (
              <div style={{ display: 'grid', gap: 16 }}>
                <div style={{ ...row, justifyContent: 'space-between' }}>
                  <div>
                    <b>
                      {tr('streamHealthSummary', {
                        healthy: num(healthData.measured),
                        total: num(healthData.total),
                        percent: num(healthData.healthPercent),
                      })}
                    </b>
                    <div style={muted}>
                      {healthData.unmeasured > 0
                        ? tr('adminStreamHealthUnmeasured', { n: num(healthData.unmeasured) })
                        : tr('adminStreamHealthAllOk')}
                    </div>
                  </div>
                  {canWrite('sources') && (
                    <div className="adm-inline" style={{ gap: 8 }}>
                      <button
                        style={btnGhost}
                        disabled={busy === 'scan-health'}
                        onClick={() => void scanStreamHealth(false)}
                      >
                        {busy === 'scan-health' ? tr('loading') : tr('adminStreamScanOnly')}
                      </button>
                      <button
                        style={btn}
                        disabled={busy === 'scan-health' || busy === 'scan-all'}
                        onClick={() => void scanStreamHealth(true)}
                      >
                        {busy === 'scan-health' ? tr('loading') : tr('adminStreamScanRepair')}
                      </button>
                      <button
                        style={btnGhost}
                        disabled={busy === 'scan-health' || busy === 'scan-all'}
                        onClick={() => void scanAllStreams()}
                      >
                        {busy === 'scan-all' ? tr('loading') : tr('adminStreamScanAll')}
                      </button>
                    </div>
                  )}
                </div>

                <div
                  style={{
                    position: 'relative',
                    height: 8,
                    background: 'var(--border)',
                    borderRadius: 4,
                    overflow: 'hidden',
                  }}
                >
                  <div
                    style={{
                      position: 'absolute',
                      insetBlock: 0,
                      insetInlineStart: 0,
                      width: '100%',
                      transform: `scaleX(${Math.min(100, Math.max(0, healthData.healthPercent)) / 100})`,
                      transformOrigin: dir === 'rtl' ? '100% 50%' : '0 50%',
                      background: healthData.healthPercent > 80 ? 'var(--accent)' : 'var(--warning)',
                      transition: 'transform 0.3s ease',
                    }}
                  />
                </div>
              </div>
            )}
          </AdminSection>

          <AdminSection title={tr('streamResolutionsTitle', { dead: num(streamResolutions.data?.deadCount ?? 0) })}>
            <p style={{ ...muted, marginTop: 0 }}>{tr('streamResolutionsDesc')}</p>
            <ResourceMessage
              status={streamResolutions.status}
              error={streamResolutions.error}
              retry={streamResolutions.retry}
            />
            {streamResolutions.data && (streamResolutions.data.resolutions ?? []).length === 0 && (
              <p style={muted}>{tr('streamResolutionsEmpty')}</p>
            )}
            {streamResolutions.data && (streamResolutions.data.resolutions ?? []).length > 0 && (
              <div className="adm-table-wrap">
                <table style={table} aria-labelledby="stream-resolutions-caption">
                  <caption id="stream-resolutions-caption" style={srOnly}>
                    {tr('streamResolutionsTitle', { dead: num(streamResolutions.data.deadCount ?? 0) })}
                  </caption>
                  <thead>
                    <tr>
                      <th scope="col" style={th}>{tr('streamResolutionsColQuery')}</th>
                      <th scope="col" style={th}>{tr('streamResolutionsColSource')}</th>
                      <th scope="col" style={th}>{tr('streamResolutionsColUrl')}</th>
                      <th scope="col" style={th}>{tr('streamResolutionsColFailures')}</th>
                      <th scope="col" style={th}>{tr('streamResolutionsColExpires')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(streamResolutions.data.resolutions ?? []).map((r) => (
                      <tr key={r.query}>
                        <td style={td}>{r.query}</td>
                        <td style={td} dir="ltr">{r.source}</td>
                        <td style={td} dir="ltr">
                          <span className="adm-mono" title={r.streamUrl} style={{ display: 'inline-block', maxWidth: 280, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', verticalAlign: 'bottom' }}>
                            {r.streamUrl}
                          </span>
                        </td>
                        <td style={{ ...td, color: r.failures > 0 ? 'var(--danger-fg)' : 'var(--accent-text)', fontWeight: r.failures > 0 ? 700 : 500 }}>
                          {r.failures > 0 ? tr('streamResolutionsFailing', { n: num(r.failures) }) : tr('streamResolutionsHealthy')}
                        </td>
                        <td style={td}>{dateTime(r.expiresAt)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </AdminSection>

          <AdminSection title={tr('externalDiscoveryTitle')}>
            <form onSubmit={(e) => void searchExternal(e)} className="adm-form-row" style={{ marginBottom: 16 }}>
              <input
                style={input}
                type="text"
                name="externalQuery"
                aria-label={tr('externalSearchPlaceholder')}
                placeholder={tr('externalSearchPlaceholder')}
                value={externalQuery}
                onChange={(e) => setExternalQuery(e.target.value)}
              />
              <select
                className="adm-select"
                name="externalSource"
                aria-label={tr('colSource')}
                value={externalSource}
                onChange={(e) => setExternalSource(e.target.value as 'JIOSAAVN' | 'DEEZER' | 'YOUTUBE_MUSIC' | 'SPOTIFY')}
                style={{ ...input, flex: '0 1 220px' }}
              >
                <option value="YOUTUBE_MUSIC">YouTube Music</option>
                <option value="SPOTIFY">{tr('adminCrawlSourceSpotifyFull')}</option>
                <option value="JIOSAAVN">JioSaavn (320kbps)</option>
                <option value="DEEZER">Deezer</option>
              </select>
              <button style={btn} type="submit" disabled={searching || !externalQuery.trim()}>
                {searching ? tr('loading') : tr('search')}
              </button>
            </form>

            {externalResults.length > 0 && (
              <ul style={{ listStyle: 'none', padding: 0, display: 'grid', gap: 8 }}>
                {externalResults.map((item) => (
                  <li key={`${item.source}-${item.id}`} style={row}>
                    {item.coverUrl && (
                      <img
                        src={item.coverUrl}
                        alt=""
                        width={44}
                        height={44}
                        style={{ borderRadius: 6, objectFit: 'cover' }}
                      />
                    )}
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {item.title}
                      </div>
                      <div style={{ ...muted, fontSize: 13 }}>
                        {item.artist}
                        <span className="adm-mono" dir="ltr" style={{ marginInlineStart: 6 }}>
                          {item.bitrate ? `${num(item.bitrate)}kbps · ` : ''}{item.source}
                        </span>
                      </div>
                    </div>
                    {canWrite('sources') && (
                      <button
                        style={btnGhost}
                        disabled={importingId === item.id}
                        onClick={() => void importTrack(item)}
                      >
                        {importingId === item.id ? tr('loading') : tr('importToCatalog')}
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </AdminSection>

          <AdminSection title={tr('adminCrawlerConsoleTitle')}>
            <div style={{ display: 'grid', gap: 14 }}>
              {crawlerNotice && (
                <div style={{ padding: '10px 14px', borderRadius: 8, background: 'var(--card)', border: '1px solid var(--accent)', color: 'var(--fg)', fontSize: 13 }}>
                  {crawlerNotice}
                </div>
              )}

              {/* Crawler Mode Tabs */}
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                {(
                  [
                    { key: 'artist', label: tr('adminCrawlModeArtist') },
                    { key: 'genre', label: tr('adminCrawlModeGenre') },
                    { key: 'channel', label: tr('adminCrawlModeChannel') },
                    { key: 'spotify', label: tr('adminCrawlModeSpotify') },
                    { key: 'telegram', label: tr('adminCrawlModeTelegram') },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.key}
                    type="button"
                    style={crawlMode === tab.key ? btn : btnGhost}
                    onClick={() => {
                      setCrawlMode(tab.key);
                      setPreviewData(null);
                    }}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              {/* Source Filter Checkboxes for artist/genre */}
              {(crawlMode === 'artist' || crawlMode === 'genre') && (
                <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'center', fontSize: 13 }}>
                  <span style={muted}>{tr('adminScanSources')}</span>
                  {[
                    { key: 'youtube_music', label: tr('adminCrawlSourceYoutube') },
                    { key: 'spotify', label: tr('adminCrawlSourceSpotify') },
                    { key: 'audius', label: tr('adminCrawlSourceAudius') },
                    { key: 'jiosaavn', label: tr('adminCrawlSourceJiosaavn') },
                    { key: 'persian', label: tr('adminCrawlSourcePersian') },
                    { key: 'telegram', label: tr('adminCrawlSourceTelegram') },
                  ].map((s) => (
                    <label key={s.key} style={{ display: 'inline-flex', alignItems: 'center', gap: 5, cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={crawlSources.includes(s.key)}
                        onChange={() => toggleSourceFilter(s.key)}
                      />
                      <span>{s.label}</span>
                    </label>
                  ))}
                </div>
              )}

              {/* Genre picker: the server's taxonomy (30 scenes, each with several
                  search phrases and a catalogue count) instead of nine hardcoded ones. */}
              {crawlMode === 'genre' && (
                <div style={{ display: 'grid', gap: 8 }}>
                  <div style={{ fontSize: 12, color: 'var(--muted)' }}>
                    {tr('adminGenreLangHint')}
                  </div>
                  <div role="tablist" aria-label={tr('adminSearchLangA11y')} style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    {([
                      { id: 'fa' as const, label: tr('adminLangFa'), hint: tr('adminLangFaHint') },
                      { id: 'en' as const, label: tr('adminLangEn'), hint: tr('adminLangEnHint') },
                      { id: 'finglish' as const, label: tr('adminLangFinglish'), hint: tr('adminLangFinglishHint') },
                    ]).map((l) => (
                      <button
                        key={l.id}
                        type="button"
                        role="tab"
                        aria-selected={crawlLang === l.id}
                        title={l.hint}
                        disabled={busy !== ''}
                        onClick={() => {
                          setCrawlLang(l.id);
                          setCrawlPage(1);
                          setGenrePlaylists([]);
                          // Switching language renames the selected genre in the
                          // new tab's language and re-searches with that phrase —
                          // otherwise the box keeps a Persian phrase while the
                          // English tab claims to search in English.
                          const sel = selectedGenreId ? genreCatalog.find((g) => g.id === selectedGenreId) : null;
                          const nextQuery = sel
                            ? (sel.labels?.[l.id] ?? (l.id === 'fa' ? sel.fa : sel.en))
                            : crawlQuery.trim();
                          if (sel) setCrawlQuery(nextQuery);
                          if (nextQuery) void runPreviewCrawler(undefined, nextQuery, 'genre', { page: 1, lang: l.id });
                        }}
                        style={{
                          ...btnGhost,
                          borderColor: crawlLang === l.id ? 'var(--accent)' : undefined,
                          color: crawlLang === l.id ? 'var(--accent)' : undefined,
                          fontWeight: crawlLang === l.id ? 700 : 500,
                        }}
                      >
                        {l.label}
                      </button>
                    ))}
                  </div>
                  <ResourceMessage status={genresRes.status} error={genresRes.error} retry={genresRes.retry} />
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    {(genreCatalog.length > 0
                      ? genreCatalog
                      : [{ id: 'pop-fa', fa: 'پاپ فارسی', en: 'Persian Pop', pages: 1, catalogCount: 0, labels: { fa: 'پاپ فارسی', en: 'Persian Pop', finglish: 'pop farsi' } }]
                    ).map((g) => {
                      // The chip itself speaks the tab's language: «پاپ فارسی» on
                      // the Persian tab, «Persian Pop» on English, «pop farsi» on
                      // Finglish. Clicking searches exactly that phrase.
                      const label = g.labels?.[crawlLang] ?? (crawlLang === 'fa' ? g.fa : g.en);
                      const active = selectedGenreId === g.id;
                      return (
                      <button
                        key={g.id}
                        type="button"
                        style={{
                          ...btnGhost,
                          borderColor: active ? 'var(--accent)' : undefined,
                          color: active ? 'var(--accent)' : undefined,
                          direction: crawlLang === 'fa' ? 'rtl' : 'ltr',
                        }}
                        disabled={busy !== ''}
                        title={tr('adminGenreChipTitle', { fa: g.fa, en: g.en, finglish: g.labels?.finglish ?? '', pages: num(g.pages) })}
                        onClick={() => {
                          setCrawlPage(1);
                          setGenrePlaylists([]);
                          setSelectedGenreId(g.id);
                          setCrawlQuery(label);
                          void runPreviewCrawler(undefined, label, 'genre', { page: 1 });
                        }}
                      >
                        {label}
                        {g.catalogCount > 0 && (
                          <span style={{ color: 'var(--muted)', fontSize: 11 }}> · {num(g.catalogCount)}</span>
                        )}
                      </button>
                      );
                    })}
                  </div>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                    {canWrite('ingest') && (
                      <button
                        type="button"
                        style={btnGhost}
                        disabled={busy !== ''}
                        title={tr('adminWarmTip')}
                        onClick={async () => {
                          setBusy('warm');
                          const out = await adminRequest<{
                            warmed?: number;
                            requested?: number;
                            processed?: number;
                            skipped?: number;
                          }>('/admin/streams/warm', { method: 'POST', body: { limit: 10 } });
                          setBusy('');
                          setMsg(out.ok && out.data
                            ? tr('adminWarmDone', { warmed: num(out.data.warmed ?? 0) })
                              + (out.data.processed !== undefined ? ` · ${tr('adminWarmProcessed', { n: num(out.data.processed) })}` : '')
                              + (out.data.skipped ? ` · ${tr('adminWarmSkipped', { n: num(out.data.skipped) })}` : '')
                            : (out.error ?? tr('error')), out.ok && out.data ? 'ok' : 'error');
                        }}
                      >
                        {tr('adminWarmAction')}
                      </button>
                    )}
                    <button type="button" style={btnGhost} disabled={playlistsBusy} onClick={() => void searchGenrePlaylists()}>
                      {playlistsBusy ? tr('adminDiscoverSearching') : tr('adminGenrePlaylistsSearch')}
                    </button>
                    {pagesInfo && pagesInfo.totalPages > 1 && (
                      <>
                        <span style={{ fontSize: 12, color: 'var(--muted)' }}>
                          {tr('adminPageOf', { page: num(pagesInfo.page), total: num(pagesInfo.totalPages) })}
                        </span>
                        <button
                          type="button"
                          style={btnGhost}
                          disabled={busy !== '' || pagesInfo.page >= pagesInfo.totalPages}
                          onClick={() => {
                            const next = pagesInfo.page + 1;
                            setCrawlPage(next);
                            void runPreviewCrawler(undefined, crawlQuery.trim(), 'genre', { page: next });
                          }}
                        >
                          {tr('adminNextPageFresh')}
                        </button>
                      </>
                    )}
                  </div>
                  {genrePlaylists.length > 0 && (
                    <div style={{ display: 'grid', gap: 6, padding: 10, borderRadius: 12, border: '1px solid var(--border)' }}>
                      <strong style={{ fontSize: 13 }}>{tr('adminPlaylistsFound', { n: num(genrePlaylists.length) })}</strong>
                      {genrePlaylists.map((pl) => (
                        <div key={`${pl.source}-${pl.id}`} style={{ display: 'flex', alignItems: 'center', gap: 10, borderTop: '1px solid var(--border)', paddingTop: 6 }}>
                          <span style={{ flex: 1, minWidth: 0, fontSize: 13, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                            {pl.title} <span style={{ color: 'var(--muted)', fontSize: 11 }}>· {pl.owner} · {pl.source}{pl.trackCount ? ` · ${tr('albumsTrackCount', { n: num(pl.trackCount) })}` : ''}</span>
                          </span>
                          <button
                            type="button"
                            style={btnGhost}
                            disabled={busy !== ''}
                            title={tr('adminPreviewPlaylistTitle')}
                            onClick={() => void runPreviewCrawler(undefined, pl.importQuery, 'genre')}
                          >
                            {tr('adminExtractTracks')}
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Quick Telegram Channels & Groups */}
              {crawlMode === 'telegram' && (
                <div style={{ display: 'grid', gap: 8 }}>
                  <div style={{ fontSize: 12, color: 'var(--muted)' }}>
                    {tr('adminTelegramReadyHint')}
                  </div>
                  <ResourceMessage status={telegramSources.status} error={telegramSources.error} retry={telegramSources.retry} />
                  {telegramSources.status === 'loading' && telegramSources.data === null && (
                    <div className="adm-skeleton" style={{ height: 40, borderRadius: 10 }} />
                  )}
                  {telegramSources.data !== null && (telegramSources.data.sources ?? []).length === 0 && (
                    <p style={{ ...muted, margin: 0 }}>{tr('adminTelegramSourcesEmpty')}</p>
                  )}
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    {(telegramSources.data?.sources ?? []).map((tg) => (
                      <button
                        key={tg.username}
                        type="button"
                        style={btnGhost}
                        disabled={busy !== ''}
                        title={`${tg.url} (${tg.genre})`}
                        onClick={() => {
                          setCrawlQuery(tg.url);
                          void runPreviewCrawler(undefined, tg.url, 'telegram');
                        }}
                      >
                        {tg.kind === 'group' ? <IconUsers size={16} /> : <IconMegaphone size={16} />}{' '}
                        {tg.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Main Scan & Preview Form */}
              <form onSubmit={(e) => void runPreviewCrawler(e)} style={{ display: 'flex', gap: 8 }}>
                <input
                  name="crawlQuery"
                  aria-label={tr('adminCrawlerConsoleTitle')}
                  style={input}
                  type="text"
                  placeholder={
                    crawlMode === 'artist'
                      ? tr('adminCrawlPlaceholderArtist')
                      : crawlMode === 'genre'
                        ? tr('adminCrawlPlaceholderGenre')
                        : crawlMode === 'channel'
                          ? tr('adminCrawlPlaceholderChannel')
                          : crawlMode === 'telegram'
                            ? tr('adminCrawlPlaceholderTelegram')
                            : tr('adminCrawlPlaceholderSpotify')
                  }
                  value={crawlQuery}
                  onChange={(e) => setCrawlQuery(e.target.value)}
                />
                <button style={btn} type="submit" disabled={busy !== '' || !crawlQuery.trim()}>
                  {busy === 'preview-crawl' ? tr('adminScanAndPreviewBusy') : tr('adminScanAndPreview')}
                </button>
              </form>

              {/* Preview Results (Albums + Tracks Checklist BEFORE Importing) */}
              {previewData && (
                <div style={{ display: 'grid', gap: 14, padding: 14, borderRadius: 12, border: '1px solid var(--border)', background: 'var(--bg)' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10, alignItems: 'center' }}>
                    <div style={{ fontWeight: 700, fontSize: 14 }}>
                      {tr('adminPreviewSummary', { albums: num(previewData.summary.totalAlbums), tracks: num(previewData.summary.totalTracks) })}
                      {' · '}
                      <span style={{ color: 'var(--accent)' }}>{tr('adminPreviewNewCount', { n: num(previewData.summary.newTracksCount) })}</span>
                      {' · '}
                      <span style={muted}>{tr('adminPreviewExistingCount', { n: num(previewData.summary.alreadyInCatalog) })}</span>
                      {(() => {
                        // Say WHICH provider is down. An empty list with no reason is
                        // what makes the whole crawler look broken.
                        const errs = Object.entries(previewData.summary.sourceErrors ?? {});
                        if (errs.length === 0) return null;
                        return (
                          <span style={{ display: 'inline-flex', gap: 6, flexWrap: 'wrap', marginTop: 6 }}>
                            {errs.map(([src, msg]) => (
                              <span
                                key={src}
                                title={msg}
                                style={{
                                  fontSize: 11, fontWeight: 700, padding: '2px 8px', borderRadius: 999,
                                  color: 'var(--warning)',
                                  background: 'color-mix(in srgb, var(--warning) 14%, transparent)',
                                  border: '1px solid color-mix(in srgb, var(--warning) 40%, transparent)',
                                }}
                              >
                                {tr('adminSourceNoResponse', { source: src })}
                              </span>
                            ))}
                          </span>
                        );
                      })()}
                    </div>
                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        style={btnGhost}
                        onClick={() => setSelectedIds(new Set(previewData.tracks.filter((t) => !t.alreadyExists).map((t) => t.id)))}
                      >
                        {tr('adminSelectAllNew')}
                      </button>
                      <button type="button" style={btnGhost} onClick={() => setSelectedIds(new Set())}>
                        {tr('adminClearSelection')}
                      </button>
                      {canWrite('sources') && (
                        <button
                          type="button"
                          style={btn}
                          disabled={busy !== '' || selectedIds.size === 0}
                          onClick={() => void importSelectedPreview()}
                        >
                          {busy === 'import-batch' ? tr('adminImportSelectedBusy') : tr('adminImportSelected', { n: num(selectedIds.size) })}
                        </button>
                      )}
                    </div>
                  </div>

                  {previewData.albums.length > 0 && (
                    <div style={{ display: 'grid', gap: 8 }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                        <div style={{ fontWeight: 600, fontSize: 13 }}>{tr('adminAlbumsFound', { n: num(previewData.albums.length) })}</div>
                        {canWrite('sources') && previewData.albums.some((a) => a.canImportDirect) && (
                          <button
                            type="button"
                            style={btnGhost}
                            disabled={busy !== ''}
                            onClick={async () => {
                              const importable = previewData.albums.filter((a) => a.canImportDirect);
                              if (importable.length === 0) return;
                              setBusy('import-all-albums');
                              let totalImp = 0;
                              for (let i = 0; i < importable.length; i += 1) {
                                const alb = importable[i]!;
                                setCrawlerNotice(tr('adminImportingAlbumProgress', { i: num(i + 1), total: num(importable.length), title: alb.title }));
                                const out = await adminRequest<{ imported?: number }>('/discover/import-album', {
                                  method: 'POST',
                                  body: { id: alb.id, source: alb.source },
                                });
                                if (out.ok && out.data?.imported) totalImp += out.data.imported;
                              }
                              setBusy('');
                              setCrawlerNotice(tr('adminAlbumsImportDone', { n: num(totalImp) }));
                              res.retry();
                            }}
                          >
                            {busy === 'import-all-albums' ? tr('adminImportAllAlbumsBusy') : (<><IconDisc size={16} /> {tr('adminImportAllAlbums')}</>)}
                          </button>
                        )}
                      </div>
                      <ul style={{ listStyle: 'none', padding: 0, display: 'grid', gap: 8 }}>
                        {previewData.albums.map((alb) => (
                          <li key={`${alb.source}-${alb.id}`} style={row}>
                            {alb.coverUrl && (
                              <img src={alb.coverUrl} alt="" width={42} height={42} style={{ borderRadius: 6, objectFit: 'cover' }} />
                            )}
                            <div style={{ flex: 1, minWidth: 0 }}>
                              <div style={{ fontWeight: 600 }}>{alb.title}</div>
                              <div style={{ ...muted, fontSize: 12 }}>
                                {alb.artist}
                                {alb.trackCount ? ` · ${tr('albumsTrackCount', { n: num(alb.trackCount) })}` : ''}
                                {alb.year ? ` · ${Number.isFinite(Number(alb.year)) ? num(Number(alb.year)) : alb.year}` : ''}
                                {` · ${alb.source}`}
                              </div>
                            </div>
                            {canWrite('sources') && alb.canImportDirect && (
                              <button
                                style={btnGhost}
                                disabled={busy !== ''}
                                onClick={() => void importAlbumOnline(alb.id, alb.source)}
                              >
                                {tr('adminImportWholeAlbum')}
                              </button>
                            )}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {previewData.tracks.length > 0 && (
                    <div style={{ display: 'grid', gap: 6, maxHeight: 420, overflowY: 'auto' }}>
                      <div style={{ fontWeight: 600, fontSize: 13 }}>{tr('adminTracksFound', { n: num(previewData.tracks.length) })}</div>
                      {previewData.tracks.map((trk) => {
                        const checked = selectedIds.has(trk.id);
                        return (
                          <label
                            key={trk.id}
                            style={{ ...row, cursor: 'pointer', opacity: trk.alreadyExists ? 0.6 : 1 }}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => {
                                setSelectedIds((prev) => {
                                  const next = new Set(prev);
                                  if (next.has(trk.id)) next.delete(trk.id);
                                  else next.add(trk.id);
                                  return next;
                                });
                              }}
                            />
                            {trk.coverUrl && (
                              <img src={trk.coverUrl} alt="" width={36} height={36} style={{ borderRadius: 6, objectFit: 'cover' }} />
                            )}
                            <div style={{ flex: 1, minWidth: 0 }}>
                              <div style={{ fontWeight: 600, fontSize: 13, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                {trk.title}
                              </div>
                              <div style={{ ...muted, fontSize: 12 }}>
                                {trk.artist}
                                {trk.album ? ` · ${trk.album}` : ''}
                                {Number(trk.duration) > 0 ? ` · ${formatDuration(Number(trk.duration), num)}` : ''}
                                {` · ${trk.source}`}
                              </div>
                            </div>
                            <span style={{ fontSize: 11, fontWeight: 700, color: trk.alreadyExists ? 'var(--muted)' : 'var(--accent)' }}>
                              {trk.alreadyExists ? tr('adminInArchive') : tr('adminNewBadge')}
                            </span>
                          </label>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              <form onSubmit={(e) => void searchAlbumsOnline(e)} style={{ display: 'flex', gap: 8 }}>
                <input
                  name="albumQuery"
                  aria-label={tr('adminSearchAlbumsPlaceholder')}
                  style={input}
                  type="text"
                  placeholder={tr('adminSearchAlbumsPlaceholder')}
                  value={albumQuery}
                  onChange={(e) => setAlbumQuery(e.target.value)}
                />
                <button style={btnGhost} type="submit" disabled={busy !== '' || !albumQuery.trim()}>
                  {tr('adminSearchAlbumsAction')}
                </button>
              </form>

              {albumResults.length > 0 && (
                <ul style={{ listStyle: 'none', padding: 0, display: 'grid', gap: 8 }}>
                  {albumResults.map((alb) => (
                    <li key={`${alb.source}-${alb.id}`} style={row}>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ fontWeight: 600 }}>{alb.title}</div>
                        <div style={{ ...muted, fontSize: 13 }}>
                          {alb.artist} {alb.trackCount ? `· ${tr('albumsTrackCount', { n: num(alb.trackCount) })}` : ''} · {alb.source}
                        </div>
                      </div>
                      {canWrite('sources') && (
                        <button
                          style={btnGhost}
                          disabled={busy !== ''}
                          onClick={() => void importAlbumOnline(alb.id, alb.source)}
                        >
                          {tr('adminImportWholeAlbum')}
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              )}

              {canWrite('tracks') && (
                <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                  <button style={btnGhost} type="button" disabled={busy !== ''} onClick={() => void refreshSmartPlaylistsWeb()}>
                    {tr('adminRefreshAutoPlaylists')}
                  </button>
                  <button style={btnGhost} type="button" disabled={busy !== ''} onClick={() => void backfillLyricsWeb()}>
                    {tr('adminBackfillLyrics')}
                  </button>
                </div>
              )}
            </div>
          </AdminSection>
        </>
      )}
    </AdminGate>
  );
}
