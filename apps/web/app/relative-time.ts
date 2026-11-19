/**
 * "3 minutes ago" in the listener's language and digits.
 *
 * `Intl.RelativeTimeFormat` owns both the wording and the digits
 * (`numeric: 'auto'` even gives «دیروز» for a day), so no unit is hand-written
 * and no page invents its own phrasing. Returns null for an unparsable stamp.
 */
export function relativeTime(value: string, tag: string, now: number = Date.now()): string | null {
  const then = Date.parse(value);
  if (!Number.isFinite(then)) return null;
  const seconds = Math.round((then - now) / 1000);
  const magnitude = Math.abs(seconds);
  const [unit, divisor] = magnitude < 60
    ? ['second', 1]
    : magnitude < 3600
      ? ['minute', 60]
      : magnitude < 86400
        ? ['hour', 3600]
        : magnitude < 604800
          ? ['day', 86400]
          : ['week', 604800];
  return new Intl.RelativeTimeFormat(tag, { numeric: 'auto' })
    .format(Math.round(seconds / divisor), unit as Intl.RelativeTimeFormatUnit);
}
