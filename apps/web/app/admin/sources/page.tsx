'use client';

/**
 * /admin/sources — the ingest sources and the recent-run ledger they report.
 * One read (`/admin/sources`) carries both halves, so it is the only fetch.
 */
import { useState } from 'react';
import { useLocale } from '../../i18n';
import { relativeTime } from '../../relative-time';
import { useResource } from '../../use-resource';
import { ResourceMessage } from '../../resource-state';
import { useAdmin } from '../admin-context';
import { adminRequest } from '../admin-fetch';
import { AdminGate, AdminLoading, AdminSection, btn, btnGhost, input, muted, row, srOnly, table, td, th } from '../admin-ui';
import { localeTag } from '@jamiomusic/core';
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

export default function SourcesPage() {
  const { t: tr, num, dateTime, locale } = useLocale();
  const { canRead, canWrite, busy, setBusy, setMsg } = useAdmin();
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
  const telegramSources = useResource<{
    sources?: Array<{ username: string; url: string; label: string; kind: 'channel' | 'group'; genre: string }>;
  }>(allowed ? '/discover/telegram-sources' : null);

  const [externalQuery, setExternalQuery] = useState('');
  const [externalSource, setExternalSource] = useState<'JIOSAAVN' | 'DEEZER' | 'YOUTUBE_MUSIC' | 'SPOTIFY'>('YOUTUBE_MUSIC');
  const [externalResults, setExternalResults] = useState<ExternalResultItem[]>([]);
  const [searching, setSearching] = useState(false);
  const [importingId, setImportingId] = useState<string | null>(null);
  const [runLimit, setRunLimit] = useState<number>(30);
  const [crawlMode, setCrawlMode] = useState<'artist' | 'genre' | 'channel' | 'spotify' | 'telegram'>('artist');
  const [crawlQuery, setCrawlQuery] = useState('');
  const [crawlSources, setCrawlSources] = useState<string[]>(['audius', 'jiosaavn', 'youtube_music', 'spotify', 'persian', 'telegram']);
  const [crawlerNotice, setCrawlerNotice] = useState('');
  const [previewData, setPreviewData] = useState<{
    summary: { totalTracks: number; totalAlbums: number; alreadyInCatalog: number; newTracksCount: number; sourcesChecked: string[] };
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

  async function scanStreamHealth() {
    setBusy('scan-health');
    setMsg('');
    const out = await adminRequest<{ scanned?: number; healthy?: number; dead?: number; repaired?: number }>(
      '/admin/stream-health/scan',
      { method: 'POST', body: { limit: 30, autoRepair: true } },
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
      setMsg(out.error ?? tr('error'));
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
      setMsg(out.error ?? tr('error'));
    }
  }

  function toggleSourceFilter(key: string) {
    setCrawlSources((prev) => (prev.includes(key) ? prev.filter((s) => s !== key) : [...prev, key]));
  }

  async function runPreviewCrawler(e?: React.FormEvent, overrideQuery?: string, overrideMode?: 'artist' | 'genre' | 'channel' | 'spotify' | 'telegram') {
    if (e) e.preventDefault();
    const q = (overrideQuery ?? crawlQuery).trim();
    const mode = overrideMode ?? crawlMode;
    if (!q) return;
    setBusy('preview-crawl');
    setMsg('');
    setPreviewData(null);
    setCrawlerNotice(`در حال اسکن منابع برای «${q}»... (پیش از ایمپورت، لیست آلبوم‌ها و قطعات نمایش داده می‌شود)`);
    const effectiveMode = mode === 'channel' && !/^https?:\/\//i.test(q) ? 'search' : mode;
    const out = await adminRequest<{
      notice?: string;
      summary: { totalTracks: number; totalAlbums: number; alreadyInCatalog: number; newTracksCount: number; sourcesChecked: string[] };
      albums: Array<{ id: string; title: string; artist: string; trackCount?: number; year?: string; genre?: string; coverUrl?: string; source: string; canImportDirect: boolean }>;
      tracks: Array<{ id: string; title: string; artist: string; album?: string; genre?: string; duration: number; coverUrl?: string; streamUrl: string; resolveUrl?: string; source: string; bitrate?: number; alreadyExists: boolean }>;
    }>('/discover/preview', {
      method: 'POST',
      body: {
        mode: effectiveMode,
        query: q,
        sources: mode === 'channel' ? ['youtube_music'] : mode === 'spotify' ? ['spotify'] : mode === 'telegram' ? ['telegram'] : crawlSources,
        limit: 120,
      },
    });
    setBusy('');
    if (out.ok && out.data) {
      setPreviewData(out.data);
      const newIds = new Set(out.data.tracks.filter((t) => !t.alreadyExists).map((t) => t.id));
      setSelectedIds(newIds);
      const s = out.data.summary;
      setCrawlerNotice(
        out.data.notice
          ? `${out.data.notice} (${s.totalTracks} قطعه یافت شد)`
          : `اسکن کامل شد: ${s.totalAlbums} آلبوم و ${s.totalTracks} قطعه پیدا شد (${s.newTracksCount} جدید، ${s.alreadyInCatalog} تکراری در آرشیو). موارد دلخواه را انتخاب و ایمپورت کنید.`,
      );
    } else {
      const errText = out.error ?? tr('error');
      setMsg(errText);
      setCrawlerNotice(`خطا در اسکن: ${errText}`);
    }
  }

  async function importSelectedPreview() {
    if (!previewData) return;
    const chosen = previewData.tracks.filter((t) => selectedIds.has(t.id));
    if (chosen.length === 0) return;
    setBusy('import-batch');
    setMsg('');
    setCrawlerNotice(`در حال پروب و ایمپورت ${chosen.length} قطعه انتخاب‌شده (تطبیق کیفیت + استخراج استریم)...`);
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
      const text = `ایمپورت انجام شد: ${out.data.imported ?? 0} جدید · ${out.data.skipped ?? 0} تکراری · ${out.data.failed ?? 0} ناموفق · ${out.data.smartPlaylists ?? 0} پلی‌لیست هوشمند به‌روز شد.`;
      setMsg(text);
      setCrawlerNotice(text);
      res.retry();
    } else {
      const errText = out.error ?? tr('error');
      setMsg(errText);
      setCrawlerNotice(`خطا: ${errText}`);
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
    else setMsg(out.error ?? tr('error'));
  }

  async function importAlbumOnline(id: string, source: string) {
    setBusy(`imp-alb-${id}`);
    setMsg('');
    const out = await adminRequest<{ imported?: number; albumTitle?: string }>(
      '/discover/import-album',
      { method: 'POST', body: { id, source } },
    );
    setBusy('');
    if (out.ok && out.data) setMsg(`آلبوم «${out.data.albumTitle ?? ''}» ایمپورت شد (${out.data.imported ?? 0} قطعه جدید).`);
    else setMsg(out.error ?? tr('error'));
  }

  async function refreshSmartPlaylistsWeb() {
    setBusy('smart-pl');
    setMsg('');
    const out = await adminRequest<{ generated?: number }>('/admin/playlists/auto-smart', { method: 'POST' });
    setBusy('');
    setMsg(out.ok ? `${out.data?.generated ?? 0} پلی‌لیست هوشمند ساخته و به‌روزرسانی شد.` : (out.error ?? tr('error')));
  }

  async function backfillLyricsWeb() {
    setBusy('lrc-backfill');
    setMsg('');
    const out = await adminRequest<{ scanned?: number; updated?: number }>('/admin/lyrics/backfill', { method: 'POST', body: { limit: 25 } });
    setBusy('');
    setMsg(out.ok ? `${out.data?.updated ?? 0} متن همگام از ${out.data?.scanned ?? 0} قطعه تکمیل شد.` : (out.error ?? tr('error')));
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
      setMsg(out.error ?? tr('error'));
    }
  }

  async function runSource(key: string) {
    setBusy(key);
    setMsg('');
    const out = await adminRequest<{ saved?: number; seen?: number }>(`/admin/sources/${key}/run?limit=${runLimit}`, { method: 'POST' });
    setBusy('');
    setMsg(out.ok
      ? tr('msgSourceRun', { key, saved: num(out.data?.saved ?? 0), seen: num(out.data?.seen ?? 0) })
      : (out.error ?? tr('error')));
    res.retry();
  }

  async function toggleSource(key: string, enabled: boolean) {
    setMsg('');
    const out = await adminRequest(`/admin/source-config/${key}`, { method: 'POST', body: { enabled } });
    setMsg(out.ok
      ? tr('msgSourceToggled', { key, state: enabled ? tr('enabled') : tr('disabled') })
      : (out.error ?? tr('error')));
    res.retry();
  }

  async function resetBreaker(key: string) {
    setBusy(`breaker-${key}`);
    setMsg('');
    const out = await adminRequest(`/admin/sources/breakers/${key}/reset`, { method: 'POST' });
    setBusy('');
    setMsg(out.ok
      ? tr('msgFormOk', { label: `${key}: circuit` })
      : (out.error ?? tr('error')));
    breakers.retry();
    res.retry();
  }

  return (
    <AdminGate allow={allowed}>
      <AdminLoading status={res.status} hasData={res.data !== null} />
      <ResourceMessage status={res.status} error={res.error} retry={res.retry} />
      <ResourceMessage status={breakers.status} error={breakers.error} retry={breakers.retry} />
      {res.data !== null && (
        <>
          <AdminSection title={tr('sourcesTitle')}>
            {canWrite('sources') && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10 }}>
                <label htmlFor="crawl-limit" style={muted}>سقف جمع‌آوری در هر اجرا:</label>
                <select
                  id="crawl-limit"
                  value={runLimit}
                  onChange={(e) => setRunLimit(Number(e.target.value))}
                  style={{ ...input, width: 'auto', padding: '4px 10px' }}
                >
                  <option value={15}>۱۵ ترک</option>
                  <option value={30}>۳۰ ترک</option>
                  <option value={50}>۵۰ ترک</option>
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
                      {'Circuit: '}
                      <span style={{
                        color: breakerRows[s.key]?.state === 'closed' ? 'var(--accent)' : breakerRows[s.key] ? 'var(--warning)' : 'var(--muted)',
                        fontWeight: breakerRows[s.key]?.state === 'closed' ? undefined : 700,
                      }}>
                        {breakerRows[s.key]?.state === 'open'
                          ? `${tr('disabled')} (open)`
                          : breakerRows[s.key]?.state === 'half-open'
                            ? 'half-open'
                            : breakerRows[s.key]
                              ? breakerRows[s.key].state
                              : tr('dash')}
                        {(breakerRows[s.key]?.failures ?? 0) > 0
                          ? ` · ${num(breakerRows[s.key]?.failures ?? 0)} ${tr('colError')}`
                          : ''}
                      </span>
                    </div>
                  </div>
                  {canWrite('sources') && (
                    <>
                      <button style={btnGhost} onClick={() => void toggleSource(s.key, !s.enabled)}>
                        {s.enabled ? tr('disableSource') : tr('enableSource')}
                      </button>
                      {breakerRows[s.key] && (
                        <button
                          style={btnGhost}
                          disabled={busy === `breaker-${s.key}`}
                          onClick={() => void resetBreaker(s.key)}
                        >
                          {busy === `breaker-${s.key}` ? tr('loading') : 'Reset circuit'}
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
                    <td style={{ ...td, color: j.status === 'COMPLETED' ? 'var(--accent)' : j.status === 'FAILED' ? 'var(--danger-fg)' : 'inherit' }}>{j.status}</td>
                    <td style={td}>{num(j.itemsCount)}</td>
                    <td style={td}>{j.message ?? tr('dash')}</td>
                    <td style={td}>{dateTime(j.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </AdminSection>

          <AdminSection title={tr('rateLimitsTitle')}>
            <p style={{ ...muted, marginTop: 0 }}>{tr('rateLimitsCaption')}</p>
            <ResourceMessage status={health.status} error={health.error} retry={health.retry} />
            {health.status === 'loading' && health.data === null && <p style={muted}>{tr('loading')}</p>}
            {health.data !== null && (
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
                      <tr key={s.key} style={throttled ? { background: 'rgba(232,163,61,.08)' } : undefined}>
                        <td style={td}>{s.label}</td>
                        <td style={td}>
                          {lastRun ?? tr('dash')}
                          {s.lastStatus && (
                            <span style={{
                              marginInlineStart: 6,
                              fontSize: 11,
                              color: s.lastStatus === 'FAILED' ? 'var(--danger-fg)' : 'var(--accent)',
                            }}>
                              · {s.lastStatus}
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
                        ? `${num(healthData.unmeasured)} استریم ناموفق یا پروب‌نشده`
                        : 'همه استریم‌ها سالم و تاییدشده هستند'}
                    </div>
                  </div>
                  {canWrite('sources') && (
                    <button
                      style={btn}
                      disabled={busy === 'scan-health'}
                      onClick={() => void scanStreamHealth()}
                    >
                      {busy === 'scan-health' ? tr('loading') : tr('streamHealthScan')}
                    </button>
                  )}
                </div>

                <div
                  style={{
                    height: 8,
                    background: 'var(--border)',
                    borderRadius: 4,
                    overflow: 'hidden',
                  }}
                >
                  <div
                    style={{
                      height: '100%',
                      width: `${healthData.healthPercent}%`,
                      background: healthData.healthPercent > 80 ? 'var(--accent)' : 'var(--warning)',
                      borderRadius: 4,
                      transition: 'width 0.3s ease',
                    }}
                  />
                </div>
              </div>
            )}
          </AdminSection>

          <AdminSection title={tr('externalDiscoveryTitle')}>
            <form onSubmit={(e) => void searchExternal(e)} style={{ display: 'flex', gap: 8, marginBottom: 16 }}>
              <input
                style={input}
                type="text"
                placeholder={tr('externalSearchPlaceholder')}
                value={externalQuery}
                onChange={(e) => setExternalQuery(e.target.value)}
              />
              <select
                value={externalSource}
                onChange={(e) => setExternalSource(e.target.value as 'JIOSAAVN' | 'DEEZER' | 'YOUTUBE_MUSIC' | 'SPOTIFY')}
                style={{ padding: '8px 12px', borderRadius: 8, border: '1px solid var(--border)', background: 'var(--bg)' }}
              >
                <option value="YOUTUBE_MUSIC">YouTube Music</option>
                <option value="SPOTIFY">Spotify (Metadata + Full Audio)</option>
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
                        {item.artist} {item.bitrate ? `· ${item.bitrate}kbps` : ''} · {item.source}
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

          <AdminSection title="کنسول پیشرفته خزنده‌های هوشمند (پیش‌نمایش دیسکوگرافی، ژانر، یوتیوب موزیک، اسپاتیفای)">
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
                    { key: 'artist', label: 'هنرمند و دیسکوگرافی' },
                    { key: 'genre', label: 'خزش بر اساس ژانر' },
                    { key: 'channel', label: 'YouTube / YouTube Music' },
                    { key: 'spotify', label: 'Spotify (لینک یا جستجو)' },
                    { key: 'telegram', label: 'تلگرام (کانال و گروه)' },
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
                  <span style={muted}>منابع اسکن:</span>
                  {[
                    { key: 'youtube_music', label: 'YouTube Music' },
                    { key: 'spotify', label: 'Spotify' },
                    { key: 'audius', label: 'Audius' },
                    { key: 'jiosaavn', label: 'JioSaavn' },
                    { key: 'persian', label: 'سایت‌های ایرانی (تهران‌موزیک/میفا/نکس‌وان)' },
                    { key: 'telegram', label: 'تلگرام (کانال‌های موزیک)' },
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

              {/* Quick Genre Chips */}
              {crawlMode === 'genre' && (
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  {['Persian Pop', 'Hip-Hop', 'Electronic', 'Rock', 'Lo-Fi', 'Traditional', 'پاپ فارسی', 'سنتی', 'رپ'].map((g) => (
                    <button
                      key={g}
                      type="button"
                      style={btnGhost}
                      disabled={busy !== ''}
                      onClick={() => {
                        setCrawlQuery(g);
                        void runPreviewCrawler(undefined, g, 'genre');
                      }}
                    >
                      {g}
                    </button>
                  ))}
                </div>
              )}

              {/* Quick Telegram Channels & Groups */}
              {crawlMode === 'telegram' && (
                <div style={{ display: 'grid', gap: 8 }}>
                  <div style={{ fontSize: 12, color: 'var(--muted)' }}>
                    کانال‌ها و گروه‌های تلگرام آماده برای اسکن (برای اسکن هر مورد کلیک کنید یا لینک t.me/... را وارد کنید):
                  </div>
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
                        {tg.kind === 'group' ? '👥 ' : '📢 '}
                        {tg.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Main Scan & Preview Form */}
              <form onSubmit={(e) => void runPreviewCrawler(e)} style={{ display: 'flex', gap: 8 }}>
                <input
                  style={input}
                  type="text"
                  placeholder={
                    crawlMode === 'artist'
                      ? 'نام هنرمند (مثلاً: محسن یگانه یا Mohsen Yeganeh)...'
                      : crawlMode === 'genre'
                        ? 'نام ژانر یا سبک (مثلاً: Persian Pop, Lo-Fi, رپ)...'
                        : crawlMode === 'channel'
                          ? 'لینک کانال / پلی‌لیست YouTube Music یا نام برای جستجو...'
                          : crawlMode === 'telegram'
                            ? 'لینک کانال یا گروه تلگرام (مثلاً https://t.me/RadioJavan یا https://t.me/Onlymusiccannsaveuss)...'
                            : 'لینک open.spotify.com/... یا نام آهنگ / آلبوم / هنرمند...'
                  }
                  value={crawlQuery}
                  onChange={(e) => setCrawlQuery(e.target.value)}
                />
                <button style={btn} type="submit" disabled={busy !== '' || !crawlQuery.trim()}>
                  {busy === 'preview-crawl' ? 'در حال اسکن...' : 'اسکن و پیش‌نمایش'}
                </button>
              </form>

              {/* Preview Results (Albums + Tracks Checklist BEFORE Importing) */}
              {previewData && (
                <div style={{ display: 'grid', gap: 14, padding: 14, borderRadius: 12, border: '1px solid var(--border)', background: 'var(--bg)' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10, alignItems: 'center' }}>
                    <div style={{ fontWeight: 700, fontSize: 14 }}>
                      {previewData.summary.totalAlbums} آلبوم و {previewData.summary.totalTracks} قطعه یافت شد
                      {' · '}
                      <span style={{ color: 'var(--accent)' }}>{previewData.summary.newTracksCount} جدید</span>
                      {' · '}
                      <span style={muted}>{previewData.summary.alreadyInCatalog} موجود در آرشیو</span>
                    </div>
                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        style={btnGhost}
                        onClick={() => setSelectedIds(new Set(previewData.tracks.filter((t) => !t.alreadyExists).map((t) => t.id)))}
                      >
                        انتخاب همه جدیدها
                      </button>
                      <button type="button" style={btnGhost} onClick={() => setSelectedIds(new Set())}>
                        لغو انتخاب
                      </button>
                      {canWrite('sources') && (
                        <button
                          type="button"
                          style={btn}
                          disabled={busy !== '' || selectedIds.size === 0}
                          onClick={() => void importSelectedPreview()}
                        >
                          {busy === 'import-batch' ? 'در حال ایمپورت...' : `ایمپورت موارد انتخاب‌شده (${selectedIds.size})`}
                        </button>
                      )}
                    </div>
                  </div>

                  {previewData.albums.length > 0 && (
                    <div style={{ display: 'grid', gap: 8 }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                        <div style={{ fontWeight: 600, fontSize: 13 }}>آلبوم‌های یافت‌شده ({previewData.albums.length})</div>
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
                                setCrawlerNotice(`در حال درون‌ریزی آلبوم ${i + 1} از ${importable.length}: «${alb.title}»...`);
                                const out = await adminRequest<{ imported?: number }>('/discover/import-album', {
                                  method: 'POST',
                                  body: { id: alb.id, source: alb.source },
                                });
                                if (out.ok && out.data?.imported) totalImp += out.data.imported;
                              }
                              setBusy('');
                              setCrawlerNotice(`درون‌ریزی همه آلبوم‌ها تمام شد: ${totalImp} قطعه جدید اضافه شد.`);
                              res.retry();
                            }}
                          >
                            {busy === 'import-all-albums' ? 'در حال درون‌ریزی آلبوم‌ها...' : '💿 درون‌ریزی همه آلبوم‌ها'}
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
                                {alb.trackCount ? ` · ${alb.trackCount} قطعه` : ''}
                                {alb.year ? ` · ${alb.year}` : ''}
                                {` · ${alb.source}`}
                              </div>
                            </div>
                            {canWrite('sources') && alb.canImportDirect && (
                              <button
                                style={btnGhost}
                                disabled={busy !== ''}
                                onClick={() => void importAlbumOnline(alb.id, alb.source)}
                              >
                                ایمپورت کل آلبوم
                              </button>
                            )}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {previewData.tracks.length > 0 && (
                    <div style={{ display: 'grid', gap: 6, maxHeight: 420, overflowY: 'auto' }}>
                      <div style={{ fontWeight: 600, fontSize: 13 }}>قطعات یافت‌شده ({previewData.tracks.length})</div>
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
                                {trk.duration ? ` · ${Math.floor(trk.duration / 60)}:${String(trk.duration % 60).padStart(2, '0')}` : ''}
                                {` · ${trk.source}`}
                              </div>
                            </div>
                            <span style={{ fontSize: 11, fontWeight: 700, color: trk.alreadyExists ? 'var(--muted)' : 'var(--accent)' }}>
                              {trk.alreadyExists ? 'موجود در آرشیو' : 'جدید'}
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
                  style={input}
                  type="text"
                  placeholder="جستجوی آلبوم‌های کامل آنلاین..."
                  value={albumQuery}
                  onChange={(e) => setAlbumQuery(e.target.value)}
                />
                <button style={btnGhost} type="submit" disabled={busy !== '' || !albumQuery.trim()}>
                  جستجوی آلبوم
                </button>
              </form>

              {albumResults.length > 0 && (
                <ul style={{ listStyle: 'none', padding: 0, display: 'grid', gap: 8 }}>
                  {albumResults.map((alb) => (
                    <li key={`${alb.source}-${alb.id}`} style={row}>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ fontWeight: 600 }}>{alb.title}</div>
                        <div style={{ ...muted, fontSize: 13 }}>
                          {alb.artist} {alb.trackCount ? `· ${alb.trackCount} قطعه` : ''} · {alb.source}
                        </div>
                      </div>
                      {canWrite('sources') && (
                        <button
                          style={btnGhost}
                          disabled={busy !== ''}
                          onClick={() => void importAlbumOnline(alb.id, alb.source)}
                        >
                          ایمپورت کل آلبوم
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              )}

              <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                <button style={btnGhost} type="button" disabled={busy !== ''} onClick={() => void refreshSmartPlaylistsWeb()}>
                  ساخت / به‌روزرسانی پلی‌لیست‌های هوشمند
                </button>
                <button style={btnGhost} type="button" disabled={busy !== ''} onClick={() => void backfillLyricsWeb()}>
                  تکمیل خودکار متن همگام (LRCLIB)
                </button>
              </div>
            </div>
          </AdminSection>
        </>
      )}
    </AdminGate>
  );
}
