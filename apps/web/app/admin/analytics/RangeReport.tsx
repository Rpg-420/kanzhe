'use client';

/**
 * Range report on /admin/analytics: pick a Jalali calendar window (7/30/90 days
 * or custom), compare it with the preceding window of the same length, rank the
 * tracks/artists/sources inside it and download the same report as CSV.
 */
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { toGregorian, toJalali } from '@kanzhe/core';
import { useLocale } from '../../i18n';
import { useResource } from '../../use-resource';
import { ResourceMessage } from '../../resource-state';
import { adminDownload } from '../admin-fetch';
import {
  AdminLoading, AdminSection, EmptyState, btn, bar, barCol, barLabel, chart, h3, input, muted,
  statCard, statGrid, statValue,
} from '../admin-ui';
import { IconPlay } from '../../components/Icons';

interface Growth {
  current: number;
  previous: number;
  delta: number;
  percent: number | null;
}

interface RangeData {
  from: string;
  to: string;
  days: number;
  previous: { from: string; to: string };
  totals: { plays: number; listeners: number; newUsers: number };
  previousTotals: { plays: number; listeners: number; newUsers: number };
  growth: { plays: Growth; listeners: Growth; newUsers: Growth };
  topTracks: Array<{ id: string; title: string; artistName: string; plays: number }>;
  topArtists: Array<{ name: string; plays: number; tracks: number }>;
  sources: Array<{ source: string; plays: number; tracks: number }>;
  byDay: Array<{ day: string; plays: number }>;
}

const DAY_MS = 24 * 3600 * 1000;
const pad = (n: number) => String(n).padStart(2, '0');
const isoOfUtc = (ms: number) => {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
};
/** Jalali input → ISO calendar day, using the same validation as the API. */
function parseJalali(value: string): string | null {
  const latin = value
    .replace(/[۰-۹]/g, (ch) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(ch)))
    .replace(/[٠-٩]/g, (ch) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(ch)))
    .trim();
  const match = /^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/.exec(latin);
  if (!match) return null;
  try {
    const g = toGregorian(Number(match[1]), Number(match[2]), Number(match[3]));
    return `${g.getFullYear()}-${pad(g.getMonth() + 1)}-${pad(g.getDate())}`;
  } catch {
    return null;
  }
}
/** ISO calendar day → «۱۴۰۵/۰۹/۰۶» for the inputs. */
function toJalaliInput(iso: string): string {
  const utc = Date.parse(`${iso}T12:00:00Z`);
  if (!Number.isFinite(utc)) return '';
  const j = toJalali(new Date(utc));
  return `${j.jy}/${pad(j.jm)}/${pad(j.jd)}`;
}
function presetRange(days: number): { fromIso: string; toIso: string } {
  const now = new Date();
  const j = toJalali(now);
  const g = toGregorian(j.jy, j.jm, j.jd);
  const todayUtc = Date.UTC(g.getFullYear(), g.getMonth(), g.getDate());
  return { fromIso: isoOfUtc(todayUtc - (days - 1) * DAY_MS), toIso: isoOfUtc(todayUtc) };
}
/** Midday UTC keeps the Tehran calendar day stable on every host timezone. */
const dayInstant = (iso: string) => new Date(`${iso}T12:00:00Z`);

