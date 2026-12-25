'use client';

/**
 * /admin/analytics — totals, the plays-per-day chart and the leaderboards.
 * Reads only `/admin/analytics`.
 */
import Link from 'next/link';
import { useLocale } from '../../i18n';
import { IconHeart, IconPlay } from '../../components/Icons';
import { useResource } from '../../use-resource';
import { ResourceMessage } from '../../resource-state';
import { useAdmin } from '../admin-context';
import { AdminGate, AdminLoading, AdminSection, EmptyState, bar, barCol, barLabel, chart, h3, statCard, statGrid, statValue } from '../admin-ui';
import type { Analytics } from '../types';

interface RetentionAnalytics {
  byHour: Array<{ hour: number; plays: number }>;
  engagementTop: Array<{ id: string; title: string; artistName: string; plays: number; likes: number; likeRatioPercent: number }>;
  topFollowedArtists: Array<{ id: string; name: string; slug: string; followers: number; tracks: number }>;
}

export default function AnalyticsPage() {
  const { t: tr, num, date } = useLocale();
  const { canRead } = useAdmin();
  const allowed = canRead('analytics');
  const res = useResource<Analytics>(allowed ? '/admin/analytics' : null);
  const retention = useResource<RetentionAnalytics>(allowed ? '/admin/analytics/retention' : null);
  const zero = useResource<{ queries: Array<{ query: string; count: number }> }>(allowed ? '/admin/search-queries' : null);
  const analytics = res.data;
  const retentionData = retention.data;
  const chartMax = analytics ? Math.max(...analytics.byDay.map((d) => d.plays), 1) : 1;
  const hourMax = retentionData ? Math.max(...retentionData.byHour.map((h) => h.plays), 1) : 1;

  return (
    <AdminGate allow={allowed}>
      <AdminLoading status={res.status} hasData={res.data !== null} />
      <ResourceMessage status={res.status} error={res.error} retry={res.retry} />
      {res.data !== null && analytics && (
        <AdminSection title={tr('analyticsTitle')}>
          {/* The ops board (/admin/metrics) is the drill-down of this screen, so it
              has one menu entry («آمار و متریک») and is reached from here. */}
          <p style={{ margin: '0 0 10px' }}>
            <Link href="/admin/metrics" style={{ color: 'var(--accent)', fontSize: 13, fontWeight: 700 }}>
              {tr('adminAnalyticsOpsLink')}
            </Link>
          </p>
          <div style={statGrid}>
            {([
              ['analyticsUsers', analytics.totals.users],
              ['analyticsTracks', analytics.totals.tracks],
              ['analyticsArtists', analytics.totals.artists],
              ['analyticsPlaylists', analytics.totals.playlists],
              ['analyticsRooms', analytics.totals.rooms],
              ['analyticsPlays', analytics.totals.plays],
              ['analyticsFollows', analytics.totals.follows],
            ] as const).map(([key, value]) => (
              <div key={key} style={statCard}>
                <div style={{ color: 'var(--muted)', fontSize: 12 }}>{tr(key)}</div>
                <div style={statValue}>{num(value)}</div>
              </div>
            ))}
          </div>
          <div style={{ display: 'flex', gap: 18, flexWrap: 'wrap', marginTop: 14, fontSize: 13 }}>
            <span>{tr('analyticsToday')}: <b>{num(analytics.windows.today)}</b></span>
            <span>{tr('analyticsLast7d')}: <b>{num(analytics.windows.last7d)}</b></span>
            <span>{tr('analyticsLast30d')}: <b>{num(analytics.windows.last30d)}</b></span>
            <span>{tr('analyticsActiveUsers')}: <b>{num(analytics.activeUsers7d)}</b></span>
          </div>

          <h3 style={h3}>{tr('analyticsByDay')}</h3>
          {analytics.byDay.every((d) => d.plays === 0) ? (
            <p style={{ color: 'var(--muted)', fontSize: 13 }}>{tr('analyticsNoData')}</p>
          ) : (
            <div style={chart} dir="ltr" role="img" aria-label={tr('analyticsByDay')}>
              {analytics.byDay.map((d) => (
                <div key={d.day} style={barCol} title={`${date(`${d.day}T00:00:00`)} · ${num(d.plays)}`}>
                  <div style={{ ...bar, height: `${Math.max((d.plays / chartMax) * 100, 2)}%` }} />
                  <span style={barLabel}>{date(`${d.day}T00:00:00`, { month: 'short', day: 'numeric' })}</span>
                </div>
              ))}
            </div>
          )}

          <div className="jm-cols-2">
            <div>
              <h3 style={h3}>{tr('analyticsTopTracks')}</h3>
              {analytics.topTracks.length === 0 ? <EmptyState title={tr('analyticsNoData')} /> : (
                <ol className="adm-rank-list">
                  {analytics.topTracks.map((t, i) => (
                    <li key={t.id} className="adm-rank-row">
                      <span className="adm-rank-index">{num(i + 1)}</span>
                      <span className="adm-rank-main">
                        <Link href={`/track/${t.id}`} className="adm-rank-title">{t.title}</Link>
                        <span className="adm-rank-sub">{t.artistName}</span>
                      </span>
                      <span className="adm-rank-meta"><IconPlay size={12} /> {num(t.plays)}</span>
                    </li>
                  ))}
                </ol>
              )}
            </div>
            <div>
              <h3 style={h3}>{tr('analyticsTopArtists')}</h3>
              {analytics.topArtists.length === 0 ? <EmptyState title={tr('analyticsNoData')} /> : (
                <ol className="adm-rank-list">
                  {analytics.topArtists.map((a, i) => (
                    <li key={a.name} className="adm-rank-row">
                      <span className="adm-rank-index">{num(i + 1)}</span>
                      <span className="adm-rank-main">
                        <span className="adm-rank-title">{a.name}</span>
                      </span>
                      <span className="adm-rank-meta"><IconPlay size={12} /> {num(a.plays)}</span>
                    </li>
                  ))}
                </ol>
              )}
            </div>
          </div>

          <h3 style={h3}>{tr('analyticsSources')}</h3>
          {analytics.sources.length === 0 ? <EmptyState title={tr('analyticsNoData')} /> : (
            <ul className="adm-rank-list">
              {analytics.sources.map((s) => (
                <li key={s.source} className="adm-rank-row">
                  <span className="adm-mono" dir="ltr" style={{ flex: 1, minWidth: 0, color: 'var(--fg)' }}>{s.source}</span>
                  <span className="adm-rank-meta">
                    {tr('analyticsTracks')}: {num(s.tracks)} · {tr('analyticsPlays')}: {num(s.plays)}
                  </span>
                </li>
              ))}
            </ul>
          )}
          </AdminSection>
        )}
        {retentionData && (
          <AdminSection title={tr('adminAnalyticsRetentionTitle')}>
            <h3 style={{ ...h3, marginTop: 0 }}>{tr('adminAnalyticsHourlyTitle')}</h3>
            <div style={chart} role="img" aria-label={tr('adminHourlyA11y')}>
              {retentionData.byHour.map((h) => (
                <div key={h.hour} style={barCol} title={tr('adminHourlyTooltip', { hour: num(h.hour), plays: num(h.plays) })}>
                  <div style={{ ...bar, height: `${Math.max((h.plays / hourMax) * 100, 2)}%` }} />
                  <span style={barLabel}>{num(h.hour)}</span>
                </div>
              ))}
            </div>

            <div className="jm-cols-2" style={{ marginTop: 18 }}>
              <div>
                <h3 style={h3}>{tr('adminLikeRatioTitle')}</h3>
                {retentionData.engagementTop.length === 0 ? <EmptyState title={tr('analyticsNoData')} /> : (
                  <ol className="adm-rank-list">
                    {retentionData.engagementTop.map((t, i) => (
                      <li key={t.id} className="adm-rank-row">
                        <span className="adm-rank-index">{num(i + 1)}</span>
                        <span className="adm-rank-main">
                          <Link href={`/track/${t.id}`} className="adm-rank-title">{t.title}</Link>
                          <span className="adm-rank-sub">{t.artistName} · {tr('adminPercent', { value: num(t.likeRatioPercent) })}</span>
                        </span>
                        <span className="adm-rank-meta">
                          {num(t.likes)} <IconHeart size={12} /> / {num(t.plays)} <IconPlay size={12} />
                        </span>
                      </li>
                    ))}
                  </ol>
                )}
              </div>
              <div>
                <h3 style={h3}>{tr('adminFollowedArtistsTitle')}</h3>
                {retentionData.topFollowedArtists.length === 0 ? <EmptyState title={tr('analyticsNoData')} /> : (
                  <ol className="adm-rank-list">
                    {retentionData.topFollowedArtists.map((a, i) => (
                      <li key={a.id} className="adm-rank-row">
                        <span className="adm-rank-index">{num(i + 1)}</span>
                        <span className="adm-rank-main">
                          <Link href={`/artist/${encodeURIComponent(a.slug)}`} className="adm-rank-title">{a.name}</Link>
                        </span>
                        <span className="adm-rank-meta">
                          {tr('adminFollowerLine', { followers: num(a.followers), tracks: num(a.tracks) })}
                        </span>
                      </li>
                    ))}
                  </ol>
                )}
              </div>
            </div>
          </AdminSection>
        )}
      {zero.data && (
        <AdminSection title={tr('zeroHitSearches')}>
          {zero.data.queries.length === 0
            ? <EmptyState title={tr('noZeroHits')} />
            : (
              <ul className="adm-rank-list">
                {zero.data.queries.map((q) => (
                  <li key={q.query} className="adm-rank-row">
                    <span className="adm-rank-main"><span className="adm-rank-title" style={{ fontWeight: 500 }}>{q.query}</span></span>
                    <span className="adm-rank-meta">{num(q.count)}×</span>
                  </li>
                ))}
              </ul>
            )}
        </AdminSection>
      )}
    </AdminGate>
  );
}
