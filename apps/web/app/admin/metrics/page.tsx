'use client';

/**
 * /admin/metrics — the detailed operations board.
 *
 * One read from `/admin/metrics/dashboard`: real DB counts, a 14-day play
 * series from PlayEvent, and the in-memory counter registry with its label
 * buckets. The panel is presentation only; the API enforces `analytics:read`.
 * The refresh button re-runs the same read via `useResource.retry()`.
 */
import { useLocale } from '../../i18n';
import { useResource } from '../../use-resource';
import { ResourceMessage } from '../../resource-state';
import { useAdmin } from '../admin-context';
import {
  AdminGate,
  AdminLoading,
  AdminSection,
  bar,
  barCol,
  barLabel,
  btnGhost,
  chart,
  h3,
  muted,
  srOnly,
  statCard,
  statGrid,
  statValue,
  table,
  td,
  th,
} from '../admin-ui';

interface CounterEntry {
  name: string;
  total: number;
  byLabel: Record<string, number>;
}

interface MetricsDashboard {
  generatedAt: string;
  window: { days: number; from: string; to: string };
  counts: {
    users: number;
    tracks: number;
    playsToday: number;
    webhookDlq: number;
    sourceFailures24h: number;
  };
  byDay: Array<{ day: string; plays: number }>;
  counters: CounterEntry[];
}

export default function MetricsPage() {
  const { num, date, dateTime } = useLocale();
  const { canRead } = useAdmin();
  const allowed = canRead('analytics');
  const res = useResource<MetricsDashboard>(allowed ? '/admin/metrics/dashboard' : null);
  const data = res.data;
  const series = data?.byDay ?? [];
  const chartMax = Math.max(...series.map((point) => point.plays), 1);
  const noPlays = series.every((point) => point.plays === 0);

  const cards = data ? ([
    ['کاربران', data.counts.users],
    ['آهنگ‌ها', data.counts.tracks],
    ['پخش امروز', data.counts.playsToday],
    ['صف مرده وب هوک', data.counts.webhookDlq],
    ['خطاهای منبع (۲۴ ساعت)', data.counts.sourceFailures24h],
  ] as const) : [];

  return (
    <AdminGate allow={allowed}>
      <AdminLoading status={res.status} hasData={data !== null} />
      <ResourceMessage status={res.status} error={res.error} retry={res.retry} />
      {data !== null && data && (
        <AdminSection
          title="داشبورد شاخص‌ها"
          actions={(
            <button
              type="button"
              onClick={res.retry}
              style={btnGhost}
              title="تازه کردن شاخص‌ها"
              aria-label="تازه کردن شاخص‌ها"
            >
              ↻ تازه کردن
            </button>
          )}
        >
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, justifyContent: 'space-between', marginBottom: 12 }}>
            <span style={muted}>
              آخرین بهروزرسانی: {dateTime(data.generatedAt)}
              {res.status === 'loading' ? ' · در حال بهروزرسانی…' : ''}
            </span>
            <span style={muted}>
              بازه نمودار: {num(data.window.days)} روز ({date(`${data.window.from}T00:00:00`)} تا {date(`${data.window.to}T00:00:00`)})
            </span>
          </div>

          <div style={statGrid}>
            {cards.map(([label, value]) => (
              <div key={label} style={statCard}>
                <div style={{ color: 'var(--muted)', fontSize: 12 }}>{label}</div>
                <div style={statValue}>{num(value)}</div>
              </div>
            ))}
          </div>

          <h3 style={h3}>پخش به تفکیک روز</h3>
          <div style={chart} dir="ltr" role="img" aria-label="نمودار پخش ۱۴ روز اخیر">
            {series.map((point) => (
              <div
                key={point.day}
                style={barCol}
                title={`${date(`${point.day}T00:00:00`)} — ${num(point.plays)}`}
              >
                <div style={{ ...bar, height: `${Math.max((point.plays / chartMax) * 100, 2)}%` }} />
                <span style={barLabel}>{date(`${point.day}T00:00:00`, { month: 'short', day: 'numeric' })}</span>
              </div>
            ))}
          </div>
          {noPlays && <p style={muted}>هیچ پخشی در بازه نمایش ثبت نشده است.</p>}

          <h3 style={h3}>شمارنده‌های داخلی</h3>
          {data.counters.length === 0 ? (
            <p style={muted}>هیچ شمارنده‌ای تاکنون ثبت نشده است.</p>
          ) : (
            <table style={table}>
              <caption style={srOnly}>جدول شمارنده‌های داخلی و جزئیات برچسب</caption>
              <thead>
                <tr>
                  <th style={th}>نام شمارنده</th>
                  <th style={th}>مجموع</th>
                  <th style={th}>جزئیات برچسب</th>
                </tr>
              </thead>
              <tbody>
                {data.counters.map((counter) => {
                  const labels = Object.entries(counter.byLabel).sort(([a], [b]) => a.localeCompare(b));
                  return (
                    <tr key={counter.name}>
                      <td style={td}><code dir="ltr">{counter.name}</code></td>
                      <td style={td}>{num(counter.total)}</td>
                      <td style={td}>
                        {labels.length === 0 ? (
                          <span style={muted}>—</span>
                        ) : (
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                            {labels.map(([key, count]) => (
                              <span
                                key={key}
                                style={{ ...statCard, padding: '4px 8px', fontSize: 11 }}
                                dir="ltr"
                                title={key === '' ? 'بدون برچسب' : key}
                              >
                                {key === '' ? '(بدون برچسب)' : key}: <b>{num(count)}</b>
                              </span>
                            ))}
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </AdminSection>
      )}
    </AdminGate>
  );
}