export function RangeReport() {
  const { t: tr, num, date } = useLocale();
  const [preset, setPreset] = useState(30);
  const initial = useMemo(() => presetRange(30), []);
  const [fromInput, setFromInput] = useState(() => toJalaliInput(initial.fromIso));
  const [toInput, setToInput] = useState(() => toJalaliInput(initial.toIso));
  const [applied, setApplied] = useState({ from: initial.fromIso, to: initial.toIso });
  const [formError, setFormError] = useState('');
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState('');

  const res = useResource<RangeData>(`/admin/analytics/range?from=${applied.from}&to=${applied.to}`);
  const data = res.data;

  function choosePreset(days: number) {
    const range = presetRange(days);
    setPreset(days);
    setFromInput(toJalaliInput(range.fromIso));
    setToInput(toJalaliInput(range.toIso));
    setFormError('');
    setApplied({ from: range.fromIso, to: range.toIso });
  }

  function applyCustom() {
    const fromIso = parseJalali(fromInput);
    const toIso = parseJalali(toInput);
    if (!fromIso || !toIso) {
      setFormError(tr('adminRangeInvalid'));
      return;
    }
    if (fromIso > toIso) {
      setFormError(tr('adminRangeOrder'));
      return;
    }
    const span = Math.round((Date.parse(`${toIso}T00:00:00Z`) - Date.parse(`${fromIso}T00:00:00Z`)) / DAY_MS) + 1;
    if (span > 366) {
      setFormError(tr('adminRangeTooLong'));
      return;
    }
    setFormError('');
    setPreset(0);
    setApplied({ from: fromIso, to: toIso });
  }

  async function exportCsv() {
    setExporting(true);
    setExportError('');
    const ok = await adminDownload(
      `/admin/analytics/export?from=${applied.from}&to=${applied.to}`,
      `analytics-${applied.from}-${applied.to}.csv`,
    );
    setExporting(false);
    if (!ok) setExportError(tr('adminRangeExportFailed'));
  }

  const chartMax = data ? Math.max(...data.byDay.map((d) => d.plays), 1) : 1;
  const labelEvery = data ? Math.max(1, Math.ceil(data.byDay.length / 10)) : 1;

  const growthLine = (g: Growth) => {
    if (g.percent === null) return tr('adminGrowthNoBaseline');
    if (g.delta === 0) return tr('adminGrowthFlat');
    return g.delta > 0
      ? tr('adminGrowthUp', { percent: num(Math.abs(g.percent)) })
      : tr('adminGrowthDown', { percent: num(Math.abs(g.percent)) });
  };

  return (
    <AdminSection
      title={tr('adminRangeTitle')}
      actions={
        <button type="button" className="adm-btn" data-size="sm" data-variant="ghost" disabled={exporting} onClick={() => void exportCsv()}>
          {exporting ? '…' : tr('adminRangeExport')}
        </button>
      }
    >
      <p style={{ ...muted, marginTop: 0 }}>{tr('adminRangeDesc')}</p>
      <div className="adm-toolbar" role="group" aria-label={tr('adminRangeTitle')}>
        {([
          [7, 'adminRange7d'],
          [30, 'adminRange30d'],
          [90, 'adminRange90d'],
        ] as const).map(([days, key]) => (
          <button
            key={days}
            type="button"
            className="adm-btn"
            data-size="sm"
            data-variant={preset === days ? 'primary' : 'ghost'}
            aria-pressed={preset === days}
            onClick={() => choosePreset(days)}
          >{tr(key)}</button>
        ))}
      </div>
      <form
        className="adm-form-row"
        onSubmit={(e) => {
          e.preventDefault();
          applyCustom();
        }}
      >
        <label htmlFor="range-from" style={{ ...muted, alignSelf: 'center' }}>{tr('adminRangeFrom')}</label>
        <input
          id="range-from"
          value={fromInput}
          onChange={(e) => setFromInput(e.target.value)}
          placeholder="۱۴۰۵/۱۰/۰۱"
          dir="ltr"
          inputMode="numeric"
          maxLength={10}
          style={{ ...input, flex: '0 1 140px' }}
        />
        <label htmlFor="range-to" style={{ ...muted, alignSelf: 'center' }}>{tr('adminRangeTo')}</label>
        <input
          id="range-to"
          value={toInput}
          onChange={(e) => setToInput(e.target.value)}
          placeholder="۱۴۰۵/۱۰/۰۷"
          dir="ltr"
          inputMode="numeric"
          maxLength={10}
          style={{ ...input, flex: '0 1 140px' }}
        />
        <button type="submit" style={btn}>{tr('adminRangeApply')}</button>
      </form>
      {formError && <p role="alert" style={{ color: 'var(--danger-fg)', fontSize: 13 }}>{formError}</p>}
      {exportError && <p role="alert" style={{ color: 'var(--danger-fg)', fontSize: 13 }}>{exportError}</p>}
      <AdminLoading status={res.status} hasData={data !== null} />
      <ResourceMessage status={res.status} error={res.error} retry={res.retry} />
      {data && (
        <>
          <p style={{ ...muted, marginTop: 4 }}>
            {tr('adminRangeShowing', {
              from: date(dayInstant(data.from)),
              to: date(dayInstant(data.to)),
              n: num(data.days),
            })}
            {' · '}
            {tr('adminRangePrev', {
              from: date(dayInstant(data.previous.from)),
              to: date(dayInstant(data.previous.to)),
            })}
          </p>
          <div style={statGrid}>
            {([
              ['adminRangePlays', data.growth.plays],
              ['adminRangeListeners', data.growth.listeners],
              ['adminRangeNewUsers', data.growth.newUsers],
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
                >{growthLine(g)}</div>
                <div style={muted}>{tr('adminGrowthVsPrevious', { n: num(g.previous) })}</div>
              </div>
            ))}
          </div>

          <h3 style={h3}>{tr('adminRangeByDay')}</h3>
          {data.byDay.every((d) => d.plays === 0) ? (
            <p style={{ color: 'var(--muted)', fontSize: 13 }}>{tr('analyticsNoData')}</p>
          ) : (
            <div style={chart} dir="ltr" role="img" aria-label={tr('adminRangeByDay')}>
              {data.byDay.map((d, i) => (
                <div key={d.day} style={barCol} title={`${date(dayInstant(d.day))} · ${num(d.plays)}`}>
                  <div style={{ ...bar, height: `${Math.max((d.plays / chartMax) * 100, 2)}%` }} />
                  <span style={{ ...barLabel, minHeight: '1em' }}>
                    {(i % labelEvery === 0 || i === data.byDay.length - 1)
                      ? date(dayInstant(d.day), { month: 'short', day: 'numeric' })
                      : ''}
                  </span>
                </div>
              ))}
            </div>
          )}

          <div className="jm-cols-2">
            <div>
              <h3 style={h3}>{tr('adminRangeTopTracks')}</h3>
              {data.topTracks.length === 0 ? <EmptyState title={tr('analyticsNoData')} /> : (
                <ol className="adm-rank-list">
                  {data.topTracks.map((t, i) => (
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
              <h3 style={h3}>{tr('adminRangeTopArtists')}</h3>
              {data.topArtists.length === 0 ? <EmptyState title={tr('analyticsNoData')} /> : (
                <ol className="adm-rank-list">
                  {data.topArtists.map((a, i) => (
                    <li key={a.name} className="adm-rank-row">
                      <span className="adm-rank-index">{num(i + 1)}</span>
                      <span className="adm-rank-main">
                        <span className="adm-rank-title">{a.name}</span>
                        <span className="adm-rank-sub">{tr('analyticsTracks')}: {num(a.tracks)}</span>
                      </span>
                      <span className="adm-rank-meta"><IconPlay size={12} /> {num(a.plays)}</span>
                    </li>
                  ))}
                </ol>
              )}
            </div>
          </div>

          <h3 style={h3}>{tr('adminRangeSources')}</h3>
          {data.sources.length === 0 ? <EmptyState title={tr('analyticsNoData')} /> : (
            <ul className="adm-rank-list">
              {data.sources.map((s) => (
                <li key={s.source} className="adm-rank-row">
                  <span className="adm-mono" dir="ltr" style={{ flex: 1, minWidth: 0, color: 'var(--fg)' }}>{s.source}</span>
                  <span className="adm-rank-meta">
                    {tr('analyticsTracks')}: {num(s.tracks)} · {tr('analyticsPlays')}: {num(s.plays)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </AdminSection>
  );
}
