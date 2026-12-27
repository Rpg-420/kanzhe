'use client';

/**
 * /admin/analytics — totals, the plays-per-day chart and the leaderboards.
 * Reads only `/admin/analytics`.
 */
import { useState } from 'react';
import Link from 'next/link';
import { useConfirm } from '../../components/confirm-dialog';
import { useLocale } from '../../i18n';
import { IconHeart, IconPlay } from '../../components/Icons';
import { useResource } from '../../use-resource';
import { ResourceMessage } from '../../resource-state';
import { useAdmin } from '../admin-context';
import { adminRequest } from '../admin-fetch';
import { AdminGate, AdminLoading, AdminSection, EmptyState, btn, btnGhost, bar, barCol, barLabel, chart, h3, input, muted, statCard, statGrid, statValue } from '../admin-ui';
import type { Analytics } from '../types';
import { RangeReport } from './RangeReport';

interface MonthlyRecap {
  key: string;
  year: number;
  month: number;
  totalPlays: number;
  distinctTracks: number;
  distinctArtists: number;
  listeningSeconds: number;
  topTracks: Array<{ trackId: string; title: string; artistName: string; plays: number }>;
  topArtists: Array<{ artistName: string; plays: number; tracks: number }>;
}

interface RecapResponse {
  recap: MonthlyRecap | null;
  message: string | null;
  empty?: boolean;
}

function currentTehranMonth(): string {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tehran', year: 'numeric', month: '2-digit' })
      .format(new Date())
      .slice(0, 7);
  } catch {
    return new Date().toISOString().slice(0, 7);
  }
}

interface RetentionAnalytics {
  byHour: Array<{ hour: number; plays: number }>;
  engagementTop: Array<{ id: string; title: string; artistName: string; plays: number; likes: number; likeRatioPercent: number }>;
  topFollowedArtists: Array<{ id: string; name: string; slug: string; followers: number; tracks: number }>;
}

