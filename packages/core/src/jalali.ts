/**
 * Jalali (Solar Hijri) year helpers shared by the API and the Wrapped UI.
 *
 * Tehran is UTC+03:30 year-round (no DST since 2022), and Nowruz falls on
 * March 20 or 21 depending on the astronomical year — so Gregorian Jan 1
 * boundaries are wrong for a Persian "year of listening". We derive the
 * exact year boundary from the platform's Persian calendar instead of
 * hard-coding a table that would drift.
 */

const TEHRAN_OFFSET_MS = 3.5 * 3600 * 1000;

const persianParts = new Intl.DateTimeFormat('en-US-u-ca-persian', {
  timeZone: 'UTC',
  year: 'numeric',
  month: 'numeric',
  day: 'numeric',
});

/** The Jalali year a UTC instant falls in, evaluated in Tehran time. */
export function jalaliYearOfTehran(instant: Date): number {
  const tehran = new Date(instant.getTime() + TEHRAN_OFFSET_MS);
  const year = persianParts.formatToParts(tehran).find((p) => p.type === 'year')?.value;
  return Number(year);
}

/**
 * The UTC instant of Nowruz (Tehran midnight, 1 Farvardin) for a Jalali year.
 * Nowruz lands between March 19 and 23 of Gregorian year + 621; we probe
 * those days at Tehran noon and pick the one the Persian calendar calls
 * 1/1, then step back to midnight.
 */
export function jalaliYearStartUtc(year: number): Date {
  const greg = year + 621;
  for (let day = 19; day <= 23; day += 1) {
    // Tehran noon expressed as a fake-UTC instant, matching the formatter.
    const parts = persianParts.formatToParts(new Date(Date.UTC(greg, 2, day, 12)));
    const month = Number(parts.find((p) => p.type === 'month')?.value);
    const dom = Number(parts.find((p) => p.type === 'day')?.value);
    const pYear = Number(parts.find((p) => p.type === 'year')?.value);
    if (pYear === year && month === 1 && dom === 1) {
      return new Date(Date.UTC(greg, 2, day) - TEHRAN_OFFSET_MS);
    }
  }
  throw new Error(`cannot resolve Nowruz for Jalali year ${year}`);
}