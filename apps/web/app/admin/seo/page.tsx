'use client';

/**
 * /admin/seo - read-only preview of what crawlers actually receive.
 *
 * Fetches the same-origin /robots.txt and /sitemap.xml (public endpoints, no
 * admin token involved) and renders the exact body plus counts, so a broken
 * sitemap or a stray Disallow is visible before a search engine sees it.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useLocale } from '../../i18n';
import { useAdmin } from '../admin-context';
import {
  AdminGate, AdminSection, EmptyState, muted, srOnly, statCard, statGrid, statValue,
  table, td, th,
} from '../admin-ui';

interface GrabResult {
  ok: boolean;
  status: number;
  text: string;
  bytes: number;
}

interface SeoSummary {
  tracks: number;
  artists: number;
  playlists: number;
  staticPages: number;
  chunks: { tracks: number; artists: number; playlists: number };
}

async function grabJson<T>(path: string): Promise<T | null> {
  try {
    const res = await fetch(path, { cache: 'no-store' });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

async function grab(path: string): Promise<GrabResult> {
  try {
    const res = await fetch(path, { cache: 'no-store' });
    const text = await res.text();
    const bytes = new TextEncoder().encode(text).length;
    return { ok: res.ok, status: res.status, text, bytes };
  } catch {
    return { ok: false, status: 0, text: '', bytes: 0 };
  }
}

type RuleKind = 'agent' | 'allow' | 'disallow' | 'sitemap' | 'other';

interface RobotRule {
  kind: RuleKind;
  value: string;
}

function parseRobots(text: string): RobotRule[] {
  const out: RobotRule[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const idx = line.indexOf(':');
    if (idx < 0) { out.push({ kind: 'other', value: line }); continue; }
    const key = line.slice(0, idx).trim().toLowerCase();
    const value = line.slice(idx + 1).trim();
    if (key === 'user-agent') out.push({ kind: 'agent', value });
    else if (key === 'allow') out.push({ kind: 'allow', value });
    else if (key === 'disallow') out.push({ kind: 'disallow', value });
    else if (key === 'sitemap') out.push({ kind: 'sitemap', value });
    else out.push({ kind: 'other', value: key + ': ' + value });
  }
  return out;
}

type UrlGroup = 'track' | 'artist' | 'album' | 'playlist' | 'other';

function groupFor(url: string): UrlGroup {
  try {
    const path = new URL(url).pathname;
    if (path.startsWith('/track/')) return 'track';
    if (path.startsWith('/artist/')) return 'artist';
    if (path.startsWith('/album')) return 'album';
    if (path.startsWith('/playlist/')) return 'playlist';
    return 'other';
  } catch {
    return 'other';
  }
}

const PREVIEW_CHARS = 6000;
const PREVIEW_URLS = 60;

export default function SeoPage() {
  const { t: tr, num, dateTime } = useLocale();
  const { canRead } = useAdmin();
  const allowed = canRead('config');

  const [robots, setRobots] = useState<GrabResult | null>(null);
  const [sitemap, setSitemap] = useState<GrabResult | null>(null);
  const [summary, setSummary] = useState<SeoSummary | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadedAt, setLoadedAt] = useState<string | null>(null);
  const [showFullRobots, setShowFullRobots] = useState(false);
  const [showFullSitemap, setShowFullSitemap] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    const [r, s, sm] = await Promise.all([
      grab('/robots.txt'),
      grab('/sitemap.xml'),
      grabJson<{ summary?: SeoSummary }>('/api/v1/sitemap-data?kind=summary'),
    ]);
    setRobots(r);
    setSitemap(s);
    setSummary(sm?.summary ?? null);
    setLoadedAt(new Date().toISOString());
    setLoading(false);
  }, []);

  useEffect(() => {
    if (!allowed) return;
    void load();
  }, [allowed, load]);

  const rules = useMemo(() => (robots ? parseRobots(robots.text) : []), [robots]);
  const locs = useMemo(() => {
    if (!sitemap) return [];
    return Array.from(sitemap.text.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g), (m) => m[1]);
  }, [sitemap]);
  const isIndex = sitemap?.text.includes('<sitemapindex') ?? false;
  const groups = useMemo(() => {
    const counts: Record<UrlGroup, number> = { track: 0, artist: 0, album: 0, playlist: 0, other: 0 };
    if (isIndex && summary) {
      counts.track = summary.tracks;
      counts.artist = summary.artists;
      counts.playlist = summary.playlists;
      counts.other = summary.staticPages;
      return counts;
    }
    for (const loc of locs) counts[groupFor(loc)] += 1;
    return counts;
  }, [locs, isIndex, summary]);
  const totalUrls = isIndex && summary
    ? summary.tracks + summary.artists + summary.playlists + summary.staticPages
    : locs.length;

  const ruleCounts = useMemo(() => {
    let allow = 0;
    let disallow = 0;
    let agents = 0;
    let sitemaps = 0;
    for (const r of rules) {
      if (r.kind === 'allow') allow += 1;
      else if (r.kind === 'disallow') disallow += 1;
      else if (r.kind === 'agent') agents += 1;
      else if (r.kind === 'sitemap') sitemaps += 1;
    }
    return { allow, disallow, agents, sitemaps };
  }, [rules]);

  const statusLabel = (g: GrabResult | null): string => {
    if (!g) return tr('dash');
    if (g.status === 0) return tr('adminSeoLoadFailed');
    return String(g.status);
  };

  const groupRows: Array<{ key: UrlGroup; label: string }> = [
    { key: 'track', label: tr('adminSeoGroupTrack') },
    { key: 'artist', label: tr('adminSeoGroupArtist') },
    { key: 'album', label: tr('adminSeoGroupAlbum') },
    { key: 'playlist', label: tr('adminSeoGroupPlaylist') },
    { key: 'other', label: tr('adminSeoGroupOther') },
  ];

  const robotsText = robots?.text ?? '';
  const robotsPreview = showFullRobots || robotsText.length <= PREVIEW_CHARS
    ? robotsText
    : robotsText.slice(0, PREVIEW_CHARS) + '\n…';
  const sitemapPreview = useMemo(() => {
    if (!sitemap) return '';
    if (isIndex) return sitemap.text;
    if (showFullSitemap || locs.length <= PREVIEW_URLS) return sitemap.text.slice(0, PREVIEW_CHARS);
    const shown = locs.slice(0, PREVIEW_URLS).map((u) => '  <url><loc>' + u + '</loc></url>').join('\n');
    return '<?xml version="1.0" encoding="UTF-8"?>\n<urlset>\n' + shown + '\n  <!-- +' + (locs.length - PREVIEW_URLS) + ' -->\n</urlset>';
  }, [sitemap, locs, showFullSitemap, isIndex]);

  return (
    <AdminGate allow={allowed}>
      <div style={{ display: 'grid', gap: 16 }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', justifyContent: 'space-between' }}>
          <span style={muted}>
            {loadedAt ? tr('adminSeoFetchedAt', { time: dateTime(loadedAt) }) : tr('loading')}
          </span>
          <button
            type="button"
            className="adm-btn"
            data-size="sm"
            data-variant="ghost"
            disabled={loading}
            onClick={() => void load()}
            style={{ minHeight: 44 }}
          >
            {loading ? tr('loading') : tr('adminSeoRefresh')}
          </button>
        </div>

        {loading && !robots && !sitemap && (
          <div style={{ display: 'grid', gap: 14 }}>
            <div className="adm-skeleton" style={{ height: 92, borderRadius: 16 }} />
            <div className="adm-skeleton" style={{ height: 240, borderRadius: 16 }} />
          </div>
        )}

        {robots && sitemap && (
          <>
            <div style={statGrid}>
              <div style={statCard}>
                <div style={{ ...muted, fontWeight: 600 }}>{tr('adminSeoStatUrls')}</div>
                <div style={statValue}>{num(totalUrls)}</div>
              </div>
              <div style={statCard}>
                <div style={{ ...muted, fontWeight: 600 }}>{tr('adminSeoStatTracks')}</div>
                <div style={statValue}>{num(groups.track)}</div>
              </div>
              <div style={statCard}>
                <div style={{ ...muted, fontWeight: 600 }}>{tr('adminSeoStatArtists')}</div>
                <div style={statValue}>{num(groups.artist)}</div>
              </div>
              <div style={statCard}>
                <div style={{ ...muted, fontWeight: 600 }}>{tr('adminSeoStatRules')}</div>
                <div style={statValue}>{num(ruleCounts.allow + ruleCounts.disallow)}</div>
              </div>
            </div>

            <AdminSection title={tr('adminSeoBreakdown')}>
              <div className="adm-table-wrap">
                <table style={table}>
                  <caption style={srOnly}>{tr('adminSeoBreakdown')}</caption>
                  <thead>
                    <tr>
                      <th scope="col" style={th}>{tr('adminSeoGroup')}</th>
                      <th scope="col" style={th}>{tr('adminSeoStatUrls')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {groupRows.map((g) => (
                      <tr key={g.key}>
                        <td style={td}>{g.label}</td>
                        <td style={{ ...td, fontVariantNumeric: 'tabular-nums' }}>{num(groups[g.key])}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {locs.length === 0 && (
                <p style={{ ...muted, marginBottom: 0 }}>{tr('adminSeoEmptySitemap')}</p>
              )}
            </AdminSection>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: 16 }}>
              <AdminSection
                title={tr('adminSeoRobots')}
                actions={(
                  <a href="/robots.txt" target="_blank" rel="noreferrer" className="adm-btn" data-size="sm" data-variant="ghost">
                    {tr('adminSeoOpen')}
                  </a>
                )}
              >
                <p style={{ ...muted, marginTop: 0 }}>
                  {statusLabel(robots)} · {num(robots.bytes)} {tr('adminSeoBytes')} · {tr('adminSeoAllow')}: {num(ruleCounts.allow)} · {tr('adminSeoDisallow')}: {num(ruleCounts.disallow)}
                </p>
                {!robots.ok && robots.text === '' && (
                  <EmptyState title={tr('adminSeoLoadFailed')} />
                )}
                {robots.text !== '' && (
                  <>
                    <pre
                      dir="ltr"
                      style={{
                        margin: 0,
                        padding: 12,
                        borderRadius: 12,
                        border: '1px solid var(--border)',
                        background: 'color-mix(in srgb, var(--bg) 82%, var(--card))',
                        color: 'var(--fg)',
                        fontSize: 12.5,
                        lineHeight: 1.7,
                        overflowX: 'auto',
                        textAlign: 'left',
                        whiteSpace: 'pre',
                        maxHeight: showFullRobots ? 640 : 260,
                      }}
                    >
                      {robotsPreview}
                    </pre>
                    {robots.text.length > PREVIEW_CHARS && (
                      <button
                        type="button"
                        className="adm-btn"
                        data-size="sm"
                        data-variant="ghost"
                        style={{ marginTop: 8 }}
                        onClick={() => setShowFullRobots(!showFullRobots)}
                      >
                        {showFullRobots ? tr('adminSeoShowLess') : tr('adminSeoShowMore')}
                      </button>
                    )}
                  </>
                )}
              </AdminSection>

              <AdminSection
                title={tr('adminSeoSitemap')}
                actions={(
                  <a href="/sitemap.xml" target="_blank" rel="noreferrer" className="adm-btn" data-size="sm" data-variant="ghost">
                    {tr('adminSeoOpen')}
                  </a>
                )}
              >
                <p style={{ ...muted, marginTop: 0 }}>
                  {statusLabel(sitemap)} · {num(sitemap.bytes)} {tr('adminSeoBytes')} · {num(totalUrls)} {tr('adminSeoUrls')}{isIndex ? ' · ' + num(locs.length) + ' ' + tr('adminSeoSitemap') : ''}
                </p>
                {!sitemap.ok && sitemap.text === '' && (
                  <EmptyState title={tr('adminSeoLoadFailed')} />
                )}
                {sitemap.text !== '' && (
                  <>
                    <pre
                      dir="ltr"
                      style={{
                        margin: 0,
                        padding: 12,
                        borderRadius: 12,
                        border: '1px solid var(--border)',
                        background: 'color-mix(in srgb, var(--bg) 82%, var(--card))',
                        color: 'var(--fg)',
                        fontSize: 12.5,
                        lineHeight: 1.7,
                        overflowX: 'auto',
                        textAlign: 'left',
                        whiteSpace: 'pre',
                        maxHeight: showFullSitemap ? 640 : 260,
                      }}
                    >
                      {sitemapPreview}
                    </pre>
                    {!isIndex && locs.length > PREVIEW_URLS && (
                      <button
                        type="button"
                        className="adm-btn"
                        data-size="sm"
                        data-variant="ghost"
                        style={{ marginTop: 8 }}
                        onClick={() => setShowFullSitemap(!showFullSitemap)}
                      >
                        {showFullSitemap ? tr('adminSeoShowLess') : tr('adminSeoShowMore')}
                      </button>
                    )}
                    {!isIndex && locs.length > PREVIEW_URLS && (
                      <p style={{ ...muted, marginBottom: 0, marginTop: 8 }}>
                        {tr('adminSeoTruncated', { n: num(Math.min(locs.length, PREVIEW_URLS)) })}
                      </p>
                    )}
                  </>
                )}
              </AdminSection>
            </div>
          </>
        )}
      </div>
    </AdminGate>
  );
}
