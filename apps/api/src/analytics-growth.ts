/**
 * Pure helpers for the growth cards on /admin/analytics.
 *
 * Growth compares the trailing 7 days with the 7 days before them. A zero
 * previous window has no meaningful percentage, so it is reported as `null`
 * instead of Infinity or a made-up 100%.
 */

export interface Growth {
  current: number;
  previous: number;
  delta: number;
  /** Percent change vs the previous window; null when the previous window is 0. */
  percent: number | null;
}

export function growth(current: number, previous: number): Growth {
  const c = Number.isFinite(current) ? Math.max(0, Math.trunc(current)) : 0;
  const p = Number.isFinite(previous) ? Math.max(0, Math.trunc(previous)) : 0;
  const delta = c - p;
  const percent = p === 0 ? null : Math.round((delta / p) * 1000) / 10;
  return { current: c, previous: p, delta, percent };
}

export interface CalendarParts {
  year: number;
  month: number;
  day: number;
}

/** Fill one point per calendar day (same UTC-component arithmetic as the plays chart). */
export function fillCountDays(
  rows: Array<{ day: string; count: number }>,
  days: number,
  today: CalendarParts,
): Array<{ day: string; count: number }> {
  const byDay = new Map(rows.map((r) => [r.day, Number(r.count)]));
  const out: Array<{ day: string; count: number }> = [];
  for (let i = days - 1; i >= 0; i -= 1) {
    const d = new Date(Date.UTC(today.year, today.month - 1, today.day - i));
    const key = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
    out.push({ day: key, count: byDay.get(key) ?? 0 });
  }
  return out;
}