export default function AnalyticsPage() {
  const { t: tr, num, date } = useLocale();
  const { canRead, canWrite, setMsg } = useAdmin();
  const { confirm, dialog } = useConfirm();
  const allowed = canRead('analytics');
  const canClearSearches = canWrite('analytics');
  const [clearing, setClearing] = useState(false);
  const res = useResource<Analytics>(allowed ? '/admin/analytics' : null);
  const retention = useResource<RetentionAnalytics>(allowed ? '/admin/analytics/retention' : null);
  const zero = useResource<{ queries: Array<{ query: string; count: number }>; truncated?: boolean }>(allowed ? '/admin/search-queries' : null);
  const analytics = res.data;
  const retentionData = retention.data;
  const chartMax = analytics ? Math.max(...analytics.byDay.map((d) => d.plays), 1) : 1;
  const newUsersChartMax = analytics
    ? Math.max(...(analytics.newUsersByDay ?? []).map((d) => d.count), 1)
    : 1;
  const hourMax = retentionData ? Math.max(...retentionData.byHour.map((h) => h.plays), 1) : 1;

  const [monthInput, setMonthInput] = useState(currentTehranMonth);
  const [recapMonth, setRecapMonth] = useState(currentTehranMonth);
  const [monthError, setMonthError] = useState('');
  const [copyMsg, setCopyMsg] = useState('');
  const recap = useResource<RecapResponse>(allowed && recapMonth ? `/admin/telegram/recap?month=${recapMonth}` : null);
  const recapData = recap.data;

  function loadRecap() {
    const value = monthInput.trim();
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(value)) {
      setMonthError(tr('recapMonthInvalid'));
      return;
    }
    setMonthError('');
    setCopyMsg('');
    if (value === recapMonth) recap.retry();
    else setRecapMonth(value);
  }

  async function clearZeroHits() {
    if (!(await confirm(tr('adminSearchClearConfirm')))) return;
    setClearing(true);
    setMsg('');
    const out = await adminRequest<{ removed?: number }>('/admin/search-queries', { method: 'DELETE' });
    setClearing(false);
    setMsg(
      out.ok ? tr('adminSearchCleared', { n: num(out.data?.removed ?? 0) }) : (out.error ?? tr('error')),
      out.ok ? 'ok' : 'error',
    );
    if (out.ok) zero.retry();
  }

  async function copyRecapMessage() {
    if (!recapData?.message) return;
    try {
      await navigator.clipboard.writeText(recapData.message);
      setCopyMsg(tr('recapCopied'));
    } catch {
      setCopyMsg(tr('recapCopyFailed'));
    }
  }

  return (
    <AdminGate allow={allowed}>
      {dialog}
      <AdminLoading status={res.status} hasData={res.data !== null} />
      <ResourceMessage status={res.status} error={res.error} retry={res.retry} />
      {allowed && <RangeReport />}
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

          {analytics.growth && (
            <div style={{ ...statGrid, marginTop: 14 }}>
              {([
                ['adminGrowthPlays7d', analytics.growth.plays],
                ['adminGrowthNewUsers7d', analytics.growth.newUsers],
              ] as const).map(([key, g]) => (
                <div key={key} style={statCard}>
                  <div style={{ color: 'var(--muted)', fontSize: 12 }}>{tr(key)}</div>
                  <div style={statValue}>{num(g.current)}</div>
                  <div
                    style={{
                      fontSize: 12.5,
                      fontWeight: 700,
                      color: g.delta > 0 ? 'var(--accent-text)' : g.delta < 0 ? 'var(--danger-fg)' : 'var(--muted)',
                    }}
                  >
                    {g.percent === null
                      ? tr('adminGrowthNoBaseline')
                      : g.delta === 0
                        ? tr('adminGrowthFlat')
                        : g.delta > 0
                          ? tr('adminGrowthUp', { percent: num(Math.abs(g.percent)) })
                          : tr('adminGrowthDown', { percent: num(Math.abs(g.percent)) })}
                  </div>
                  <div style={muted}>{tr('adminGrowthVsPrevious', { n: num(g.previous) })}</div>
                </div>
              ))}
            </div>
          )}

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

          {analytics.newUsersByDay && analytics.newUsersByDay.length > 0 && (
            <>
              <h3 style={h3}>{tr('adminGrowthNewUsersChart')}</h3>
              {analytics.newUsersByDay.every((d) => d.count === 0) ? (
                <p style={{ color: 'var(--muted)', fontSize: 13 }}>{tr('analyticsNoData')}</p>
              ) : (
                <div style={chart} dir="ltr" role="img" aria-label={tr('adminGrowthNewUsersChart')}>
                  {analytics.newUsersByDay.map((d) => (
                    <div key={d.day} style={barCol} title={`${date(`${d.day}T00:00:00`)} ${num(d.count)}`}>
                      <div style={{ ...bar, height: `${Math.max((d.count / newUsersChartMax) * 100, 2)}%` }} />
                      <span style={barLabel}>{date(`${d.day}T00:00:00`, { month: 'short', day: 'numeric' })}</span>
                    </div>
                  ))}
                </div>
              )}
            </>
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
                        <Link href={`/admin/tracks?q=${encodeURIComponent(t.title)}`} className="adm-rank-title">{t.title}</Link>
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
        {allowed && (
          <AdminSection title={tr('adminAnalyticsRetentionTitle')}>
            <AdminLoading status={retention.status} hasData={retention.data !== null} />
            <ResourceMessage status={retention.status} error={retention.error} retry={retention.retry} />
            {retentionData && (<>
            <h3 style={{ ...h3, marginTop: 0 }}>{tr('adminAnalyticsHourlyTitle')}</h3>
            <div style={chart} dir="ltr" role="img" aria-label={tr('adminHourlyA11y')}>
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
                          <Link href={`/admin/tracks?q=${encodeURIComponent(t.title)}`} className="adm-rank-title">{t.title}</Link>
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
            </>)}
          </AdminSection>
        )}
      {allowed && (
        <AdminSection
          title={tr('zeroHitSearches')}
          actions={canClearSearches ? (
            <button
              type="button"
              style={btnGhost}
              disabled={clearing || zero.data === null}
              onClick={() => void clearZeroHits()}
            >
              {clearing ? '…' : tr('adminSearchClearAction')}
            </button>
          ) : undefined}
        >
          <AdminLoading status={zero.status} hasData={zero.data !== null} />
          <ResourceMessage status={zero.status} error={zero.error} retry={zero.retry} />
          {zero.data?.truncated && (
            <p role="status" style={{ margin: '0 0 8px', fontSize: 12.5, color: 'var(--warning)' }}>{tr('adminSearchTruncated')}</p>
          )}
          {zero.data && (
            zero.data.queries.length === 0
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
              )
          )}
        </AdminSection>
      )}
      {allowed && (
        <AdminSection title={tr('recapTitle')}>
          <p style={{ ...muted, marginTop: 0 }}>{tr('recapDesc')}</p>
          <form
            className="adm-form-row"
            onSubmit={(e) => {
              e.preventDefault();
              loadRecap();
            }}
          >
            <label htmlFor="recap-month" style={{ ...muted, alignSelf: 'center' }}>{tr('recapMonth')}</label>
            <input
              id="recap-month"
              value={monthInput}
              onChange={(e) => setMonthInput(e.target.value)}
              placeholder="YYYY-MM"
              dir="ltr"
              inputMode="numeric"
              maxLength={7}
              style={{ ...input, flex: '0 1 150px' }}
            />
            <button type="submit" style={btn}>{tr('recapLoad')}</button>
          </form>
          {monthError && <p role="alert" style={{ color: 'var(--danger-fg)', fontSize: 13 }}>{monthError}</p>}
          <ResourceMessage status={recap.status} error={recap.error} retry={recap.retry} />
          {recapData && (
            recapData.empty || !recapData.recap ? (
              <EmptyState title={tr('recapEmpty')} />
            ) : (
              <>
                <div style={statGrid}>
                  {([
                    [tr('recapTotalPlays'), num(recapData.recap.totalPlays)],
                    [tr('recapDistinctTracks'), num(recapData.recap.distinctTracks)],
                    [tr('recapDistinctArtists'), num(recapData.recap.distinctArtists)],
                    [tr('recapListeningTime'), tr('recapListeningFormat', {
                      h: num(Math.floor(recapData.recap.listeningSeconds / 3600)),
                      m: num(Math.floor((recapData.recap.listeningSeconds % 3600) / 60)),
                    })],
                  ] as const).map(([label, value]) => (
                    <div key={label} style={statCard}>
                      <div style={{ color: 'var(--muted)', fontSize: 12 }}>{label}</div>
                      <div style={statValue}>{value}</div>
                    </div>
                  ))}
                </div>
                <div className="jm-cols-2" style={{ marginTop: 12 }}>
                  <div>
                    <h3 style={h3}>{tr('recapTopTracks')}</h3>
                    {recapData.recap.topTracks.length === 0 ? <EmptyState title={tr('analyticsNoData')} /> : (
                      <ol className="adm-rank-list">
                        {recapData.recap.topTracks.map((t, i) => (
                          <li key={t.trackId} className="adm-rank-row">
                            <span className="adm-rank-index">{num(i + 1)}</span>
                            <span className="adm-rank-main">
                              <Link href={`/admin/tracks?q=${encodeURIComponent(t.title)}`} className="adm-rank-title">{t.title}</Link>
                              <span className="adm-rank-sub">{t.artistName}</span>
                            </span>
                            <span className="adm-rank-meta"><IconPlay size={12} /> {num(t.plays)}</span>
                          </li>
                        ))}
                      </ol>
                    )}
                  </div>
                  <div>
                    <h3 style={h3}>{tr('recapTopArtists')}</h3>
                    {recapData.recap.topArtists.length === 0 ? <EmptyState title={tr('analyticsNoData')} /> : (
                      <ol className="adm-rank-list">
                        {recapData.recap.topArtists.map((a, i) => (
                          <li key={a.artistName} className="adm-rank-row">
                            <span className="adm-rank-index">{num(i + 1)}</span>
                            <span className="adm-rank-main">
                              <span className="adm-rank-title">{a.artistName}</span>
                              <span className="adm-rank-sub">{tr('analyticsTracks')}: {num(a.tracks)}</span>
                            </span>
                            <span className="adm-rank-meta"><IconPlay size={12} /> {num(a.plays)}</span>
                          </li>
                        ))}
                      </ol>
                    )}
                  </div>
                </div>
                {recapData.message && (
                  <div style={{ marginTop: 12, display: 'grid', gap: 8 }}>
                    <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                      <h3 style={{ ...h3, margin: 0 }}>{tr('recapMessage')}</h3>
                      <button
                        type="button"
                        style={{ ...btn, padding: '6px 12px' }}
                        onClick={() => void copyRecapMessage()}
                      >
                        {tr('recapCopy')}
                      </button>
                      {copyMsg && (
                        <span role="status" style={{ color: copyMsg === tr('recapCopied') ? 'var(--accent-text)' : 'var(--danger-fg)', fontSize: 12.5 }}>
                          {copyMsg}
                        </span>
                      )}
                    </div>
                    <pre dir="rtl" style={recapPre}>{recapData.message}</pre>
                  </div>
                )}
              </>
            )
          )}
        </AdminSection>
      )}
    </AdminGate>
  );
}

const recapPre: React.CSSProperties = {
  margin: 0,
  padding: 12,
  borderRadius: 10,
  border: '1px solid var(--border)',
  background: 'var(--bg)',
  color: 'var(--fg)',
  fontSize: 13,
  lineHeight: 1.9,
  whiteSpace: 'pre-wrap',
  wordBreak: 'break-word',
  fontFamily: 'inherit',
};
